#!/usr/bin/env bash
set -e

cd /app

# In add-on mode, options live in /data/options.json (the Supervisor does NOT
# export them as env vars). Propagate the configured port so the Astro
# web server (via the bun adapter's PORT support) uses it.
if [ -n "${SUPERVISOR_TOKEN:-}" ] && [ -f /data/options.json ]; then
  OPTS_PORT="$(sed -n 's/.*"port"[[:space:]]*:[[:space:]]*"\?\([0-9]\+\)"\?.*/\1/p' /data/options.json | head -n 1)"
  if [ -n "${OPTS_PORT:-}" ]; then
    export PORT="$OPTS_PORT"
  fi
fi
export PORT="${PORT:-8099}"

# M6: loud fail-fast when the dev admin bypass is armed in production.
if [ "${ALLOW_DEV_ADMIN:-}" = "1" ] && [ "${NODE_ENV:-}" = "production" ]; then
  echo "FATAL: ALLOW_DEV_ADMIN=1 is set while NODE_ENV=production. Unset it — the dev admin bypass is disabled in production." >&2
  exit 1
fi

# M9: plain HTTP exposes slugs, device keys, guest passwords, the admin
# session cookie and guest GPS coordinates. Warn loudly unless the public URL
# is https (TLS-terminating reverse proxy in front).
if [ "${EXTERNAL_URL:-}" != "https://"* ]; then
  echo "WARNING: EXTERNAL_URL is not an https URL — traffic (guest links, device keys, admin session) travels in cleartext. Put a TLS reverse proxy (Caddy, Nginx, Cloudflare Tunnel) in front of any publicly reachable install; plain http is LAN-only." >&2
fi

# L1: fix ownership of the persistent volumes, then drop privileges. Fresh
# named volumes inherit the image's app-owned /app/data; pre-existing
# root-owned volumes (and the /data add-on bind) are chowned here while we
# are still root. Processes below run as `app` (uid 10001).
mkdir -p /app/data /data 2>/dev/null || true
chown -R app:app /app/data 2>/dev/null || true
if [ -w /data ] || [ "$(id -u)" = "0" ]; then
  chown app:app /data 2>/dev/null || true
  # Pre-hardening installs (<=v2.12) ran as root, leaving root-owned sqlite
  # files behind. The server now runs as `app`: without owning these files
  # every write fails ("readonly database") and the boot ALTERs are skipped,
  # e.g. the missing guest_entities.reset_policy column. Only sqlite files —
  # never touch /data/options.json (Supervisor-owned).
  chown app:app /data/*.sqlite* /data/*.db* /data/*.sqlite3* 2>/dev/null || true
fi

# Start Astro web server in background (critical for Ingress)
gosu app env HOME=/home/app bun run dist/server/entry.mjs &
WEB_PID=$!

# Start guest-link expiry cron in background (deactivates expired links)
gosu app env HOME=/home/app bun run src/cron.ts &
CRON_PID=$!

# If the web server dies, shut the cron down and exit with the web status.
wait $WEB_PID
WEB_STATUS=$?
kill $CRON_PID 2>/dev/null || true
wait $CRON_PID 2>/dev/null || true
exit $WEB_STATUS
