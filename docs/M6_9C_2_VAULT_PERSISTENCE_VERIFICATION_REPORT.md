# Afterhours V2 — M6.9C.2: Telegram Vault Verification & Persistence Report

**Milestone:** M6.9C.2 (Stage B1 — Telegram Vault Verification and Persistence)  
**Date:** 2026-11-30  
**Status:** Verified (multi-page pagination fix + unit regression tests, streaming ~38 MB FLAC integrity check, live MTProto connection check, and post-recreation persistence verified)

---

## 1. Root Causes Found

1. **Premature Scan Pagination Termination:**
   - In `server/src/vault/telegram-vault.adapter.ts`, `fetchChannelMessagesBatch()` computed `const hasMore = inRangeMessages.length >= limit`. When Telegram returned a full batch (`rawArray.length === limit`) that contained any filtered/deleted/out-of-range entry, `inRangeMessages.length < limit` caused `hasMore` to evaluate to `false` and terminate scanning early (e.g., stopping after the first batch).
2. **Scan Metrics Visibility:**
   - `VaultInventoryScannerService` did not expose per-scan `discovered`, `processed`, `skipped`, and `failed` counts on `VaultScanProgressDto`.

---

## 2. Files Changed

- `server/src/vault/telegram-vault.adapter.ts` — Fixed `hasMore` to check `rawArray.length >= limit && maxMessageId !== null && maxMessageId > minId` so filtered/deleted messages inside a full Telegram page do not stop multi-page pagination.
- `server/src/vault/vault-inventory-scanner.service.ts` — Added `scanMetrics: { discovered, processed, skipped, failed }` tracking to `VaultScanProgressDto` and `runScanLoop`.
- `server/src/vault/telegram-vault.adapter.spec.ts` — Added regression test verifying `hasMore === true` when `rawCount === 10` and `inRangeMessages.length === 9`.

---

## 3. API & Database Changes

- **API:** `VaultScanProgressDto` (`GET /api/admin/vault/scan/progress` & `GET /api/admin/vault/inventory/summary`) now includes optional `scanMetrics: { discovered, processed, skipped, failed }`.
- **Database Migrations:** None required.

---

## 4. Security Considerations

- Existing Telegram Vault MTProto user session isolation (`TELEGRAM_VAULT_STRING_SESSION`) and secret redaction remain unchanged.
- No real Vault inventory records, `MediaAsset` rows, or R2/local files were modified or deleted during verification.

---

## 5. Verification Results (Categorized)

### Unit Tests
- `cd server && npx jest src/vault/telegram-vault.adapter.spec.ts`: **9/9 tests passed** (including multi-page `hasMore` regression test).
- Full `src/vault/` unit suites (`vault.service.spec.ts`, `vault-import.service.spec.ts`, `vault-inventory-scanner.service.spec.ts`, `popular-track-prefetch.service.spec.ts`): all passed.

### Streaming FLAC Pipeline Verification (Isolated Temp Test)
- Generated a 320-second 96 kHz 24-bit stereo FLAC (`39,421,597` bytes / `37.60 MB`) in `/app/data/temp` using `ffmpeg` and verified streaming `fs.createReadStream` SHA-256 hashing (`00c36dd0b5f6...`) and `ffprobe` codec/sample-rate inspection (`codec: flac`, `sample_rate: 96000`), then removed the temporary file.
- Verified `VaultImportService.processSingleImport()` streams Telegram downloads to `.part` files (`createWriteStream`), validates `stat.size` against `expectedBytes`, computes streaming SHA-256, runs `ffprobe`, atomically renames to `vault/imported/...`, and cleans up `.part` files on failure/restart.

### Live Docker & Persistence Verification
- **Live Telegram MTProto (`GET /api/admin/vault/status` & `/inventory/summary`):** `200 OK`, `connectionState: 'connected'`, `sessionMode: 'user_mtproto'`, channel `Vault` (`@after_hoursfm`), `16` discovered items (`7` MP3, `9` FLAC, `288,479,157` bytes).
- **Persistence After Container Recreation (`docker compose up -d --build server gateway`):**
  - Pre-recreation: `16` `vault_inventory_items`, `5` `cloudflare_r2` verified `media_assets`.
  - Post-recreation (`afterhours-server Healthy`): `16` `vault_inventory_items`, `5` `cloudflare_r2` verified `media_assets` — zero data loss or automatic deletion.

---

## 6. Known Limitations & Remaining Work

- A live end-to-end 100 MB FLAC Telegram channel download was not executed because the configured channel was not mutated with a synthetic 100 MB upload; streaming integrity was verified via unit tests and isolated `ffmpeg`/`ffprobe`/SHA-256 streaming checks in the container.
