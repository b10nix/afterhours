#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
PREFLIGHT_SCRIPT="${SCRIPT_DIR}/vps-preflight.sh"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

MOCK_BIN="${TMP_DIR}/bin"
mkdir -p "${MOCK_BIN}"

ENV_FILE="${TMP_DIR}/.env.vps"
cat > "${ENV_FILE}" <<'EOF'
DOMAIN=afterhoursfm.app
ACME_EMAIL=test@example.com
CF_API_TOKEN=dummy_token_for_test
POSTGRES_PASSWORD=dummy_pg_password
PUBLIC_HTTPS_PORT=8443
EOF
chmod 600 "${ENV_FILE}"

DOCKER_CALLS_LOG="${TMP_DIR}/docker_calls.log"

cat > "${MOCK_BIN}/ss" <<'EOF'
#!/usr/bin/env bash
printf '%b\n' "${MOCK_SS_OUTPUT:-}"
EOF
chmod +x "${MOCK_BIN}/ss"

cat > "${MOCK_BIN}/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "${DOCKER_CALLS_LOG}"
if [[ "${1:-}" == "--version" ]]; then
  echo "Docker version 27.0.0, build test"
  exit 0
fi
if [[ "${1:-}" == "compose" && "${2:-}" == "version" ]]; then
  echo "Docker Compose version v2.29.0"
  exit 0
fi
if [[ "${1:-}" == "compose" ]]; then
  if [[ "$*" == *" config"* ]]; then
    printf '%b\n' "${MOCK_COMPOSE_RENDERED:-services:\n  gateway:\n    ports:\n      - published: \"8443\"\n}"
    exit 0
  fi
  exit 0
fi
if [[ "${1:-}" == "ps" ]]; then
  if [[ "$*" == *"table {{.Names}}"* ]]; then
    echo "NAMES   STATUS   PORTS"
    echo "afterhours-live-test-gateway-1   Up 2 hours   0.0.0.0:8443->443/tcp"
    exit 0
  fi
  if [[ "$*" == *"label=com.docker.compose.project=afterhours-live-test"* && "$*" == *"label=com.docker.compose.service=gateway"* && "$*" == *"publish=8443"* ]]; then
    if [[ "$*" == *"{{.Names}}"* ]]; then
      printf '%b\n' "${MOCK_EXPECTED_GATEWAY_NAMES:-}"
    else
      printf '%b\n' "${MOCK_EXPECTED_GATEWAY_IDS:-}"
    fi
    exit 0
  fi
  if [[ "$*" == *"publish=8443"* ]]; then
    printf '%b\n' "${MOCK_ALL_PUBLISHING_IDS:-}"
    exit 0
  fi
  exit 0
fi
exit 0
EOF
chmod +x "${MOCK_BIN}/docker"

PASS_COUNT=0
FAIL_COUNT=0

run_case() {
  local name="$1"
  local expected_exit="$2"
  shift 2

  : > "${DOCKER_CALLS_LOG}"
  set +e
  local output
  output="$(PATH="${MOCK_BIN}:${PATH}" ENV_FILE="${ENV_FILE}" DOCKER_CALLS_LOG="${DOCKER_CALLS_LOG}" "$@" bash "${PREFLIGHT_SCRIPT}" 2>&1)"
  local actual_exit=$?
  set -e

  if [[ "${actual_exit}" -ne "${expected_exit}" ]]; then
    echo "[FAIL] ${name}: expected exit ${expected_exit}, got ${actual_exit}"
    echo "${output}"
    FAIL_COUNT=$((FAIL_COUNT + 1))
    return 1
  fi

  # Ensure preflight never calls stop/kill/rm/down on any container
  if grep -E "(^| )(stop|kill|rm|down)( |$)" "${DOCKER_CALLS_LOG}" >/dev/null 2>&1; then
    echo "[FAIL] ${name}: preflight invoked destructive docker command:"
    cat "${DOCKER_CALLS_LOG}"
    FAIL_COUNT=$((FAIL_COUNT + 1))
    return 1
  fi

  echo "[PASS] ${name}"
  PASS_COUNT=$((PASS_COUNT + 1))
}

# Case 1: Port 8443 completely free
run_case "port 8443 free" 0 \
  env MOCK_SS_OUTPUT='LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("x-ui",pid=100,fd=1))'

# Case 2: Port 8443 owned by expected afterhours-live-test gateway container
run_case "port 8443 owned by expected gateway" 0 \
  env MOCK_SS_OUTPUT='LISTEN 0 4096 0.0.0.0:8443 0.0.0.0:* users:(("docker-proxy",pid=200,fd=4))' \
      MOCK_EXPECTED_GATEWAY_IDS='abc123gateway' \
      MOCK_EXPECTED_GATEWAY_NAMES='afterhours-live-test-gateway-1' \
      MOCK_ALL_PUBLISHING_IDS='abc123gateway'

# Case 3: Port 8443 occupied by an unrelated host process (nginx)
run_case "port 8443 occupied by unrelated host process" 1 \
  env MOCK_SS_OUTPUT='LISTEN 0 4096 0.0.0.0:8443 0.0.0.0:* users:(("nginx",pid=300,fd=5))' \
      MOCK_EXPECTED_GATEWAY_IDS='' \
      MOCK_ALL_PUBLISHING_IDS=''

# Case 4: Port 8443 occupied by a different Docker container
run_case "port 8443 occupied by another docker container" 1 \
  env MOCK_SS_OUTPUT='LISTEN 0 4096 0.0.0.0:8443 0.0.0.0:* users:(("docker-proxy",pid=400,fd=6))' \
      MOCK_EXPECTED_GATEWAY_IDS='' \
      MOCK_ALL_PUBLISHING_IDS='other999container'

# Case 5: Port 8443 has expected gateway on IPv4 AND an unrelated process on IPv6
run_case "port 8443 dual conflict with non-docker process" 1 \
  env MOCK_SS_OUTPUT='LISTEN 0 4096 0.0.0.0:8443 0.0.0.0:* users:(("docker-proxy",pid=200,fd=4))\nLISTEN 0 4096 [::]:8443 [::]:* users:(("caddy-other",pid=500,fd=7))' \
      MOCK_EXPECTED_GATEWAY_IDS='abc123gateway' \
      MOCK_EXPECTED_GATEWAY_NAMES='afterhours-live-test-gateway-1' \
      MOCK_ALL_PUBLISHING_IDS='abc123gateway'

# Case 6: Rendered Compose publishes forbidden port 443
run_case "forbidden port 443 in compose rejected" 1 \
  env MOCK_SS_OUTPUT='' \
      MOCK_COMPOSE_RENDERED='services:\n  gateway:\n    ports:\n      - published: "443"'

echo ""
echo "Preflight test summary: ${PASS_COUNT} passed, ${FAIL_COUNT} failed"
[[ "${FAIL_COUNT}" -eq 0 ]]
