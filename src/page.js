// The Ship page: a dark project canvas in the style of Railway's demo. One service card per deployed repo,
// a status pill on each, and a side panel with logs and the public link. Database and add-service are shown
// as "coming soon" until they exist.
export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ship</title>
<style>
:root{--bg:#0b0c10;--panel:#121419;--card:#171a21;--line:#262a33;--fg:#e9ebf0;--muted:#8a919e;--ok:#3ecf8e;--warn:#f5b84b;--bad:#ff6b6b;--accent:#8b7cf6;--btn:#6d5ce8}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:14px;padding:10px 18px;border-bottom:1px solid var(--line);background:var(--panel)}
.logo{font-weight:700;letter-spacing:.02em}
.crumb{color:var(--muted)}
.crumb b{color:var(--fg);font-weight:500}
.spacer{flex:1}
.link{color:var(--muted);text-decoration:none}
.main{display:flex;flex:1;min-height:0}
aside{width:220px;border-right:1px solid var(--line);background:var(--panel);padding:14px;display:flex;flex-direction:column;gap:6px}
aside h4{margin:4px 0 6px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}
.proj{padding:7px 9px;border-radius:6px;color:var(--fg);cursor:pointer}
.proj:hover,.proj.on{background:var(--card)}
.canvas{flex:1;position:relative;overflow:auto;padding:28px;min-width:0}
.bar{display:flex;gap:10px;align-items:center;margin-bottom:22px;flex-wrap:wrap}
input,select{background:var(--card);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:9px 12px;min-width:260px;font:inherit}
button{background:var(--btn);color:#fff;border:0;border-radius:8px;padding:9px 16px;font:inherit;font-weight:600;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
/* Touch targets are at least 40px tall (the Deploy button, project rows, panel tabs and the link on a card were 15-39px). */
button,.proj,.tab,input{min-height:40px}
select{min-height:40px;min-width:0}
.dom a{display:inline-block;min-height:40px;line-height:40px}
.status-line{color:var(--muted);min-height:20px;margin-bottom:14px}
.grid{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start}
.node{width:300px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;cursor:pointer;min-width:0}
.node:hover,.node.on{border-color:var(--accent)}
.node.soon{border-style:dashed;cursor:default;color:var(--muted);background:transparent}
.node.soon:hover{border-color:var(--line)}
.node:focus-visible,.proj:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.node h3{margin:0 0 4px;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px;word-break:break-all}
.dom{color:var(--muted);font-size:12.5px;word-break:break-all;min-height:18px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:2px 9px;border-radius:999px;background:#ffffff10}
.dot{width:8px;height:8px;border-radius:50%;background:var(--muted)}
.pill.live .dot{background:var(--ok)}.pill.running .dot,.pill.queued .dot{background:var(--warn);animation:pulse 1.2s infinite}
.pill.failed .dot{background:var(--bad)}
.pill.live{color:var(--ok)}.pill.running,.pill.queued{color:var(--warn)}.pill.failed{color:var(--bad)}
@keyframes pulse{50%{opacity:.25}}
.side{width:380px;padding:0;border-left:1px solid var(--line);border-right:0;background:var(--panel);display:none;flex-direction:column;min-height:0}
.side.open{display:flex}
.tabs{display:flex;gap:4px;padding:10px;border-bottom:1px solid var(--line)}
.tab{background:none;color:var(--muted);padding:6px 10px;border-radius:6px;font-weight:500}
.tab.on{background:var(--card);color:var(--fg)}
.tabbody{padding:14px;overflow:auto;flex:1;min-height:0}
pre{white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:12px;font:12.5px/1.55 ui-monospace,Menlo,monospace;color:#c9ced8;margin:0}
.muted{color:var(--muted)}
a{color:var(--accent)}
.empty{border:1px dashed var(--line);border-radius:12px;padding:40px;text-align:center;color:var(--muted);width:100%}
@media (max-width:760px){aside{display:none}.side{width:100%}.canvas{padding:16px}.main:has(.side.open) .canvas{display:none}}
</style></head>
<body>
<header>
  <span class="logo">Ship</span>
  <span class="crumb">Projects / <b id="crumb">New project</b></span>
  <span class="spacer"></span>
  <span class="muted" style="font-size:12px">flisk.si</span>
</header>
<div class="main">
  <aside>
    <h4>Projects</h4>
    <div id="projects"></div>
  </aside>
  <section class="canvas">
    <form class="bar" id="f">
      <input id="repo" aria-label="GitHub repository, owner/repo" placeholder="owner/repo, for example octo/hello" autocomplete="off" required>
      <select id="target" aria-label="Where it runs"><option value="fleet">Fleet pod (flisk up)</option><option value="sevalla">Sevalla (your account)</option></select>
      <input id="svkey" type="password" aria-label="Sevalla API key" placeholder="Sevalla API key (svl_...)" autocomplete="off" hidden>
      <button id="go">Deploy</button>
    </form>
    <div class="muted" id="svnote" style="margin:-12px 0 14px;font-size:12.5px" hidden>Sevalla builds the repo with its own builder (a Dockerfile, or autodetect), not <code>flisk up</code>. The app must listen on <code>$PORT</code>. It runs on your Sevalla account (Frankfurt, S1, about $10 a month); deleting the project deletes the app there. Your key is stored sealed and never shown again. Not tried on a real Sevalla account yet.</div>
    <div class="status-line" id="msg"></div>
    <div class="grid" id="grid">
      <div class="empty" id="empty">Paste a GitHub repo above. It becomes a service here, with a link once it is live.</div>
    </div>
  </section>
  <aside class="side" id="side">
    <div class="tabs">
      <button class="tab on" data-tab="logs">Logs</button>
      <button class="tab" data-tab="share">Share</button>
      <span class="spacer"></span>
      <button class="tab" id="close" style="background:none">Close</button>
    </div>
    <div class="tabbody" id="body"></div>
  </aside>
</div>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = 'ship.projects';
let projects = [];
try { projects = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { projects = []; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(projects)); } catch {} };
let current = null; // { id, repo, deployId, url, status, log }
let tab = 'logs';
// Deploys still going are followed on their own timers, so every unfinished card updates after a reload.
const watching = new Set();

// A network failure resolves to a plain answer, so the form can recover and say what happened.
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) })
  .then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }),
    () => ({ ok: false, status: 0, data: { error: 'Could not reach Ship. Check your connection and try again.' } }));
