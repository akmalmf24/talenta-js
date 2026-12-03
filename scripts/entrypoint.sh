#!/usr/bin/env bash
# Container entrypoint. The Mekari login drives a real (non-headless) Chromium,
# which needs an X display. We start a virtual display (Xvfb) in the background
# and point DISPLAY at it, instead of wrapping the long-running process in
# xvfb-run — xvfb-run is meant for one-shot commands and hangs when it wraps a
# forever-running server (it waits for Xvfb to be "ready" and never execs it).
set -e

mkdir -p "$(dirname "${DB_PATH:-/app/data/talenta.db}")" 2>/dev/null || true

DISPLAY_NUM="${DISPLAY_NUM:-99}"

start_xvfb() {
  # Remove any stale lock from a previous container start, then launch Xvfb
  # detached. Chromium (via Playwright) finds it through DISPLAY.
  rm -f "/tmp/.X${DISPLAY_NUM}-lock" 2>/dev/null || true
  Xvfb ":${DISPLAY_NUM}" -screen 0 1280x800x24 -ac -nolisten tcp >/tmp/xvfb.log 2>&1 &
  export DISPLAY=":${DISPLAY_NUM}"
}

case "$1" in
  scheduler|"")
    echo "Starting Talenta scheduler + admin panel..."
    start_xvfb
    exec node src/index.js
    ;;
  clockin)
    echo "Clocking in..."
    start_xvfb
    exec node src/cli.js clockin "${2:-}"
    ;;
  clockout)
    echo "Clocking out..."
    start_xvfb
    exec node src/cli.js clockout "${2:-}"
    ;;
  bash|sh)
    exec /bin/bash
    ;;
  *)
    echo "Usage: entrypoint.sh {scheduler|clockin|clockout|bash}"
    exit 1
    ;;
esac
