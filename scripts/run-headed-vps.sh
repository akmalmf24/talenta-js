#!/usr/bin/env bash
# Run the bot directly on a displayless VPS (no Docker). Launches the real
# Chromium login under a virtual X display.
#
# One-time setup (Debian/Ubuntu):
#   sudo apt-get update && sudo apt-get install -y xvfb
#   npm install            # installs deps + downloads Chromium
#
# Usage: ./scripts/run-headed-vps.sh
set -euo pipefail
cd "$(dirname "$0")/.."

exec xvfb-run -a --server-args="-screen 0 1280x800x24" node src/index.js
