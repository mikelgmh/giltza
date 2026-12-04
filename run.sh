#!/usr/bin/env bash
set -e

cd /app

# In add-on mode, options live in /data/options.json (the Supervisor does NOT
# export them as env vars). Propagate the configured port so both the Astro
# web server (via the bun adapter's PORT support) and the bot use it.
if [ -n "${SUPERVISOR_TOKEN:-}" ] && [ -f /data/options.json ]; then
  OPTS_PORT="$(sed -n 's/.*"port"[[:space:]]*:[[:space:]]*"\?\([0-9]\+\)"\?.*/\1/p' /data/options.json | head -n 1)"
  if [ -n "${OPTS_PORT:-}" ]; then
    export PORT="$OPTS_PORT"
  fi
fi
export PORT="${PORT:-8099}"

# Start Astro web server in background (critical for Ingress)
bun run dist/server/entry.mjs &
WEB_PID=$!

# Start bot in background (may exit early if not configured; web must survive)
bun run src/bot.ts &
BOT_PID=$!

# If the web server dies, shut the bot down and exit with the web status.
wait $WEB_PID
WEB_STATUS=$?
kill $BOT_PID 2>/dev/null || true
wait $BOT_PID 2>/dev/null || true
exit $WEB_STATUS
