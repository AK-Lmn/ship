# flisk-sh/ship

ship.flisk.si: a Cloudflare Worker (bun, plain JS ESM, no build step). Run the tests with `bun test`.

## Conventions

- `src/worker.js` only re-exports `src/index.js`; helpers for tests are exported from index.js.
- All Fleet traffic goes through `fleetClient(env, login, fetchImpl)` in `src/fleet.js`. `FLEET_SERVICE_SECRET` stays server-side; `x-on-behalf-of` comes only from an authenticated login.
- Never put unvalidated input in a shell command. Repo names pass `parseRepo` (`src/validate.js`) and `deploy` checks them again.
- `deploy()` takes injected `db`, `fleet`, `sleep`; it records every step in the deployment row and stops the pod on failure.
- Tests: `bun:test`, no mock library. `test/d1.js` is D1 over bun:sqlite using the real `schema.sql`; `test/fleet-fake.js` is a recording fleet client.
- `schema.sql` is idempotent (`IF NOT EXISTS`). No secrets in wrangler.toml.
