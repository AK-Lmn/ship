// After a static build: find links in the built HTML that point at a file the site does not have.
// Those are the 404s a visitor sees (for example a stylesheet the theme names but the repo never ships).
// The check only reports. A missing file is logged in the deployment, not treated as a failed deploy.

// Local references only: href/src that start with "/" (not "//"), with any query or hash removed.
export function localRefs(html) {
  const refs = new Set();
  const re = /\b(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(String(html ?? ''))) !== null) {
    const raw = m[1].trim();
    if (!raw.startsWith('/') || raw.startsWith('//')) continue;
    const path = raw.split(/[?#]/)[0];
    if (path && path !== '/') refs.add(path);
  }
  return [...refs];
}

// A site path is served by the file itself, or by an index.html inside a folder of that name.
export function missingLinks(html, exists) {
  return localRefs(html).filter((p) => !exists(p) && !exists(p.replace(/\/$/, '') + '/index.html'));
}

// The same check, run on the pod (python is there; node is not guaranteed). Prints each missing path once.
export const linkCheckCommand = (dir) => `cd "${dir}" && python3 - <<'PY'
import os, re
root = os.getcwd()
seen = set()
missing = set()
for base, _, files in os.walk(root):
    for f in files:
        if not f.endswith('.html'):
            continue
        html = open(os.path.join(base, f), encoding='utf-8', errors='ignore').read()
        for ref in re.findall(r'\\b(?:href|src)\\s*=\\s*["\\']([^"\\']+)["\\']', html):
            ref = ref.strip()
            if not ref.startswith('/') or ref.startswith('//'):
                continue
            path = re.split(r'[?#]', ref)[0]
            if path in ('', '/') or path in seen:
                continue
            seen.add(path)
            p = os.path.join(root, path.lstrip('/'))
            if not (os.path.isfile(p) or os.path.isfile(os.path.join(p, 'index.html'))):
                missing.add(path)
for m in sorted(missing):
    print(m)
PY`;
