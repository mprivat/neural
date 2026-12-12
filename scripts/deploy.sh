#!/bin/bash
# Deploy the current commit to another Mac over SSH and (re)start its service.
#
#   scripts/deploy.sh <host>          e.g. scripts/deploy.sh ground.local
#
# The host needs git, Node 22.18+ and the vault at the path in neural.config.json.
# Code travels by a direct git push to a checkout on the host, so nothing has
# to be published anywhere first. Only committed work is deployed.
set -euo pipefail

HOST="${1:?usage: scripts/deploy.sh <host>}"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
DIR='Repositories/neural'   # relative to the remote home folder

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Uncommitted changes are not deployed. Commit or stash them first." >&2
  exit 1
fi

echo "==> Preparing $HOST:~/$DIR"
ssh "$HOST" "mkdir -p ~/$DIR && cd ~/$DIR && { [ -d .git ] || git init -q -b $BRANCH; } && git config receive.denyCurrentBranch updateInstead"

echo "==> Pushing $BRANCH ($(git rev-parse --short HEAD))"
git push "ssh://$HOST/~/$DIR" "$BRANCH:$BRANCH"

echo "==> Installing, building and starting the service"
# A login shell, so the host's own PATH (where node lives) applies.
ssh "$HOST" "zsh -lc 'cd ~/$DIR && npm ci --no-audit --no-fund && npm run build && scripts/service.sh install && sleep 2 && scripts/service.sh status'"

echo "==> Done: http://$HOST:${NEURAL_PORT:-4747}"
