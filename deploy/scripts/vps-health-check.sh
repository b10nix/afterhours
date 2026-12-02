#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"

dc() {
  docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" "$@"
}

echo "=== Afterhours V2 VPS Health Check ==="
dc ps

echo ""
echo "--- Backend Health (/api/health/live & /api/health/ready) ---"
dc exec -T server wget -qO- http://127.0.0.1:3000/api/health/live && echo ""
dc exec -T server wget -qO- http://127.0.0.1:3000/api/health/ready && echo ""

echo ""
echo "--- Database & Redis ---"
dc exec -T db pg_isready -U "${POSTGRES_USER:-afterhours}" -d "${POSTGRES_DB:-afterhours_v2_live_test}"
dc exec -T redis redis-cli ping

echo ""
echo "--- bgutil-pot Provider ---"
dc exec -T bgutil-pot node -e "require('http').get('http://127.0.0.1:4416/ping', r => { console.log('bgutil-pot HTTP', r.statusCode); process.exit(r.statusCode === 200 ? 0 : 1); })"

echo ""
echo "--- Caddy Gateway & Recent TLS Logs ---"
dc exec -T gateway wget -qO- http://127.0.0.1:2019/config/ >/dev/null && echo "[OK] Caddy admin API responding"
dc logs --tail=15 gateway

echo ""
echo "--- FFmpeg Processes & Disk Usage ---"
dc exec -T server sh -c "ps aux | grep '[f]fmpeg' || echo 'No active ffmpeg processes'"
df -h "${REPO_ROOT}"
