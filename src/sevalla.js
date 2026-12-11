// Sevalla (sevalla.com, by Kinsta) as a deploy target, on the signed-in person's own Sevalla account and API key.
// API: https://api.sevalla.com/v3 (spec: https://api.sevalla.com/v3/openapi.json). Written from the spec on 2026-12-11,
// not tried on a real account (Sevalla asks for a card).
// Sevalla builds the repo with its own builder (a Dockerfile, or autodetect), not `flisk up`, and the app must listen
// on $PORT (Sevalla sets it, 8080 by default). Every step lands in the deployment row, like deploy().
import { parseRepo } from './validate.js';

export const API = 'https://api.sevalla.com/v3';
// Frankfurt, like host's Sevalla connector. Any cluster will do if that one is gone.
export const LOCATION = 'eu-frankfurt-1';
// S1 (0.5 CPU, 1 GB, $10 a month). The default H1 has 0.3 GB, too little for most apps that build.
export const SIZE = 'S1';
const DONE = 'success';
const FAILED = ['failed', 'cancelled', 'skipped'];

const list = (x) => (Array.isArray(x) ? x : Array.isArray(x?.data) ? x.data : []);
export const appPath = (id) => `/applications/${encodeURIComponent(id)}`;
const namesOf = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a.filter((n) => typeof n === 'string') : []; } catch { return []; } };

// One call style for every request: JSON in, JSON out, an error naming the status and Sevalla's message. The key only
// ever goes in the Authorization header.
export function sevallaClient(key, fetchImpl = fetch) {
  return async (method, path, body) => {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'user-agent': 'flisk-ship', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      const msg = data?.message || data?.error?.message || (typeof data?.error === 'string' ? data.error : '') || String(text).replace(/<[^>]*>/g, ' ').trim().slice(0, 160);
      throw Object.assign(new Error(`Sevalla answered ${res.status}${msg ? `: ${msg}` : ''}`), { status: res.status });
    }
    return data;
  };
}

// Deletes the Sevalla app. An app that is already gone (404) counts as deleted. That is safe because the saved key is
// always one that reaches every app ship made (PUT /api/keys/sevalla checks a replacement key against each app), so a
// 404 here means the app is gone, not that the key belongs to another account.
export async function deleteSevallaApp(key, appId, fetchImpl = fetch) {
  try {
    await sevallaClient(key, fetchImpl)('DELETE', appPath(appId));
  } catch (e) {
    if (e?.status !== 404) throw e;
  }
}

