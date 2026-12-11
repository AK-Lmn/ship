import { describe, expect, test } from 'bun:test';
import { API, deploySevalla } from '../src/sevalla.js';
import { handle } from '../src/index.js';
import { loadUserKey, saveUserKey } from '../src/secrets.js';
import { sessionCookie } from '../src/session.js';
import { fakeD1 } from './d1.js';

const KEY = 'svl_example_key_123';
const APP = `${API}/applications/app-1`;
const SECRET = 'test-session-secret-0123456789abcdef';
const SECRETS_KEY = 'test-secrets-key-0123456789abcdef0123';

// A fake Sevalla API that records every request, so each test pins the exact sequence.
function fakeSevalla({
  clusters = [{ id: 'c-us', location: 'us-central1' }, { id: 'c-fra', location: 'eu-frankfurt-1' }],
  sizes = [{ id: 'h1', name: 'H1' }, { id: 's1', name: 'S1' }],
  envVars = [],
  deployStatus = 200,
  polled = ['inProgress', 'success'],
  domains = [{ name: 'custom.example.com', type: 'CUSTOM' }, { name: 'hello-octo-x.sevalla.app', type: 'SYSTEM' }],
  deleteStatus = 200,
  createMessage = null,
  appStatus = 200,
  onCreate = null,
} = {}) {
  const requests = [];
  const bodies = {};
  const auth = [];
  const polls = [...polled];
  const fetchImpl = async (url, { method, headers, body }) => {
    const k = `${method} ${url}`;
    requests.push(k);
    auth.push(headers.authorization);
    if (body) bodies[k] = [...(bodies[k] || []), JSON.parse(body)];
    if (method === 'GET' && url === `${API}/resources/clusters`) return Response.json(clusters);
    if (method === 'GET' && url === APP) return appStatus === 200 ? Response.json({ id: 'app-1' }) : Response.json({ message: 'not found' }, { status: appStatus });
    if (method === 'POST' && url === `${API}/applications`) {
      if (onCreate) await onCreate();
      return createMessage ? Response.json({ message: createMessage }, { status: 422 }) : Response.json({ id: 'app-1' }, { status: 201 });
    }
    if (method === 'GET' && url === `${APP}/processes`) return Response.json({ data: [{ id: 'p-web', type: 'web' }] });
    if (method === 'GET' && url === `${API}/resources/process-resource-types`) return Response.json(sizes);
    if (method === 'PATCH' && url === `${APP}/processes/p-web`) return Response.json({ id: 'p-web' });
    if (method === 'GET' && url === `${APP}/env-vars`) return Response.json({ data: envVars, total: envVars.length, offset: 0, limit: 100 });
    if (method === 'POST' && url === `${APP}/env-vars`) return Response.json({ id: 'env' }, { status: 201 });
    if (method === 'PUT' && url.startsWith(`${APP}/env-vars/`)) return Response.json({ id: 'env' });
    if (method === 'DELETE' && url.startsWith(`${APP}/env-vars/`)) return Response.json({ message: 'deleted' });
    if (method === 'POST' && url === `${APP}/deployments`) {
      return deployStatus === 200 ? Response.json({ id: 'dep-1', status: 'waiting' }) : Response.json({ message: 'deploy rejected' }, { status: deployStatus });
    }
    if (method === 'GET' && url === `${APP}/deployments/dep-1`) return Response.json({ id: 'dep-1', status: polls.shift() ?? 'inProgress' });
    if (method === 'GET' && url === `${APP}/domains`) return Response.json({ data: domains });
    if (method === 'DELETE' && url === APP) return deleteStatus === 200 ? Response.json({ message: 'deleted' }) : Response.json({ message: 'nope' }, { status: deleteStatus });
    throw new Error(`Unexpected request: ${k}`);
  };
  return { fetchImpl, requests, bodies, auth };
}

