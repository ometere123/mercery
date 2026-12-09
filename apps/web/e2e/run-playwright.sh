#!/bin/sh
set -eu

TEST_ROOT="${TMPDIR:-/tmp}/mercery-playwright-1.62.0"
PLAYWRIGHT_PATH="$TEST_ROOT/node_modules"
mkdir -p "$TEST_ROOT"

if ! NODE_PATH="$PLAYWRIGHT_PATH${NODE_PATH:+:$NODE_PATH}" node -e "require.resolve('playwright')" >/dev/null 2>&1; then
  npm install --prefix "$TEST_ROOT" --no-save --no-package-lock --ignore-scripts playwright@1.62.0
fi

export NODE_PATH="$PLAYWRIGHT_PATH${NODE_PATH:+:$NODE_PATH}"
node e2e/workspaces.spec.cjs
