import { parseRepo } from './validate.js';
import { PAGE } from './page.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
const ID = /^[0-9a-f]{16}$/;
const tail = (log, n = 30) => String(log || '').split('\n').filter(Boolean).slice(-n).join('\n');

// Phase 1 has no sign-in yet: fleet acts for DEV_LOGIN, a local-only variable. Phase 2 replaces this with the login.flisk.si session.
const loginOf = (env) => (typeof env.DEV_LOGIN === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(env.DEV_LOGIN) ? env.DEV_LOGIN : null);

export async function handle(request, env, opts = {}) {
  const { pathname: path } = new URL(request.url);
  const method = request.method;

  if (method === 'GET' && path === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });

  if (method === 'POST' && path === '/api/projects') {
    const body = await request.json().catch(() => ({}));
    const parsed = parseRepo(body?.repo);
    if (!parsed) return json({ error: 'repo must look like owner/name' }, 400);
    const id = newId();
    await env.DB.prepare('INSERT INTO projects (id, owner, repo, created_at) VALUES (?, ?, ?, ?)').bind(id, parsed.owner, parsed.repo, new Date().toISOString()).run();
    return json({ id, ...parsed }, 201);
  }

  let m = /^\/api\/projects\/([^/]+)\/deploy$/.exec(path);
  if (method === 'POST' && m) {
    const login = loginOf(env);
    if (!login) return json({ error: 'sign-in is not available yet' }, 401);
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    const project = await env.DB.prepare('SELECT id, owner, repo FROM projects WHERE id = ?').bind(m[1]).first();
    if (!project) return json({ error: 'not found' }, 404);
    const deploymentId = newId();
    await env.DB.prepare("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES (?, ?, 'queued', '', ?)").bind(deploymentId, project.id, new Date().toISOString()).run();
    const payload = { project, deploymentId, login };
    if (opts.startJob) await opts.startJob(payload);
    else await env.DEPLOY_JOB.get(env.DEPLOY_JOB.idFromName(deploymentId)).fetch('https://job/start', { method: 'POST', body: JSON.stringify(payload) });
    return json({ id: deploymentId }, 202);
  }

  m = /^\/api\/deployments\/([^/]+)$/.exec(path);
  if (method === 'GET' && m) {
    if (!ID.test(m[1])) return json({ error: 'not found' }, 404);
    const d = await env.DB.prepare('SELECT id, project_id, pod_id, status, url, log FROM deployments WHERE id = ?').bind(m[1]).first();
    if (!d) return json({ error: 'not found' }, 404);
    return json({ id: d.id, projectId: d.project_id, status: d.status, url: d.url, log: tail(d.log) });
  }

  return json({ error: 'not found' }, 404);
}

export default {
  fetch: (request, env) => handle(request, env),
};

