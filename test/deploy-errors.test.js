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

describe('deploy errors', () => {
  test('a clone failure says why: the error text from stderr is kept', async () => {
    const { deps, row } = setup({
      run: (id, cmd) => ({ status: 200, data: /git clone/.test(cmd) ? { stdout: '', stderr: 'fatal: repository not found', exitCode: 128 } : { stdout: '', exitCode: 0 }, error: null }),
    });
    await expect(deploy(project, deps)).rejects.toThrow(/clone failed: fatal: repository not found/);
    expect(row().log).toContain('fatal: repository not found');
  });

  test('a failed stop is retried once', async () => {
    let tries = 0;
    const { fleet, deps, row } = setup({
      run: (id, cmd) => ({ status: 200, data: /git clone/.test(cmd) ? { stdout: '', stderr: 'boom', exitCode: 1 } : { stdout: '', exitCode: 0 }, error: null }),
      stop: () => { tries++; return tries === 1 ? { status: 500, data: {}, error: 'fleet answered 500' } : { status: 200, data: {}, error: null }; },
    });
    await expect(deploy(project, deps)).rejects.toThrow(/clone failed/);
    expect(fleet.calls.filter((c) => c[0] === 'stop').length).toBe(2);
    expect(row().log).toContain('stop pod pod1: stopped');
  });

  test('a stop that keeps failing is recorded, not hidden', async () => {
    const { deps, row } = setup({
      run: (id, cmd) => ({ status: 200, data: /git clone/.test(cmd) ? { stdout: '', stderr: 'boom', exitCode: 1 } : { stdout: '', exitCode: 0 }, error: null }),
      stop: () => ({ status: 500, data: {}, error: 'fleet answered 500' }),
    });
    await expect(deploy(project, deps)).rejects.toThrow();
    expect(row().log).toContain('stop pod pod1: fleet answered 500');
  });
});
