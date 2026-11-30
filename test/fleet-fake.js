// A fleet client that records its calls. Override any method per test.
export function fakeFleet(over = {}) {
  const calls = [];
  const rec = (name, fn) => async (...a) => { calls.push([name, ...a]); return fn(...a); };
  const ok = (data = {}) => ({ status: 200, data, error: null });
  return {
    calls,
    start: rec('start', over.start || (() => ok({ id: 'pod1', provider: 'x' }))),
    run: rec('run', over.run || ((id, cmd) => ok({ stdout: /curl/.test(cmd) ? '200' : '', exitCode: 0 }))),
    write: rec('write', () => ok()),
    share: rec('share', over.share || (() => ok({ url: 'https://app-3000.example.test' }))),
    stop: rec('stop', over.stop || (() => ok())),
  };
}
