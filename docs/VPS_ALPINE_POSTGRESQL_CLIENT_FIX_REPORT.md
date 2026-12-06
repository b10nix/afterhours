# VPS Alpine 3.25 & PostgreSQL Client Build Fix Report

**Status:** Locally Complete (No commits, pushes, VPS modifications, or production container restarts performed)  
**Deployment Readiness Verdict:** `READY FOR DEPLOY` *(Server Dockerfiles build cleanly on `node:22-alpine3.25` with PostgreSQL `17.12` client tools; PostgreSQL 16 production DB image untouched; PG 17 -> PG 16 backup/restore incompatibility resolved and tested end-to-end against `postgres:16-alpine`; all non-storage server tests and `nest build` pass—see Section 7 for honest note on 2 host disk-space failures in `server/src/storage/`)*

---

## 1. Root Cause Analysis

The VPS Docker build failed because upstream `node:22-alpine` updated to **Alpine `3.25.0`**, which removed the `postgresql16-client` package from the Alpine package repositories (`postgresql17-client` (`17.12-r1`), `postgresql18-client`, and `postgresql19-client` are present instead).

While replacing `postgresql16-client` with `postgresql17-client` unblocks `apk add`, live Docker compatibility testing against the unchanged production PostgreSQL server image (`postgres:16-alpine`, `16.16`) uncovered two critical backup/restore compatibility traps that would break restores if ignored:

1. **Custom Archive Format Version Bump (`1.16`):** `pg_dump` `17.12` writes `-Fc` custom archive format version `1.16`, which `postgres:16-alpine`'s `pg_restore` `16.16` rejects fatally with `pg_restore: error: unsupported version (1.16) in file header` (`0` tables restored). Previously, [VPS_UPDATE_AND_ROLLBACK.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_UPDATE_AND_ROLLBACK.md) instructed operators to run `exec -T db pg_restore` (PG `16.16`), which cannot restore dumps created by `PostgresBackupService` inside the `server` container.
2. **PostgreSQL 17 `SET transaction_timeout = 0;` Preamble:** PostgreSQL `17.12` `pg_restore` unconditionally emits `SET transaction_timeout = 0;` (a PG 17-only GUC), causing direct `pg_restore` against `postgres:16-alpine` to exit `1` (`ERROR: unrecognized configuration parameter "transaction_timeout"`, `errors ignored on restore: 1`) and abort completely (`0` rows restored) whenever `--single-transaction` (`-1`) or `--exit-on-error` is enabled.

---

## 2. Node Alpine Base Images Identified

| File | Stage / Role | Before | After |
| --- | --- | --- | --- |
| [Dockerfile.server](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.server) | Stage 1 (`builder`, server TS compile) | `node:22-alpine` | `node:22-alpine3.25` |
| [Dockerfile.server](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.server) | Stage 2 (VPS server production runtime) | `node:22-alpine` | `node:22-alpine3.25` |
| [Dockerfile](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/Dockerfile) | Dev server image (`docker-compose.yml`) | `node:22-alpine` | `node:22-alpine3.25` |
| [Dockerfile.caddy](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.caddy) | `client-builder` (gateway SPA build, not server) | `node:22-alpine` | Untouched (`node:22-alpine`) |

Both [docker-compose.vps.yml](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/docker-compose.vps.yml) and [docker-compose.yml](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/docker-compose.yml) continue to run `db: image: postgres:16-alpine` untouched. No database schema or TypeORM migrations were modified.

---

## 3. PostgreSQL Client Usage Audit

Inspected all Dockerfiles, compose configs, shell scripts, NestJS services, and runbooks using `pg_dump`, `pg_dumpall`, `pg_restore`, `psql`, or `pg_isready`:

