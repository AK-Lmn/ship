import { describe, expect, test } from 'bun:test';
import { buildStatusCommand, deploy, jekyllBuildCommand, serveSiteCommand, siteKindCommand, startBuildCommand } from '../src/deploy.js';
import { fakeD1 } from './d1.js';
import { fakeFleet } from './fleet-fake.js';

function setup(kind) {
  const db = fakeD1();
  db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
  const fleet = fakeFleet({
    run: (id, cmd) => {
      if (cmd === siteKindCommand()) return { status: 200, data: { stdout: kind, exitCode: 0 }, error: null };
      if (cmd === buildStatusCommand()) return { status: 200, data: { stdout: 'DONE:0\nbuilt', exitCode: 0 }, error: null };
      if (/curl/.test(cmd)) return { status: 200, data: { stdout: '200', exitCode: 0 }, error: null };
      return { status: 200, data: { stdout: '', exitCode: 0 }, error: null };
    },
  });
  const deps = { db, fleet, deploymentId: 'd1', sleep: async () => {}, maxPolls: 3 };
  const row = () => db.raw.query("SELECT * FROM deployments WHERE id = 'd1'").get();
  return { fleet, deps, row };
}
const project = { owner: 'odykyi', repo: 'agentic-comparison' };
const runs = (fleet) => fleet.calls.filter((c) => c[0] === 'run').map((c) => c[2]);

describe('static site (jekyll) deploy', () => {
  test('builds with the base path cleared and serves _site instead of flisk up', async () => {
    const { fleet, deps, row } = setup('jekyll');
    await deploy(project, deps);
    const cmds = runs(fleet);
    expect(cmds).toContain(startBuildCommand());
    expect(atob(startBuildCommand().match(/echo (\S+) \|/)[1])).toContain(jekyllBuildCommand());
    expect(cmds).toContain(serveSiteCommand());
    expect(cmds.some((c) => /flisk up/.test(c) && !/serve|_site/.test(c))).toBe(false);
    expect(jekyllBuildCommand()).toContain('--baseurl ""');
    expect(row().log).toContain('build jekyll site');
  });

  test('the share call wakes the same serve command, not flisk up', async () => {
    const { fleet, deps } = setup('jekyll');
    await deploy(project, deps);
    const share = fleet.calls.find((c) => c[0] === 'share');
    expect(share[3]).toBe(serveSiteCommand());
  });

  test('a repo without _config.yml still uses flisk up', async () => {
    const { fleet, deps } = setup('none');
    await deploy(project, deps);
    expect(runs(fleet).some((c) => /flisk up/.test(c))).toBe(true);
    expect(runs(fleet)).not.toContain(startBuildCommand());
  });

  test('a failed jekyll build stops the pod and says why', async () => {
    const db = fakeD1();
    db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
    const fleet = fakeFleet({
      run: (id, cmd) => {
        if (cmd === siteKindCommand()) return { status: 200, data: { stdout: 'jekyll', exitCode: 0 }, error: null };
        if (cmd === buildStatusCommand()) return { status: 200, data: { stdout: 'DONE:1\nGem::LoadError: sassc', exitCode: 0 }, error: null };
        return { status: 200, data: { stdout: '', exitCode: 0 }, error: null };
      },
    });
    await expect(deploy(project, { db, fleet, deploymentId: 'd1', sleep: async () => {}, maxPolls: 3 })).rejects.toThrow(/jekyll build failed: Gem::LoadError/);
    expect(fleet.calls.at(-1)).toEqual(['stop', 'pod1']);
  });

  test('a build that never finishes fails instead of hanging, and each call stays short', async () => {
    const db = fakeD1();
    db.raw.run("INSERT INTO deployments (id, project_id, status, log, created_at) VALUES ('d1', 'p1', 'queued', '', 'now')");
    const fleet = fakeFleet({
      run: (id, cmd) => ({ status: 200, data: { stdout: cmd === siteKindCommand() ? 'jekyll' : cmd === buildStatusCommand() ? 'RUNNING' : '', exitCode: 0 }, error: null }),
    });
    await expect(deploy(project, { db, fleet, deploymentId: 'd1', sleep: async () => {}, maxPolls: 3, buildPolls: 4 })).rejects.toThrow(/did not finish/);
    expect(fleet.calls.filter((c) => c[1] === 'pod1' && c[3] > 300)).toEqual([]);
  });
});
