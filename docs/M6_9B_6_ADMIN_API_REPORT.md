# M6.9B-6 — Admin API & Daily Operations Backend Report

**Date:** 2026-11-29  
**Milestone:** M6.9B-6 — Admin API & Daily Operations Backend  
**Status:** Complete & Verified (Build, 55/55 Jest Suites / 430 Tests, Live Docker Runtime)

---

## 1. Summary of Implemented Capabilities

### 1.1 Admin Authentication & RBAC
- Reuses `JwtAuthGuard`, `RolesGuard`, and `@Roles(GlobalRole.Admin)` across all new endpoints under `/api/admin/storage/*` and `/api/admin/ops/*`.
- `JwtAuthGuard` verifies JWT signature, `sub` + `jti`, and active non-revoked `user_sessions` rows in PostgreSQL.
- `RolesGuard` enforces `user.globalRole === GlobalRole.Admin`, returning `401` when unauthenticated and `403` for non-admin users.

### 1.2 Storage Configuration & Health API (`AdminStorageController`)
- `GET /api/admin/storage/config`: Returns active `StoragePolicyConfig` (`vaultTarget`, `hotCacheTarget`), `system_settings` revision `version`, `updatedAt`, and non-sensitive availability for Local Disk, R2 Vault (`afterhours-vault`), and R2 Hot Cache (`afterhours-hot-cache`). Never exposes R2 access keys, secret keys, or presigned URLs.
- `PUT /api/admin/storage/config`: Validates targets (`local_disk | cloudflare_r2`) via `UpdateStoragePolicyDto`, delegates to `StorageConfigService.updatePolicy()`, and writes a redacted `storage.policy.updated` entry to `audit_logs`.
- `GET /api/admin/storage/health`: Triggers fresh `StorageService.getAllStorageHealth(true)` checks.

### 1.3 Storage Migration & Hot Cache API (`AdminStorageController`)
- `GET /api/admin/storage/migrations`: Paginated list of `StorageMigrationJob` records (`category`, `status`, `page`, `limit`).
- `POST /api/admin/storage/migrations`: Creates a non-destructive `StorageMigrationService.createJob()` task and logs `storage.migration.created`.
- `GET /api/admin/storage/migrations/:jobId`: Returns job details plus computed `progressPercent`.
- `GET /api/admin/storage/migrations/:jobId/items`: Paginated `StorageMigrationItem` breakdown.
- `POST /api/admin/storage/migrations/:jobId/retry`: Retries failed items (`storage.migration.retried`).
- `POST /api/admin/storage/migrations/:jobId/cancel`: Safely cancels active/pending jobs (`storage.migration.cancelled`).
- `GET /api/admin/storage/hot-cache`, `PUT /api/admin/storage/hot-cache/:entryId/pin`, `POST /api/admin/storage/hot-cache/enforce-quota`: Inspects Hot Cache entries, toggles LRU pin protection, and triggers quota enforcement.

### 1.4 Cookie & Provider Health Manager (`CookieOperationsService`, `AdminOperationsController`)
- `GET /api/admin/ops/cookies`: Reports YouTube and SoundCloud cookie status (`healthy | rate_limited | expired | missing | invalid | unknown`), source (`admin_managed | mounted_secret | none`), `validCookieLines`, `expiresAt`, `hasBackup`, and `sha256Prefix` — never returning raw cookie contents.
- `PUT /api/admin/ops/cookies/:provider`: Validates Netscape/Mozilla format, size (<= 2 MB), non-binary text, and unexpired status; writes atomically via temp file + rename into `<DATA_DIR>/secrets/` (`0700` dir, `0600` file, `.bak` backup) without touching read-only `/run/secrets`; refreshes `CookieManagerService` / `SoundCloudProvider` at runtime.
- `POST /api/admin/ops/cookies/:provider/rollback`: Atomically restores `.bak` and refreshes the runtime provider.
- `POST /api/admin/ops/cookies/:provider/verify`: Runs a bounded (10s) live provider probe and classifies errors into `expired_cookie`, `invalid_cookie`, `auth_failure`, `rate_limited`, `geo_restricted`, `network_dns`, `timeout`, or `unknown`.

