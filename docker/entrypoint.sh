#!/bin/bash
# Prepares the checkout in /app, then runs the server as the container's main process so that
# SIGTERM drains it cleanly and exit code 75 (update applied) reaches Docker's restart policy.
set -euo pipefail
cd /app

if [ ! -d .git ]; then
  echo "[entrypoint] First boot: cloning ${BITS_REPO_URL:?BITS_REPO_URL is not set}"
  (
    # Same approach as server/updates.ts: the token stays out of argv and .git/config.
    if [ -n "${GITHUB_TOKEN:-}" ]; then
      export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader
      GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0)"
      export GIT_CONFIG_VALUE_0
    fi
    GIT_TERMINAL_PROMPT=0 git clone --branch "${BITS_GIT_BRANCH:-main}" "$BITS_REPO_URL" .
  )
fi

# Catch up if an earlier install or build was interrupted. A normal update has already done both.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "[entrypoint] Installing dependencies"
  npm ci --include=dev --no-audit --no-fund
fi
if [ ! -f dist/index.html ] || [ .git/logs/HEAD -nt dist/index.html ]; then
  echo "[entrypoint] Building the web app"
  npm run build
fi

exec node --import tsx server/index.ts
