// The signed-in person, kept in a cookie: "<login>.<expires>.<signature>", HMAC-SHA256 with SESSION_SECRET (a Worker secret).
// Only this Worker can make or check it. The cookie is HttpOnly, so page scripts cannot read it.
export const COOKIE = '__Host-ship_session';
export const STATE_COOKIE = '__Host-ship_state';
const WEEK = 7 * 24 * 3600;
const enc = new TextEncoder();
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sign(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(secret || '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

export async function sessionCookie(env, login, now = Date.now()) {
  const body = `${login}.${Math.floor(now / 1000) + WEEK}`;
  return `${COOKIE}=${body}.${await sign(env.SESSION_SECRET, body)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${WEEK}`;
}
export const clearCookie = (name) => `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// The login of a valid, unexpired session, or null.
export async function readSession(env, request, now = Date.now()) {
  const raw = /(?:^|;\s*)__Host-ship_session=([^;]+)/.exec(request.headers.get('cookie') || '')?.[1];
  if (!raw || !env.SESSION_SECRET) return null;
  const [login, exp, sig] = raw.split('.');
  if (!login || !LOGIN.test(login) || !(Number(exp) > now / 1000)) return null;
  return (await sign(env.SESSION_SECRET, `${login}.${exp}`)) === sig ? login : null;
}