const FIRST = [
  `GET ${API}/resources/clusters`,
  `POST ${API}/applications`,
  `GET ${APP}/processes`,
  `GET ${API}/resources/process-resource-types`,
  `PATCH ${APP}/processes/p-web`,
  `POST ${APP}/env-vars`,
  `POST ${APP}/env-vars`,
  `POST ${APP}/deployments`,
  `GET ${APP}/deployments/dep-1`,
  `GET ${APP}/deployments/dep-1`,
  `GET ${APP}/domains`,
];

function setup(projectOver = {}) {
  const db = fakeD1();
  db.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target) VALUES ('p1', 'octo', 'hello', 'octo', 'hello-octo', 'now', 'sevalla')");
  db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
  const project = { id: 'p1', owner: 'octo', repo: 'hello', slug: 'hello-octo', target: 'sevalla', sevalla_app_id: null, ...projectOver };
  if (project.sevalla_app_id) db.raw.run("UPDATE projects SET sevalla_app_id = ? WHERE id = 'p1'", [project.sevalla_app_id]);
  const row = () => db.raw.query("SELECT * FROM deployments WHERE id = 'd1'").get();
  const appId = () => db.raw.query("SELECT sevalla_app_id FROM projects WHERE id = 'p1'").get().sevalla_app_id;
  const envNames = () => db.raw.query("SELECT sevalla_env_names FROM projects WHERE id = 'p1'").get().sevalla_env_names;
  return { db, project, row, appId, envNames };
}
const secrets = { API_KEY: 'hunter2-value', DB_URL: 'postgres://u:pw-secret@h/db' };
const run = (s, sv, extra = {}) => deploySevalla(s.project, { db: s.db, deploymentId: 'd1', key: KEY, secrets, fetchImpl: sv.fetchImpl, sleep: async () => {}, ...extra });

