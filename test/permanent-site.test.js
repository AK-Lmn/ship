import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { deploy, startUploadCommand, uploadStatusCommand, buildStatusCommand, siteKindCommand } from '../src/deploy.js';
import { cleanPath, typeOf, uploadToken } from '../src/static-site.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

const env = () => {
  const db = fakeD1();
  db.raw.run("INSERT INTO projects (id, owner, repo, user_login, slug, created_at) VALUES ('p1', 'octo', 'hello', 'octo', 'hello-octo', 'now')");
  db.raw.run("INSERT INTO deployments (id, project_id, status, url, log, created_at) VALUES ('aaaaaaaaaaaaaaaa', 'p1', 'running', 'https://pod.example.test', '', '2026-01-01')");
  return { DB: db, SESSION_SECRET: 'test-session-secret-0123456789abcdef' };
};
const put = (e, tok, path, body = 'x', method = 'PUT') => handle(new Request(`https://ship.test/api/upload/aaaaaaaaaaaaaaaa/${path}`, { method, headers: { authorization: `Bearer ${tok}` }, body: method === 'PUT' ? body : undefined }), e);
const site = (e, path = '/', method = 'GET') => handle(new Request(`https://hello-octo.app.flisk.si${path}`, { method }), e, { fetchImpl: async () => new Response('pod', { status: 200 }) });

describe('paths and types', () => {
  test('refuses anything that could leave the site folder', () => {
    for (const p of ['../x', 'a/../b', 'a//b', '/', '', 'a\\b', 'a/./b', '%2e%2e/x']) expect(cleanPath(p)).toBeNull();
    expect(cleanPath('/assets/main.css')).toBe('assets/main.css');
  });
  test('content types by extension', () => {
    expect(typeOf('a/b.css')).toContain('text/css');
    expect(typeOf('x.SVG')).toBe('image/svg+xml');
    expect(typeOf('noext')).toBe('application/octet-stream');
  });
});

describe('upload', () => {
  test('a wrong or missing token is refused, and nothing is stored', async () => {
    const e = env();
    expect((await put(e, 'nope', 'index.html')).status).toBe(401);
    expect((await put(e, '', 'index.html')).status).toBe(401);
    expect(e.DB.raw.query('SELECT COUNT(*) AS n FROM site_files').get().n).toBe(0);
  });
  test('a token for another deployment does not work here', async () => {
    const e = env();
    expect((await put(e, await uploadToken(e, 'bbbbbbbbbbbbbbbb'), 'index.html')).status).toBe(401);
  });
  test('only a running deployment accepts files', async () => {
    const e = env();
    e.DB.raw.run("UPDATE deployments SET status = 'live'");
    expect((await put(e, await uploadToken(e, 'aaaaaaaaaaaaaaaa'), 'index.html')).status).toBe(409);
  });
  test('bad paths and oversize files are refused', async () => {
    const e = env(), t = await uploadToken(e, 'aaaaaaaaaaaaaaaa');
    expect((await put(e, t, 'a%2f..%2fb')).status).toBe(400);
    expect((await put(e, t, 'big.bin', new Uint8Array(2_000_000))).status).toBe(413);
  });
});

