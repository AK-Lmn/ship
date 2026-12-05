// Every deployed site gets a name under app.flisk.si: <repo>-<owner>.app.flisk.si. Founder's Worker owns the
// *.app.flisk.si route, so it hands names it does not know to this Worker (a service binding), which proxies to the pod.
export const APP_HOST = 'app.flisk.si';
const HOST = /^([a-z0-9][a-z0-9-]{1,38}[a-z0-9])\.app\.flisk\.si$/;

export function slugFor(owner, repo) {
  const s = `${repo}-${owner}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return s.length >= 3 ? s : `${s}-site`.slice(0, 40);
}

// The name for a new project. A slug already held by any other project is never reused: the public name routes to
// the newest live deploy of every project with that slug, so sharing one would let a second deploy take over the first.
export async function freeSlug(db, owner, repo, newSuffix) {
  const base = slugFor(owner, repo);
  for (let i = 0; i < 5; i++) {
    const slug = i === 0 ? base : `${base.slice(0, 33).replace(/-+$/g, '')}-${newSuffix()}`;
    if (!(await db.prepare('SELECT 1 AS taken FROM projects WHERE slug = ? LIMIT 1').bind(slug).first())) return slug;
  }
  throw new Error('no free public name');
}

export const slugOfHost = (hostname) => HOST.exec(String(hostname || '').toLowerCase())?.[1] || null;
export const domainOf = (slug) => (slug ? `https://${slug}.${APP_HOST}` : null);

const DROP = ['host', 'cf-connecting-ip', 'cf-ray', 'cf-visitor', 'cf-ipcountry', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip'];

// The newest live deployment of the project with this slug. Nothing else is reachable: no slug, no live deploy, 404.
export async function proxyToPod(env, request, slug, fetchImpl = fetch) {
  const row = await env.DB.prepare(`SELECT d.url FROM projects p JOIN deployments d ON d.project_id = p.id
    WHERE p.slug = ? AND d.status = 'live' AND d.url IS NOT NULL ORDER BY d.created_at DESC LIMIT 1`).bind(slug).first();
  if (!row?.url) return new Response('This site is not online.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const from = new URL(request.url), to = new URL(row.url);
  to.pathname = from.pathname; to.search = from.search;
  const headers = new Headers(request.headers);
  for (const h of DROP) headers.delete(h);
  const init = { method: request.method, headers, redirect: 'manual' };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
  const res = await fetchImpl(to.href, init).catch(() => null);
  if (!res) return new Response('The site did not answer.', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return res;
}
