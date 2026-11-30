// deploy(project): start pod -> clone -> flisk up in the background -> wait for health -> share the port -> url.
// Every step lands in the deployment row. On any failure the pod is stopped and the error is recorded.
import { parseRepo } from './validate.js';

export const PORT = 3000;
const DIR = '$HOME/app';
const PATH_EXPORT = 'export PATH=$HOME/.local/bin:$HOME/.bun/bin:$PATH';

// Re-validated here, so no caller can reach the shell with an unchecked name. The single quotes cannot be closed by a valid name.
export const cloneCommand = (owner, repo) => `git clone --depth 1 -- 'https://github.com/${owner}/${repo}.git' "${DIR}"`;
// Also what the pod runs again when it wakes up.
export const startupCommand = () => `${PATH_EXPORT}; cd "${DIR}" && (nohup flisk up > /tmp/up.log 2>&1 &)`;
export const healthCommand = (port) => `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${port}/ || true`;

const healthy = (stdout) => /^[23]\d\d$/.test(String(stdout ?? '').trim());
const STOPPED = [200, 404, 410];
// Git and flisk write errors to stderr, so show both streams, newest lines last.
const output = (data) => [data?.stderr, data?.stdout].map((s) => String(s ?? '').trim()).filter(Boolean).join('\n').slice(-300);

export async function deploy(project, deps) {
  const { db, fleet, deploymentId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 3000, maxPolls = 40 } = deps;
  let podId = null;
  const log = async (line) => db.prepare(`UPDATE deployments SET log = log || ? WHERE id = ?`).bind(`${line}\n`, deploymentId).run();
  const set = async (fields) => {
    const keys = Object.keys(fields);
    await db.prepare(`UPDATE deployments SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => fields[k]), deploymentId).run();
  };
  const fail = (msg) => Object.assign(new Error(msg), { step: true });

  try {
    const parsed = parseRepo(`${project.owner}/${project.repo}`);
    if (!parsed) throw fail('invalid repo name');
    await set({ status: 'running' });

    await log('start pod');
    const made = await fleet.start();
    if (made.error || !made.data?.id) throw fail(`start pod failed: ${made.error || 'no pod id'}`);
    podId = made.data.id;
    await set({ pod_id: podId });
    await log(`pod ${podId} started`);

    await log(`clone ${parsed.owner}/${parsed.repo}`);
    const clone = await fleet.run(podId, cloneCommand(parsed.owner, parsed.repo), 120);
    if (clone.error || clone.data?.exitCode !== 0) throw fail(`clone failed: ${clone.error || output(clone.data)}`);

    await log('flisk up');
    const up = await fleet.run(podId, startupCommand());
    if (up.error || (up.data?.exitCode ?? 0) !== 0) throw fail(`flisk up failed: ${up.error || output(up.data)}`);

    await log(`wait for port ${PORT}`);
    let ok = false;
    for (let i = 0; i < maxPolls && !ok; i++) {
      const h = await fleet.run(podId, healthCommand(PORT));
      ok = !h.error && healthy(h.data?.stdout);
      if (!ok) await sleep(pollMs);
    }
    if (!ok) throw fail(`health check timed out after ${maxPolls} tries`);
    await log('app answers');

    await log('share port');
    const shared = await fleet.share(podId, PORT, startupCommand());
    if (shared.status === 501) throw fail('this provider cannot give a public link');
    if (shared.error || !shared.data?.url) throw fail(`share failed: ${shared.error || 'no url'}`);

    await set({ status: 'live', url: shared.data.url });
    await log(`live at ${shared.data.url}`);
    return { url: shared.data.url, podId };
  } catch (e) {
    const msg = e?.message || String(e);
    if (podId) {
      // Try twice: a pod left running keeps billing.
      let s = { status: 0 };
      for (let i = 0; i < 2 && !STOPPED.includes(s.status); i++) s = await fleet.stop(podId).catch(() => ({ status: 0 }));
      await log(`stop pod ${podId}: ${STOPPED.includes(s.status) ? 'stopped' : `fleet answered ${s.status}`}`).catch(() => {});
    }
    await set({ status: 'failed' }).catch(() => {});
    await log(`error: ${msg}`).catch(() => {});
    throw e;
  }
}
