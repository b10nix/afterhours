# Afterhours V2 — Public Release Part 2: Storage Reliability & Recovery Report

**Date:** 2026-12-01  
**Environment:** Local Development (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)  
**Schema / Migration Changes:** None (0 migrations required)

---

## 1. GAP-04 — Hot Cache & Storage Migration Safety

### Original Issue & Root Cause
- `HotCacheService.evictLru()` protected `pinned`, `ActiveStreamRegistry` active playback IDs, and `Downloading`/`Evicting` entries, but did not protect Hot Cache entries actively undergoing Storage Migration (`Copying`/`Verifying`), nor did it use an atomic conditional DB claim to prevent two concurrent eviction workers from selecting the same entry.
- `StorageMigrationService.migrateSingleItem()` did not acquire an in-memory migration lock on `ActiveStreamRegistry` during `HotCache` migrations.

### Files Changed & Implementation
- [active-stream.registry.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/active-stream.registry.ts): Added ref-counted `acquireMigration()`, `releaseMigration()`, `isMigrating()`, `getMigratingIds()`, `isProtected()`, and `getProtectedIds()` while keeping `isActive()` strictly scoped to active playback streams.
- [storage-migration.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/storage-migration.service.ts): Acquired `activeStreamRegistry.acquireMigration(item.assetId)` before `Copying` and guaranteed release via `try ... finally` across completion, failure, `ActivePlaybackSkipSignal` skip, and cancellation.
- [hot-cache.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/hot-cache.service.ts): Injected `@Optional() @InjectRepository(StorageMigrationItem)` (backward-compatible). In `evictLru()`, built `protectedIds` once outside the loop from `activeStreamRegistry.getProtectedIds()` + a single bulk query of `StorageMigrationItem` rows in `Copying`/`Verifying` (`category = 'hot_cache'`), replaced non-atomic `save()` with atomic conditional `UPDATE hot_cache_entries SET status = 'evicting' WHERE id = :id AND status = 'ready'` when `createQueryBuilder` is available, and re-checked `activeStreamRegistry.isProtected(candidate.id)` after claiming.

---

## 2. Storage Migration Lifecycle & Recovery Audit

Audited `StorageMigrationService` (`server/src/storage/storage-migration.service.ts`):
- **Resumable Recovery:** `onModuleInit()` locates `Running`/`Queued` jobs, resets interrupted `Copying`/`Verifying` items back to `Pending`, and resumes `runJob()`.
- **Temp `.part` Isolation & Checksum Integrity:** Streams source objects to `migrate-<item.id>-<uuid>.part`, validates `bytesRead === sourceStat.sizeBytes` and `expectedSha256`, checks destination collisions (`headObject` + SHA-256 verification), verifies destination size & SHA-256 before committing the atomic DB transaction (`MediaAsset` / `HotCacheEntry` pointer + `StorageMigrationItem`), and unlinks `.part` in `finally`.
- **Source Preservation & R2 Failure Semantics:** `sourcePreserved = true` is always maintained; R2 errors never fall back silently to `local_disk`.

---

## 3. GAP-01 — Redis Persistence Review (Local Dev)

- Audited all `RedisCacheService` consumers across `server/src/`: `CatalogDiscoveryService`, `LyricsService`, `ProviderManagerService`, `LastFmProvider`, `SoundCloudProvider`, and `YouTubeProvider`.
- **Finding:** Redis stores **only** short-lived TTL caches (`300s`–`900s`). Zero auth sessions, queues, distributed locks, or operational switches reside in Redis (all durable state is in PostgreSQL). Losing Redis data is 100% recoverable with zero data-loss risk.
- **Decision:** Per local-dev scope lock, no Docker Compose volume modifications were made; `afterhours-redisdata` remains a P3 production deployment recommendation.

---

## 4. GAP-07 — Admin Audit Secret Redaction

- **Root Cause (`server/src/admin/services/admin-audit.service.ts`):** `SENSITIVE_KEY_PATTERN` omitted `arl`-specific keys (`arl`, `deezerArl`, `deezer_arl`) and `sanitizeMetadata()` sliced arrays (`value.slice(0, 50)`) without recursively sanitizing elements inside arrays.
- **Fix:** Added `(?:^|[^a-z])arl|Arl(?:[^a-z]|$)|deezer_?arl` and `private[_-]?key` to `SENSITIVE_KEY_PATTERN` (avoiding false positives like `earlyCheck`), added `sanitizeString()` to redact inline `arl=`, `cookie=`, `authorization=`, `token=` assignments and query strings (`$1?[REDACTED]`), and added `sanitizeValue()` for recursive sanitization of arrays and nested objects.

---

## 5. GAP-03 — Canonical Track Linking Review

Inspected the `4` unplayed `SmartQueueService` `tracks` rows (`canonical_track_id IS NULL`):
- `1904e038-...` (`Melting` / `Kali Uchis`, `208973 ms`, `kaliuchis/melting-2`): `27 ms` from existing `CanonicalTrack` `e1d95454-...` (`209000 ms`), stored with legacy `SmartQueueService` `provider: 'youtube'` on a SoundCloud slug.
- `373d1a74-...` (`Dive` / `Olivia Dean`, `188388 ms`, `siso-540316975/siso-dive-wav`): `13,612 ms` delta from `70fb8950-...` (`202000 ms`) — exceeds `3,000 ms` tolerance; cannot safely merge.
- `ce0fcec8-...` (`Dive` / `Olivia Dean`, `198902 ms`, `fjm0tzuaxwfn/olivia-dean-dive-cover-by`): cover recording; must **not** merge with `original`.
- `7d923be5-...` (`Thinkin Bout You` / `Frank Ocean`, `601929 ms`): 10-minute extended/alt version with no matching `CanonicalTrack`.
- **Conclusion:** Lazy linking on playback in `RoomsPlaybackService` is safe and intentional; zero forced title-only merges or row deletions were performed.

---

## 6. GAP-06 — Stale Cache Rows & Orphan Files

- **2 Failed `hot_cache_entries` (`file_size_bytes = 0`):** `e2c91f6a-...` (`soundcloud`, `Connection refused` on 2026-11-29) and `f1d9e160-...` (`youtube:ES5nF0bvCtc`, `Failed to resolve media` on 2026-11-30). Safe to clean up only with explicit Admin approval.
- **4 `vault/artwork/*` Files (`-1004414876471_11_001593a1.jpg`, `_12_73186535.jpg`, `_13_675fb0d2.png`, `_18_90baf8ef.jpg`):** Confirmed **actively referenced** by `tracks.cover_url` (`Love Me Not`, `Distraction`, `Magnetic`, `All You Wanted`). Must **NOT** be deleted; `StorageInventoryService` simply checks `media_assets` / `hot_cache_entries` rather than `tracks.cover_url`.
- **6 Legacy/Test Local Files:** Unreferenced temp/raw/test files (`vault/test_fmp4.m4a`, `*_raw.flac`, etc.) preserved untouched pending future explicit Admin purge workflow.
