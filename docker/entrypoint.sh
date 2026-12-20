#!/bin/bash
# Prepares the checkout in /app, then runs the server as the container's main process so that
# SIGTERM drains it cleanly and exit code 75 (update applied) reaches Docker's restart policy.
#
# /app belongs to this script and server/updates.ts: edits made by hand in there are discarded.
# Every step can be killed at any point and is repaired on the next start.
set -euo pipefail
cd /app

if [ ! -d .git ]; then
  echo "[entrypoint] First boot: cloning ${BITS_REPO_URL:?BITS_REPO_URL is not set}"
  find . -mindepth 1 -delete
  (
    # Same approach as server/updates.ts: the token stays out of argv and .git/config.
    if [ -n "${GITHUB_TOKEN:-}" ]; then
      export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader
      GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0)"
      export GIT_CONFIG_VALUE_0
    fi
    GIT_TERMINAL_PROMPT=0 git clone --no-checkout --branch "${BITS_GIT_BRANCH:-main}" "$BITS_REPO_URL" .clone
  )
  mv .clone/.git .git # only a finished clone gets the name checked above
  rmdir .clone
fi

# Written by server/updates.ts (markUpdate) and removed once the server is listening.
marker=.git/bits-update
state='' previous=''
if [ -f "$marker" ]; then read -r state previous < "$marker" || true; fi
if [ "$state" = trial ]; then
  # First start of a new version. If it dies before it is up, the next start goes back.
  echo "applying $previous" > "$marker.tmp" && mv "$marker.tmp" "$marker"
elif [ "$state" = applying ]; then
  echo "[entrypoint] The last update was interrupted or did not start. Going back to $previous"
  rm -f .git/index.lock
  git reset -q --hard "$previous"
  rm -rf dist
fi

# Finish a checkout or pull that was cut short.
if [ -f .git/index.lock ] || [ -n "$(git status --porcelain)" ]; then
  echo "[entrypoint] Restoring the checkout to $(git rev-parse --short HEAD)"
  rm -f .git/index.lock
  git reset -q --hard HEAD
  git clean -fdq
fi

if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "[entrypoint] Installing dependencies"
  npm ci --include=dev --no-audit --no-fund
fi

# VITE_* settings are compiled into the web app, so a change in .env needs a new build.
vite_env=$(env | grep '^VITE_' | sort | sha256sum || true)
if [ ! -f dist/index.html ] || [ .git/logs/HEAD -nt dist/index.html ] \
  || [ "$vite_env" != "$(cat .git/bits-vite-env 2>/dev/null)" ]; then
  echo "[entrypoint] Building the web app"
  npm run build
  echo "$vite_env" > .git/bits-vite-env
fi

if [ "$state" = applying ]; then rm -f "$marker"; fi

exec node --import tsx server/index.ts
