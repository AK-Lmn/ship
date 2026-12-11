import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { parseRepo } from '../src/validate.js';
import { deploy } from '../src/deploy.js';
import { readSession, sessionCookie } from '../src/session.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

const SECRET = 'test-session-secret-0123456789abcdef';
const req = (path, body, opts = {}) => new Request(`https://ship.test${path}`, {
  method: opts.method || (body ? 'POST' : 'GET'),
  headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});
const cookieFor = async (login, env = { SESSION_SECRET: SECRET }) => (await sessionCookie(env, login)).split(';')[0];
const fast = { sleep: async () => {}, maxPolls: 2 };
const env0 = () => ({ DB: fakeD1(), SESSION_SECRET: SECRET, LOGIN_PUBLIC_KEY: 'AAAA' });

describe('parseRepo', () => {
  test.each(['octo/hello', 'a-b/c.d_e', 'A1/x'])('accepts %s', (v) => expect(parseRepo(v)).not.toBeNull());
  test.each(['', 'octo', '-a/b', 'a/b/c', 'a/.', 'a/..', "a/b'", 'a/b;ls', 'a/b$x', 'a/b c', 'a/b.git', 'a_b/c', null, 42])('refuses %j', (v) => expect(parseRepo(v)).toBeNull());
});

describe('sessions', () => {
  test('a session cookie reads back as its login', async () => {
    const env = { SESSION_SECRET: SECRET };
    const r = new Request('https://ship.test/', { headers: { cookie: await cookieFor('octo', env) } });
    expect(await readSession(env, r)).toBe('octo');
  });
  test('a changed login or an expired session is refused', async () => {
    const env = { SESSION_SECRET: SECRET };
    const good = await cookieFor('octo', env);
    const forged = good.replace('octo.', 'evil.');
    expect(await readSession(env, new Request('https://ship.test/', { headers: { cookie: forged } }))).toBeNull();
    const old = await sessionCookie(env, 'octo', Date.now() - 10 * 24 * 3600 * 1000);
    expect(await readSession(env, new Request('https://ship.test/', { headers: { cookie: old.split(';')[0] } }))).toBeNull();
  });
});

describe('sign-in', () => {
  test('sign-in refuses to start when it is not set up', async () => {
    expect((await handle(req('/auth/start'), { DB: fakeD1() })).status).toBe(503);
  });
  test('sign-in sends the browser to login.flisk.si with a state cookie', async () => {
    const res = await handle(req('/auth/start'), env0());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^https:\/\/login\.flisk\.si\/start\?return=/);
    expect(res.headers.get('set-cookie')).toContain('__Host-ship_state=');
  });
  test('a sign-in return with the wrong state is refused', async () => {
    const res = await handle(req('/auth/done?s=abc&flisk_token=x', null, { cookie: '__Host-ship_state=other' }), env0());
    expect(res.status).toBe(400);
  });
  test('logout clears the session cookie', async () => {
    const res = await handle(req('/auth/logout', {}), env0());
    expect(res.headers.get('set-cookie')).toContain('__Host-ship_session=;');
  });
  test('who am I: 401 when signed out, the login when signed in', async () => {
    const env = env0();
    expect((await handle(req('/api/me'), env)).status).toBe(401);
    const me = await handle(req('/api/me', null, { cookie: await cookieFor('octo', env) }), env);
    expect(await me.json()).toEqual({ login: 'octo' });
  });
});

describe('routes', () => {
  test('signed in: create a project, deploy it, read the deployment', async () => {
    const env = env0();
    const cookie = await cookieFor('octo', env);
    const fleet = fakeFleet();
    const p = await handle(req('/api/projects', { repo: 'octo/hello' }, { cookie }), env, {});
    expect(p.status).toBe(201);
    const { id } = await p.json();
    // Run the job inline here; in production it runs in the DeployJob Durable Object.
    const startJob = ({ project, deploymentId }) => deploy(project, { db: env.DB, fleet, deploymentId, ...fast });
    const d = await handle(req(`/api/projects/${id}/deploy`, {}, { cookie }), env, { startJob });
    expect(d.status).toBe(202);
    const dep = await (await handle(req(`/api/deployments/${(await d.json()).id}`, null, { cookie }), env, {})).json();
    expect(dep).toMatchObject({ status: 'live', url: 'https://app-3000.example.test' });
    expect(dep.log).toContain('live at');
  });

  test('another signed-in person cannot deploy or read the project', async () => {
    const env = env0();
    const owner = await cookieFor('octo', env);
    const other = await cookieFor('mallory', env);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello' }, { cookie: owner }), env, {})).json();
    expect((await handle(req(`/api/projects/${id}/deploy`, {}, { cookie: other }), env, {})).status).toBe(404);
    const d = await handle(req(`/api/projects/${id}/deploy`, {}, { cookie: owner }), env, { startJob: async () => {} });
    const depId = (await d.json()).id;
    expect((await handle(req(`/api/deployments/${depId}`, null, { cookie: other }), env, {})).status).toBe(404);
  });

  test('signed out: no project, no deploy, no deployment', async () => {
    const env = env0();
    expect((await handle(req('/api/projects', { repo: 'octo/hello' }), env, {})).status).toBe(401);
    expect((await handle(req('/api/projects/0000000000000000/deploy', {}), env, {})).status).toBe(401);
    expect((await handle(req('/api/deployments/0000000000000000'), env, {})).status).toBe(401);
  });

  test('refuses a bad repo and unknown ids', async () => {
    const env = env0();
    const cookie = await cookieFor('octo', env);
    expect((await handle(req('/api/projects', { repo: 'a/b;ls' }, { cookie }), env, {})).status).toBe(400);
    expect((await handle(req('/api/deployments/x', null, { cookie }), env, {})).status).toBe(404);
    expect(parseRepo('https://github.com/octo/hello')).toEqual({ owner: 'octo', repo: 'hello' });
    expect(parseRepo('https://github.com/octo/hello/')).toEqual({ owner: 'octo', repo: 'hello' });
    expect((await handle(req('/api/projects', { repo: 'not-a-repo' }), env, {})).status).toBe(400);
    const empty = await handle(req('/api/projects', { repo: '' }), env, {});
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe('Enter a GitHub repository, like owner/repo.');
    const unauth = await handle(req('/api/projects', { repo: 'octo/hello' }), env, {});
    expect(unauth.status).toBe(401);
    expect((await unauth.json()).error).toBe('Sign in first.');
  });

  test('serves the page', async () => {
    const res = await handle(req('/'), env0(), {});
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Deploy');
  });
});

describe('public names', () => {
  test('two people who add the same repo do not share a public name', async () => {
    const env = env0();
    const alice = await cookieFor('alice', env);
    const bob = await cookieFor('bob', env);
    const a = await (await handle(req('/api/projects', { repo: 'octo/hello' }, { cookie: alice }), env, {})).json();
    const b = await (await handle(req('/api/projects', { repo: 'octo/hello' }, { cookie: bob }), env, {})).json();
    const slugs = await env.DB.prepare('SELECT id, slug FROM projects').all();
    const byId = Object.fromEntries(slugs.results.map((r) => [r.id, r.slug]));
    expect(byId[a.id]).toBeDefined();
    expect(byId[b.id]).not.toBe(byId[a.id]);
    expect(byId[b.id]).toMatch(/^[a-z0-9-]{3,40}$/);
  });
});
