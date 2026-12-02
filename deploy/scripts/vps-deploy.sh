#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"

"${SCRIPT_DIR}/vps-preflight.sh"

echo ""
echo "=== Building and starting ${PROJECT_NAME} ==="
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  up -d --build

echo ""
echo "=== Waiting for server health before running migrations ==="
for i in $(seq 1 30); do
  if docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" exec -T server wget -qO- http://127.0.0.1:3000/api/health/live >/dev/null 2>&1; then
    echo "[OK] Server process is live."
    break
  fi
  sleep 2
done

echo ""
echo "=== Checking & applying pending TypeORM migrations ==="
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  exec -T server npx typeorm migration:run -d dist/database/data-source.js

echo ""
"${SCRIPT_DIR}/vps-health-check.sh"
