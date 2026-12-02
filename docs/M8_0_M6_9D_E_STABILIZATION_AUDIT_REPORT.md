# M8.0 + M6.9D/E Stabilization Audit & Remediation Report

**Audit Date:** 2026-11-30  
**Scope:** M8.0 (`CanonicalTrack` + `TrackAsset` + Catalog Foundation) & M6.9D/E (`HotCacheService` + Fast Playback Integration)  
**Environment Audited:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`, running Docker Compose stack (`afterhours-server`, `afterhours-db`, `afterhours-redis`, `afterhours-pot`, `afterhours-gateway`)

---

## 1. Executive Summary

Independent inspection of PostgreSQL, runtime containers, unit tests, and live browser playback uncovered **5 concrete defects** across M8.0 and M6.9D/E:

1. **Unlinked Legacy Track on `existingAsset` Hit (`CanonicalCatalogService`)**: `tracks` row `02134301-a614-4fb1-969e-e6486d985a86` (`M83 'Midnight City' Official video`, `youtube:dX3k_QDnzHE`) remained at `canonical_track_id = NULL` because the `existingAsset` branch in `upsertProviderTrackAsset` did not sync `tracks.canonical_track_id` when `legacyTrackId` was supplied.
2. **Legacy Duplicate Canonical Rows (`Breakeven`, `Distraction`, `Love Me Not`)**: Migration `1700000000017` mapped legacy `tracks` 1:1 to `canonical_tracks` (`id = track.id`), producing 7 canonical rows across 3 identical recordings (including multiple Vault encodings of `Breakeven` and duplicate rows for `Distraction` and `Love Me Not`).
3. **Version Modifier Gap (`sped_up` & `slowed`)**: `TrackMatcherService` and `CanonicalVersionType` lacked `sped_up` and `slowed` classification, causing 4 live `(slowed)` / `(slowed+reverb)` / `(sped up)` tracks to be mislabeled `original`.
4. **Concurrency / Unique-Constraint Race in `upsertProviderTrackAsset`**: Simultaneous identical upserts had no per-key single-flight serialization and no PostgreSQL `23505` (`UQ_track_assets_provider_track`) conflict recovery.
5. **Deezer 30s Preview vs. Full-Track Safety Gap**: `DeezerProvider.resolvePlayback()` returned 30s preview URLs without `isPreviewOnly: true` (using full track metadata duration), and neither `RoomsPlaybackService` nor `HotCacheService` (`cacheTrackSingleFlight`, `findReadyCanonicalEntry`, `scheduleQueuePrewarm`) blocked 30s previews from full-track playback or full-track Hot Cache writes/lookups.

All 5 defects were remediated with scoped code changes, additive non-destructive migration `1700000000018-CanonicalIntegrityFixes.ts`, and regression tests. Full backend build & tests (`60/60` suites, `460/460` tests), frontend build & tests (`20/20` files, `125/125` tests), live DB reconciliation, and live browser Personal Playback, Telegram Vault playback, and two-participant Private Jam verification passed. Live Deezer API queries inside `afterhours-server` returned `country: 'IN', open: false` and `hasPreview: false`, so live Deezer playback remains **BLOCKED BY PROVIDER AVAILABILITY** while preview-safety behavior is verified via code and unit tests.

---

## 2. Phase-by-Phase Findings & Remediation

| Area | Finding | Fix Implemented | Status |
|---|---|---|---|
| **Canonical Reconciliation & Legacy Links** | `1` unlinked track (`youtube:dX3k_QDnzHE`) + `4` duplicate canonical rows (`Breakeven`, `Distraction`, `Love Me Not`) | Fixed `existingAsset` branch in `server/src/catalog/canonical-catalog.service.ts` to update `tracks.canonicalTrackId`; created additive migration `server/src/database/migrations/1700000000018-CanonicalIntegrityFixes.ts` | **PASS** |
| **`TrackMatcherService` Version Guards** | `(slowed)`, `(slowed+reverb)`, `(sped up)` misclassified as `original` | Added `CanonicalVersionType.SpedUp` (`sped_up`) & `CanonicalVersionType.Slowed` (`slowed`) in `canonical-track.entity.ts` & `track-matcher.service.ts`; backfilled in Migration `018` | **PASS** |
| **Concurrency & `UQ_track_assets_provider_track`** | No single-flight coalescing or `23505` recovery in `upsertProviderTrackAsset` | Added per-`provider:providerTrackId` `inFlightUpserts` map + `23505` / unique-constraint recovery re-reading winning `TrackAsset` | **PASS** |
| **Deezer Preview vs Full-Track Safety** | Preview URLs lacked `isPreviewOnly: true`; `HotCacheService` & `RoomsPlaybackService` allowed preview caching/lookup/prewarm | Added `isPreviewOnly?: boolean` to `NormalizedTrack`, `ResolvedPlaybackSource`, `HotCacheWriteMetadata`; `DeezerProvider` marks `isPreviewOnly: true`; `HotCacheService.cacheTrackSingleFlight` & `findReadyCanonicalEntry` skip previews; `RoomsPlaybackService` rejects `resolved.isPreviewOnly` and skips `deezer` in prewarm/background cache | **PASS** |
| **Hot Cache & Active Stream Safety** | Verified active-stream LRU protection, incomplete R2 failure cleanup, R2 silent fallback prevention, Vault-never-enters-HotCache, and `scheduleQueuePrewarm` bounds (`<= 2` items) | Verified in unit tests (`hot-cache-fast-playback.spec.ts`, `rooms-playback.service.spec.ts`) and live browser Vault playback (`hot_cache_entries` gained 0 Vault rows) | **PASS** |
| **Real Browser Playback** | Verified Personal Playback (Hot Cache `Midnight City`), Telegram Vault (`Love Me Not`), and 2-participant Private Jam (`AliceHost` on `localhost:5173`, `BobDJ` on `127.0.0.1:5173`) | See [PLAYBACK_BROWSER_VERIFICATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/PLAYBACK_BROWSER_VERIFICATION_REPORT.md) | **PASS** (via Vite dev auth proxy; production bundle `:8080` requires Telegram login) |
| **Live Deezer Availability** | `api.deezer.com/infos` returned `{ country: 'IN', open: false }`, search empty, track `3135556` `hasPreview: false` | No bypass attempted | **BLOCKED BY PROVIDER AVAILABILITY** |

---

## 3. Code & Migration Changes Made

- [canonical-track.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/canonical-track.entity.ts): Added `CanonicalVersionType.SpedUp` (`sped_up`) and `CanonicalVersionType.Slowed` (`slowed`).
- [track-matcher.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/track-matcher.service.ts): Added conservative regex detection for `sped up` / `speed up` / `nightcore` and `slowed` / `slowed + reverb` / `chopped and screwed`.
- [canonical-catalog.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/canonical-catalog.service.ts): Added `inFlightUpserts` single-flight map, PostgreSQL `23505` conflict recovery in `upsertProviderTrackAssetInternal`, and `tracks.canonicalTrackId` sync on `existingAsset` hits.
- [music-provider.interface.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/interfaces/music-provider.interface.ts): Added `isPreviewOnly?: boolean` to `NormalizedTrack` and `ResolvedPlaybackSource`.
- [deezer.provider.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/adapters/deezer.provider.ts): Populated `isPreviewOnly: Boolean(t.preview)` in `normalizeTrack()` and `durationMs: 30_000, isPreviewOnly: true` in `resolvePlayback()`.
- [hot-cache.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/hot-cache.service.ts): Added `isPreviewOnly?: boolean` to `HotCacheWriteMetadata`, `isPreviewOnlyCandidate(...)` filtering in `findReadyCanonicalEntry` and `cacheTrackSingleFlight`, and post-download rejection so previews cannot mark Hot Cache `Ready` or overwrite full-track entries.
- [rooms-playback.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms-playback.service.ts): Rejected `resolved.isPreviewOnly === true` with `BadRequestException` in `resolveExternalSourceWithHotCache`, blocked preview/Deezer preview background caching in `enqueueHotCacheDownload`, and excluded `deezer` from `scheduleQueuePrewarm`.
- [1700000000018-CanonicalIntegrityFixes.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000018-CanonicalIntegrityFixes.ts): Additive non-destructive SQL reconciliation migration.
- Regression test updates: [canonical-catalog.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/canonical-catalog.spec.ts), [hot-cache-fast-playback.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/storage/hot-cache-fast-playback.spec.ts), [rooms-playback.service.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms-playback.service.spec.ts).

---

## 4. Build, Test & Runtime Verification Results

- **Server Build & Unit Tests**: `npm run build` (`nest build`) exited `0`; `npm test` (`jest`) passed **60/60 suites, 460/460 tests**.
- **Client Build & Unit Tests**: `npm run build` (`tsc -b && vite build`) exited `0`; `npm test` (`vitest run`) passed **20/20 files, 125/125 tests**.
- **Docker Container Health**: Rebuilt `afterhours-server` via `docker compose up -d --build --no-deps --wait server`; all 5 containers (`afterhours-db`, `afterhours-redis`, `afterhours-pot`, `afterhours-server`, `afterhours-gateway`) observed Up/Healthy.
- **Database Migration**: `CanonicalIntegrityFixes1700000000018` applied cleanly via `AppDataSource.runMigrations()`.
- **Pre-M8.0 Follow-up Noted for M8.1**: During live browser testing, `SmartQueueService` (`smart-queue.service.ts`) created 3 new recommendation `tracks` rows (`Thinkin Bout You`, `Melting`, `Dive`) with `canonical_track_id = NULL` (and saved external tracks under `provider: 'youtube'`). `RoomsPlaybackService` lazily links tracks when played, and wiring `CanonicalCatalogService` into `SmartQueueService` / `DiscoveryService` is recommended for M8.1.

---

## 5. Final Determination

- **M8.0 Stabilization:** **PASS**
- **M6.9D/E Stabilization:** **PASS**
- **Safe to proceed to M8.1:** **YES**