describe('deploySevalla', () => {
  test('first deploy: a publicGit S1 app in Frankfurt, secrets as secret runtime env vars, live at the sevalla.app address', async () => {
    const s = setup();
    const sv = fakeSevalla();
    expect(await run(s, sv)).toEqual({ url: 'https://hello-octo-x.sevalla.app', appId: 'app-1' });
    expect(sv.requests).toEqual(FIRST);
    expect(sv.auth.every((a) => a === `Bearer ${KEY}`)).toBe(true);
    expect(sv.bodies[`POST ${API}/applications`]).toEqual([
      { display_name: 'hello-octo', cluster_id: 'c-fra', source: 'publicGit', repo_url: 'https://github.com/octo/hello' },
    ]);
    expect(sv.bodies[`PATCH ${APP}/processes/p-web`]).toEqual([{ resource_type_id: 's1' }]);
    expect(sv.bodies[`POST ${APP}/env-vars`]).toEqual([
      { key: 'API_KEY', value: 'hunter2-value', is_runtime: true, is_buildtime: false, is_secret: true },
      { key: 'DB_URL', value: 'postgres://u:pw-secret@h/db', is_runtime: true, is_buildtime: false, is_secret: true },
    ]);
    expect(sv.bodies[`POST ${APP}/deployments`]).toEqual([{}]);
    expect(s.row()).toMatchObject({ status: 'live', url: 'https://hello-octo-x.sevalla.app', pod_id: null });
    expect(s.appId()).toBe('app-1');
    const log = s.row().log;
    expect(log).toContain('not flisk up');
    expect(log).toContain('set app secrets on Sevalla: API_KEY, DB_URL');
    for (const hidden of [KEY, 'hunter2-value', 'pw-secret']) expect(log).not.toContain(hidden);
  });

  test('falls back to the first cluster and keeps the default size when Frankfurt and S1 are not offered', async () => {
    const s = setup();
    const sv = fakeSevalla({ clusters: [{ id: 'c-us', location: 'us-central1' }], sizes: [{ id: 'h1', name: 'H1' }] });
    await run(s, sv, { secrets: {} });
    expect(sv.bodies[`POST ${API}/applications`][0].cluster_id).toBe('c-us');
    expect(sv.requests).not.toContain(`PATCH ${APP}/processes/p-web`);
    expect(sv.requests).not.toContain(`POST ${APP}/env-vars`);
  });

  test('a redeploy reuses the app: secrets are updated in place or added, nothing is created or deleted', async () => {
    const s = setup({ sevalla_app_id: 'app-1' });
    const sv = fakeSevalla({ envVars: [{ id: 'ev-1', key: 'API_KEY' }] });
    await run(s, sv);
    expect(sv.requests).toEqual([
      `GET ${APP}/env-vars`,
      `PUT ${APP}/env-vars/ev-1`,
      `POST ${APP}/env-vars`,
      `POST ${APP}/deployments`,
      `GET ${APP}/deployments/dep-1`,
      `GET ${APP}/deployments/dep-1`,
      `GET ${APP}/domains`,
    ]);
    expect(sv.bodies[`PUT ${APP}/env-vars/ev-1`][0]).toMatchObject({ key: 'API_KEY', is_secret: true });
    expect(s.row().status).toBe('live');
  });

  test('a failed build deletes the new app and records the original error', async () => {
    const s = setup();
    const sv = fakeSevalla({ polled: ['inProgress', 'failed'] });
    await expect(run(s, sv)).rejects.toThrow('Sevalla deployment failed');
    expect(sv.requests).toEqual([...FIRST.slice(0, 10), `DELETE ${APP}`]);
    expect(s.appId()).toBeNull();
    expect(s.row().status).toBe('failed');
    expect(s.row().log).toContain('deleted Sevalla app app-1');
    expect(s.row().log).toContain('error: Sevalla deployment failed');
  });

  test('a delete that fails too does not hide the original error', async () => {
    const s = setup();
    const sv = fakeSevalla({ deployStatus: 422, deleteStatus: 500 });
    await expect(run(s, sv)).rejects.toThrow('Sevalla answered 422: deploy rejected');
    expect(sv.requests).toEqual([...FIRST.slice(0, 8), `DELETE ${APP}`]);
    expect(s.row().log).toContain('could not delete Sevalla app app-1: Sevalla answered 500');
    expect(s.row().log).toContain('error: Sevalla answered 422: deploy rejected');
    // The id stays stored, so deleting the project tries again.
    expect(s.appId()).toBe('app-1');
  });

  test('a failed redeploy keeps the existing app', async () => {
    const s = setup({ sevalla_app_id: 'app-1' });
    const sv = fakeSevalla({ polled: ['failed'] });
    await expect(run(s, sv, { secrets: {} })).rejects.toThrow('Sevalla deployment failed');
    expect(sv.requests).not.toContain(`DELETE ${APP}`);
    expect(s.appId()).toBe('app-1');
  });

  test('a build that never finishes times out and deletes the new app', async () => {
    const s = setup();
    const sv = fakeSevalla({ polled: [] });
    const slept = [];
    await expect(run(s, sv, { maxPolls: 3, pollMs: 5, sleep: async (ms) => slept.push(ms) })).rejects.toThrow('did not finish in time');
    expect(slept).toEqual([5, 5, 5]);
    expect(sv.requests.at(-1)).toBe(`DELETE ${APP}`);
  });

  test('an error that echoes the key or a secret value is hidden in the log', async () => {
    const s = setup();
    const sv = fakeSevalla({ createMessage: `bad key ${KEY} and hunter2-value` });
    await expect(run(s, sv)).rejects.toThrow();
    const log = s.row().log;
    expect(log).toContain('error: Sevalla answered 422: bad key [hidden] and [hidden]');
    expect(log).not.toContain(KEY);
    expect(log).not.toContain('hunter2-value');
  });

  test('without a key nothing is called and the row says why', async () => {
    const s = setup();
    const sv = fakeSevalla();
    await expect(run(s, sv, { key: null })).rejects.toThrow('no Sevalla API key');
    expect(sv.requests).toEqual([]);
    expect(s.row().status).toBe('failed');
  });

  test('the first deploy records which secret names ship set on the app', async () => {
    const s = setup();
    await run(s, fakeSevalla());
    expect(JSON.parse(s.envNames())).toEqual(['API_KEY', 'DB_URL']);
  });

  test('a secret removed in ship is removed from the app on the next deploy; env vars set on Sevalla by hand stay', async () => {
    const s = setup({ sevalla_app_id: 'app-1' });
    s.db.raw.run(`UPDATE projects SET sevalla_env_names = '["API_KEY","DB_URL"]' WHERE id = 'p1'`);
    const sv = fakeSevalla({ envVars: [{ id: 'ev-1', key: 'API_KEY' }, { id: 'ev-2', key: 'DB_URL' }, { id: 'ev-3', key: 'MINE' }] });
    await run(s, sv, { secrets: { API_KEY: 'hunter2-value' } });
    expect(sv.requests.slice(0, 3)).toEqual([`GET ${APP}/env-vars`, `PUT ${APP}/env-vars/ev-1`, `DELETE ${APP}/env-vars/ev-2`]);
    expect(sv.requests).not.toContain(`DELETE ${APP}/env-vars/ev-3`);
    expect(s.row().log).toContain('remove app secrets deleted in ship from Sevalla: DB_URL');
    expect(JSON.parse(s.envNames())).toEqual(['API_KEY']);
    expect(s.row().status).toBe('live');
  });

  test('removing the last secret removes it from the app too', async () => {
    const s = setup({ sevalla_app_id: 'app-1' });
    s.db.raw.run(`UPDATE projects SET sevalla_env_names = '["API_KEY"]' WHERE id = 'p1'`);
    const sv = fakeSevalla({ envVars: [{ id: 'ev-1', key: 'API_KEY' }, { id: 'ev-3', key: 'MINE' }] });
    await run(s, sv, { secrets: {} });
    expect(sv.requests.slice(0, 3)).toEqual([`GET ${APP}/env-vars`, `DELETE ${APP}/env-vars/ev-1`, `POST ${APP}/deployments`]);
    expect(s.envNames()).toBeNull();
  });

  test('the app id is read from the database, not the request snapshot, so a finished first deploy is reused', async () => {
    const s = setup();
    s.db.raw.run("UPDATE projects SET sevalla_app_id = 'app-1' WHERE id = 'p1'");
    const sv = fakeSevalla();
    await run(s, sv, { secrets: {} });
    expect(sv.requests).not.toContain(`POST ${API}/applications`);
    expect(s.row().log).toContain('reuse Sevalla app app-1');
  });

  test('if another app took the slot while this one was made, the new app is deleted, not orphaned', async () => {
    const s = setup();
    const sv = fakeSevalla({ onCreate: () => s.db.raw.run("UPDATE projects SET sevalla_app_id = 'app-0' WHERE id = 'p1'") });
    await expect(run(s, sv)).rejects.toThrow('already has a Sevalla app');
    expect(sv.requests).toEqual([`GET ${API}/resources/clusters`, `POST ${API}/applications`, `DELETE ${APP}`]);
    expect(s.appId()).toBe('app-0');
  });
});

