#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"
if [[ -z "${PUBLIC_HTTPS_PORT:-}" && -f "${ENV_FILE}" ]]; then
  ENV_PORT="$(grep -E '^PUBLIC_HTTPS_PORT=' "${ENV_FILE}" | tail -n 1 | cut -d '=' -f2- | tr -d '\r"' | xargs || true)"
  if [[ -n "${ENV_PORT}" ]]; then
    PUBLIC_HTTPS_PORT="${ENV_PORT}"
  fi
fi
TARGET_PORT="${PUBLIC_HTTPS_PORT:-443}"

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
is_expected_gateway_port_owner() {
  local port="$1"
  local ss_matches="$2"

  # Reject immediately if any listener on TARGET_PORT explicitly belongs to a non-Docker process
  local non_docker_lines
  non_docker_lines="$(printf '%s\n' "${ss_matches}" | grep -E 'users:\(\("' | grep -Ev 'users:\(\("(docker-proxy|dockerd|rootlesskit)"' || true)"
  if [[ -n "${non_docker_lines}" ]]; then
    return 1
  fi

  local expected_ids
  expected_ids="$(docker ps \
    --filter "status=running" \
    --filter "label=com.docker.compose.project=${PROJECT_NAME}" \
    --filter "label=com.docker.compose.service=gateway" \
    --filter "publish=${port}" \
    --format '{{.ID}}' 2>/dev/null || true)"

  if [[ -z "${expected_ids}" ]]; then
    return 1
  fi

  local all_publishing_ids
  all_publishing_ids="$(docker ps \
    --filter "status=running" \
    --filter "publish=${port}" \
    --format '{{.ID}}' 2>/dev/null || true)"

  # Every running Docker container publishing TARGET_PORT must belong to expected gateway
  local cid
  while IFS= read -r cid; do
    [[ -z "${cid}" ]] && continue
    if ! printf '%s\n' "${expected_ids}" | grep -Fxq "${cid}"; then
      return 1
    fi
  done <<< "${all_publishing_ids}"

  return 0
}

if command -v ss >/dev/null 2>&1; then
  SS_PORT_MATCHES="$(ss -lntp | grep -E ":${TARGET_PORT}\b" || true)"
  if [[ -n "${SS_PORT_MATCHES}" ]]; then
    if is_expected_gateway_port_owner "${TARGET_PORT}" "${SS_PORT_MATCHES}"; then
      GATEWAY_NAMES="$(docker ps \
        --filter "status=running" \
        --filter "label=com.docker.compose.project=${PROJECT_NAME}" \
        --filter "label=com.docker.compose.service=gateway" \
        --filter "publish=${TARGET_PORT}" \
        --format '{{.Names}}' 2>/dev/null | tr '\n' ' ' | sed 's/ *$//')"
      echo "[OK] Host port ${TARGET_PORT}/tcp is already published by expected ${PROJECT_NAME} gateway (${GATEWAY_NAMES}); keeping existing gateway for in-place update."
    else
      echo "ERROR: Host port ${TARGET_PORT}/tcp is already in use by an unexpected process or container:"
      printf '%s\n' "${SS_PORT_MATCHES}"
      exit 1
    fi
  else
    echo "[OK] Host port ${TARGET_PORT}/tcp is free locally."
  fi
  echo "Info: Existing unrelated system ports (80, 8080) remain untouched:"
  ss -lntp | grep -E ":(80|8080)\b" || true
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

# 6. Validate rendered Compose config & ensure ports 80 and 8080 are NOT published
echo ""
echo "--- Validating Compose configuration ---"
RENDERED="$(docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" config)"
if echo "${RENDERED}" | grep -E "published: \"?(80|8080)\"?" >/dev/null 2>&1; then
  echo "ERROR: Rendered Compose config attempts to publish forbidden host port 80 or 8080!"
  exit 1
fi
if ! echo "${RENDERED}" | grep -E "published: \"?${TARGET_PORT}\"?" >/dev/null 2>&1; then
  echo "ERROR: Rendered Compose config does not publish expected host port ${TARGET_PORT}!"
  exit 1
fi
echo "[OK] Compose config valid; only host port ${TARGET_PORT} is published."
echo ""
echo "NOTE: Local port availability does NOT prove external ISP/cloud firewall reachability."
echo "      Test inbound TCP ${TARGET_PORT} from an external network before live testing."
