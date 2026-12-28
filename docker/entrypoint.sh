#!/bin/sh
set -e

# node writes the values as JSON, so none of them can add code to config.js
node -e '
  const { TWITCH_CLIENT_ID, PUBLIC_URL, SITE_DEFAULTS } = process.env;
  const config = { apiUrl: "same-origin" };
  if (TWITCH_CLIENT_ID) config.twitchClientId = TWITCH_CLIENT_ID;
  if (PUBLIC_URL) config.redirectUri = PUBLIC_URL.replace(/\/?$/, "/");
  if (SITE_DEFAULTS) {
    let prefs = null;
    try { prefs = JSON.parse(SITE_DEFAULTS); } catch {}
    if (prefs && typeof prefs === "object" && !Array.isArray(prefs)) config.defaultPrefs = prefs;
    else console.error("SITE_DEFAULTS ignored: it must be a JSON object, such as {\"lang\":\"en\"}");
  }
  require("fs").writeFileSync("/app/public/config.js", `window.TU_CONFIG = ${JSON.stringify(config)}\n`);
'

# only front.mjs is published: wrangler dev has local tools that must stay private
PORT=${PORT:-8787}
INNER_PORT=${INNER_PORT:-8786}
[ "$INNER_PORT" = "$PORT" ] && INNER_PORT=$((PORT + 1))
# a new secret on each start lets front.mjs run the scheduled task
CRON_SECRET=$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))')
export PORT INNER_PORT CRON_SECRET

set -- --config /app/wrangler.docker.toml --ip 127.0.0.1 --port "$INNER_PORT" \
  --persist-to /data --show-interactive-dev-session=false --log-level "${LOG_LEVEL:-warn}" \
  --var "CRON_SECRET:$CRON_SECRET"
[ -n "$ADMIN_TWITCH_IDS" ] && set -- "$@" --var "ADMIN_TWITCH_IDS:$ADMIN_TWITCH_IDS"
[ -n "$TWITCH_CLIENT_ID" ] && set -- "$@" --var "TWITCH_CLIENT_ID:$TWITCH_CLIENT_ID"
[ -n "$PUBLIC_URL" ] && set -- "$@" --var "SITE_ORIGINS:$(node -e 'try { process.stdout.write(new URL(process.env.PUBLIC_URL).origin) } catch {}')"

echo "Unblock: ${PUBLIC_URL:-http://localhost:$PORT}"
# the CLI itself: its wrapper keeps a second Node in memory
exec node /app/front.mjs node --no-warnings "$WRANGLER_CLI" dev "$@"