const msg = (t) => { $('msg').textContent = t || ''; };
// Signed out: the button starts sign-in with GitHub (through login.flisk.si).
const askSignIn = () => {
  $('go').type = 'button';
  $('go').disabled = false;
  $('go').textContent = 'Sign in with GitHub';
  $('go').onclick = () => { location.href = '/auth/start'; };
  msg('Sign in with GitHub to deploy a repo.');
};

function renderProjects() {
  $('projects').innerHTML = projects.map((p) => '<div class="proj' + (current && current.id === p.id ? ' on' : '') + '" tabindex="0" role="button" data-id="' + esc(p.id) + '">' + esc(p.repo) + '</div>').join('') || '<div class="muted" style="padding:7px 9px">None yet</div>';
  $('projects').querySelectorAll('.proj').forEach((el) => bindOpen(el));
}

// Cards are buttons for the keyboard too: Enter or Space opens them, as a click does.
function bindOpen(el) {
  el.onclick = () => openProject(el.dataset.id);
  el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openProject(el.dataset.id); } };
}

function nodeHtml(p) {
  const st = p.status || 'queued';
  const label = { queued: 'Queued', running: 'Building', live: 'Live', failed: 'Failed' }[st] || st;
  const dom = p.url ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.url.replace(/^https?:\\/\\//, '')) + '</a>' : '<span class="muted">' + (st === 'failed' ? 'No link' : 'Link appears when live') + '</span>';
  return '<div class="node' + (current && current.id === p.id ? ' on' : '') + '" tabindex="0" role="button" data-id="' + esc(p.id) + '"><h3>' + esc(p.repo) + '</h3><div class="dom">' + dom + '</div><div style="margin-top:12px"><span class="pill ' + st + '"><span class="dot"></span>' + label + '</span></div></div>';
}

function renderGrid() {
  const soon = '<div class="node soon"><h3>Database</h3><div class="dom">Coming soon</div></div><div class="node soon"><h3>Add service</h3><div class="dom">Coming soon</div></div>';
  const cards = projects.map((p) => (p.status ? nodeHtml(p) : '')).join('');
  $('grid').innerHTML = (cards ? cards : '<div class="empty">Paste a GitHub repo above. It becomes a service here, with a link once it is live.</div>') + (cards ? soon : '');
  $('grid').querySelectorAll('.node[data-id]').forEach((el) => bindOpen(el));
}

function renderSide() {
  if (!current) { $('side').classList.remove('open'); return; }
  $('side').classList.add('open');
  document.querySelectorAll('.tab[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'logs') {
    $('body').innerHTML = '<pre>' + esc(current.log || 'No log yet.') + '</pre>';
  } else {
    const url = current.url;
    const direct = current.target === 'sevalla' && current.direct && current.direct !== url
      ? '<p>On Sevalla</p><p><a href="' + esc(current.direct) + '" target="_blank" rel="noopener">' + esc(current.direct) + '</a></p>' : '';
    $('body').innerHTML = url
      ? '<p>Public link</p><p><a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url) + '</a></p>' + direct + '<p class="muted">Anyone with the link can open it.</p>'
      : '<p class="muted">The link appears here once the site is live.</p>';
  }
}

function openProject(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) return;
  current = p;
  $('crumb').textContent = p.repo;
  renderProjects(); renderGrid(); renderSide();
  if (p.deployId && p.status !== 'live' && p.status !== 'failed') poll(p);
}

