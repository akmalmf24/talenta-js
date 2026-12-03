#!/usr/bin/env bash
# Container entrypoint. The Mekari login drives a real (non-headless) Chromium,
# so every command runs under a virtual X display (Xvfb) via xvfb-run.
set -e

mkdir -p "$(dirname "${DB_PATH:-/app/data/talenta.db}")" 2>/dev/null || true

run() { exec xvfb-run -a --server-args="-screen 0 1280x800x24" "$@"; }

case "$1" in
  scheduler|"")
    echo "Starting Talenta scheduler + admin panel..."
    run node src/index.js
    ;;
  clockin)
    echo "Clocking in..."
    run node src/cli.js clockin "${2:-}"
    ;;
  clockout)
    echo "Clocking out..."
    run node src/cli.js clockout "${2:-}"
    ;;
  bash|sh)
    exec /bin/bash
    ;;
  *)
    echo "Usage: entrypoint.sh {scheduler|clockin|clockout|bash}"
    exit 1
    ;;
esac