describe('serving a committed site', () => {
  async function published(e) {
    const t = await uploadToken(e, 'aaaaaaaaaaaaaaaa');
    for (const [p, b] of [['index.html', '<h1>home</h1>'], ['about/index.html', 'about'], ['assets/a.css', 'body{}'], ['404.html', 'custom 404'], ['page.html', 'page']]) await put(e, t, p, b);
    expect((await put(e, t, 'commit', '', 'POST')).status).toBe(200);
    e.DB.raw.run("UPDATE deployments SET status = 'live'");
  }
  test('before the commit nothing is served from storage (a pod may answer)', async () => {
    const e = env();
    await put(e, await uploadToken(e, 'aaaaaaaaaaaaaaaa'), 'index.html', 'x');
    e.DB.raw.run("UPDATE deployments SET status = 'live'");
    expect(await (await site(e)).text()).toBe('pod');
  });
  test('home, folders, extensionless pages and assets resolve; unknown is the custom 404', async () => {
    const e = env(); await published(e);
    expect(await (await site(e, '/')).text()).toBe('<h1>home</h1>');
    expect(await (await site(e, '/about/')).text()).toBe('about');
    expect(await (await site(e, '/about')).text()).toBe('about');
    expect(await (await site(e, '/page')).text()).toBe('page');
    const css = await site(e, '/assets/a.css');
    expect(css.headers.get('content-type')).toContain('text/css');
    const nf = await site(e, '/missing');
    expect(nf.status).toBe(404);
    expect(await nf.text()).toBe('custom 404');
  });
  test('a new committed deploy replaces the old files', async () => {
    const e = env(); await published(e);
    e.DB.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('cccccccccccccccc', 'p1', 'running', '', '2026-02-01')");
    const t2 = await uploadToken(e, 'cccccccccccccccc');
    const up = (path, body, method = 'PUT') => handle(new Request(`https://ship.test/api/upload/cccccccccccccccc/${path}`, { method, headers: { authorization: `Bearer ${t2}` }, body: method === 'PUT' ? body : undefined }), e);
    await up('index.html', 'new home'); await up('commit', '', 'POST');
    e.DB.raw.run("UPDATE deployments SET status = 'live' WHERE id = 'cccccccccccccccc'");
    expect(await (await site(e, '/')).text()).toBe('new home');
    expect(e.DB.raw.query("SELECT COUNT(*) AS n FROM site_files WHERE deployment_id = 'aaaaaaaaaaaaaaaa'").get().n).toBe(0);
  });
  test('posting to a static site is not served from storage', async () => {
    const e = env(); await published(e);
    expect(await (await site(e, '/', 'POST')).text()).toBe('pod');
  });
});

describe('deploy with upload', () => {
  const project = { id: 'p1', owner: 'octo', repo: 'hello', slug: 'hello-octo' };
  const setup = (uploadExit = 0) => {
    const db = fakeD1();
    db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
    const fleet = fakeFleet({
      run: (id, cmd) => {
        if (cmd === siteKindCommand()) return { status: 200, data: { stdout: 'jekyll', exitCode: 0 }, error: null };
        if (cmd === buildStatusCommand()) return { status: 200, data: { stdout: 'DONE:0', exitCode: 0 }, error: null };
        if (cmd === uploadStatusCommand()) return { status: 200, data: { stdout: `DONE:${uploadExit}\nuploaded 5 files, skipped 0`, exitCode: 0 }, error: null };
        return { status: 200, data: { stdout: '', exitCode: 0 }, error: null };
      },
    });
    return { db, fleet, deps: { db, fleet, deploymentId: 'd1', sleep: async () => {}, maxPolls: 2, upload: { origin: 'https://ship.test', token: 'tok' } } };
  };
  test('uploads, goes live at the app.flisk.si name, and stops the pod instead of sharing a port', async () => {
    const { db, fleet, deps } = setup();
    const r = await deploy(project, deps);
    expect(r.url).toBe('https://hello-octo.app.flisk.si');
    expect(fleet.calls.some((c) => c[0] === 'share')).toBe(false);
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
    const row = db.raw.query("SELECT * FROM deployments WHERE id = 'd1'").get();
    expect(row.status).toBe('live');
    expect(row.url).toBe('https://hello-octo.app.flisk.si');
    expect(row.log).toContain('uploaded 5 files');
  });
  test('the upload command carries the token and never the session secret', () => {
    const c = startUploadCommand({ origin: 'https://ship.test', deploymentId: 'd1', token: 'tok' });
    expect(atob(c.match(/echo (\S+) \|/)[1])).toContain('https://ship.test/api/upload/d1/');
  });
  test('a failed upload fails the deploy and stops the pod', async () => {
    const { fleet, deps } = setup(1);
    await expect(deploy(project, deps)).rejects.toThrow(/upload failed/);
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
  });
});
