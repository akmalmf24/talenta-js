#!/usr/bin/env bash
# Run login.js as a real (non-headless) Chromium under a virtual X display,
# for headless VPS/servers that have no physical monitor.
#
# One-time setup on the VPS (Debian/Ubuntu):
#   sudo apt-get update && sudo apt-get install -y xvfb
#   npm install   # installs playwright + its own chromium runtime deps
#
# Usage:
#   ./run-headed-vps.sh

set -euo pipefail
cd "$(dirname "$0")"

export HEADED=true
exec xvfb-run -a --server-args="-screen 0 1280x800x24" node login.js
