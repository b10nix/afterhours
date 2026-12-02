# M6.9B-5 — Storage Migration Architecture & Verification Report

## 1. Architecture & Migration Flow
`StorageMigrationService` (`server/src/storage/storage-migration.service.ts`) implements a PostgreSQL-backed, resumable, bidirectional migration engine across:
- **Telegram Vault (`category: 'vault'`):** `local_disk <-> cloudflare_r2` (`afterhours-vault` bucket)
- **Multi-Source Hot Cache (`category: 'hot_cache'`):** `local_disk <-> cloudflare_r2` (`afterhours-hot-cache` bucket), covering both YouTube and SoundCloud entries.

### Execution Flow
1. **Validation & Snapshot (`createJob`):**
   - Rejects identical source/destination, unconfigured backends (no silent fallback to `local_disk`), and concurrent active jobs for the same `category` (`ConflictException`).
   - Snapshots eligible `MediaAsset` (`verificationStatus = 'verified'`) or `HotCacheEntry` (`status = 'ready'`) rows inside a TypeORM transaction into `storage_migration_jobs` and `storage_migration_items`.
   - Does **not** modify `system_settings` (`storage.policy`).
2. **Bounded Worker Pool (`runJob`):**
   - Processes `pending` items with bounded concurrency (`1..4`, default `2`) and supports cooperative `cancelJob()` and `retryJob()`.
3. **Per-Item Streaming & Verification (`migrateSingleItem`):**
   - Checks `ActiveStreamRegistry.isActive(assetId)` and `HotCacheEntry.status === 'ready'` before and during migration; active/downloading/evicting items are `skipped` with an explicit `skipReason`.
   - Streams source via `sourceProvider.readStream()` into a temporary `.part` file in `TEMP_DIR` while computing streaming SHA-256 (never buffering large FLACs in memory).
   - Verifies local disk free space (`256 MB` safety reserve) when migrating to `local_disk`.
   - Checks destination collisions via `headObject()` + streaming SHA-256: reuses matching destination objects, or fails cleanly on mismatched collisions without overwriting blindly.
   - Uploads atomically via `destProvider.writeFromFile()`, then re-verifies destination size and streaming SHA-256 (`verifying` state).
   - Updates `MediaAsset` or `HotCacheEntry` (`storageBackend`, `storageKey`) inside a DB transaction **only after** verification succeeds.

---

## 2. Database Schema Changes
Migration: `StorageMigrationEngine1700000000014` (`server/src/database/migrations/1700000000014-StorageMigrationEngine.ts`):
- **`storage_migration_jobs`:** `id`, `category`, `source_backend`, `destination_backend`, `status` (`queued | running | completed | completed_with_errors | failed | cancelled`), `total_items`, `completed_items`, `failed_items`, `skipped_items`, `bytes_transferred`, `current_operation`, `concurrency`, `last_error`, `initiated_by` (FK -> `users`), `started_at`, `completed_at`, timestamps.
- **`storage_migration_items`:** `id`, `job_id` (FK -> `storage_migration_jobs` `ON DELETE CASCADE`), `category`, `asset_id`, `provider`, `source_backend`, `source_key`, `destination_backend`, `destination_key`, `expected_size_bytes`, `expected_sha256`, `verified_size_bytes`, `verified_sha256`, `source_preserved`, `status` (`pending | copying | verifying | completed | skipped | failed`), `attempts`, `error_message`, `skip_reason`, timestamps.

---

## 3. Source Preservation Strategy
- **Source objects are NEVER deleted automatically.**
- `StorageMigrationItem` records `source_backend`, `source_key`, and `source_preserved = true` so a future explicitly confirmed Admin purge action (M6.9B-6 / M6.9B-7) can audit and remove old source files safely.
- On any copy or verification failure, the original DB reference and source object remain completely intact.

---

## 4. Failure, Retry & Restart Recovery
- Transient network/timeout/R2 errors retry up to 3 attempts with backoff (`isTransientError`).
- On server startup (`onModuleInit`), any job in `queued` or `running` state resets `copying` / `verifying` items back to `pending` and resumes automatically.
- Temporary `.part` files are always removed in `finally`.

---

## 5. Verification Results
- **Unit & Regression Tests:** `npm test -- --testPathPattern="storage|providers|search|vault|config|rooms-playback|personal-playback|health|audio|auth" --passWithNoTests` -> **36 passed, 36 total suites; 251 passed, 251 total tests**.
- **Server Build:** `npm run build` (`nest build`) -> **Passed** (exit `0`).
- **Docker Migration:** `StorageMigrationEngine1700000000014` applied (`15` migrations total).
- **Live Docker Bidirectional Local <-> R2 Verification (Isolated Temp Assets):**
  - Vault `local_disk -> cloudflare_r2` (`afterhours-vault`): `completed`, `vaultSourcePreserved: true`, `vaultOnR2: true`.
  - Vault `cloudflare_r2 -> local_disk`: `completed`, `vaultR2Preserved: true`.
  - Hot Cache `local_disk -> cloudflare_r2` (`afterhours-hot-cache`): `completed`, `pinned: true`, `hcSourcePreserved: true`, `hcOnR2: true`.
  - Hot Cache `cloudflare_r2 -> local_disk`: `completed`, `hcR2Preserved: true`.
  - All temporary test DB rows, local files, and R2 objects were deleted after verification. Real user data was untouched.

---

## 6. Integration Requirements for M6.9B-6 (Admin API) & M6.9B-7 (Admin UI)
- **M6.9B-6 Admin API:**
  - Expose Admin-only (`JwtAuthGuard` + `RolesGuard` + `@Roles(GlobalRole.Admin)`) endpoints for `POST /api/admin/storage/migrate`, `GET /api/admin/storage/migrate/jobs`, `GET /api/admin/storage/migrate/jobs/:id`, `POST /api/admin/storage/migrate/jobs/:id/retry`, `POST /api/admin/storage/migrate/jobs/:id/cancel`, plus separate `GET/PUT /api/admin/storage/config`, `GET /api/admin/storage/health`, and `HotCacheEntry` pin/evict endpoints, with `AuditLog` entries.
- **M6.9B-7 Admin UI:**
  - Separate **Telegram Vault** and **YouTube/SoundCloud Hot Cache** panels in `AdminPage?tab=storage`.
  - Display source, destination, progress bar, `bytesTransferred`, `completedItems` / `failedItems` / `skippedItems`, and verification status.
  - Keep **preferred storage target switching** and **old-source purge** as separate, explicitly confirmed `<Modal>` actions.

---

## 7. Remaining Limitations
- No HTTP Admin endpoints or Admin UI exist yet (scheduled for M6.9B-6 and M6.9B-7).
- Production/VPS migration was not run (out of scope).
