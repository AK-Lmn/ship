#!/usr/bin/env bash
# Runbook: give ship its own Fleet service secret. Nobody sees or types the value.
# Needs: wrangler logged in (bunx wrangler@4 whoami), the fleet repo checked out at $FLEET_DIR with the
# per-site secrets change (SERVICE_SECRET_<NAME>) deployed.
set -euo pipefail
FLEET_DIR="${FLEET_DIR:?set FLEET_DIR to your flisk-sh/fleet checkout}"
SHIP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
secret="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48)"
[ "${#secret}" -ge 32 ] || { echo "could not generate a secret" >&2; exit 1; }
printf %s "$secret" | (cd "$FLEET_DIR" && bunx wrangler@4 secret put SERVICE_SECRET_SHIP >/dev/null)
printf %s "$secret" | (cd "$SHIP_DIR" && bunx wrangler@4 secret put FLEET_SERVICE_SECRET >/dev/null)
unset secret
echo "linked: fleet SERVICE_SECRET_SHIP and ship FLEET_SERVICE_SECRET now hold the same new value."
echo "Rotate any time by running this again."
