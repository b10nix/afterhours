# M8.2 — Artist-Centric Catalog Experience & Discovery: Implementation Report

**Date:** 2026-12-01  
**Project Root:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`

---

## 1. Status Classification

- **Implementation:** **PASS**
- **Automated Tests:** **PASS**
- **Live API:** **PASS**
- **Browser Verification:** **PASS**
- **Provider Availability (Deezer):** **PARTIAL / BLOCKED BY REGION** (`open: false`, `country: "India"`; artist search, `Discovery` album detail, and artist top tracks returned live metadata while `/artist/:id/albums` and `/search/album` remain regionally restricted)

---

## 2. Files Created & Modified

### Backend (`server/src/`)
- [catalog-discovery.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/catalog-discovery.service.ts):
  - Added `runSingleFlight<T>` request deduplication across `searchArtists`, `getArtistDetail`, and `getArtistAlbums`.
  - Extended `CatalogAlbumDetailDto`, `CatalogArtistDetailDto`, and `PagedCatalogApiResponse<T>` with `isCachedFallback`, `cachedAt`, `topTracksTotal`, `topTracksHasMore`, and `albumsHasMore`.
  - Updated `getArtistDetail` to use `getArtistTopTracksPaged` / `getArtistAlbumsPaged`, detect region-restricted empty responses via `checkCatalogAvailability()`, merge albums from both `album.artistId` and `album_artists`, fall back to `CanonicalTrack`s in `album_tracks` when remote top tracks are unavailable, and populate `isCachedFallback: true` + `cachedAt` on provider outage.
  - Updated `getArtistAlbums` to support live incremental pagination (`page > 1` or `type` filter) via `deezerProvider.getArtistAlbumsPaged` with Redis caching and persisted DB fallback.
- [catalog-discovery.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/catalog/catalog-discovery.spec.ts):
  - Added M8.2 test covering concurrent single-flight deduplication, `Albums` / `Singles & EPs` / `Compilations` separation, incremental page-2 discography loading, and `isCachedFallback` recovery after provider timeout.

### Frontend (`client/src/`)
- [CatalogArtwork.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/components/common/CatalogArtwork.tsx) *(new)*:
  - Reusable artwork component with `onError` placeholder fallback (`album` -> `Disc3`, `track` -> `Music`, `artist` -> artist initial), automatic state reset on `src` change, and `rejectYoutubeThumbnails` guard (`i.ytimg.com`, `img.youtube.com`, `i9.ytimg.com`).
- [api.types.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/types/api.types.ts):
  - Added `topTracksTotal`, `topTracksHasMore`, `albumsHasMore`, `isCachedFallback`, and `cachedAt` to `ArtistDto` and `AlbumDto`.
- [SearchPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/SearchPage.tsx):
  - Added `handleQueryChange` syncing `?q=` and `?tab=` to URL search params (`replace: true`) so Back navigation from `/artist/:id` or `/album/:id` preserves both query and selected tab.
  - Replaced raw album/artist `<img>` elements with `CatalogArtwork` (`rejectYoutubeThumbnails`) and formatted artist follower/release metadata on artist cards.
- [ArtistPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/ArtistPage.tsx):
  - Integrated `CatalogArtwork` for artist hero portrait, top track thumbnails, and release cards.
  - Added cached-catalog notice + **Retry** button (`data-testid="artist-retry-btn"`), **Show More Top Tracks** pagination (`data-testid="artist-top-tracks-load-more"`), and **View All** incremental discography loading per section (`Albums`, `Singles & EPs`, `Compilations`).
- [AlbumPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/AlbumPage.tsx):
  - Integrated `CatalogArtwork` (`rejectYoutubeThumbnails`) for album hero cover and added cached-catalog notice + **Retry** button (`data-testid="album-retry-btn"`).
- [m81-catalog.spec.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/m81-catalog.spec.tsx):
  - Added M8.2 UI tests for `CatalogArtwork` YouTube thumbnail rejection/fallback, `isCachedFallback` notice + Retry button, `Show More Top Tracks`, `View All` discography button, and `Compilations` section rendering.

---

## 3. Database & Cache Behavior

- **Database Changes**: None (zero migrations added; M8.1 schema reused cleanly).
- **Cache Behavior (`RedisCacheService`)**:
  - `m81:catalog:v1:search:artists:<q>:<page>:<limit>` (`TTL 300s`)
  - `m81:catalog:v1:artist:<idOrKey>` (`TTL 900s`)
  - `m81:catalog:v1:artist:<idOrKey>:top:<page>:<limit>` (`TTL 900s`)
  - `m81:catalog:v1:artist:<idOrKey>:albums:<type|all>:<page>:<limit>` (`TTL 900s`)
  - `m81:catalog:v1:album:<idOrKey>` (`TTL 900s`)
  - Error / `unavailable` / `disabled` responses are never written to Redis; policy updates bump `cacheEpoch`.