// Routes: keys, the target on a project, ownership, delete.
const cookieFor = async (login) => (await sessionCookie({ SESSION_SECRET: SECRET }, login)).split(';')[0];
const req = (path, body, opts = {}) => new Request(`https://ship.test${path}`, {
  method: opts.method || (body ? 'POST' : 'GET'),
  headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});
const env0 = () => ({ DB: fakeD1(), SESSION_SECRET: SECRET, LOGIN_PUBLIC_KEY: 'AAAA', SECRETS_KEY });
const saveKey = async (env, cookie, key = KEY) => handle(req('/api/keys/sevalla', { key }, { cookie, method: 'PUT' }), env);

describe('Sevalla keys', () => {
  test('the key is saved sealed, never sent back, and opens only for its owner', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    expect(await (await handle(req('/api/keys', null, { cookie }), env)).json()).toEqual({ sevalla: false });
    const r = await saveKey(env, cookie);
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({ sevalla: true });
    const row = env.DB.raw.query("SELECT key_enc FROM user_keys WHERE user_login = 'octo'").get();
    expect(row.key_enc).not.toContain(KEY);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(KEY);
    expect(await loadUserKey(env, 'mallory', 'sevalla')).toBeNull();
    const list = await (await handle(req('/api/keys', null, { cookie }), env)).text();
    expect(list).toBe('{"sevalla":true}');
  });

  test('signed out, a bad key, an unknown provider and a missing SECRETS_KEY are refused', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    expect((await saveKey(env, null)).status).toBe(401);
    expect((await handle(req('/api/keys'), env)).status).toBe(401);
    expect((await saveKey(env, cookie, 'short')).status).toBe(400);
    expect((await saveKey(env, cookie, 'has a space in it')).status).toBe(400);
    expect((await handle(req('/api/keys/other', { key: KEY }, { cookie, method: 'PUT' }), env)).status).toBe(404);
    delete env.SECRETS_KEY;
    expect((await saveKey(env, cookie)).status).toBe(503);
    expect(env.DB.raw.query('SELECT COUNT(*) AS n FROM user_keys').get().n).toBe(0);
  });

  test('a key still needed to delete a Sevalla app cannot be removed', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    env.DB.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target, sevalla_app_id) VALUES ('aaaaaaaaaaaaaaaa', 'octo', 'hello', 'octo', 'hello-octo', 'now', 'sevalla', 'app-1')");
    expect((await handle(req('/api/keys/sevalla', null, { cookie, method: 'DELETE' }), env)).status).toBe(409);
    env.DB.raw.run("UPDATE projects SET sevalla_app_id = NULL");
    expect((await handle(req('/api/keys/sevalla', null, { cookie, method: 'DELETE' }), env)).status).toBe(204);
    expect(env.DB.raw.query('SELECT COUNT(*) AS n FROM user_keys').get().n).toBe(0);
  });

  const NEW = 'svl_rotated_key_456';
  const withApp = async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    env.DB.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target, sevalla_app_id) VALUES ('aaaaaaaaaaaaaaaa', 'octo', 'hello', 'octo', 'hello-octo', 'now', 'sevalla', 'app-1')");
    return { env, cookie };
  };
  const put = (env, cookie, sv, key = NEW) => handle(req('/api/keys/sevalla', { key }, { cookie, method: 'PUT' }), env, { fetchImpl: sv.fetchImpl });

  test('rotation: a new key that reaches every existing app (same account) is saved', async () => {
    const { env, cookie } = await withApp();
    const sv = fakeSevalla();
    expect((await put(env, cookie, sv)).status).toBe(200);
    expect(sv.requests).toEqual([`GET ${APP}`]);
    expect(sv.auth).toEqual([`Bearer ${NEW}`]);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(NEW);
  });

  test('a key for another Sevalla account cannot replace one that still has apps; the old key is kept', async () => {
    for (const appStatus of [404, 401, 403]) {
      const { env, cookie } = await withApp();
      const r = await put(env, cookie, fakeSevalla({ appStatus }));
      expect(r.status).toBe(409);
      expect(await r.text()).not.toContain(NEW);
      expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(KEY);
    }
  });

  test('when Sevalla cannot be asked, the new key is not saved (502)', async () => {
    const { env, cookie } = await withApp();
    expect((await put(env, cookie, fakeSevalla({ appStatus: 500 }))).status).toBe(502);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(KEY);
  });

  test('with no Sevalla apps any key is saved without calling Sevalla', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    const sv = fakeSevalla({ appStatus: 404 });
    expect((await put(env, cookie, sv)).status).toBe(200);
    expect(sv.requests).toEqual([]);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(NEW);
  });

  test('a key cannot change while a Sevalla deploy is running (it may be making an app with the old key)', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    env.DB.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target) VALUES ('aaaaaaaaaaaaaaaa', 'octo', 'hello', 'octo', 'hello-octo', 'now', 'sevalla')");
    env.DB.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('1111111111111111', 'aaaaaaaaaaaaaaaa', 'running', '', 'now')");
    expect((await put(env, cookie, fakeSevalla())).status).toBe(409);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(KEY);
  });

  test('saveUserKey refuses when an app exists that the key was not checked against', async () => {
    const { env } = await withApp();
    expect(await saveUserKey(env, 'octo', 'sevalla', NEW, { verifiedApps: [] })).toBe(false);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(KEY);
    expect(await saveUserKey(env, 'octo', 'sevalla', NEW, { verifiedApps: ['app-1'] })).toBe(true);
    expect(await loadUserKey(env, 'octo', 'sevalla')).toBe(NEW);
  });
});

