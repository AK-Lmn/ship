import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { deploy, startupCommand, writeEnvCommand } from '../src/deploy.js';
import { checkSecrets, envFile } from '../src/secrets.js';
import { sessionCookie } from '../src/session.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

const SECRET = 'test-session-secret-0123456789abcdef';
const env0 = () => ({ DB: fakeD1(), SESSION_SECRET: SECRET, LOGIN_PUBLIC_KEY: 'AAAA' });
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

describe('secrets', () => {
  test('names and values are checked', () => {
    expect(checkSecrets(undefined)).toBeNull();
    expect(checkSecrets({ GOOD_NAME: 'v' })).toBeNull();
    expect(checkSecrets({ 'bad-name': 'v' })).toMatch(/names/);
    expect(checkSecrets({ A: 'x\ny' })).toMatch(/line break/);
    expect(checkSecrets({ A: null })).toMatch(/string/);
    expect(checkSecrets([])).toMatch(/object/);
  });
  test('the env file quotes every value, so none runs as shell', () => {
    const tricky = "it's $(echo injected) `echo x` \\ \"q\"";
    const f = envFile({ A: tricky, B: 'plain' });
    const out = Bun.spawnSync(['sh', '-c', `${f}printf %s "$A|$B"`]).stdout.toString();
    expect(out).toBe(`${tricky}|plain`);
  });
});

describe('deploy request with secrets', () => {
  test('the owner secrets reach the job and nothing about them is stored', async () => {
    const env = env0();
    const { id, cookie } = await project(env);
    let got = null;
    const r = await handle(req(`/api/projects/${id}/deploy`, { secrets: { API_KEY: 'hunter2' } }, { cookie }), env, { startJob: async (p) => { got = p; } });
    expect(r.status).toBe(202);
    expect(got.secrets).toEqual({ API_KEY: 'hunter2' });
    const tables = env.DB.raw.query("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    for (const t of tables) expect(JSON.stringify(env.DB.raw.query(`SELECT * FROM ${t}`).all())).not.toContain('hunter2');
  });
  test('bad secrets are refused before a deployment is made', async () => {
    const env = env0();
    const { id, cookie } = await project(env);
    let started = false;
    const r = await handle(req(`/api/projects/${id}/deploy`, { secrets: { 'a-b': 'x' } }, { cookie }), env, { startJob: async () => { started = true; } });
    expect(r.status).toBe(400);
    expect(started).toBe(false);
    expect(env.DB.raw.query('SELECT count(*) AS n FROM deployments').get().n).toBe(0);
  });
  test('a deploy without secrets still works', async () => {
    const env = env0();
    const { id, cookie } = await project(env);
    let got = null;
    const r = await handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob: async (p) => { got = p; } });
    expect(r.status).toBe(202);
    expect(got.secrets).toEqual({});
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
    const cmd = writeEnvCommand({ API_KEY: "a'b", NAME: 'café' }).replace('$HOME/.ship.env', '/dev/stdout').replace('umask 077; ', '');
    const f = Bun.spawnSync(['sh', '-c', cmd]).stdout.toString();
    const out = Bun.spawnSync(['sh', '-c', `${f}printf %s "$API_KEY|$NAME"`]).stdout.toString();
    expect(out).toBe("a'b|café");
  });
  test('the startup command reads the env file before flisk up', () => {
    expect(startupCommand()).toMatch(/\.ship\.env.*set -a.*flisk up/);
  });
});
