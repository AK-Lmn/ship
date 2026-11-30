import { describe, expect, test } from 'bun:test';
import { deploy } from '../src/deploy.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

function setup(over) {
  const db = fakeD1();
  db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
  const fleet = fakeFleet(over);
  const deps = { db, fleet, deploymentId: 'd1', sleep: async () => {}, maxPolls: 3 };
  const row = () => db.raw.query("SELECT * FROM deployments WHERE id = 'd1'").get();
  return { fleet, deps, row };
}
const project = { owner: 'octo', repo: 'hello-world' };
const names = (fleet) => fleet.calls.map((c) => c[0]);

describe('deploy', () => {
  test('happy path: start, clone, up, health, share, live url', async () => {
    const { fleet, deps, row } = setup();
    const r = await deploy(project, deps);
    expect(r.url).toBe('https://app-3000.example.test');
    expect(names(fleet)).toEqual(['start', 'run', 'run', 'run', 'run', 'share']);
    const clone = fleet.calls[1][2];
    expect(clone).toContain("'https://github.com/octo/hello-world.git'");
    expect(row()).toMatchObject({ status: 'live', pod_id: 'pod1', url: 'https://app-3000.example.test' });
    expect(row().log).toContain('clone octo/hello-world');
    expect(names(fleet)).not.toContain('stop');
  });

  test('a failed clone stops the pod and records the error', async () => {
    const { fleet, deps, row } = setup({ run: (id, cmd) => ({ status: 200, data: { stdout: 'fatal: repository not found', exitCode: /git clone/.test(cmd) ? 128 : 0 }, error: null }) });
    await expect(deploy(project, deps)).rejects.toThrow(/clone failed/);
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
    expect(row().status).toBe('failed');
    expect(row().log).toContain('error: clone failed');
  });

  test('a health timeout stops the pod', async () => {
    const { fleet, deps, row } = setup({ run: (id, cmd) => ({ status: 200, data: { stdout: /curl/.test(cmd) ? '000' : '', exitCode: 0 }, error: null }) });
    await expect(deploy(project, deps)).rejects.toThrow(/timed out/);
    expect(fleet.calls.filter((c) => c[0] === 'run' && /curl/.test(c[2])).length).toBe(3);
    expect(names(fleet)).not.toContain('share');
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
    expect(row().status).toBe('failed');
  });

  test('a provider without public links (501) stops the pod', async () => {
    const { fleet, deps, row } = setup({ share: () => ({ status: 501, data: {}, error: 'fleet answered 501' }) });
    await expect(deploy(project, deps)).rejects.toThrow(/public link/);
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
    expect(row().status).toBe('failed');
  });

  test('a pod that never starts has nothing to stop', async () => {
    const { fleet, deps, row } = setup({ start: () => ({ status: 402, data: {}, error: 'no provider connected' }) });
    await expect(deploy(project, deps)).rejects.toThrow(/start pod failed/);
    expect(names(fleet)).toEqual(['start']);
    expect(row().status).toBe('failed');
  });

  test.each([
    ['x', "y'; touch /tmp/pwned; '"],
    ['a', 'b$(id)'],
    ['a', 'b`id`'],
    ['a', 'b c'],
    ['a', 'b\nc'],
    ['a', '..'],
    ['..', 'b'],
  ])('rejects shell-injection repo %j/%j before any pod starts', async (owner, repo) => {
    const { fleet, deps, row } = setup();
    await expect(deploy({ owner, repo }, deps)).rejects.toThrow(/invalid repo/);
    expect(fleet.calls).toEqual([]);
    expect(row().status).toBe('failed');
  });
});