### 1.5 `bgutil-pot` Health API
- `GET /api/admin/ops/pot-health`: Wraps `PotProviderHealthService.getStatus()`, returning `isEnabled`, `isHealthy`, `providerUrl`, `version`, `serverUptime`, `latencyMs`, and `errorCategory` without Docker socket access.

### 1.6 Live Stream & FFmpeg Monitor + Process/Container Telemetry
- `AudioService` tracks `ffmpegPid`, `lastActivityAt`, `sessionType` (`personal | jam`), sanitized `ffmpegArgsSummary`, and stuck detection (`>20s` without initial media fragment or `>30s` without stdout activity while playing unpaused).
- `GET /api/admin/ops/streams`: Lists active app-owned FFmpeg processes and stuck status.
- `POST /api/admin/ops/streams/ffmpeg/:pid/force-stop`: Rejects arbitrary/non-owned PIDs (`404`) and healthy active streams (`409`); terminates only confirmed stuck app-owned FFmpeg processes (`SIGTERM` -> `SIGKILL`) and records `ops.ffmpeg.force_stopped`.
- `GET /api/admin/ops/telemetry` (`OperationsTelemetryService`): Reports Node.js process memory/CPU, host OS load/memory, and Linux container `cgroup v2` / `v1` metrics when exposed, with an explicit `scopeNote`.

### 1.7 Emergency Operational Switches & Audit Log
- `OperationalSwitchesService` (`system_settings` keys `operations.vault_only_mode` and `operations.maintenance_mode` with `system_setting_revisions`).
- `GET /api/admin/ops/switches`, `PUT /api/admin/ops/switches/vault-only`, `PUT /api/admin/ops/switches/maintenance`.
- **Vault-Only Mode Enforcement:** When enabled, `ProviderManagerService.resolvePlayback()` throws `503 ServiceUnavailableException` and `RoomsPlaybackService.enqueueHotCacheDownload()` skips background downloads, while existing Vault assets and already-cached `HotCacheEntry` items continue playing normally.
- `GET /api/admin/ops/audit` (`AdminAuditService`): Paginated audit trail with automatic redaction of sensitive keys (`cookie`, `secret`, `token`, `signedUrl`, etc.) and presigned URL query strings.

---

## 2. Verification Results

- **Server Build:** `npm run build` (`nest build`) — **PASS** (0 errors).
- **Automated Jest Suite:** `npm test` — **55/55 suites passed, 430/430 tests passed** (including `src/admin/admin-operations.spec.ts`).
- **Live Docker Runtime Verification (`afterhours-server`):**
  - `GET /api/health` -> `200`
  - RBAC on `/api/admin/storage/config`: unauthenticated `401`, non-admin `403`, admin `200` (Local Disk + R2 Vault + R2 Hot Cache healthy, zero secrets exposed)
  - `GET /api/admin/storage/health`, `/migrations`, `/hot-cache` -> `200`
  - `GET /api/admin/ops/cookies` -> `200` (`soundcloud`: `healthy`/`mounted_secret`, `youtube`: `missing`/`none`, zero cookie contents exposed)
  - `GET /api/admin/ops/pot-health` -> `200` (`isEnabled: true`, `isHealthy: true`, `version: "2.0.2"`)
  - `GET /api/admin/ops/streams` -> `200`; `POST /api/admin/ops/streams/ffmpeg/999999/force-stop` -> `404`
  - `GET /api/admin/ops/telemetry` -> `200` (`cgroup v2` detected, `cpuCount: 8`)
  - `PUT /api/admin/ops/switches/vault-only` (`true` -> `false`) -> `200`
  - `GET /api/admin/ops/audit` -> `200`
  - Temporary test users, sessions, switch settings, and audit records were cleaned up after verification.
