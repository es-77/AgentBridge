#!/bin/sh
# One step: installs Chrome Bridge's server and puts everything in place for your agents.
# See server/scripts/setup.mjs for what it does; flags: --yes, --no-others, --no-open.
set -e
cd "$(dirname "$0")/server"
if ! command -v node >/dev/null 2>&1; then
  echo "Chrome Bridge needs Node.js 18 or newer: https://nodejs.org (or: brew install node)"; exit 1
fi
npm install --no-fund --no-audit
exec node scripts/setup.mjs "$@"
