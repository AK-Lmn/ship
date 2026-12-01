# ship

ship.flisk.si: paste a GitHub repo (`owner/name`), get a public URL. A Cloudflare Worker starts a Fleet pod, clones the repo, runs `flisk up`, waits for the app to answer on port 3000, and shares that port.

Phase 1 only: no sign-in yet (fleet acts for `DEV_LOGIN`, local only), no cleanup cron, no Vite host rewrite.

## Run the tests

    bun test

## Deploy

    bunx wrangler@4 d1 create flisk-ship        # put the id in wrangler.toml
    bunx wrangler@4 d1 execute flisk-ship --remote --file schema.sql
    bunx wrangler@4 secret put FLEET_SERVICE_SECRET
    bunx wrangler@4 deploy

## App secrets

An app that needs an API key or an auth secret gets it from the project's secrets, not from the repo.

- `PUT /api/projects/<id>/secrets` with `{"NAME": "value", "OLD": null}` sets or removes values (owner only).
- `GET /api/projects/<id>/secrets` lists the names. Values are never sent back.

Values are sealed with AES-GCM under the `SECRETS_KEY` Worker secret before they are stored in D1. At deploy the job opens them, writes `$HOME/.ship.env` on the pod (mode 600), and the startup command loads that file before `flisk up`, so the values are in the app's environment after every wake-up too. The deployment log shows names only.

Setup, once: `bunx wrangler@4 secret put SECRETS_KEY` (32+ random characters) and `bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0004_project_secrets.sql`.
