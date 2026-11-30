// ship's view of fleet.flisk.si, adapted from flisk-sh/chat src/fleet.js.
// The service secret stays on the server; x-on-behalf-of is only ever set from an authenticated login.
const ROUTES = {
  pod_create: ['POST', '/v1/pods'],
  pod_run: ['POST', '/v1/pods/{id}/run'],
  pod_write_file: ['PUT', '/v1/pods/{id}/files'],
  pod_stop: ['DELETE', '/v1/pods/{id}'],
};

function route(action, id) {
  const [method, path] = ROUTES[action];
  return [method, path.replace('{id}', () => encodeURIComponent(id))];
}

export function fleetClient(env, login, fetchImpl = fetch) {
  const base = (env.FLEET_URL || 'https://fleet.flisk.si').replace(/\/$/, '');
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${env.FLEET_SERVICE_SECRET}`, 'x-on-behalf-of': login, 'content-type': 'application/json', 'user-agent': 'flisk-ship' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, error: res.status >= 400 ? data.error || `fleet answered ${res.status}` : null };
  };
  return {
    start: async (order = []) => call(...route('pod_create'), { cpu: 2, ram: 4, public: true, ...(order.length ? { order } : {}) }),
    run: async (id, command, timeout = 60) => call(...route('pod_run', id), { command, timeout }),
    write: async (id, path, content) => call(...route('pod_write_file', id), { path, content }),
    // A 501 means the provider cannot give a port a public URL.
    share: async (id, port, startup) => call('POST', `/v1/pods/${encodeURIComponent(id)}/public`, { port, startup }),
    stop: async (id) => call(...route('pod_stop', id)),
  };
}