describe('Sevalla projects', () => {
  test('a Sevalla project needs a saved key; fleet stays the default; an unknown target is refused', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    expect((await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env)).status).toBe(400);
    expect((await handle(req('/api/projects', { repo: 'octo/hello', target: 'heroku' }, { cookie }), env)).status).toBe(400);
    const plain = await (await handle(req('/api/projects', { repo: 'octo/hello' }, { cookie }), env)).json();
    expect(plain.target).toBe('fleet');
    await saveKey(env, cookie);
    const r = await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env);
    expect(r.status).toBe(201);
    expect((await r.json()).target).toBe('sevalla');
  });

  test('deploy end to end: the owner sees the sevalla.app url; the key and secrets are in no response; others get 404', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env)).json();
    await handle(req(`/api/projects/${id}/secrets`, { API_KEY: 'hunter2-value' }, { cookie, method: 'PUT' }), env);
    const sv = fakeSevalla();
    let payload;
    // Inline here; in production DeployJob opens the key and secrets and calls deploySevalla the same way.
    const startJob = async (p) => {
      payload = p;
      const key = await loadUserKey(env, 'octo', 'sevalla');
      await deploySevalla(p.project, { db: env.DB, deploymentId: p.deploymentId, key, secrets: { API_KEY: 'hunter2-value' }, fetchImpl: sv.fetchImpl, sleep: async () => {} });
    };
    const other = await cookieFor('mallory');
    expect((await handle(req(`/api/projects/${id}/deploy`, {}, { cookie: other }), env, { startJob })).status).toBe(404);
    const d = await handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob });
    expect(d.status).toBe(202);
    expect(payload.project).toMatchObject({ target: 'sevalla', sevalla_app_id: null });
    expect(JSON.stringify(payload)).not.toContain(KEY);
    const depId = (await d.json()).id;
    const text = await (await handle(req(`/api/deployments/${depId}`, null, { cookie }), env)).text();
    expect(JSON.parse(text)).toMatchObject({ target: 'sevalla', status: 'live', url: 'https://hello-octo-x.sevalla.app' });
    for (const hidden of [KEY, 'hunter2-value']) expect(text).not.toContain(hidden);
    expect((await handle(req(`/api/deployments/${depId}`, null, { cookie: other }), env)).status).toBe(404);
  });

  test('a second deploy while one is running is refused, so two apps are never made', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env)).json();
    expect((await handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob: async () => {} })).status).toBe(202);
    expect((await handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob: async () => {} })).status).toBe(409);
  });

  test('two first deploys sent at the same time: one is admitted, the other refused, one job starts', async () => {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env)).json();
    const started = [];
    const startJob = async (p) => { started.push(p.deploymentId); };
    // Hold both requests at the project lookup until both are there, so they reach the admission step together.
    const db = env.DB;
    let waiting = 0;
    let release;
    const together = new Promise((r) => { release = r; });
    env.DB = { ...db, prepare: (sql) => {
      const st = db.prepare(sql);
      if (!/FROM projects WHERE id = \? AND user_login/.test(sql)) return st;
      return { bind: (...a) => { const b = st.bind(...a); return { ...b, first: async () => { if (++waiting === 2) release(); await together; return b.first(); } }; } };
    } };
    const both = await Promise.all([0, 1].map(() => handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob })));
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(started.length).toBe(1);
    expect(db.raw.query('SELECT COUNT(*) AS n FROM deployments WHERE project_id = ?').get(id).n).toBe(1);
  });
});

