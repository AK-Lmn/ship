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

An app that needs an API key or an auth secret gets it with the deploy, not from the repo.

`POST /api/projects/<id>/deploy` with `{"secrets": {"NAME": "value"}}` (optional, owner only).

Ship never stores the values: not in D1, not in the deploy job's storage. The job writes them to `$HOME/.ship.env` on the new pod (mode 600, sent as base64 so no value can break the command) and drops them. The startup command loads that file before `flisk up`, so the values are back after every wake-up. The deployment log shows names only. A deploy to a new pod needs the values again.