// First deploy: create a publicGit app (Frankfurt, S1), set the project's secrets as secret runtime env vars, deploy,
// wait for the build, read the sevalla.app address. Later deploys reuse the app: they update the secrets and deploy again.
// If the first deploy fails, the new app is deleted (it would keep billing) and the original error is what is thrown.
export async function deploySevalla(project, deps) {
  const { db, deploymentId, key, secrets = {}, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 10000, maxPolls = 80 } = deps;
  const log = async (line) => db.prepare('UPDATE deployments SET log = log || ? WHERE id = ?').bind(`${line}\n`, deploymentId).run();
  const set = async (fields) => {
    const keys = Object.keys(fields);
    await db.prepare(`UPDATE deployments SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => fields[k]), deploymentId).run();
  };
  // Nothing Sevalla answers may carry the key or a secret value into the log.
  const hide = (s) => [key, ...Object.values(secrets)].filter((v) => typeof v === 'string' && v.length >= 4)
    .reduce((out, v) => out.split(v).join('[hidden]'), String(s));
  const fail = (msg) => new Error(msg);
  let created = null;

  try {
    const parsed = parseRepo(`${project.owner}/${project.repo}`);
    if (!parsed) throw fail('invalid repo name');
    if (!key) throw fail('no Sevalla API key is saved for this account');
    await set({ status: 'running' });
    await log('target: Sevalla (built by Sevalla from a Dockerfile or autodetect, not flisk up; the app must listen on $PORT)');
    const sv = sevallaClient(key, fetchImpl);

    // Read now, not from the request's snapshot: a deploy that ended in between may have made the app already.
    const row = await db.prepare('SELECT sevalla_app_id, sevalla_env_names FROM projects WHERE id = ?').bind(project.id).first();
    let appId = (row ? row.sevalla_app_id : project.sevalla_app_id) || null;
    if (!appId) {
      const clusters = list(await sv('GET', '/resources/clusters'));
      const cluster = clusters.find((c) => c.location === LOCATION) || clusters[0];
      if (!cluster?.id) throw fail('Sevalla returned no cluster for this key');
      await log(`create Sevalla app in ${cluster.location || cluster.id}`);
      const app = await sv('POST', '/applications', {
        display_name: String(project.slug || `${parsed.repo}-${parsed.owner}`).slice(0, 64).padEnd(2, '-'),
        cluster_id: cluster.id,
        source: 'publicGit',
        repo_url: `https://github.com/${parsed.owner}/${parsed.repo}`,
      });
      if (!app?.id) throw fail('Sevalla returned no application id');
      appId = created = app.id;
      // Stored at once, so a delete finds the app even if this job dies before it ends. Only into an empty slot: if
      // another app got there first, this one is deleted (below) rather than left billing with no record.
      const claim = await db.prepare('UPDATE projects SET sevalla_app_id = ?, sevalla_env_names = NULL WHERE id = ? AND sevalla_app_id IS NULL').bind(appId, project.id).run();
      if (!claim?.meta?.changes) throw fail('this project already has a Sevalla app');
      await log(`Sevalla app ${appId} created`);

      const web = list(await sv('GET', `${appPath(appId)}/processes`)).find((p) => p.type === 'web');
      const size = list(await sv('GET', '/resources/process-resource-types')).find((t) => t.name === SIZE);
      if (web?.id && size?.id) {
        await sv('PATCH', `${appPath(appId)}/processes/${encodeURIComponent(web.id)}`, { resource_type_id: size.id });
        await log(`size ${SIZE}`);
      } else {
        await log(`kept Sevalla's default size (${SIZE} not offered)`);
      }
    } else {
      await log(`reuse Sevalla app ${appId}`);
    }

    // App secrets. ship remembers which names it set (sevalla_env_names), so a secret removed in ship is removed from
    // the app too; env vars someone set on Sevalla themselves are left alone. Names only: values never reach the log.
    const names = Object.keys(secrets).sort();
    const managed = created ? [] : namesOf(row?.sevalla_env_names);
    const stale = managed.filter((n) => !names.includes(n));
    if (names.length || stale.length) {
      const existing = created ? [] : list(await sv('GET', `${appPath(appId)}/env-vars`));
      const remember = (ns) => db.prepare('UPDATE projects SET sevalla_env_names = ? WHERE id = ? AND sevalla_app_id = ?')
        .bind(ns.length ? JSON.stringify(ns) : null, project.id, appId).run();
      // Recorded before they are set, so a half-done sync is cleaned up by the next deploy.
      await remember([...new Set([...managed, ...names])].sort());
      if (names.length) {
        await log(`set app secrets on Sevalla: ${names.join(', ')}`);
        for (const name of names) {
          const body = { key: name, value: secrets[name], is_runtime: true, is_buildtime: false, is_secret: true };
          const have = existing.find((v) => v.key === name);
          if (have?.id) await sv('PUT', `${appPath(appId)}/env-vars/${encodeURIComponent(have.id)}`, body);
          else await sv('POST', `${appPath(appId)}/env-vars`, body);
        }
      }
      if (stale.length) {
        await log(`remove app secrets deleted in ship from Sevalla: ${stale.join(', ')}`);
        for (const name of stale) {
          const have = existing.find((v) => v.key === name);
          if (!have?.id) continue;
          await sv('DELETE', `${appPath(appId)}/env-vars/${encodeURIComponent(have.id)}`).catch((e) => { if (e?.status !== 404) throw e; });
        }
      }
      await remember(names);
    }

    await log('start Sevalla deployment');
    const dep = await sv('POST', `${appPath(appId)}/deployments`, {});
    if (!dep?.id) throw fail('Sevalla returned no deployment id');

    let status = dep.status || null;
    let lastError = null;
    for (let i = 0; i < maxPolls && status !== DONE; i++) {
      if (FAILED.includes(status)) throw fail(`Sevalla deployment ${status}; the build log is on sevalla.com`);
      await sleep(pollMs);
      try {
        status = (await sv('GET', `${appPath(appId)}/deployments/${encodeURIComponent(dep.id)}`))?.status || null;
        lastError = null;
      } catch (e) {
        // One failed read is not a failed build: keep polling.
        lastError = e;
      }
    }
    if (FAILED.includes(status)) throw fail(`Sevalla deployment ${status}; the build log is on sevalla.com`);
    if (status !== DONE) throw fail(`Sevalla deployment did not finish in time${lastError ? ` (${lastError.message})` : ''}`);
    await log('Sevalla build done');

    const domains = list(await sv('GET', `${appPath(appId)}/domains`));
    const domain = (domains.find((d) => d.type === 'SYSTEM') || domains[0])?.name;
    if (!domain) throw fail('Sevalla returned no public domain');
    const url = `https://${domain}`;
    await set({ status: 'live', url });
    await log(`live at ${url}`);
    return { url, appId };
  } catch (e) {
    if (created) {
      try {
        await deleteSevallaApp(key, created, fetchImpl);
        await db.prepare('UPDATE projects SET sevalla_app_id = NULL, sevalla_env_names = NULL WHERE id = ? AND sevalla_app_id = ?').bind(project.id, created).run();
        await log(`deleted Sevalla app ${created}`);
      } catch (d) {
        await log(`could not delete Sevalla app ${created}: ${hide(d?.message || d)}`).catch(() => {});
      }
    }
    await set({ status: 'failed' }).catch(() => {});
    await log(`error: ${hide(e?.message || e)}`).catch(() => {});
    throw e;
  }
}
