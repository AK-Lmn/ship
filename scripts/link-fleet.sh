#!/usr/bin/env bash
# Runbook: give any site its own Fleet service secret. Nobody sees or types the value.
# Usage: link-fleet.sh <NAME> [SITE_DIR] [SITE_VAR]
#   NAME      the site, e.g. SHIP  -> Fleet gets SERVICE_SECRET_SHIP
#   SITE_DIR  the site's Worker folder (default: this repo)
#   SITE_VAR  the secret name on the site (default: FLEET_SERVICE_SECRET)
# Needs wrangler logged in and FLEET_DIR pointing at a flisk-sh/fleet checkout (fleet#153 or later).
set -euo pipefail
NAME="${1:?site name, e.g. SHIP}"
SITE_DIR="${2:-$(cd "$(dirname "$0")/.." && pwd)}"
SITE_VAR="${3:-FLEET_SERVICE_SECRET}"
FLEET_DIR="${FLEET_DIR:?set FLEET_DIR to your flisk-sh/fleet checkout}"
[[ "$NAME" =~ ^[A-Z0-9_]+$ ]] || { echo "NAME must be upper case letters, digits, _" >&2; exit 1; }
secret="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48)"
[ "${#secret}" -ge 32 ] || { echo "could not generate a secret" >&2; exit 1; }
printf %s "$secret" | (cd "$FLEET_DIR" && bunx wrangler@4 secret put "SERVICE_SECRET_$NAME" >/dev/null)
printf %s "$secret" | (cd "$SITE_DIR" && bunx wrangler@4 secret put "$SITE_VAR" >/dev/null)
unset secret
echo "linked: fleet SERVICE_SECRET_$NAME and $SITE_VAR on $SITE_DIR now hold the same new value."
