import { describe, expect, test } from 'bun:test';
import { handle } from '../src/index.js';
import { deploy } from '../src/deploy.js';
import { parseRepo } from '../src/validate.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

const req = (path, body, method = body ? 'POST' : 'GET') => new Request(`https://ship.test${path}`, { method, body: body ? JSON.stringify(body) : undefined });
const fast = { sleep: async () => {}, maxPolls: 2 };

describe('parseRepo', () => {
  test.each(['octo/hello', 'a-b/c.d_e', 'A1/x'])('accepts %s', (v) => expect(parseRepo(v)).not.toBeNull());
  test.each(['', 'octo', '-a/b', 'a/b/c', 'a/.', 'a/..', "a/b'", 'a/b;ls', 'a/b$x', 'a/b c', 'a/b.git', 'a_b/c', null, 42])('refuses %j', (v) => expect(parseRepo(v)).toBeNull());
});

describe('routes', () => {
  test('create a project, deploy it, read the deployment', async () => {
    const env = { DB: fakeD1(), DEV_LOGIN: 'octo' };
    const fleet = fakeFleet();
    const p = await handle(req('/api/projects', { repo: 'octo/hello' }), env, {});
    expect(p.status).toBe(201);
    const { id } = await p.json();
    // Run the job inline here; in production it runs in the DeployJob Durable Object.
    const startJob = ({ project, deploymentId }) => deploy(project, { db: env.DB, fleet, deploymentId, ...fast });
    const d = await handle(req(`/api/projects/${id}/deploy`, {}), env, { startJob });
    expect(d.status).toBe(202);
    const dep = await (await handle(req(`/api/deployments/${(await d.json()).id}`), env, {})).json();
    expect(dep).toMatchObject({ status: 'live', url: 'https://app-3000.example.test' });
    expect(dep.log).toContain('live at');
  });

  test('refuses a bad repo, a missing sign-in, and unknown ids', async () => {
    const env = { DB: fakeD1() };
    expect((await handle(req('/api/projects', { repo: 'a/b;ls' }), env, {})).status).toBe(400);
    const { id } = await (await handle(req('/api/projects', { repo: 'octo/hello' }), env, {})).json();
    expect((await handle(req(`/api/projects/${id}/deploy`, {}), env, {})).status).toBe(401);
    expect((await handle(req('/api/deployments/0000000000000000'), env, {})).status).toBe(404);
    expect((await handle(req('/api/deployments/x'), env, {})).status).toBe(404);
  });

  test('serves the page', async () => {
    const res = await handle(req('/'), { DB: fakeD1() }, {});
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Deploy');
  });
});
