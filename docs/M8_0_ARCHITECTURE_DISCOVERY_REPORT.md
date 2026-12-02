# Afterhours V2 — M8.0 & M6.9D/E Architecture Discovery Report

**Date:** 2026-11-30  
**Scope:** Pre-schema inspection of existing database schema, live record counts, provider adapters, Hot Cache, Telegram Vault, and playback pipelines.

---

## 1. Existing Database Schema & Live Record Counts

Inspected TypeORM entity definitions under `server/src/database/entities/`, `server/src/database/database.module.ts` (`synchronize: false`, `migrationsRun: false`), and live PostgreSQL (`afterhours-db`) tables:

| Table | Live Rows | Current Role & Constraints |
| --- | ---: | --- |
| `tracks` | 106 | Core catalog track rows referenced by `playlist_items`, `room_queue_items`, `room_playbacks`, `personal_playbacks`, `track_sources`, `track_lyrics`, `vault_inventory_items`. All 106 rows currently have `recording_type='original'`, `metadata_status='verified'`. |
| `artists` | 11 | Artist entities (`tracks.artist_id` nullable FK `SET NULL`). |
| `albums` | 9 | Album entities (`tracks.album_id` nullable FK `SET NULL`). |
| `track_sources` | 106 | 1:1 with `tracks` (`69` YouTube external, `21` Audius external, `8` `telegram_vault` external, `7` `telegram_vault` `local_flac`, `1` SoundCloud external). |
| `media_assets` | 15 | Physical stored objects (`5` `cloudflare_r2` verified `standard_audio`, `10` `local_disk` pending). Referenced by `track_sources.media_asset_id`. |
| `hot_cache_entries` | 2 | Cached external tracks (`1` YouTube `local_disk` `ready` 3.93 MB; `1` SoundCloud `cloudflare_r2` `failed`). Unique index on `(provider, external_id)`. |
| `vault_inventory_items` | 16 | Discovered Telegram Vault messages (`chat_id`, `message_id`, `track_id`, `media_asset_id`). |
| `playlist_items` | 6 | References `tracks(id)` via `track_id`. |
| `room_queue_items` | 96 | References `tracks(id)` via `track_id`. |
| `migrations` | 17 | TypeORM migration history up to `AdminWebAuthAndSessions1700000000016`. |

---

## 2. Current Identity & Relationship Gaps

1. **Track Identity Couples Recording & Single Provider:**
   - `RoomsPlaybackService.resolveTrackAudioSource` and `ensureTrackEntity` create one `Track` row per `(provider, externalId)` (`TrackSource`). Two providers representing the same recording (e.g., SoundCloud upload + YouTube video + Telegram Vault FLAC) produce separate `Track` rows with no shared canonical identity.
   - `Track.recordingType` supports only 5 values (`original | live | remix | cover | remastered`), missing `acoustic`, `instrumental`, `karaoke`, `radio_edit`, `extended`, `demo`, `clean`, and `explicit` status, as well as multi-artist attribution, release date, and matching confidence/provenance.
2. **Hot Cache & MediaAsset Lack Canonical Identity:**
   - `HotCacheEntry` indexes solely `(provider, externalId)` with no `canonical_track_id` or `track_asset_id`.
   - `MediaAsset` stores physical codec/size/sha256/backend/key with no link back to a `CanonicalTrack` or `TrackAsset`.
3. **Catalog Search & Deezer Normalization:**
   - `CatalogService` only queries `Track`, `Artist`, `Album`, `Genre`. Deezer search results from `DeezerProvider` remain transient in `SearchService` and are not persisted or normalized into `CanonicalTrack` / `TrackAsset`.

---

## 3. Existing Playback, Storage & Streaming Architecture

- **Personal Playback (`PersonalPlaybackService`) & Private Jam (`RoomsPlaybackService`):** Both share `RoomsPlaybackService.resolveTrackAudioSource` -> `AudioService` (`FFmpeg` -> `fMP4` -> `Mp4BoxParser` -> binary WebSocket -> Browser MSE).
- **Storage & Hot Cache (`StorageService`, `HotCacheService`, `ActiveStreamRegistry`):**
  - `HotCacheService` supports single-flight download to `DATA_DIR/temp/*.part`, SHA-256 verification, atomic commit to `LocalDiskProvider` or `CloudflareR2Provider`, and LRU eviction strictly scoped to `hot-cache/*` keys while skipping `pinned` and `ActiveStreamRegistry` IDs.
  - `RoomsPlaybackService` enqueues non-blocking `HotCacheService.cacheTrackSingleFlight` for `youtube` and `soundcloud` (respecting `VaultOnlyMode` and `MusicSourceConfigService` policy).
  - HTTP `206 Partial Content` Range streaming exists on `/api/rooms/:id/vault-audio` (feature-flagged `JAM_EXPERIMENTAL_NATIVE_AUDIO`).
- **Missing Optimization Links (to address in Phase 2):**
  - `ActiveStreamRegistry` integration with active FFmpeg playback streams on Hot Cache hits so actively playing cache entries are never evicted by LRU.
  - Background non-blocking R2 upload path after local ready commit (or avoiding blocking playback startup on R2 uploads), queue pre-warm with bounded concurrency + cancellation, and measurable latency telemetry for hit/miss/resolve/seek/first-segment.

---

## 4. Architecture Decision: Additive `CanonicalTrack` + `TrackAsset`

**Decision:** Keep existing `tracks` (`Track`), `track_sources` (`TrackSource`), `media_assets` (`MediaAsset`), `hot_cache_entries` (`HotCacheEntry`), `playlist_items`, `room_queue_items`, and `vault_inventory_items` tables intact so 100% of existing FKs, APIs, playlists, queues, and playback sessions continue working with zero breaking changes.

Add two new normalized tables + additive nullable FKs:
1. `canonical_tracks` (`CanonicalTrack`): Logical recording identity with normalized matching keys (`normalized_title`, `normalized_artist`), `version_type`, `version_markers`, `artists` (`jsonb`), `isrc`, `explicit`, `release_date`, `artwork_url`, `metadata_source`, `metadata_confidence`.
2. `track_assets` (`TrackAsset`): Provider/storage asset mapping referencing `canonical_track_id` (`CASCADE`), optional `legacy_track_id`, `media_asset_id`, `hot_cache_entry_id`, `source_kind`, `provider`, `provider_track_id` (unique per `(provider, provider_track_id)`), `availability_state`, `playback_capability`, `verification_state`, `match_confidence`, `match_reason`, and `original_metadata`.
3. **Additive Nullable Columns** on `tracks` (`canonical_track_id`), `media_assets` (`canonical_track_id`, `track_asset_id`), and `hot_cache_entries` (`canonical_track_id`, `track_asset_id`), populated idempotently by an additive backfill migration without altering or deleting any existing records.
