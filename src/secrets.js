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

// The file the pod sources before `flisk up`: `export NAME='value'`, single quotes escaped, so no value runs as shell.
export const envFile = (secrets) => Object.entries(secrets)
  .filter(([name]) => NAME.test(name))
  .map(([name, value]) => `export ${name}='${String(value).replace(/'/g, `'\\''`)}'`)
  .join('\n') + '\n';
