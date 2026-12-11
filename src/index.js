import { parseRepo } from './validate.js';
import { domainOf, freeSlug, proxyToPod, slugOfHost } from './domain.js';
import { serveStatic, uploadRoute } from './static-site.js';
import { PAGE } from './page.js';
import { verifyLoginToken } from './login-token.js';
import { COOKIE, STATE_COOKIE, clearCookie, readSession, sessionCookie } from './session.js';
import { checkSecrets, saveSecrets, secretNames } from './secrets.js';
import { fleetClient } from './fleet.js';

const SECURITY_HEADERS = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const PAGE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'content-security-policy': API_CSP, ...SECURITY_HEADERS },
});
const page = (html, status = 200) => new Response(html, {
  status,
  headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP, ...SECURITY_HEADERS },
});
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

  if (method === 'POST' && path === '/api/projects') {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    const body = await request.json().catch(() => ({}));
    const parsed = parseRepo(body?.repo);
    if (!parsed) return json({ error: 'repo must look like owner/name' }, 400);
    const id = newId();
    const slug = await freeSlug(env.DB, parsed.owner, parsed.repo, () => newId().slice(0, 6));
    await env.DB.prepare('INSERT INTO projects (id, owner, repo, user_login, slug, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, parsed.owner, parsed.repo, login, slug, new Date().toISOString()).run();
    return json({ id, ...parsed }, 201);
  }

  let m = /^\/api\/projects\/([^/]+)\/deploy$/.exec(path);
  if (method === 'POST' && m) {
    const login = await readSession(env, request);
    if (!login) return json({ error: 'sign in first' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    // Only the person who created the project may deploy it.
    const project = await env.DB.prepare('SELECT id, owner, repo, slug FROM projects WHERE id = ? AND user_login = ?').bind(m[1], login).first();
    if (!project) return json({ error: 'not found' }, 404);
    const deploymentId = newId();
    await env.DB.prepare("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES (?, ?, 'queued', '', ?)").bind(deploymentId, project.id, new Date().toISOString()).run();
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
    const project = await env.DB.prepare('SELECT id FROM projects WHERE id = ? AND user_login = ?').bind(m[1], login).first();
    if (!project) return json({ error: 'not found' }, 404);
    const busy = await env.DB.prepare("SELECT 1 AS busy FROM deployments WHERE project_id = ? AND status IN ('queued', 'running') LIMIT 1").bind(project.id).first();
    if (busy) return json({ error: 'a deploy is still running; delete it after it finishes' }, 409);
    const pods = await env.DB.prepare('SELECT DISTINCT pod_id FROM deployments WHERE project_id = ? AND pod_id IS NOT NULL').bind(project.id).all();
    const stop = opts.stopPod || ((podId) => fleetClient(env, login).stop(podId));
    for (const { pod_id: podId } of pods.results || []) {
      const res = await stop(podId).catch(() => ({ status: 0 }));
      if (![200, 404, 410].includes(res.status)) return json({ error: 'could not stop a pod; the project was kept, try again' }, 502);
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
    const d = await env.DB.prepare(`SELECT d.id, d.project_id, d.pod_id, d.status, d.url, d.log, p.slug FROM deployments d
      JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.user_login = ?`).bind(m[1], login).first();
    if (!d) return json({ error: 'not found' }, 404);
    return json({ id: d.id, projectId: d.project_id, status: d.status, url: d.url, domain: d.status === 'live' ? domainOf(d.slug) : null, log: tail(d.log) });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  fetch: (request, env) => handle(request, env),
};
