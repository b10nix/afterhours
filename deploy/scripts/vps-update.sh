#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"

cd "${REPO_ROOT}"

echo "=== Afterhours V2 VPS Safe Update ==="

# 1. Refuse to proceed if local tracked files are dirty
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "ERROR: Local uncommitted changes detected on VPS. Aborting update."
  git status --short
  exit 1
fi

PREV_COMMIT="$(git rev-parse HEAD)"
echo "Current commit: ${PREV_COMMIT}"

# 2. Fetch and fast-forward pull only
git fetch --prune origin
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
git pull --ff-only origin "${CURRENT_BRANCH}"

NEW_COMMIT="$(git rev-parse HEAD)"
echo "Updated commit: ${NEW_COMMIT}"

# 3. Validate Compose configuration before touching containers
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  config >/dev/null
echo "[OK] Compose configuration validated."

# 4. Pre-update database backup (if db container is running)
if docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps --status running db | grep -q db; then
  "${SCRIPT_DIR}/vps-backup.sh"
fi

# 5. Rebuild and update only Afterhours services
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  up -d --build

# 6. Apply any pending migrations
echo "=== Applying pending TypeORM migrations ==="
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  exec -T server npx typeorm migration:run -d dist/database/data-source.js

# 7. Health verification
"${SCRIPT_DIR}/vps-health-check.sh"
echo ""
echo "Update complete (${PREV_COMMIT:0:7} -> ${NEW_COMMIT:0:7})."
