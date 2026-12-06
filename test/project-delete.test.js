import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { sessionCookie } from '../src/session.js';
import { fakeD1 } from './d1.js';

const SECRET = 'test-session-secret-0123456789abcdef';
const cookieFor = async (login) => (await sessionCookie({ SESSION_SECRET: SECRET }, login)).split(';')[0];
const del = (id, cookie) => new Request(`https://ship.test/api/projects/${id}`, { method: 'DELETE', headers: cookie ? { cookie } : {} });

// A project of octo with one live static deploy (files, a pod row) and one secret, plus one of bob's projects.
function seeded() {
  const db = fakeD1();
  const r = db.raw;
  r.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at) VALUES ('aaaaaaaaaaaaaaaa', 'octo', 'hello', 'octo', 'hello-octo', 'now')");
  r.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at) VALUES ('bbbbbbbbbbbbbbbb', 'bob', 'site', 'bob', 'site-bob', 'now')");
  r.run("INSERT INTO deployments (id, project_id, pod_id, status, url, log, static, created_at) VALUES ('1111111111111111', 'aaaaaaaaaaaaaaaa', 'pod-a', 'live', 'https://hello-octo.app.flisk.si', '', 1, 'now')");
  r.run("INSERT INTO deployments (id, project_id, pod_id, status, url, log, static, created_at) VALUES ('2222222222222222', 'aaaaaaaaaaaaaaaa', 'pod-b', 'failed', NULL, '', 0, 'now')");
  r.run("INSERT INTO site_files (deployment_id, path, type, size, data) VALUES ('1111111111111111', 'index.html', 'text/html', 3, 'hi!')");
  r.run("INSERT INTO project_secrets (project_id, name, value_enc, updated_at) VALUES ('aaaaaaaaaaaaaaaa', 'API_KEY', 'v1.x.y', 'now')");
  r.run("INSERT INTO deployments (id, project_id, pod_id, status, url, log, static, created_at) VALUES ('3333333333333333', 'bbbbbbbbbbbbbbbb', NULL, 'live', 'https://site-bob.app.flisk.si', '', 1, 'now')");
  return db;
}
const count = (db, sql) => db.raw.query(sql).get().n;
const env = (db) => ({ DB: db, SESSION_SECRET: SECRET });
const stopOk = () => { const calls = []; return { calls, stopPod: async (id) => { calls.push(id); return { status: 200, data: {}, error: null }; } }; };

describe('DELETE /api/projects/:id', () => {
  test('signed out gets 401 and nothing is removed', async () => {
    const db = seeded();
    expect((await handle(del('aaaaaaaaaaaaaaaa'), env(db))).status).toBe(401);
    expect(count(db, 'SELECT COUNT(*) AS n FROM projects')).toBe(2);
  });

  test('someone else gets 404 for a project that is not theirs, and it stays', async () => {
    const db = seeded();
    const res = await handle(del('aaaaaaaaaaaaaaaa', await cookieFor('bob')), env(db), stopOk());
    expect(res.status).toBe(404);
    expect(count(db, "SELECT COUNT(*) AS n FROM projects WHERE id = 'aaaaaaaaaaaaaaaa'")).toBe(1);
  });

  test('a malformed or unknown id is 404', async () => {
    const db = seeded();
    const cookie = await cookieFor('octo');
    expect((await handle(del('NOT-AN-ID', cookie), env(db))).status).toBe(404);
    expect((await handle(del('0123456789abcdef', cookie), env(db), stopOk())).status).toBe(404);
  });

  test('the owner deletes the project: every row and the public site go, other people are untouched', async () => {
    const db = seeded();
    const s = stopOk();
    const res = await handle(del('aaaaaaaaaaaaaaaa', await cookieFor('octo')), env(db), s);
    expect(res.status).toBe(204);
    expect(s.calls.sort()).toEqual(['pod-a', 'pod-b']);
    expect(count(db, "SELECT COUNT(*) AS n FROM projects WHERE id = 'aaaaaaaaaaaaaaaa'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM deployments WHERE project_id = 'aaaaaaaaaaaaaaaa'")).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM site_files')).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM project_secrets')).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM projects WHERE id = 'bbbbbbbbbbbbbbbb'")).toBe(1);
    // The public name no longer answers with the deleted files.
    const site = await handle(new Request('https://hello-octo.app.flisk.si/'), env(db), { fetchImpl: async () => new Response('x') });
    expect(site.status).toBe(404);
  });

  test('a deploy still running blocks the delete (409) and nothing is removed', async () => {
    const db = seeded();
    db.raw.run("UPDATE deployments SET status = 'running' WHERE id = '2222222222222222'");
    const s = stopOk();
    const res = await handle(del('aaaaaaaaaaaaaaaa', await cookieFor('octo')), env(db), s);
    expect(res.status).toBe(409);
    expect(s.calls).toEqual([]);
    expect(count(db, "SELECT COUNT(*) AS n FROM projects WHERE id = 'aaaaaaaaaaaaaaaa'")).toBe(1);
  });

  test('if a pod cannot be confirmed stopped the project is kept (502), so it can be retried', async () => {
    const db = seeded();
    const res = await handle(del('aaaaaaaaaaaaaaaa', await cookieFor('octo')), env(db), {
      stopPod: async (id) => (id === 'pod-b' ? { status: 500, data: {}, error: 'fleet down' } : { status: 200, data: {}, error: null }),
    });
    expect(res.status).toBe(502);
    expect(count(db, "SELECT COUNT(*) AS n FROM projects WHERE id = 'aaaaaaaaaaaaaaaa'")).toBe(1);
    expect(count(db, 'SELECT COUNT(*) AS n FROM site_files')).toBe(1);
  });

  test('a pod that is already gone (404) counts as stopped', async () => {
    const db = seeded();
    const res = await handle(del('aaaaaaaaaaaaaaaa', await cookieFor('octo')), env(db), { stopPod: async () => ({ status: 404, data: {}, error: 'gone' }) });
    expect(res.status).toBe(204);
  });
});
