#!/bin/sh
set -eu

TEST_ROOT="${TMPDIR:-/tmp}/mercery-playwright-1.62.0"
PLAYWRIGHT_PATH="$TEST_ROOT/node_modules"
mkdir -p "$TEST_ROOT"

if ! NODE_PATH="$PLAYWRIGHT_PATH${NODE_PATH:+:$NODE_PATH}" node -e "require.resolve('playwright')" >/dev/null 2>&1; then
  npm install --prefix "$TEST_ROOT" --no-save --no-package-lock --ignore-scripts playwright@1.62.0
fi

export NODE_PATH="$PLAYWRIGHT_PATH${NODE_PATH:+:$NODE_PATH}"

if [ -z "${PLAYWRIGHT_EXECUTABLE_PATH:-}" ] && [ -x /usr/bin/chromium ]; then
  export PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/chromium
elif [ -z "${PLAYWRIGHT_EXECUTABLE_PATH:-}" ]; then
  export PLAYWRIGHT_BROWSERS_PATH="$TEST_ROOT/browsers"
  CHROMIUM_PATH="$(node -e "process.stdout.write(require('playwright').chromium.executablePath())")"
  if [ ! -x "$CHROMIUM_PATH" ]; then
    node "$PLAYWRIGHT_PATH/playwright/cli.js" install chromium
  fi
fi

node e2e/workspaces.spec.cjs
