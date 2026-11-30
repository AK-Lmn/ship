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