describe('deleting a Sevalla project', () => {
  async function seeded() {
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    env.DB.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target, sevalla_app_id) VALUES ('aaaaaaaaaaaaaaaa', 'octo', 'hello', 'octo', 'hello-octo', 'now', 'sevalla', 'app-1')");
    env.DB.raw.run("INSERT INTO deployments (id, project_id, status, url, log, created_at) VALUES ('1111111111111111', 'aaaaaaaaaaaaaaaa', 'live', 'https://x.sevalla.app', '', 'now')");
    return { env, cookie };
  }
  const del = (cookie) => req('/api/projects/aaaaaaaaaaaaaaaa', null, { cookie, method: 'DELETE' });
  const left = (env) => env.DB.raw.query("SELECT COUNT(*) AS n FROM projects WHERE id = 'aaaaaaaaaaaaaaaa'").get().n;

  test('the owner deletes it: the Sevalla app is deleted with their key, then the rows', async () => {
    const { env, cookie } = await seeded();
    const sv = fakeSevalla();
    expect((await handle(del(cookie), env, { fetchImpl: sv.fetchImpl })).status).toBe(204);
    expect(sv.requests).toEqual([`DELETE ${APP}`]);
    expect(sv.auth).toEqual([`Bearer ${KEY}`]);
    expect(left(env)).toBe(0);
  });

  test('someone else gets 404 and Sevalla is not called', async () => {
    const { env } = await seeded();
    const sv = fakeSevalla();
    expect((await handle(del(await cookieFor('mallory')), env, { fetchImpl: sv.fetchImpl })).status).toBe(404);
    expect(sv.requests).toEqual([]);
    expect(left(env)).toBe(1);
  });

  test('an app Sevalla cannot delete keeps the project (502); an app already gone (404) counts as deleted', async () => {
    const { env, cookie } = await seeded();
    expect((await handle(del(cookie), env, { fetchImpl: fakeSevalla({ deleteStatus: 500 }).fetchImpl })).status).toBe(502);
    expect(left(env)).toBe(1);
    expect((await handle(del(cookie), env, { fetchImpl: fakeSevalla({ deleteStatus: 404 }).fetchImpl })).status).toBe(204);
    expect(left(env)).toBe(0);
  });

  test('without the key the project is kept (409), so the app is never orphaned', async () => {
    const { env, cookie } = await seeded();
    env.DB.raw.run('DELETE FROM user_keys');
    const sv = fakeSevalla();
    expect((await handle(del(cookie), env, { fetchImpl: sv.fetchImpl })).status).toBe(409);
    expect(sv.requests).toEqual([]);
    expect(left(env)).toBe(1);
  });
});

