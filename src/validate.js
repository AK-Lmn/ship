// A GitHub "owner/name". Strict on purpose: nothing here can carry a quote, space, $, ; or newline into a shell command.
const REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_][A-Za-z0-9._-]{0,99})$/;

export function parseRepo(v) {
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (s.startsWith('https://github.com/')) {
    s = s.slice('https://github.com/'.length).replace(/\/+$/, '');
  }
  const m = REPO.exec(s);
  if (!m || m[2] === '.' || m[2] === '..' || m[2].endsWith('.git')) return null;
  return { owner: m[1], repo: m[2] };
}
