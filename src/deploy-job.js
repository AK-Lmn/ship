// A deploy runs in a Durable Object, not in the request. A deploy takes minutes and Cloudflare stops a request's
// background work soon after the response, so the job lives on its own object instead.
// An alarm checks 15 minutes later: if the deploy is still open, the pod is stopped and the row marked failed.
// A Sevalla deploy gives up on its own after about 13 minutes of waiting, before the alarm, and deletes a new app itself.
import { deploy } from './deploy.js';
import { fleetClient } from './fleet.js';
import { loadSecrets, loadUserKey } from './secrets.js';
import { deploySevalla } from './sevalla.js';
import { uploadToken } from './static-site.js';

const CHECK_AFTER_MS = 15 * 60 * 1000;

export class DeployJob {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const { project, deploymentId, login } = await request.json();
    await this.state.storage.put('job', { project, deploymentId, login });
    await this.state.storage.setAlarm(Date.now() + CHECK_AFTER_MS);
    this.state.waitUntil(this.run(project, deploymentId, login));
    return new Response(null, { status: 202 });
  }

  async run(project, deploymentId, login) {
    try {
      // Opened here, inside the job, so secret values never sit in the job's stored payload.
      const secrets = this.env.SECRETS_KEY ? await loadSecrets(this.env, project.id) : {};
      if (project.target === 'sevalla') {
        // The person's own Sevalla key, opened here like the secrets. Without one deploySevalla records the error.
        const key = this.env.SECRETS_KEY ? await loadUserKey(this.env, login, 'sevalla').catch(() => null) : null;
        await deploySevalla(project, { db: this.env.DB, deploymentId, key, secrets });
        return;
      }
      const upload = this.env.SESSION_SECRET ? { origin: this.env.PUBLIC_ORIGIN || 'https://ship.flisk.si', token: await uploadToken(this.env, deploymentId) } : null;
      await deploy(project, { db: this.env.DB, fleet: fleetClient(this.env, login), deploymentId, secrets, upload });
    } catch {
      // deploy() already wrote the error into the deployment row
    }
  }

  async alarm() {
    const job = await this.state.storage.get('job');
    if (!job) return;
    const row = await this.env.DB.prepare('SELECT status, pod_id FROM deployments WHERE id = ?').bind(job.deploymentId).first();
    if (row && (row.status === 'queued' || row.status === 'running')) {
      if (row.pod_id) await fleetClient(this.env, job.login).stop(row.pod_id).catch(() => {});
      await this.env.DB.prepare("UPDATE deployments SET status = 'failed', log = log || ? WHERE id = ?")
        .bind('timed out, pod stop requested\n', job.deploymentId).run();
    }
    await this.state.storage.deleteAll();
  }
}
