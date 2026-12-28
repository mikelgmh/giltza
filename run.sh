#!/usr/bin/env bash
set -e

# Application directory: /app inside the image; the script's own directory
# anywhere else (local dev / live supervision tests).
if [ -d /app ]; then
  cd /app
else
  cd "$(dirname "$0")"
fi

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

# Privilege-drop launcher: `gosu app …` only when actually running as root
# with gosu + the app user present (the image); plain `env` otherwise
# (non-root local runs), which inherits the caller's HOME.
if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1 && id app >/dev/null 2>&1; then
  LAUNCH=(gosu app env HOME=/home/app)
else
  LAUNCH=(env)
fi

# Start Astro web server in background (critical for Ingress)
"${LAUNCH[@]}" bun run dist/server/entry.mjs &
WEB_PID=$!

# Start guest-link expiry cron in background (deactivates expired links)
"${LAUNCH[@]}" bun run src/cron.ts &
CRON_PID=$!

# ── T17/T18 supervision ────────────────────────────────────────────────────
# run.sh is PID 1 in the container: Docker / Home Assistant supervisor stop
# sends SIGTERM to it. Trap TERM/INT and forward TERM to BOTH children,
# then drain for a bounded grace before SIGKILL — previously there was no
# trap, so `docker stop` SIGKILLed mid-request once its own timeout hit.
# If either child exits unexpectedly, stop the sibling and exit non-zero
# with the child's failure code (a clean-but-unexpected exit 0 maps to 1:
# neither service is ever expected to exit on its own).
#
# Portable supervision without `wait -n` (bash < 4.3, e.g. macOS 3.2):
# poll both PIDs with kill -0 (bash reaps dead children and keeps their
# status for `wait`), and reap a child exactly once when it disappears.
# The signal path exits 0 once both children are gone (an operator asked
# for the stop); a child that already failed before the signal takes the
# unexpected-exit path instead.
set +e

SHUTDOWN_GRACE_SECONDS=8
shutdown_requested=0

forward_term() {
  kill -TERM "$WEB_PID" "$CRON_PID" 2>/dev/null || true
}

on_signal() {
  shutdown_requested=1
  forward_term
}
trap on_signal TERM INT

child_alive() {
  kill -0 "$1" 2>/dev/null
}

WEB_STATUS=""
CRON_STATUS=""
unexpected_status=0

while :; do
  if [ "$shutdown_requested" = "1" ]; then
    # Bounded drain: children already have TERM; SIGKILL whatever ignores
    # it once the grace expires, then reap both (no orphans).
    deadline=$((SECONDS + SHUTDOWN_GRACE_SECONDS))
    while { [ -z "$WEB_STATUS" ] && child_alive "$WEB_PID"; } || { [ -z "$CRON_STATUS" ] && child_alive "$CRON_PID"; }; do
      if [ "$SECONDS" -ge "$deadline" ]; then
        kill -KILL "$WEB_PID" "$CRON_PID" 2>/dev/null || true
        break
      fi
      sleep 0.5
    done
    if [ -z "$WEB_STATUS" ]; then wait "$WEB_PID" 2>/dev/null; WEB_STATUS=$?; fi
    if [ -z "$CRON_STATUS" ]; then wait "$CRON_PID" 2>/dev/null; CRON_STATUS=$?; fi
    echo "run.sh: shutdown complete (web=$WEB_STATUS cron=$CRON_STATUS)" >&2
    exit 0
  fi

  if [ -z "$WEB_STATUS" ] && ! child_alive "$WEB_PID"; then
    wait "$WEB_PID" 2>/dev/null; WEB_STATUS=$?
    echo "run.sh: web server exited ($WEB_STATUS); stopping cron" >&2
    unexpected_status=$WEB_STATUS
    break
  fi
  if [ -z "$CRON_STATUS" ] && ! child_alive "$CRON_PID"; then
    wait "$CRON_PID" 2>/dev/null; CRON_STATUS=$?
    echo "run.sh: cron exited ($CRON_STATUS); stopping web server" >&2
    unexpected_status=$CRON_STATUS
    break
  fi

  sleep 0.5
done

# Unexpected child exit: the dead child's code wins (0 → 1, see header),
# the sibling gets TERM plus the same bounded drain, then SIGKILL.
if [ "$unexpected_status" = "0" ]; then
  unexpected_status=1
fi
forward_term
deadline=$((SECONDS + SHUTDOWN_GRACE_SECONDS))
while child_alive "$WEB_PID" || child_alive "$CRON_PID"; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    kill -KILL "$WEB_PID" "$CRON_PID" 2>/dev/null || true
    break
  fi
  sleep 0.5
done
if [ -z "$WEB_STATUS" ]; then wait "$WEB_PID" 2>/dev/null; WEB_STATUS=$?; fi
if [ -z "$CRON_STATUS" ]; then wait "$CRON_PID" 2>/dev/null; CRON_STATUS=$?; fi
echo "run.sh: stopped after unexpected exit (web=$WEB_STATUS cron=$CRON_STATUS)" >&2
exit "$unexpected_status"
