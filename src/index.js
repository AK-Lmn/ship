import { parseRepo } from './validate.js';
import { domainOf, freeSlug, proxyToPod, slugOfHost } from './domain.js';
import { serveStatic, uploadRoute } from './static-site.js';
import { PAGE } from './page.js';
import { verifyLoginToken } from './login-token.js';
import { COOKIE, STATE_COOKIE, clearCookie, readSession, sessionCookie } from './session.js';
import { PROVIDERS, checkSecrets, checkUserKey, hasUserKey, loadUserKey, saveSecrets, saveUserKey, secretNames } from './secrets.js';
import { fleetClient } from './fleet.js';
import { appPath, deleteSevallaApp, sevallaClient } from './sevalla.js';

// Where a project runs. 'fleet' (a Fleet pod running `flisk up`) is the default; 'sevalla' uses the owner's Sevalla account.
const TARGETS = ['fleet', 'sevalla'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const page = (html, status = 200) => new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
const ID = /^[0-9a-f]{16}$/;
const tail = (log, n = 30) => String(log || '').split('\n').filter(Boolean).slice(-n).join('\n');
const LOGIN_ORIGIN = 'https://login.flisk.si';

export async function handle(request, env, opts = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const origin = url.origin;

  // A request forwarded by Founder's Worker for <slug>.app.flisk.si: serve the site that name belongs to.
  const siteSlug = slugOfHost(url.hostname);
  if (siteSlug) return (await serveStatic(env, siteSlug, request)) || proxyToPod(env, request, siteSlug, opts.fetchImpl);

  // A pod uploading the files of a site it just built (token per running deployment).
  if (path.startsWith('/api/upload/')) return (await uploadRoute(env, request, url)) || json({ error: 'not found' }, 404);

  if (method === 'GET' && path === '/') return page(PAGE);

  // Sign-in: identity comes from login.flisk.si (the same GitHub app as chat). A state value ties the return to this browser.
  if (method === 'GET' && path === '/auth/start') {
    if (!env.SESSION_SECRET || !env.LOGIN_PUBLIC_KEY) return page('<p>Sign-in is not set up on this copy of Ship yet.</p>', 503);
    const state = newId() + newId();
    const back = new URL('/auth/done', origin);
    back.searchParams.set('s', state);
    const headers = new Headers({ location: `${env.LOGIN_ORIGIN || LOGIN_ORIGIN}/start?return=${encodeURIComponent(back.href)}` });
    headers.append('set-cookie', `${STATE_COOKIE}=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    return new Response(null, { status: 302, headers });
  }
  if (method === 'GET' && path === '/auth/done') {
    const cookie = /(?:^|;\s*)__Host-ship_state=([^;]+)/.exec(request.headers.get('cookie') || '')?.[1] || '';
    const st = url.searchParams.get('s') || '';
    const who = env.LOGIN_PUBLIC_KEY && st && st === cookie
      ? await verifyLoginToken(url.searchParams.get('flisk_token'), env.LOGIN_PUBLIC_KEY, origin)
      : null;
    if (!who) return page('<p>The sign-in link expired. <a href="/auth/start">Start again</a>.</p>', 400);
    const headers = new Headers({ location: '/' });
    headers.append('set-cookie', await sessionCookie(env, who.login));
    headers.append('set-cookie', clearCookie(STATE_COOKIE));
    return new Response(null, { status: 303, headers });
  }
  if (method === 'POST' && path === '/auth/logout') {
    const headers = new Headers({ location: '/' });
    headers.append('set-cookie', clearCookie(COOKIE));
    return new Response(null, { status: 303, headers });
  }
  if (method === 'GET' && path === '/api/me') {
    const login = await readSession(env, request);
    return login ? json({ login }) : json({ error: 'not signed in' }, 401);
  }

  let m;
  if (method === 'POST' && path === '/api/projects') {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    const body = await request.json().catch(() => ({}));
    const parsed = parseRepo(body?.repo);
    if (!parsed) return json({ error: 'repo must look like owner/name' }, 400);
    const target = body?.target ?? 'fleet';
    if (!TARGETS.includes(target)) return json({ error: `target must be one of: ${TARGETS.join(', ')}` }, 400);
    if (target === 'sevalla' && !(await hasUserKey(env.DB, login, 'sevalla'))) return json({ error: 'save your Sevalla API key first' }, 400);
    const id = newId();
    const slug = await freeSlug(env.DB, parsed.owner, parsed.repo, () => newId().slice(0, 6));
    await env.DB.prepare('INSERT INTO projects (id, owner, repo, user_login, slug, created_at, target) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, parsed.owner, parsed.repo, login, slug, new Date().toISOString(), target).run();
    return json({ id, ...parsed, target }, 201);
  }

  // The signed-in person's own API keys for deploy targets. GET says which are saved; the key itself is never sent back.
  if (method === 'GET' && path === '/api/keys') {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    return json(Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => [p, await hasUserKey(env.DB, login, p)]))));
  }
  m = /^\/api\/keys\/([a-z]+)$/.exec(path);
  if (m && (method === 'PUT' || method === 'DELETE')) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!PROVIDERS.includes(m[1])) return json({ error: 'not found' }, 404);
    if (method === 'DELETE') {
      // Kept while a project still has an app there: ship needs the key to delete that app.
      const inUse = await env.DB.prepare('SELECT 1 AS used FROM projects WHERE user_login = ? AND sevalla_app_id IS NOT NULL LIMIT 1').bind(login).first();
      if (inUse) return json({ error: 'delete your Sevalla projects first; ship needs the key to delete their apps' }, 409);
      await env.DB.prepare('DELETE FROM user_keys WHERE user_login = ? AND provider = ?').bind(login, m[1]).run();
      return new Response(null, { status: 204 });
    }
    if (!env.SECRETS_KEY) return json({ error: 'secrets are not set up on this copy of Ship yet' }, 503);
    const body = await request.json().catch(() => null);
    const bad = checkUserKey(body?.key);
    if (bad) return json({ error: bad }, 400);
    // A new key must reach every Sevalla app ship already made with the old one, or ship could no longer delete them
    // (they bill). A new key for the same account (rotation) passes; a key for another account is refused.
    const { results: apps = [] } = await env.DB.prepare('SELECT sevalla_app_id AS app FROM projects WHERE user_login = ? AND sevalla_app_id IS NOT NULL').bind(login).all();
    const sv = sevallaClient(body.key, opts.fetchImpl);
    for (const { app } of apps) {
      const err = await sv('GET', appPath(app)).then(() => null, (e) => e);
      if (!err) continue;
      if ([401, 403, 404].includes(err.status)) return json({ error: 'this key cannot reach your existing Sevalla apps; use a key for the same Sevalla account, or delete those projects first' }, 409);
      return json({ error: 'could not check the key with Sevalla; it was not saved, try again' }, 502);
    }
    if (!(await saveUserKey(env, login, m[1], body.key, { verifiedApps: apps.map((a) => a.app) }))) {
      return json({ error: 'a Sevalla deploy is running or a new app was just made; try again when it finishes' }, 409);
    }
    return json({ [m[1]]: true });
  }

  m = /^\/api\/projects\/([^/]+)\/deploy$/.exec(path);
  if (method === 'POST' && m) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    // Only the person who created the project may deploy it.
    const project = await env.DB.prepare('SELECT id, owner, repo, slug, target, sevalla_app_id FROM projects WHERE id = ? AND user_login = ?').bind(m[1], login).first();
    if (!project) return json({ error: 'not found' }, 404);
    const deploymentId = newId();
    const now = new Date().toISOString();
    if (project.target === 'sevalla') {
      if (!(await hasUserKey(env.DB, login, 'sevalla'))) return json({ error: 'save your Sevalla API key first' }, 400);
      // Two first deploys at once would make two Sevalla apps. The check and the insert are one statement, so two
      // requests cannot both pass it; the one that inserted nothing is refused.
      const admitted = await env.DB.prepare(`INSERT INTO deployments (id, project_id, status, log, created_at)
        SELECT ?, ?, 'queued', '', ? WHERE NOT EXISTS (SELECT 1 FROM deployments WHERE project_id = ? AND status IN ('queued', 'running'))`)
        .bind(deploymentId, project.id, now, project.id).run();
      if (!admitted?.meta?.changes) return json({ error: 'a deploy is still running' }, 409);
    } else {
      await env.DB.prepare("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES (?, ?, 'queued', '', ?)").bind(deploymentId, project.id, now).run();
    }
    const payload = { project, deploymentId, login };
    if (opts.startJob) await opts.startJob(payload);
    else await env.DEPLOY_JOB.get(env.DEPLOY_JOB.idFromName(deploymentId)).fetch('https://job/start', { method: 'POST', body: JSON.stringify(payload) });
    return json({ id: deploymentId }, 202);
  }

  // Delete a project and everything it stored. Owner only. Refused while a deploy is still running (its pod would be
  // orphaned); if a pod cannot be confirmed stopped, the project is kept so it can be retried.
  m = /^\/api\/projects\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && m) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    const project = await env.DB.prepare('SELECT id, sevalla_app_id FROM projects WHERE id = ? AND user_login = ?').bind(m[1], login).first();
    if (!project) return json({ error: 'not found' }, 404);
    const busy = await env.DB.prepare("SELECT 1 AS busy FROM deployments WHERE project_id = ? AND status IN ('queued', 'running') LIMIT 1").bind(project.id).first();
    if (busy) return json({ error: 'a deploy is still running; delete it after it finishes' }, 409);
    const pods = await env.DB.prepare('SELECT DISTINCT pod_id FROM deployments WHERE project_id = ? AND pod_id IS NOT NULL').bind(project.id).all();
    const stop = opts.stopPod || ((podId) => fleetClient(env, login).stop(podId));
    for (const { pod_id: podId } of pods.results || []) {
      const res = await stop(podId).catch(() => ({ status: 0 }));
      if (![200, 404, 410].includes(res.status)) return json({ error: 'could not stop a pod; the project was kept, try again' }, 502);
    }
    if (project.sevalla_app_id) {
      // The app on the owner's Sevalla account goes too (it bills). Without the key it cannot, so the project is kept.
      const key = env.SECRETS_KEY ? await loadUserKey(env, login, 'sevalla').catch(() => null) : null;
      if (!key) return json({ error: 'save your Sevalla API key again so ship can delete the Sevalla app; the project was kept' }, 409);
      const gone = await deleteSevallaApp(key, project.sevalla_app_id, opts.fetchImpl).then(() => true, () => false);
      if (!gone) return json({ error: 'could not delete the Sevalla app; the project was kept, try again' }, 502);
    }
    await env.DB.prepare('DELETE FROM site_files WHERE deployment_id IN (SELECT id FROM deployments WHERE project_id = ?)').bind(project.id).run();
    await env.DB.prepare('DELETE FROM deployments WHERE project_id = ?').bind(project.id).run();
    await env.DB.prepare('DELETE FROM project_secrets WHERE project_id = ?').bind(project.id).run();
    await env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(project.id).run();
    return new Response(null, { status: 204 });
  }

  // App secrets: set with PUT {NAME: value | null}; GET lists names only. Values are never sent back.
  m = /^\/api\/projects\/([^/]+)\/secrets$/.exec(path);
  if (m && (method === 'GET' || method === 'PUT')) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    const project = await env.DB.prepare('SELECT id FROM projects WHERE id = ? AND user_login = ?').bind(m[1], login).first();
    if (!project) return json({ error: 'not found' }, 404);
    if (method === 'PUT') {
      if (!env.SECRETS_KEY) return json({ error: 'secrets are not set up on this copy of Ship yet' }, 503);
      const body = await request.json().catch(() => null);
      const bad = checkSecrets(body);
      if (bad) return json({ error: bad }, 400);
      await saveSecrets(env, project.id, body);
    }
    return json({ secrets: await secretNames(env.DB, project.id) });
  }

  m = /^\/api\/deployments\/([^/]+)$/.exec(path);
  if (method === 'GET' && m) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    const d = await env.DB.prepare(`SELECT d.id, d.project_id, d.pod_id, d.status, d.url, d.log, p.slug, p.target FROM deployments d
      JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.user_login = ?`).bind(m[1], login).first();
    if (!d) return json({ error: 'not found' }, 404);
    return json({ id: d.id, projectId: d.project_id, target: d.target, status: d.status, url: d.url, domain: d.status === 'live' ? domainOf(d.slug) : null, log: tail(d.log) });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  fetch: (request, env) => handle(request, env),
};
