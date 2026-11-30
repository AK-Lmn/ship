import { deploy } from './deploy.js';
import { fleetClient } from './fleet.js';
import { parseRepo } from './validate.js';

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
    const fleet = opts.fleet || fleetClient(env, login, opts.fetchImpl);
    const work = deploy(project, { db: env.DB, fleet, deploymentId, ...(opts.deploy || {}) }).catch(() => {}); // the error is already in the row
    if (opts.waitUntil) opts.waitUntil(work);
    else await work;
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
  fetch: (request, env, ctx) => handle(request, env, { waitUntil: (p) => ctx.waitUntil(p) }),
};

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ship</title>
<style>:root{color-scheme:light dark}body{font:16px system-ui;max-width:36rem;margin:3rem auto;padding:0 16px}input{padding:.5rem;width:70%}button{padding:.5rem 1rem}pre{white-space:pre-wrap;background:#8881;padding:.75rem;border-radius:6px}</style></head>
<body><h1>Ship</h1><p>Put a GitHub repo online.</p>
<form id="f"><input id="repo" placeholder="owner/name" autocomplete="off" required> <button>Deploy</button></form>
<p id="status"></p><p id="url"></p><pre id="log" hidden></pre>
<script>
const $ = (id) => document.getElementById(id);
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));
$('f').onsubmit = async (e) => {
  e.preventDefault();
  $('status').textContent = 'starting';
  const p = await post('/api/projects', { repo: $('repo').value.trim() });
  if (!p.ok) return ($('status').textContent = p.data.error || 'failed');
  const d = await post('/api/projects/' + p.data.id + '/deploy');
  if (!d.ok) return ($('status').textContent = d.data.error || 'failed');
  const poll = async () => {
    const r = await (await fetch('/api/deployments/' + d.data.id)).json();
    $('status').textContent = r.status;
    $('log').hidden = false; $('log').textContent = r.log;
    if (r.url) { const a = document.createElement('a'); a.href = r.url; a.textContent = r.url; $('url').replaceChildren(a); }
    if (r.status !== 'live' && r.status !== 'failed') setTimeout(poll, 2000);
  };
  poll();
};
</script></body></html>`;
