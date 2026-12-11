// App secrets: environment values a project needs at run time (an API key, an auth secret).
// They are sealed with AES-GCM under SECRETS_KEY (a Worker secret) before they reach D1, so the database
// alone never shows them. Only their names are ever returned by the API or written to a deployment log.
const enc = new TextEncoder();
const dec = new TextDecoder();
export const NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const MAX_VALUE = 8192;
export const MAX_SECRETS = 50;

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFor(env, projectId) {
  if (!env.SECRETS_KEY || env.SECRETS_KEY.length < 32) throw new Error('SECRETS_KEY is not set');
  const base = await crypto.subtle.importKey('raw', enc.encode(env.SECRETS_KEY), 'HKDF', false, ['deriveKey']);
  // One key per project, so a sealed value cannot be moved to another project's row and opened there.
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('flisk-ship-secrets-v1'), info: enc.encode(projectId) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export async function seal(env, projectId, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, await keyFor(env, projectId), enc.encode(value)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function open(env, projectId, name, sealed) {
  const [v, iv, ct] = String(sealed).split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('unreadable secret');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(name) }, await keyFor(env, projectId), unb64(ct));
  return dec.decode(pt);
}

// Checks a {NAME: value | null} body. null removes that name. Returns an error string or null.
export function checkSecrets(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'send an object of NAME: value';
  const entries = Object.entries(body);
  if (!entries.length) return 'send at least one NAME: value';
  if (entries.length > MAX_SECRETS) return `at most ${MAX_SECRETS} values at once`;
  for (const [name, value] of entries) {
    if (!NAME.test(name)) return `${name.slice(0, 64)}: names are UPPER_CASE letters, digits and _`;
    if (value === null) continue;
    if (typeof value !== 'string') return `${name}: the value must be a string`;
    if (value.length > MAX_VALUE) return `${name}: the value is longer than ${MAX_VALUE} characters`;
    if (/[\0\n\r]/.test(value)) return `${name}: the value cannot hold a line break`;
  }
  return null;
}

export async function saveSecrets(env, projectId, body, now = new Date().toISOString()) {
  for (const [name, value] of Object.entries(body)) {
    if (value === null) {
      await env.DB.prepare('DELETE FROM project_secrets WHERE project_id = ? AND name = ?').bind(projectId, name).run();
    } else {
      await env.DB.prepare(`INSERT INTO project_secrets (project_id, name, value_enc, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(project_id, name) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at`)
        .bind(projectId, name, await seal(env, projectId, name, value), now).run();
    }
  }
}

export async function secretNames(db, projectId) {
  const { results } = await db.prepare('SELECT name, updated_at FROM project_secrets WHERE project_id = ? ORDER BY name').bind(projectId).all();
  return results.map((r) => ({ name: r.name, updated: r.updated_at }));
}

export async function loadSecrets(env, projectId) {
  const { results } = await env.DB.prepare('SELECT name, value_enc FROM project_secrets WHERE project_id = ?').bind(projectId).all();
  const out = {};
  for (const r of results) out[r.name] = await open(env, projectId, r.name, r.value_enc);
  return out;
}

// A person's own API key for a deploy target (today only Sevalla). Sealed like app secrets, under a key derived for
// `user:<login>` (never a project id, which is 16 hex), so it opens only for that person and provider. Never sent back.
export const PROVIDERS = ['sevalla'];
const userScope = (login) => `user:${login}`;
export const checkUserKey = (value) =>
  (typeof value !== 'string' || value.length < 8 || value.length > 512 || !/^[\x21-\x7e]+$/.test(value) ? 'send {"key": "<your API key>"} (8 to 512 characters, no spaces)' : null);

// Saves the key only if it was checked against every app the person has on that provider: one statement that also
// refuses while a deploy for that provider is queued or running (it may be creating an app with the old key) or when an
// app appeared that `verifiedApps` does not list. So the saved key always reaches every app ship must later delete.
// Returns true when saved.
export async function saveUserKey(env, login, provider, value, { verifiedApps = [], now = new Date().toISOString() } = {}) {
  const res = await env.DB.prepare(`INSERT INTO user_keys (user_login, provider, key_enc, updated_at)
    SELECT ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM deployments d JOIN projects p ON p.id = d.project_id
        WHERE p.user_login = ? AND p.target = ? AND d.status IN ('queued', 'running'))
      AND NOT EXISTS (SELECT 1 FROM projects WHERE user_login = ? AND sevalla_app_id IS NOT NULL
        AND sevalla_app_id NOT IN (SELECT value FROM json_each(?)))
    ON CONFLICT(user_login, provider) DO UPDATE SET key_enc = excluded.key_enc, updated_at = excluded.updated_at`)
    .bind(login, provider, await seal(env, userScope(login), provider, value), now, login, provider, login, JSON.stringify(verifiedApps)).run();
  return (res?.meta?.changes ?? 0) > 0;
}

export async function hasUserKey(db, login, provider) {
  return !!(await db.prepare('SELECT 1 AS ok FROM user_keys WHERE user_login = ? AND provider = ?').bind(login, provider).first());
}

// The opened key, or null when none is saved.
export async function loadUserKey(env, login, provider) {
  const row = await env.DB.prepare('SELECT key_enc FROM user_keys WHERE user_login = ? AND provider = ?').bind(login, provider).first();
  return row ? open(env, userScope(login), provider, row.key_enc) : null;
}

// The file the pod sources before `flisk up`: `export NAME='value'`, single quotes escaped, so no value runs as shell.
export const envFile = (secrets) => Object.entries(secrets)
  .filter(([name]) => NAME.test(name))
  .map(([name, value]) => `export ${name}='${String(value).replace(/'/g, `'\\''`)}'`)
  .join('\n') + '\n';
