# ship

ship.flisk.si: paste a GitHub repo (`owner/name`), get a public URL. A Cloudflare Worker starts a Fleet pod, clones the repo, runs `flisk up`, waits for the app to answer on port 3000, and shares that port.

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