describe('DeployJob', () => {
  test('a Sevalla project runs deploySevalla with the owner\'s opened key, not a Fleet pod', async () => {
    const { DeployJob } = await import('../src/deploy-job.js');
    const env = env0();
    const cookie = await cookieFor('octo');
    await saveKey(env, cookie);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello', target: 'sevalla' }, { cookie }), env)).json();
    env.DB.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', ?, 'queued', '', 'now')", [id]);
    const sv = fakeSevalla({ polled: ['success'] });
    const real = globalThis.fetch;
    const realTimeout = globalThis.setTimeout;
    globalThis.fetch = sv.fetchImpl;
    globalThis.setTimeout = (fn) => realTimeout(fn, 0);
    try {
      const job = new DeployJob({ storage: {} }, env);
      await job.run({ id, owner: 'octo', repo: 'hello', slug: 'hello-octo', target: 'sevalla', sevalla_app_id: null }, 'd1', 'octo');
    } finally {
      globalThis.fetch = real;
      globalThis.setTimeout = realTimeout;
    }
    expect(sv.auth.every((a) => a === `Bearer ${KEY}`)).toBe(true);
    expect(sv.requests[0]).toBe(`GET ${API}/resources/clusters`);
    expect(env.DB.raw.query("SELECT status, url, pod_id FROM deployments WHERE id = 'd1'").get()).toEqual({ status: 'live', url: 'https://hello-octo-x.sevalla.app', pod_id: null });
  });
});
