import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle } from '../src/index.js';
import { deploy, startupCommand, writeEnvCommand } from '../src/deploy.js';
import { checkSecrets, envFile, loadSecrets, open, seal } from '../src/secrets.js';
import { sessionCookie } from '../src/session.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

const SECRET = 'test-session-secret-0123456789abcdef';
const KEY = 'test-secrets-key-0123456789abcdef0123';
const env0 = () => ({ DB: fakeD1(), SESSION_SECRET: SECRET, LOGIN_PUBLIC_KEY: 'AAAA', SECRETS_KEY: KEY });
const cookieFor = async (login) => (await sessionCookie({ SESSION_SECRET: SECRET }, login)).split(';')[0];
const req = (path, body, opts = {}) => new Request(`https://ship.test${path}`, {
  method: opts.method || (body ? 'POST' : 'GET'),
  headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});
async function project(env, login = 'octo') {
  const cookie = await cookieFor(login);
  const r = await handle(req('/api/projects', { repo: 'octo/shop' }, { cookie }), env);
  return { id: (await r.json()).id, cookie };
}

describe('sealing', () => {
  test('a sealed value opens only for its project and name', async () => {
    const env = { SECRETS_KEY: KEY };
    const s = await seal(env, 'p1', 'API_KEY', 'hunter2');
    expect(s).not.toContain('hunter2');
    expect(await open(env, 'p1', 'API_KEY', s)).toBe('hunter2');
    await expect(open(env, 'p2', 'API_KEY', s)).rejects.toThrow();
    await expect(open(env, 'p1', 'OTHER', s)).rejects.toThrow();
    await expect(open({ SECRETS_KEY: KEY + 'x' }, 'p1', 'API_KEY', s)).rejects.toThrow();
  });
  test('names and values are checked', () => {
    expect(checkSecrets({ GOOD_NAME: 'v', GONE: null })).toBeNull();
    expect(checkSecrets({ 'bad-name': 'v' })).toMatch(/names/);
    expect(checkSecrets({ A: 'x\ny' })).toMatch(/line break/);
    expect(checkSecrets({ A: 5 })).toMatch(/string/);
    expect(checkSecrets([])).toMatch(/object/);
    expect(checkSecrets({})).toMatch(/at least one/);
  });
  test('the env file quotes every value, so none runs as shell', () => {
    const tricky = "it's $(echo injected) `echo x` \\ \"q\"";
    const f = envFile({ A: tricky, B: 'plain' });
    const out = Bun.spawnSync(['sh', '-c', `${f}printf %s "$A|$B"`]).stdout.toString();
    expect(out).toBe(`${tricky}|plain`);
  });
});

describe('secrets api', () => {
  test('the owner sets secrets and sees names only, sealed in the database', async () => {
    const env = env0();
    const { id, cookie } = await project(env);
    const r = await handle(req(`/api/projects/${id}/secrets`, { API_KEY: 'hunter2', OTHER: 'x' }, { cookie, method: 'PUT' }), env);
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain('hunter2');
    expect(JSON.parse(text).secrets.map((s) => s.name)).toEqual(['API_KEY', 'OTHER']);
    const row = env.DB.raw.query('SELECT value_enc FROM project_secrets WHERE name = ?').get('API_KEY');
    expect(row.value_enc).not.toContain('hunter2');
    expect(await loadSecrets(env, id)).toEqual({ API_KEY: 'hunter2', OTHER: 'x' });
    await handle(req(`/api/projects/${id}/secrets`, { OTHER: null }, { cookie, method: 'PUT' }), env);
    const list = await (await handle(req(`/api/projects/${id}/secrets`, null, { cookie }), env)).json();
    expect(list.secrets.map((s) => s.name)).toEqual(['API_KEY']);
  });
  test('someone else, a signed-out caller and a bad body are refused', async () => {
    const env = env0();
    const { id, cookie } = await project(env);
    const other = await cookieFor('evil');
    expect((await handle(req(`/api/projects/${id}/secrets`, { A: 'x' }, { cookie: other, method: 'PUT' }), env)).status).toBe(404);
    expect((await handle(req(`/api/projects/${id}/secrets`, null, { cookie: other }), env)).status).toBe(404);
    expect((await handle(req(`/api/projects/${id}/secrets`, { A: 'x' }, { method: 'PUT' }), env)).status).toBe(401);
    expect((await handle(req(`/api/projects/${id}/secrets`, { 'a-b': 'x' }, { cookie, method: 'PUT' }), env)).status).toBe(400);
  });
  test('without SECRETS_KEY nothing is saved', async () => {
    const env = env0();
    delete env.SECRETS_KEY;
    const { id, cookie } = await project(env);
    expect((await handle(req(`/api/projects/${id}/secrets`, { A: 'x' }, { cookie, method: 'PUT' }), env)).status).toBe(503);
  });
});

describe('deploy with secrets', () => {
  test('secrets are written to the pod before flisk up and only their names are logged', async () => {
    const db = fakeD1();
    db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
    const fleet = fakeFleet();
    await deploy({ owner: 'octo', repo: 'shop' }, { db, fleet, deploymentId: 'd1', secrets: { API_KEY: 'hunter2' }, sleep: async () => {}, maxPolls: 2 });
    const cmds = fleet.calls.filter((c) => c[0] === 'run').map((c) => c[2]);
    const w = cmds.indexOf(writeEnvCommand({ API_KEY: 'hunter2' }));
    const up = cmds.indexOf(startupCommand());
    expect(w).toBeGreaterThan(0);
    expect(up).toBeGreaterThan(w);
    expect(cmds.join('\n')).not.toContain('hunter2');
    const log = db.raw.query("SELECT log FROM deployments WHERE id = 'd1'").get().log;
    expect(log).toContain('write app secrets: API_KEY');
    expect(log).not.toContain('hunter2');
    expect(fleet.calls.find((c) => c[0] === 'share')[3]).not.toContain('hunter2');
  });
  test('the env file written on the pod reads back as the same values', () => {
    // Writes to a temp file, not /dev/stdout: some sandboxes and CI containers have no /dev/stdout device.
    const dir = mkdtempSync(join(tmpdir(), 'ship-env-'));
    const target = join(dir, 'env');
    try {
      const cmd = writeEnvCommand({ API_KEY: "a'b", NAME: 'café' }).replace('$HOME/.ship.env', target);
      const wrote = Bun.spawnSync(['sh', '-c', cmd]);
      expect(wrote.exitCode).toBe(0);
      const f = readFileSync(target, 'utf8');
      const out = Bun.spawnSync(['sh', '-c', `${f}printf %s "$API_KEY|$NAME"`]).stdout.toString();
      expect(out).toBe("a'b|café");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('the startup command reads the env file before flisk up', () => {
    expect(startupCommand()).toMatch(/\.ship\.env.*set -a.*flisk up/);
  });
});