| Location | Command(s) | Execution Context | Status & Compatibility Handling |
| --- | --- | --- | --- |
| [Dockerfile.server](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Dockerfile.server) & [Dockerfile](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/Dockerfile) | Build install + verification of `pg_dump`, `pg_dumpall`, `pg_restore`, `psql`, `pg_isready` | Server container (`node:22-alpine3.25`) | Replaced `postgresql16-client` with `postgresql17-client` (`17.12-r1`); added build-time assertion verifying all 5 binaries exist in `$PATH` and report version `17.*`. Also added Stage 1 npm socket throttling matching Stage 2. |
| [postgres-backup.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/admin/services/postgres-backup.service.ts) | `pg_dump -Fc --no-owner --no-acl`, `pg_restore --list` | Server container (`17.12`) -> `db` (`16.16`) | Compatible for backup + TOC verification (`1.16` format archive verified via server `pg_restore --list` exit `0`). Must be restored via server PG 17 `pg_restore`, never `db` PG 16 `pg_restore`. |
| [vps-backup.sh](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-backup.sh) | `pg_dump -Fc` | `db` (`postgres:16-alpine`) | Safe: `exec -T db pg_dump` runs inside `db` (`16.16`), producing `1.15` dumps readable by both PG 16 and PG 17 `pg_restore`, and continues working even before `server` starts. |
| [vps-restore.sh](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-restore.sh) *(Added)* | `pg_restore --list`, `pg_restore -f -`, `psql --single-transaction -v ON_ERROR_STOP=1` | Server container (`17.12`) -> `db` (`16.16`) | Uses PG 17 `pg_restore` inside `server`, strips `1,40{/^SET transaction_timeout = /d;}` via `sed`, and pipes atomically into PG 17 `psql` against `db`. Supports both PG 17 (`PostgresBackupService`) and PG 16 (`vps-backup.sh`) dumps with exit code `0`. |
| [vps-health-check.sh](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/scripts/vps-health-check.sh) & Compose healthchecks | `pg_isready` | `db` (`postgres:16-alpine`) | Safe (`db` local check untouched; PG 17 `pg_isready` in `server` also verified working against PG 16). |
| [POSTGRES_BACKUP_AND_RECOVERY_RUNBOOK.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/POSTGRES_BACKUP_AND_RECOVERY_RUNBOOK.md) & [VPS_UPDATE_AND_ROLLBACK.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/VPS_UPDATE_AND_ROLLBACK.md) | `pg_restore`, `psql` | Operator recovery docs | Updated restore commands to use server PG 17 `pg_restore` + `transaction_timeout` preamble filter + `psql --single-transaction -v ON_ERROR_STOP=1` and warned against `exec -T db pg_restore` on PG 17 backups. |

---

## 4. Empirical Compatibility Test Results (`postgresql17-client` 17.12 vs `postgres:16-alpine` 16.16)

| Scenario Tested in Docker | Observed Result |
| --- | --- |
| `pg_dump -Fc` (17.12) against PG `16.16` -> `pg_restore --list` (17.12) | **PASS** (exit `0`, archive format `1.16` readable) |
| `pg_restore --list` / `pg_restore` (PG `16.16` in `db`) reading PG `17.12` `-Fc` dump | **FAIL** (`pg_restore: error: unsupported version (1.16) in file header`, `0` tables) |
| Direct PG `17.12` `pg_restore` against PG `16.16` | **WARN / EXIT `1`** (`ERROR: unrecognized configuration parameter "transaction_timeout"`, `errors ignored on restore: 1`) |
| Direct PG `17.12` `pg_restore --single-transaction` against PG `16.16` | **FAIL** (exit `1`, aborted on `SET transaction_timeout = 0;`, `0` tables) |
| Built `afterhours-server-vps-verify:local` PG `17.12` `pg_restore --clean --if-exists --no-owner --no-acl -f -` piped via `sed "1,40{/^SET transaction_timeout = /d;}"` into `psql --single-transaction -v ON_ERROR_STOP=1` on PG `16.16` | **PASS** (exit `0`, zero warnings, clean table replace & verified restored row `NightDrive`) |

### Alternative If Strict PostgreSQL 16 Client Binary Parity Is Preferred

