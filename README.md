# ship

ship.flisk.si: paste a GitHub repo (`owner/name`), get a public URL. A Cloudflare Worker starts a Fleet pod, clones the repo, runs `flisk up`, waits for the app to answer on port 3000, and shares that port. A project can instead go to your own Sevalla account (see below).

Sign-in is GitHub through login.flisk.si. A deploy runs for the signed-in person. Not built yet: a cleanup cron, a Vite host rewrite.

## Run the tests

    bun test

## Deploy

    bunx wrangler@4 d1 create flisk-ship        # put the id in wrangler.toml
    bunx wrangler@4 d1 execute flisk-ship --remote --file schema.sql
    bunx wrangler@4 secret put FLEET_SERVICE_SECRET   # same value as fleet's service secret
    bunx wrangler@4 secret put SESSION_SECRET         # 32+ random characters, signs the session cookie
    bunx wrangler@4 secret put SECRETS_KEY            # 32+ random characters; changing it makes saved app secrets unreadable
    bunx wrangler@4 deploy

Without `SESSION_SECRET` sign-in shows "Sign-in is not set up on this copy of Ship yet." Without `SECRETS_KEY` saving secrets answers 503 (listing the names still works).

## App secrets

An app that needs an API key or an auth secret gets it from the project's secrets, not from the repo.

- `PUT /api/projects/<id>/secrets` with `{"NAME": "value", "OLD": null}` sets or removes values (owner only).
- `GET /api/projects/<id>/secrets` lists the names. Values are never sent back.

Values are sealed with AES-GCM under the `SECRETS_KEY` Worker secret before they are stored in D1. At deploy the job opens them, writes `$HOME/.ship.env` on the pod (mode 600), and the startup command loads that file before `flisk up`, so the values are in the app's environment after every wake-up too. The deployment log shows names only.

Setup, once: `bunx wrangler@4 secret put SECRETS_KEY` (32+ random characters) and `bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0004_project_secrets.sql`.

## Deploy to Sevalla (your own account)

Written from Sevalla's API spec (https://api.sevalla.com/v3/openapi.json) on 2026-12-11. Not tried on a real Sevalla account yet (Sevalla asks for a card).

A project can run on [Sevalla](https://sevalla.com) (Kinsta's PaaS) instead of a Fleet pod. Fleet pods stay the default and work as before.

- Sevalla builds the repo with its own builder: a `Dockerfile` if the repo has one, otherwise autodetect. It does **not** run `flisk up`.
- The app must listen on `$PORT` (Sevalla sets it, 8080 by default), not on 3000.
- The repo must be public (ship creates a `publicGit` app; there is no Sevalla GitHub OAuth here).
- It runs on your Sevalla account and bills there: Frankfurt, size S1 (0.5 CPU, 1 GB, $10 a month) when offered, otherwise Sevalla's default.

How it works:

- `PUT /api/keys/sevalla` with `{"key": "svl_..."}` saves your Sevalla API key. It is sealed with AES-GCM under `SECRETS_KEY` (per person) and is never sent back or logged. `GET /api/keys` says only whether one is saved. `DELETE /api/keys/sevalla` removes it, refused while a project still has a Sevalla app (ship needs the key to delete it). While you have Sevalla apps, a new key is saved only if it can reach each of them (`GET /applications/{id}`): a new key for the same account (rotation) works, a key for another account is refused (409), and so is any change while a Sevalla deploy is running.
- `POST /api/projects` with `{"repo": "owner/name", "target": "sevalla"}` (needs a saved key).
- The first deploy creates the app, sets the project's secrets as Sevalla secret runtime env vars, starts a deployment, waits for the build (up to about 13 minutes) and shows the `*.sevalla.app` address; `<slug>.app.flisk.si` forwards to it too. A failed first deploy deletes the new app. Later deploys reuse the app, update or add the secrets, remove the ones you deleted in ship (env vars you set on Sevalla yourself are left alone), and deploy again. Only one deploy per Sevalla project runs at a time; a second one gets 409.
- Deleting the project deletes the Sevalla app first; if that fails, or the key is gone, the project is kept so it can be retried.

Setup, once: `bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0005_sevalla_target.sql` (`SECRETS_KEY` must be set).