// Starts following one deploy; a second call for the same project does not start another loop.
function poll(p) {
  if (watching.has(p.id)) return;
  watching.add(p.id);
  check(p);
}

async function check(p) {
  const again = () => setTimeout(() => check(p), 2000);
  const res = await fetch('/api/deployments/' + p.deployId).catch(() => null);
  if (!res) { msg('Lost the connection. Retrying...'); again(); return; }
  // A server error is not a missing deploy: keep following it (only 401 and 404 mean access).
  if (!res.ok && res.status !== 401 && res.status !== 404) { msg('Ship could not read this deploy. Retrying...'); again(); return; }
  const r = await res.json().catch(() => ({ error: 'unreadable answer' }));
  // Not signed in (or not this person's deploy): say so, instead of leaving the card at Queued with no message.
  if (r.error) { watching.delete(p.id); return msg(res.status === 401 ? 'Sign in again to see this deploy.' : 'This deploy is not on your account.'); }
  p.status = r.status; p.url = r.domain || r.url || p.url; p.log = r.log; p.target = r.target || p.target; p.direct = r.url || p.direct;
  save(); renderGrid(); if (current && current.id === p.id) { current = p; renderSide(); }
  if (r.status !== 'live' && r.status !== 'failed') again();
  else { watching.delete(p.id); msg(r.status === 'live' ? 'Live.' : 'Deploy failed. See the logs.'); }
}

// Signed out: the button starts sign-in with GitHub (through login.flisk.si). Signed in: it deploys.
fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((me) => {
  if (me && me.login) {
    msg('Signed in as ' + me.login + '.');
    fetch('/api/keys').then((r) => (r.ok ? r.json() : {})).then((k) => { hasSevallaKey = !!k.sevalla; showTarget(); }).catch(() => {});
    $('crumb').textContent = 'New project';
    // Deploys that were still building when the page was left keep updating here.
    projects.filter((p) => p.deployId && p.status !== 'live' && p.status !== 'failed').forEach(poll);
  } else {
    askSignIn();
  }
}).catch(() => msg('Could not reach Ship. Reload the page to try again.'));

$('f').onsubmit = async (e) => {
  e.preventDefault();
  if ($('go').type === 'button') return askSignIn();
  const repo = $('repo').value.trim();
  const target = $('target').value;
  $('go').disabled = true;
  if (target === 'sevalla' && !$('svkey').hidden) {
    // Saved once per account, sealed on the server; the field is cleared and the key is never shown again.
    msg('Saving your Sevalla key...');
    const k = await fetch('/api/keys/sevalla', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: $('svkey').value.trim() }) })
      .then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }), () => ({ ok: false, status: 0, data: { error: 'Could not reach Ship.' } }));
    $('svkey').value = '';
    if (!k.ok) { $('go').disabled = false; if (k.status === 401) return askSignIn(); return msg(k.data.error || 'Could not save the Sevalla key.'); }
    hasSevallaKey = true; showTarget();
  }
  msg('Creating project...');
  const created = await post('/api/projects', { repo, target });
  if (!created.ok) {
    $('go').disabled = false;
    // The session ended while the page was open (or Enter was pressed while signed out): offer sign-in, not a bare error.
    if (created.status === 401) return askSignIn();
    return msg(created.data.error || 'Could not create the project.');
  }
  const p = { id: created.data.id, repo: created.data.owner + '/' + created.data.repo, target: created.data.target, status: 'queued', log: '' };
  msg('Starting deploy...');
  const d = await post('/api/projects/' + p.id + '/deploy');
  $('go').disabled = false;
  if (!d.ok) {
    // A refused deploy never started, so it gets no card. Only real deploys show on the canvas.
    if (d.status === 401) return askSignIn();
    return msg(d.data.error || 'Deploy did not start.');
  }
  p.deployId = d.data.id;
  projects.unshift(p); save(); $('repo').value = '';
  openProject(p.id);
  poll(p);
};

// Sevalla: the note is always shown with it; the key field only until a key is saved for this account.
let hasSevallaKey = false;
function showTarget() {
  const sv = $('target').value === 'sevalla';
  $('svnote').hidden = !sv;
  $('svkey').hidden = !sv || hasSevallaKey;
  $('svkey').required = sv && !hasSevallaKey;
}
$('target').onchange = showTarget;

document.querySelectorAll('.tab[data-tab]').forEach((b) => b.onclick = () => { tab = b.dataset.tab; renderSide(); });
$('close').onclick = () => { current = null; $('crumb').textContent = 'New project'; renderProjects(); renderGrid(); renderSide(); };

renderProjects(); renderGrid();
</script></body></html>`;
