# Afterhours V2 — M8.0 CanonicalTrack + TrackAsset + Catalog Foundation Report

**Milestone:** M8.0 — Phase 1 Identity Foundation  
**Date:** 2026-11-30  
**Status:** Implemented and verified (TypeORM migration applied cleanly, 60/60 backend suites / 457/457 tests passed, 20/20 frontend files / 125/125 tests passed, live Docker & PostgreSQL verified)

---

## 1. Files Created & Modified

### Created
- `docs/M8_0_ARCHITECTURE_DISCOVERY_REPORT.md` — Pre-schema codebase & live PostgreSQL audit.
- `server/src/database/entities/canonical-track.entity.ts` — `CanonicalTrack` (`canonical_tracks`) & `CanonicalVersionType`.
- `server/src/database/entities/track-asset.entity.ts` — `TrackAsset` (`track_assets`), `TrackAssetSourceKind`, `TrackAssetAvailabilityState`, `TrackAssetPlaybackCapability`, `TrackAssetVerificationState`, and unique `(provider, provider_track_id)` constraint (`UQ_track_assets_provider_track`).
- `server/src/database/migrations/1700000000017-CanonicalTrackAndTrackAsset.ts` — Additive TypeORM migration & idempotent deterministic backfill for `tracks`, `track_sources`, `media_assets`, and `hot_cache_entries`.
- `server/src/catalog/track-matcher.service.ts` — Conservative version-aware matching & deduplication engine (`ISRC`, normalized title + artist + duration tolerance `<= 3000ms`, explicit/clean & 10+ version guards, false-positive title-only rejection).
- `server/src/catalog/canonical-catalog.service.ts` — Canonical lookup, provider asset upsert, Deezer public/preview normalization, Vault/MediaAsset/HotCache asset linking, idempotent legacy backfill helper, and sanitized DTO serialization.
- `server/src/catalog/catalog.canonical.spec.ts` / `server/src/catalog/canonical-catalog.spec.ts` — 10 comprehensive M8.0 unit & compatibility tests.

### Modified
- `server/src/database/entities/track.entity.ts`, `media-asset.entity.ts`, `hot-cache-entry.entity.ts`, `index.ts` — Added additive nullable `canonical_track_id` / `track_asset_id` columns and registered `CanonicalTrack` + `TrackAsset` in `DOMAIN_ENTITIES`.
- `server/src/providers/interfaces/music-provider.interface.ts` & `server/src/providers/adapters/deezer.provider.ts` — Added `isrc`, `explicit`, `artists`, and `releaseDate` extraction on public Deezer track normalization without requiring ARL.
- `server/src/catalog/catalog.module.ts` & `server/src/catalog/catalog.controller.ts` — Registered `TrackMatcherService` and `CanonicalCatalogService`; exposed `GET /api/catalog/canonical`, `GET /api/catalog/canonical/:id`, and `GET /api/catalog/assets/:provider/:externalId` while keeping all legacy `/api/tracks`, `/api/artists`, `/api/albums`, `/api/genres` routes intact.
- `server/src/search/search.module.ts` & `server/src/search/search.service.ts` — Normalized discovery search results into `CanonicalTrack` + `TrackAsset` and attached `canonicalTrackId` to `externalTracks` while maintaining backward compatibility.

---

## 2. Entity & Migration Changes + Backward Compatibility

- **Zero Destructive Schema Changes:** All 106 existing `tracks`, 106 `track_sources`, 15 `media_assets`, 2 `hot_cache_entries`, 16 `vault_inventory_items`, 6 `playlist_items`, and 96 `room_queue_items` remained untouched.
- **Migration Execution (`CanonicalTrackAndTrackAsset1700000000017`):**
  - Pre-migration live counts: `{ tracks: 106, trackSources: 106, mediaAssets: 15, hotCache: 2 }`.
  - Post-migration live counts: `{ tracks: 106, canonicalTracks: 106, trackAssets: 106, linkedTracks: 106, linkedMediaAssets: 15, linkedHotCache: 1 }`.
- **Rollback Strategy:** `migration:revert` cleanly drops the additive `canonical_track_id` / `track_asset_id` columns and `track_assets` / `canonical_tracks` tables without touching any legacy catalog, playlist, queue, or Vault rows.

---

## 3. API Changes

- **New Read Endpoints:**
  - `GET /api/catalog/canonical?page=&limit=` — Paginated canonical tracks with `assets[]`, `isPlayable`, `isAvailable`, and sanitized provider metadata.
  - `GET /api/catalog/canonical/:id` — Canonical track detail + mapped provider/storage assets.
  - `GET /api/catalog/assets/:provider/:externalId` — Provider asset + canonical identity resolution.
- **Backward Compatibility:** `GET /api/tracks`, `GET /api/tracks/:id`, and `GET /api/search` retain exact existing response shapes (`externalTracks` adds optional `canonicalTrackId` without breaking consumers). No signed URLs, ARLs, cookies, or internal storage credentials are exposed.

---

## 4. Test & Build Results

- **Backend Build (`cd server && npm run build`):** Passed (`0` errors).
- **Backend Jest (`cd server && npm test`):** **60/60 test suites passed, 457/457 tests passed** (including `src/catalog/canonical-catalog.spec.ts` and `src/database/entities/entities.spec.ts`).
- **Frontend Build (`cd client && npm run build`):** Passed (`tsc -b && vite build`, `1703` modules).
- **Frontend Vitest (`cd client && npm test`):** **20/20 test files passed, 125/125 tests passed**.

---

## 5. Live Docker & Real Provider Verification

- `GET /api/catalog/canonical` returned `200 OK` (`119` total canonical tracks after live search normalization).
- `GET /api/tracks` returned `200 OK` (`106` legacy catalog tracks intact).
- `GET /api/search?q=midnight+city&limit=5` returned `5` live external SoundCloud tracks, all `5/5` automatically normalized and linked with `canonicalTrackId`.
- **Deezer Provider Limitation:** In host egress region `IN`, `https://api.deezer.com/infos` returns `open: false`, so live Deezer `/search/track` returns `0` results (whereas `/track/:id` returns `200 OK`). Deezer catalog normalization and URL sanitization were verified via automated unit tests (`canonical-catalog.spec.ts`).
