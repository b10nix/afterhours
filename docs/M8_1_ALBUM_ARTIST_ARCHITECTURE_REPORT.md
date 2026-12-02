# M8.1 — Album & Artist Catalog System: Architecture Discovery Report

**Date:** 2026-12-01  
**Codebase:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`

---

## 1. Existing Architecture Findings

### Database & Entities (`server/src/database/entities/`)
- **`Artist` (`artists`)** and **`Album` (`albums`)** already exist (`1700000000003-CreateMusicCatalogAndQueue.ts`), serving local/Vault catalog tracks (`tracks.artist_id`, `tracks.album_id`).
- **`CanonicalTrack` (`canonical_tracks`)** and **`TrackAsset` (`track_assets`)** exist from M8.0, alongside `TrackMatcherService` and `CanonicalCatalogService` (`upsertProviderTrackAsset`, `normalizeProviderTrack`).
- **Identified Schema Gaps for M8.1**:
  1. `artists` and `albums` lack provider identity columns (`provider`, `provider_artist_id` / `provider_album_id`), composite unique constraints `(provider, provider_artist_id)` / `(provider, provider_album_id)`, structured release metadata (`album_type`, `release_date`, `track_count`, `explicit`, `availability_state`, `verified`, `provider_metadata`), and external links.
  2. No **`AlbumTrack` (`album_tracks`)** junction entity exists to represent deterministic ordered relationships (`disc_number`, `track_position`) between `Album` and `CanonicalTrack` with `provider_track_id` traceability.
  3. No normalized credit/relationship entities exist (`AlbumArtist`, `CanonicalTrackArtist`) to model primary artists, featured artists, and album artists cleanly without relying solely on free-text strings.

### Provider Capabilities (`server/src/providers/`)
- **`DeezerProvider`** (`deezer.provider.ts`): Currently sets `canSearchArtists: false`, `canSearchAlbums: false` and exposes only `searchTracks`, `getTrackDetails`, `resolvePlayback`, `downloadPreviewToFile`, and `verifyConnectionAndArl`. Its REST API natively provides structured endpoints for album search (`/search/album`), artist search (`/search/artist`), album details & tracklists (`/album/:id`), artist profiles (`/artist/:id`), artist top tracks (`/artist/:id/top`), and artist discographies (`/artist/:id/albums`). **Deezer is selected as the primary Album & Artist catalog provider.**
- **`SoundCloudProvider` & `YouTubeProvider`**: Neither exposes equivalent structured multi-disc album tracklists, release types (`album`/`single`/`ep`), or authoritative artist discographies. Per architectural rules, album/artist metadata will never be fabricated from raw YouTube/SoundCloud track titles.
- **Regional Provider Constraint**: Prior live checks from host egress showed `https://api.deezer.com/infos` returning `{ country: 'IN', open: false }`. M8.1 must handle provider unavailability, HTTP 4xx/5xx, quota limits (`code: 4`), timeouts, and empty responses gracefully without caching errors as empty successes or bypassing regional restrictions.

### Backend Search, Catalog & Caching (`server/src/`)
- **`SearchController` / `SearchService`**: `GET /api/search` currently queries local `Artist` and `Album` rows and delegates only track/playlist discovery to `ProviderManagerService`. It does not support paginated album/artist external catalog search, source availability status, or Redis-cached structured results.
- **`CatalogController` / `CatalogService`**: Exposes `GET /api/artists`, `GET /api/artists/:id`, `GET /api/albums`, `GET /api/albums/:id` using strict UUID lookup only and returning unenriched legacy `Track` joins. Adding catalog resolution by internal UUID or composite `provider:providerId` (plus `/albums/:id/tracks`, `/artists/:id/top-tracks`, `/artists/:id/albums`, and search endpoints) while preserving backward-compatible UUID routes keeps existing clients intact.
- **`RedisCacheService`**: Ready for structured JSON caching with explicit TTLs and key invalidation (`catalog:album:...`, `catalog:artist:...`, `catalog:search:...`) and safe automatic in-memory fallback when Redis is unreachable. Only valid responses will be cached; provider failures/unavailability will bypass cache writes.

### Frontend (`client/src/`) & Playback Integration
- **`SearchPage.tsx`**: Uses shared input without autofocus on mount (`M4.2.1`), currently lacks category tabs (`Songs`, `Albums`, `Artists`), pagination per category, and provider unavailable notices.
- **`AlbumPage.tsx` & `ArtistPage.tsx`**: Already mounted at `/albums/:id` and `/artists/:id` (plus we will also alias `/album/:id` and `/artist/:id`), currently using legacy dark hardcoded classes (`bg-[#242424]`) and missing album type/release date, Shuffle action, Artist discography tabs (`Albums`, `Singles & EPs`), Top Tracks (`Play All` / `Shuffle`), and canonical playback mapping.
- **Playback (`playback.service.ts` & `useQueueStore`)**: `playbackService.playTrack(track, navigate, queueContext)` supports passing ordered or shuffled queues for Personal Listening (and queues items cleanly via `QueueService` when in Private Jam). For M8.1, Album Play All / Shuffle and Artist Top Tracks Play All / Shuffle will pass canonical/provider metadata cleanly through `playbackService` without modifying the WebSocket binary protocol or Direct R2 deferred Personal Playback architecture.

---

## 2. Implementation Architecture Decisions

1. **Extend existing `Album` and `Artist` tables additively** rather than creating duplicate parallel `canonical_albums` / `canonical_artists` tables, preserving existing Vault foreign keys (`tracks.album_id`, `tracks.artist_id`).
2. **Add normalized relationship tables**: `album_tracks` (`Album` <-> `CanonicalTrack`), `album_artists` (`Album` <-> `Artist` with `role`), and `canonical_track_artists` (`CanonicalTrack` <-> `Artist` with `role`).
3. **Structured Catalog Availability Envelope**: Endpoints returning external Deezer data expose `providerStatus: 'available' | 'disabled' | 'unavailable'` (plus `availabilityReason`) cleanly so frontend UIs distinguish "no matches" from "provider disabled by admin policy" or "provider unavailable in this region / network error".
4. **Strict Playback Eligibility**: Catalog tracks mapped from Deezer into `CanonicalTrack` + `TrackAsset` retain honest `PreviewOnly` / `MetadataOnly` capability markers on the Deezer asset, allowing `RoomsPlaybackService` / eligible-provider resolution to resolve playable full tracks across enabled sibling providers (Vault / SoundCloud / YouTube) without ever caching 30s previews as full-track Hot Cache entries.

> **Live Verification Addendum (2026-12-01):** Schema Migration `1700000000019`, Redis catalog caching, canonical album/artist APIs, Personal Playback, and Private Jam synchronization were verified live against the Docker Compose runtime (`afterhours-db`, `afterhours-redis`, `afterhours-server`, `afterhours-gateway`). Deezer API availability remained regionally restricted (`country: "India"`, `open: false`), handled via the structured `providerStatus: "unavailable"` contract.
