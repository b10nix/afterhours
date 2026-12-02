# M8.2 — Artist-Centric Catalog Experience & Discovery: Architecture Report

**Date:** 2026-12-01  
**Project Root:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`

---

## 1. Architecture Review & Gap Findings

Building on the M8.0 (`CanonicalTrack` / `TrackAsset`) and M8.1 (`Artist`, `Album`, `AlbumTrack`, `AlbumArtist`, `CanonicalTrackArtist`) foundation, codebase inspection identified the following specific M8.2 gaps:

1. **Cached Catalog Fallback & Availability Honesty (`CatalogDiscoveryService`)**:
   - Previously, `getArtistDetail` and `getAlbumDetail` did not expose `isCachedFallback` / `cachedAt` indicators when returning persisted PostgreSQL catalog rows during provider failures.
   - `getArtistDetail` previously relied on `artist.tracks` for fallback tracks and `album.artistId` for albums, missing albums linked via `album_artists` credits or `CanonicalTrack`s hydrated via `album_tracks` when remote top-tracks returned empty.
   - Concurrent identical requests for `searchArtists`, `getArtistDetail`, and `getArtistAlbums` lacked single-flight request deduplication.
   - `getArtistAlbums` sliced only the initial hydrated album array instead of supporting live incremental pagination for pages beyond the initial fetch.

2. **Artwork Fallback & YouTube Thumbnail Guard (`client/src/`)**:
   - `SearchPage.tsx`, `ArtistPage.tsx`, and `AlbumPage.tsx` rendered raw `<img>` elements without `onError` fallback handlers. When external CDN URLs failed DNS or returned errors, the browser displayed broken image indicators instead of Afterhours placeholders (`Disc3`, `Music`, or artist initial).
   - Album and artist cards needed explicit filtering to avoid rendering YouTube video thumbnails (`i.ytimg.com`, `img.youtube.com`, `i9.ytimg.com`) as album/artist artwork.

3. **Search Navigation State & Artist Discography UX (`SearchPage.tsx`, `ArtistPage.tsx`, `AlbumPage.tsx`)**:
   - `SearchPage.tsx` synced `?tab=` on tab change, but typing in the search input did not sync `?q=` into URL search parameters; navigating to `/artist/:id` and pressing Back lost the typed query if the user had not switched tabs afterward.
   - `ArtistPage.tsx` lacked incremental "Show More Top Tracks" pagination, discography "View All" / incremental section loading, and a "Retry" button on cached/unavailable provider notices.

---

## 2. M8.2 Architectural Decisions

- **No Schema Changes Required**: All M8.2 requirements fit cleanly within the existing M8.1 PostgreSQL schema (`artists`, `albums`, `album_tracks`, `album_artists`, `canonical_track_artists`) without adding migrations or modifying user/Vault tables.
- **On-Demand Single-Flight Hydration & Redis Caching**: `CatalogDiscoveryService` deduplicates concurrent identical requests in-memory via `runSingleFlight`, caches healthy responses in Redis (`300s` search, `900s` details/top-tracks/discography), and never caches unavailable/disabled error responses.
- **Honest Cached Fallback Contract**: `CatalogArtistDetailDto`, `CatalogAlbumDetailDto`, and `PagedCatalogApiResponse<T>` expose optional `isCachedFallback` and `cachedAt` fields so the UI clearly distinguishes live provider responses from persisted database fallbacks and offers an explicit Retry action.
- **Reusable `CatalogArtwork` Component**: Centralizes `onError` fallback state (resetting on `src` change), YouTube thumbnail rejection for album/artist slots, and theme-consistent Afterhours placeholders across Search, Artist, and Album views without introducing an unnecessary image proxy.
