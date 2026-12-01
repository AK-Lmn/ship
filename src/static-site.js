// Built static sites live in D1, not on a pod: free, no card, no expiry. A pod builds the site, uploads the files here
// with a token that only works for that one running deployment, and stops. Ship then serves the files itself.
const MAX_FILE = 1_900_000; // D1 rows hold about 2 MB
const MAX_FILES = 3000;
const MAX_SITE = 50_000_000;
const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8', xml: 'application/xml; charset=utf-8', txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', webmanifest: 'application/manifest+json',
  map: 'application/json', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', md: 'text/plain; charset=utf-8',
};
export const typeOf = (path) => TYPES[/\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase()] || 'application/octet-stream';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function uploadToken(env, deploymentId) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET || ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`upload:${deploymentId}`)));
}
const same = (a, b) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

// Path inside the site: no leading slash, no dot segments, no control characters.
export function cleanPath(p) {
  let s;
  try { s = decodeURIComponent(String(p || '')); } catch { return null; }
  s = s.replace(/^\/+/, '');
  if (!s || s.length > 300 || /[\x00-\x1f\\]/.test(s) || s.split('/').some((x) => x === '' || x === '.' || x === '..')) return null;
  return s;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// PUT /api/upload/<deployment>/<path>   and   POST /api/upload/<deployment>/commit  (Authorization: Bearer <upload token>)
export async function uploadRoute(env, request, url) {
  const m = /^\/api\/upload\/([0-9a-f]{16})(?:\/(.+))?$/.exec(url.pathname);
  if (!m) return null;
  const id = m[1];
  const given = /^Bearer (\S+)$/.exec(request.headers.get('authorization') || '')?.[1] || '';
  if (!env.SESSION_SECRET || !same(given, await uploadToken(env, id))) return json({ error: 'not allowed' }, 401);
  const dep = await env.DB.prepare('SELECT d.id, d.status, d.project_id FROM deployments d WHERE d.id = ?').bind(id).first();
  if (!dep || dep.status !== 'running') return json({ error: 'deployment is not running' }, 409);

  if (request.method === 'POST' && m[2] === 'commit') {
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM site_files WHERE deployment_id = ?').bind(id).first();
    if (!n?.n) return json({ error: 'no files uploaded' }, 400);
    await env.DB.prepare('UPDATE deployments SET static = 1 WHERE id = ?').bind(id).run();
    // The newest build replaces older ones: their files are no longer reachable, so free the space.
    await env.DB.prepare('DELETE FROM site_files WHERE deployment_id != ? AND deployment_id IN (SELECT id FROM deployments WHERE project_id = ?)').bind(id, dep.project_id).run();
    return json({ files: n.n });
  }
  if (request.method !== 'PUT' || !m[2]) return json({ error: 'not found' }, 404);
  const path = cleanPath(m[2]);
  if (!path) return json({ error: 'bad path' }, 400);
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_FILE) return json({ error: 'file too large' }, 413);
  const tot = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM site_files WHERE deployment_id = ?').bind(id).first();
  if (tot.n >= MAX_FILES || tot.bytes + body.byteLength > MAX_SITE) return json({ error: 'site too large' }, 413);
  await env.DB.prepare('INSERT OR REPLACE INTO site_files (deployment_id, path, type, size, data) VALUES (?, ?, ?, ?, ?)').bind(id, path, typeOf(path), body.byteLength, body).run();
  return json({ ok: true }, 201);
}

const bytesOf = (d) => (d instanceof ArrayBuffer ? d : Array.isArray(d) ? new Uint8Array(d) : d);

// The files of the newest committed static deploy of this project name, or null when it has none (then a pod may serve it).
export async function serveStatic(env, slug, request) {
  if (!['GET', 'HEAD'].includes(request.method)) return null;
  const dep = await env.DB.prepare(`SELECT d.id FROM projects p JOIN deployments d ON d.project_id = p.id
    WHERE p.slug = ? AND d.static = 1 AND d.status = 'live' ORDER BY d.created_at DESC LIMIT 1`).bind(slug).first();
  if (!dep) return null;
  let raw = new URL(request.url).pathname;
  const base = cleanPath(raw.replace(/\/+$/, '')) ?? '';
  const tries = raw.endsWith('/') || raw === '' ? [`${base ? base + '/' : ''}index.html`] : [base, `${base}.html`, `${base}/index.html`];
  for (const p of tries) {
    if (!p) continue;
    const f = await env.DB.prepare('SELECT type, data FROM site_files WHERE deployment_id = ? AND path = ?').bind(dep.id, p).first();
    if (f) return new Response(request.method === 'HEAD' ? null : bytesOf(f.data), { headers: { 'content-type': f.type, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
  }
  const nf = await env.DB.prepare("SELECT type, data FROM site_files WHERE deployment_id = ? AND path = '404.html'").bind(dep.id).first();
  return new Response(nf ? bytesOf(nf.data) : 'Not found', { status: 404, headers: { 'content-type': nf ? nf.type : 'text/plain; charset=utf-8' } });
}

// What the pod runs to upload _site. Python is on every pod; the user-agent is set because Cloudflare refuses Python's default one.
export const uploadScript = ({ origin, deploymentId, token, dir }) => `python3 - <<'PY'
import os, sys, urllib.request, urllib.parse
root = os.path.expandvars(${JSON.stringify(dir)})
base = ${JSON.stringify(`${origin}/api/upload/${deploymentId}/`)}
hdr = {'authorization': 'Bearer ' + ${JSON.stringify(token)}, 'user-agent': 'ship-upload', 'content-type': 'application/octet-stream'}
sent = skipped = 0
for dp, _, fs in os.walk(root):
    for f in fs:
        p = os.path.join(dp, f)
        rel = os.path.relpath(p, root)
        data = open(p, 'rb').read()
        if len(data) > ${MAX_FILE}:
            skipped += 1; print('skipped (too large): ' + rel); continue
        for attempt in range(3):
            try:
                urllib.request.urlopen(urllib.request.Request(base + urllib.parse.quote(rel), data=data, method='PUT', headers=hdr), timeout=30).read(); sent += 1; break
            except Exception as e:
                if attempt == 2: print('upload failed: ' + rel + ': ' + str(e)); sys.exit(1)
r = urllib.request.urlopen(urllib.request.Request(base + 'commit', data=b'', method='POST', headers=hdr), timeout=30).read()
print('uploaded %d files, skipped %d' % (sent, skipped))
PY`;
