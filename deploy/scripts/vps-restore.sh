#!/usr/bin/env bash
set -euo pipefail

# Restores a custom-format (-Fc) PostgreSQL backup produced by PostgreSQL 16 or 17
# using the server container's PostgreSQL 17 client tools into the PostgreSQL 16 `db` container.
# Strips PostgreSQL 17's preamble `SET transaction_timeout = ...;` (within header lines 1-40)
# so restore executes atomically with `--single-transaction -v ON_ERROR_STOP=1` on PostgreSQL 16.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/deploy/docker-compose.vps.yml"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/.env.vps}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-afterhours-live-test}"

DUMP_FILE="${1:-}"
TARGET_DB="${2:-}"
CONFIRM_FLAG="${3:-}"

if [[ -z "${DUMP_FILE}" || -z "${TARGET_DB}" ]]; then
  echo "Usage: $0 <path-to-dump-file> <target-database-name> [--clean-existing]" >&2
  exit 1
fi

if [[ ! -f "${DUMP_FILE}" ]]; then
  echo "ERROR: Dump file not found: ${DUMP_FILE}" >&2
  exit 1
fi

if [[ -f "${ENV_FILE}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
fi

PG_USER="${POSTGRES_USER:-afterhours}"
PG_PASS="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
CLEAN_MODE="0"
if [[ "${CONFIRM_FLAG}" == "--clean-existing" ]]; then
  CLEAN_MODE="1"
fi

echo "=== Restoring ${DUMP_FILE} into PostgreSQL 16 database '${TARGET_DB}' via server PG 17 client ==="
docker compose \
  --project-name "${PROJECT_NAME}" \
  --env-file "${ENV_FILE}" \
  -f "${COMPOSE_FILE}" \
  exec -T \
    -e PGPASSWORD="${PG_PASS}" \
    -e RESTORE_PGUSER="${PG_USER}" \
    -e RESTORE_TARGET_DB="${TARGET_DB}" \
    -e RESTORE_CLEAN_MODE="${CLEAN_MODE}" \
    server sh -c '
      set -eu
      tmp_dump="$(mktemp /tmp/ah-restore.XXXXXX.dump)"
      tmp_sql="$(mktemp /tmp/ah-restore.XXXXXX.sql)"
      trap "rm -f \"$tmp_dump\" \"$tmp_sql\"" EXIT

      cat > "$tmp_dump"
      pg_restore --list "$tmp_dump" >/dev/null

      if [ "$RESTORE_CLEAN_MODE" = "1" ]; then
        pg_restore --clean --if-exists --no-owner --no-acl -f - "$tmp_dump" \
          | sed "1,40{/^SET transaction_timeout = /d;}" > "$tmp_sql"
      else
        pg_restore --no-owner --no-acl -f - "$tmp_dump" \
          | sed "1,40{/^SET transaction_timeout = /d;}" > "$tmp_sql"
      fi

      psql --single-transaction -v ON_ERROR_STOP=1 -h db -p 5432 -U "$RESTORE_PGUSER" -d "$RESTORE_TARGET_DB" -f "$tmp_sql"
    ' < "${DUMP_FILE}"

echo "[OK] Restore completed cleanly into database '${TARGET_DB}'."
