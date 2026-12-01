// App secrets: environment values an app needs at run time (an API key, an auth secret).
// Ship never stores them: they come with one deploy request, go straight to a file on that pod, and are dropped.
// Only their names are written to the deployment log.
export const NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const MAX_VALUE = 8192;
export const MAX_SECRETS = 50;

// Checks an optional {NAME: value} object. Returns an error string or null.
export function checkSecrets(body) {
  if (body === undefined) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'secrets must be an object of NAME: value';
  const entries = Object.entries(body);
  if (entries.length > MAX_SECRETS) return `at most ${MAX_SECRETS} secrets`;
  for (const [name, value] of entries) {
    if (!NAME.test(name)) return `${name.slice(0, 64)}: names are UPPER_CASE letters, digits and _`;
    if (typeof value !== 'string') return `${name}: the value must be a string`;
    if (value.length > MAX_VALUE) return `${name}: the value is longer than ${MAX_VALUE} characters`;
    if (/[\0\n\r]/.test(value)) return `${name}: the value cannot hold a line break`;
  }
  return null;
}

// The file the pod sources before `flisk up`: `export NAME='value'`, single quotes escaped, so no value runs as shell.
export const envFile = (secrets) => Object.entries(secrets)
  .filter(([name]) => NAME.test(name))
  .map(([name, value]) => `export ${name}='${String(value).replace(/'/g, `'\\''`)}'`)
  .join('\n') + '\n';
