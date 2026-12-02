#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"
TARGET_PORT="${PUBLIC_HTTPS_PORT:-8443}"

echo "=== Afterhours V2 VPS Preflight Check ==="
echo "Repo root:    ${REPO_ROOT}"
echo "Compose file: ${COMPOSE_FILE}"
echo "Project name: ${PROJECT_NAME}"
echo "Target port:  ${TARGET_PORT}/tcp"
echo ""

# 1. Docker & Compose availability
command -v docker >/dev/null 2>&1 || { echo "ERROR: docker is not installed."; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "ERROR: docker compose v2 is not available."; exit 1; }
echo "[OK] Docker: $(docker --version)"
echo "[OK] Compose: $(docker compose version)"

# 2. Check .env.vps
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: Environment file not found at ${ENV_FILE}"
  echo "       Copy deploy/.env.vps.example to ${ENV_FILE} and set real values."
  exit 1
fi

PERMS="$(stat -c '%a' "${ENV_FILE}" 2>/dev/null || stat -f '%Lp' "${ENV_FILE}" 2>/dev/null || echo 'unknown')"
if [[ "${PERMS}" != "600" && "${PERMS}" != "unknown" ]]; then
  echo "WARN: ${ENV_FILE} permissions are ${PERMS}; recommended: chmod 600 ${ENV_FILE}"
fi

if grep -qE "replace_with_" "${ENV_FILE}"; then
  echo "ERROR: ${ENV_FILE} still contains 'replace_with_' placeholder values."
  exit 1
fi
echo "[OK] Environment file present and placeholders replaced."

# 3. Check host port availability (never kill processes or touch x-ui)
echo ""
echo "--- Checking host listening ports ---"
if command -v ss >/dev/null 2>&1; then
  if ss -lntp | grep -E ":${TARGET_PORT}\b" >/dev/null 2>&1; then
    echo "ERROR: Host port ${TARGET_PORT}/tcp is already in use:"
    ss -lntp | grep -E ":${TARGET_PORT}\b"
    exit 1
  fi
  echo "[OK] Host port ${TARGET_PORT}/tcp is free locally."
  echo "Info: Existing x-ui / system ports (80, 443, 8080) will remain untouched:"
  ss -lntp | grep -E ":(80|443|8080)\b" || true
else
  echo "WARN: 'ss' not found; cannot verify host port ${TARGET_PORT} locally."
fi

# 4. Existing Docker containers & Compose project conflicts
echo ""
echo "--- Checking existing Docker containers ---"
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

# 5. Firewall status (read-only inspection)
echo ""
echo "--- Firewall status (read-only) ---"
if command -v ufw >/dev/null 2>&1; then
  ufw status 2>/dev/null || echo "Info: ufw status requires elevated privileges."
elif command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --list-ports 2>/dev/null || echo "Info: firewall-cmd requires elevated privileges."
else
  echo "Info: Neither ufw nor firewall-cmd detected; check iptables/nftables and cloud provider firewall manually."
fi

# 6. Validate rendered Compose config & ensure ports 80, 443, 8080 are NOT published
echo ""
echo "--- Validating Compose configuration ---"
RENDERED="$(docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" config)"
if echo "${RENDERED}" | grep -E "published: \"?(80|443|8080)\"?" >/dev/null 2>&1; then
  echo "ERROR: Rendered Compose config attempts to publish forbidden host port 80, 443, or 8080!"
  exit 1
fi
echo "[OK] Compose config valid; only host port ${TARGET_PORT} is published."
echo ""
echo "NOTE: Local port availability does NOT prove external ISP/cloud firewall reachability."
echo "      Test inbound TCP ${TARGET_PORT} from an external network before live testing."
