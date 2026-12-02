# Afterhours V2 — Canonical Catalog, Hot Cache & Fast Playback Architecture

**Milestones:** M8.0 Identity Foundation & M6.9D/E Hot Cache + Fast Playback Integration  
**Last Updated:** 2026-11-30

---

## 1. Domain Model & Entity Relationships

- **`CanonicalTrack` (`canonical_tracks`):** Represents one logical musical recording independent of provider or storage location. Stores normalized matching keys (`normalized_title`, `normalized_artist`), `version_type` (13 recording variants), `version_markers`, `artists` (`jsonb`), `isrc`, `explicit`, `release_date`, and metadata provenance.
- **`TrackAsset` (`track_assets`):** Maps one provider-specific or storage-specific representation (`deezer`, `soundcloud`, `youtube`, `audius`, `telegram_vault`, `local_disk`, `cloudflare_r2`) to a `CanonicalTrack`, enforced unique per `(provider, provider_track_id)`. Distinguishes `source_kind` (`catalog_metadata`, `external_track`, `playable_asset`, `stored_media`, `hot_cache_object`, `vault_object`), `availability_state`, `playback_capability`, and `verification_state`.
- **Legacy Backward Compatibility:** `tracks` (`canonical_track_id`), `media_assets` (`canonical_track_id`, `track_asset_id`), and `hot_cache_entries` (`canonical_track_id`, `track_asset_id`) hold additive nullable links so existing `PlaylistItem`, `RoomQueueItem`, `PersonalPlayback`, `RoomPlayback`, and `VaultInventoryItem` foreign keys continue operating unchanged.

```mermaid
erDiagram
    canonical_tracks ||--o{ track_assets : "has assets"
    canonical_tracks ||--o{ tracks : "backfills / maps"
    track_assets }o--o| media_assets : "stored media"
    track_assets }o--o| hot_cache_entries : "hot cache object"
    tracks ||--o{ track_sources : "legacy sources"
    tracks ||--o{ playlist_items : "playlists"
    tracks ||--o{ room_queue_items : "jam queues"
    tracks ||--o{ vault_inventory_items : "vault imports"
```

---

## 2. Search & Canonical Normalization Flow

1. `SearchService.search()` queries local PostgreSQL tracks (`Track` + verified `MediaAsset`) in parallel with `ProviderManagerService.searchDiscovery()`.
2. `ProviderManagerService` enforces `MusicSourceConfigService` runtime policy (`deezerEnabled`, `soundcloudEnabled`, `youtubeMode`: `on | fallback_only | off`).
3. `CanonicalCatalogService.normalizeProviderTrack()` normalizes external results (SoundCloud, Deezer, YouTube, Audius) via `TrackMatcherService` (`ISRC` -> normalized title + primary artist + duration `<= 3000ms`, strict version-mismatch refusal) and attaches `canonicalTrackId` to each `NormalizedTrack`.

---

## 3. Playback Resolution, Hot Cache & Streaming Pipeline

```mermaid
flowchart TD
    Req["Personal (/me/playback/play) or Jam (/rooms/:id/playback/play)"] --> Policy{"Check MusicSourceConfigService Policy"}
    Policy -- Disabled Provider / Vault OFF --> Deny["503 ServiceUnavailableException"]
    Policy -- Permitted --> Vault{"Vault Enabled & Verified MediaAsset?"}
    Vault -- Yes --> StorageRead["StorageProvider (LocalDisk / R2) -> ReadableInput"]
    Vault -- No / External --> CanonMap["Upsert CanonicalTrack + TrackAsset"]
    CanonMap --> HCHit{"Hot Cache Hit? (Exact or Eligible Sibling)"}
    HCHit -- Yes --> HCInput["Fast Path: HotCacheService -> StorageProvider Input + hotCacheEntryId"]
    HCHit -- No --> ProvResolve["ProviderManagerService.resolvePlaybackWithFallback()"]
    ProvResolve --> BgCache["Non-Blocking enqueueHotCacheDownload() (SC / YT / Deezer)"]
    ProvResolve --> StreamStart["Direct URL / Resolved Input"]
    HCInput --> FFmpeg["AudioService: Acquire ActiveStreamRegistry + FFmpeg -> fMP4 -> Mp4BoxParser -> Binary WS -> MSE"]
    StorageRead --> FFmpeg
    StreamStart --> FFmpeg
```

---

## 4. Hot Cache Lifecycle, R2 Verification & LRU Safety

1. **Write Path:** `HotCacheService.cacheTrackSingleFlight()` coalesces concurrent requests per `(provider, externalId)`, streams to `DATA_DIR/temp/*.part`, verifies file existence/max track size, computes SHA-256, commits to configured `StorageProvider` (`local_disk` or `cloudflare_r2`), verifies `exists(finalKey)` before transitioning to `HotCacheStatus.Ready`, links `CanonicalTrack` + `TrackAsset`, and deletes `.part` in `finally`.
2. **Active Stream Protection & LRU Eviction:** `AudioService.startStream()` acquires `hotCacheEntryId` in `ActiveStreamRegistry` and releases it on error/close/stop. `HotCacheService.evictLru()` strictly queries `hot_cache_entries` with `hot-cache/*` keys, skips `pinned`, `ActiveStreamRegistry` IDs, and `Downloading`/`Evicting` rows, and never touches `vault/*` objects.
3. **Bounded Queue Pre-Warm:** `RoomsPlaybackService.scheduleQueuePrewarm()` warms at most the next 2 tracks with concurrency `<= 2`, enforces `VaultOnlyMode` and `MusicSourceConfigService`, and cancels stale jobs on skip/room close.
4. **Telemetry:** `PlaybackPerformanceMetricsService` exposes hit/miss rate, lookup/resolve/download/R2 upload/startup/first-segment/seek latencies on `GET /api/admin/ops/telemetry`.