If downstream tooling strictly requires PostgreSQL `16.x` client binaries (e.g., to allow restoring `-Fc` dumps with PG 16 `pg_restore` inside `db` without format `1.16`), replace `node:22-alpine3.25` with **`node:22-alpine3.21`** (which still ships `postgresql16-client`), or copy the PG 16 client binaries and shared libraries from a `FROM postgres:16-alpine AS pgclient` stage—though using `node:22-alpine3.25` + `postgresql17-client` + `vps-restore.sh` satisfies Alpine 3.25 alignment cleanly with zero extra base image drift.

---

## 5. Exact Changed & Added File List (This Task)

- **Modified:**
  - `deploy/Dockerfile.server`
  - `server/Dockerfile`
  - `docs/POSTGRES_BACKUP_AND_RECOVERY_RUNBOOK.md`
  - `docs/VPS_UPDATE_AND_ROLLBACK.md`
- **Created:**
  - `deploy/scripts/vps-restore.sh` (normalized to LF, verified with `bash -n`)
  - `docs/VPS_ALPINE_POSTGRESQL_CLIENT_FIX_REPORT.md` (this report)

*(All pre-existing working-tree changes in client, server, and docs were preserved untouched.)*

---

## 6. Docker Build, Runtime & Compose Verification

| Verification | Command | Result | Observed Evidence |
| --- | --- | --- | --- |
| Build-time PG 17 check (`deploy/Dockerfile.server`) | `docker build --progress=plain -f deploy/Dockerfile.server ...` | **PASS** (`exit 0`) | Stage `#13` verified all 5 binaries report `17.12`: `pg_dump`, `pg_dumpall`, `pg_restore`, `psql`, `pg_isready`. Built `yt-dlp==2026.11.23`, `bgutil-ytdlp-pot-provider==2.0.2`, `yt-dlp-ejs==0.8.0`, 309 prod deps, and Nest `dist/`. |
| Build `server/Dockerfile` | `docker build --progress=plain -f server/Dockerfile ... ./server` | **PASS** (`exit 0`) | Verified on `node:22-alpine3.25` + `postgresql17-client` (`17.12`) with freshly built `dist/`. |
| Runtime `USER node` verification | `docker run --rm ... sh -c 'id; cat /etc/alpine-release; node -v; ffmpeg -version \| head -n 1; yt-dlp --version; for c in ...; do $c --version; done'` | **PASS** (`exit 0`) | `uid=1000(node)`, Alpine `3.25.0`, Node `v22.23.5`, FFmpeg `9.1`, `yt-dlp 2026.11.23`, all 5 PG tools `PostgreSQL 17.12`. |
| Built image E2E backup/restore smoke test vs PG 16 | `test_built_image_restore.ps1` | **PASS** (`exit 0`) | Clean `pg_dump` (17.12) -> `pg_restore --list` -> filtered `psql --single-transaction -v ON_ERROR_STOP=1` into `postgres:16-alpine`, row restored verbatim. |
| Compose validation | `docker compose ... -f deploy/docker-compose.vps.yml config` & `-f deploy/docker-compose.yml config` | **PASS** (`exit 0`) | Both VPS and local compose files valid; `db` remains `postgres:16-alpine`. |
| Shell script syntax check | `bash -n deploy/scripts/vps-restore.sh` | **PASS** (`exit 0`) | `BASH_SYNTAX_RC=0`. |

---

## 7. Server Build, Jest Test Suite & Git Hygiene

- **NestJS Production Build (`cd server && npm run build`):** **PASS** (`exit 0`).
- **Full Server Jest Suite (`cd server && npm test`):** **`77/79` suites passed (`530/532` tests passed).** Both failures are unrelated pre-existing storage tests (`src/storage/hot-cache.service.spec.ts:112`, `src/storage/hot-cache-fast-playback.spec.ts:150`) caused by local Windows drive `C:` having `< 5 GB` free (`4.53–4.99 GB` free vs `HotCacheService.enforceQuota()` `cache_min_free_disk_gb = 5` GB default eviction threshold).
- **Git Formatting Check (`git diff --check`):** **PASS** (`exit 0`, zero whitespace/conflict errors).
