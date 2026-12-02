# M8.1 — Album & Artist Catalog System: Verification Report

**Date:** 2026-12-01  
**Project Root:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`

---

## 1. Automated Build & Test Verification (Latest Post-Edit Run)

| Check | Scope | Command | Result | Status |
|---|---|---|---|---|
| **Backend Build** | Full NestJS TypeScript compile (`server/`) | `npm run build` (`nest build`) | Exited `0` | **PASS** |
| **Backend Test Suite** | Full Jest suite including M8.1 catalog, Deezer adapter, search, entities, regression fix | `npm test` (`jest`) | **62/62 suites passed, 468/468 tests passed** (`65.87 s`) | **PASS** |
| **Frontend Build** | Full TypeScript + Vite bundle (`client/`) | `npm run build` (`tsc -b && vite build`) | Exited `0` (`25.88 s`) | **PASS** |
| **Frontend Test Suite** | Full Vitest suite including `SearchPage`, `AlbumPage`, `ArtistPage`, playback collection & APIs | `npm test` (`vitest run`) | **21/21 files passed, 133/133 tests passed** | **PASS** |

---

## 2. Live Docker Runtime, Migration `019` & Database Integrity

### Docker Compose Runtime Health (`deploy/docker-compose.yml`)
- `afterhours-db` (`postgres:16-alpine`): Healthy (`pg_isready` accepting connections on `5432`).
- `afterhours-redis` (`redis:7-alpine`): Healthy (`redis-cli ping` -> `PONG`).
- `afterhours-pot` (`brainicism/bgutil-ytdlp-pot-provider:latest`): Healthy.
- `afterhours-gateway` (`caddy:2-alpine`): Up on `:8080`.
- `afterhours-server` (`deploy-server`): Rebuilt with M8.1 fixes and Healthy on `:3000`.
- Readiness probe `GET http://localhost:8080/api/health/ready` -> `200 OK` (`{"isReady":true,"details":{"database":{"status":"connected","latency_ms":8},"storage":{"dataRootAccessible":true,"cacheAccessible":true,"flacAccessible":true}}}`).

### Migration `1700000000019-AlbumArtistCatalogSystem` & Row Preservation
Applied safely via `AppDataSource.runMigrations()` inside `afterhours-server`:
- Applied cleanly after the 19 prior migrations (`1700000000000`–`1700000000018`): `newlyApplied: ["AlbumArtistCatalogSystem1700000000019"]`.
- Verified all 5 `UQ_*` constraints present in `pg_constraint`: `UQ_album_artists_album_artist_role`, `UQ_album_tracks_album_disc_pos`, `UQ_albums_provider_album`, `UQ_artists_provider_artist`, `UQ_canonical_track_artists_track_artist_role`.

| Table | Pre-Migration Count | Post-Verification Count | Integrity Notes |
|---|---|---|---|
| `tracks` / `track_sources` | `110` / `110` | `111` / `111` | Preserved (`+1` Smart Queue track during Jam) |
| `media_assets` | `15` | `15` | 100% preserved |
| `vault_inventory_items` | `16` | `16` | 100% preserved; `dup_vault_assets = 0` |
| `playlist_items` | `6` | `6` | 100% preserved |
| `room_queue_items` | `96` | `100` | Preserved (`+4` from Jam regression) |
| `hot_cache_entries` | `3` | `3` | `0` rows with `storage_backend = 'telegram_vault'` |
| `canonical_tracks` | `223` | `258` | Extended cleanly (`+35` discovered catalog tracks) |
| `track_assets` | `227` | `262` | `dup_track_assets = 0`, `dup_track_sources = 0` |
| `albums` / `artists` | `9` / `11` | `10` / `88` | Added Deezer `Discovery`; `dup_nonnull_albums = 0`, `dup_nonnull_artists = 0` |
| `album_tracks` | `12` (backfill) | `26` | `0` orphans; `Discovery` ordered `1.1`..`1.14` (`One More Time` -> `Too Long`) |
| `album_artists` / `canonical_track_artists` | `9` / `11` (backfill) | `11` / `25` | `0` orphan rows across all foreign keys |

---

## 3. Live Provider Availability (`DeezerProvider` Inside `afterhours-server`)

| Method / Endpoint | Live Observed Result | Classification |
|---|---|---|
| `checkCatalogAvailability()` (`/infos`) | `{ available: false, country: "India", reason: "region_restricted" }` | **BLOCKED BY REGION (`open: false`)** |
| `getArlStatus()` | `arlConfigured: true`, `arlState: "configured"` (secret redacted) | **CONFIGURED** |
| `searchArtistsPaged('Daft Punk', 3, 0)` | Returned `3` items (`total: 43`: `Daft Punk`, `Justice`, `Calvin Harris`) | **LIVE VERIFIED** |
| `getAlbumDetails('302127')` (`Discovery`) | `tracksLen: 14`, `hasAnyPreviewUrl: false`, `releaseDate: "2001-03-07"` | **LIVE VERIFIED (metadata-only in region)** |
| `getArtistDetails('27')` (`Daft Punk`) | `name: "Daft Punk"`, `fanCount: 5248004`, `albumCount: 0` | **LIVE VERIFIED (partial profile)** |
| `searchAlbumsPaged('Discovery', 3, 0)` | `count: 0`, upstream `total: 287` | **BLOCKED BY REGION (`open: false`)** |
| `getArtistTopTracksPaged('27', 3, 0)` / `getArtistAlbumsPaged('27', 3, 0)` | `count: 0`, `total: 0` | **BLOCKED BY REGION (`open: false`)** |

---

## 4. Live HTTP API, Redis Caching & Surgical Defects Fixed

Authenticated via `POST http://localhost:8080/api/auth/dev` (`200 OK`):
- `GET /api/albums/search?q=Love+Me+Not` -> `200` (`count: 1`, `providerStatus: "unavailable"`, `reason: "region_restricted"`).
- `GET /api/albums/deezer:302127` -> `200` (`Discovery`, `tracksCount: 14`, ordered `1.1`–`1.14`).
- `GET /api/albums/deezer:302127/tracks?page=1&limit=5` (`count: 5`, `total: 14`, `hasMore: true`) & `page=2` (`count: 5`, starts at pos `6`).
- `GET /api/artists/search?q=Daft+Punk` -> `200` (`count: 5`, `providerStatus: "available"`).
- `GET /api/artists/deezer:27` -> `200` (`Daft Punk`, `fanCount: 5248005`, `albumsLen: 1`, `providerStatus: "available"`), warm Redis latency `[7ms, 4ms]`.
- `GET /api/artists/<Ravyn Lenae UUID>` -> `200` (`topTracksLen: 2`, `albumsLen: 1`).
- `GET /api/search` across `all`, `songs`, `albums`, `artists` -> `200`.
- Input validation: `GET /api/albums/invalid!!id` -> `400`, `GET /api/albums/search?q=test&page=0&limit=999` -> `400`, `GET /api/albums/00000000-0000-4000-8000-000000000999` -> `404`.
- **Redis Cache Verification (`afterhours-redis`)**: Verified active TTLs on `m81:catalog:v1:album:deezer:302127` (`TTL=827`, `900s`), `m81:catalog:v1:artist:deezer:27` (`TTL=827`, `900s`), `m81:catalog:v1:search:artists:daft punk:1:5` (`TTL=272`, `300s`), and **zero** `m81:catalog:v1:search:albums:*` keys stored when `providerStatus` is `'unavailable'`.

### Two Live Defects Caught & Fixed (`catalog-discovery.service.ts` + `catalog-discovery.spec.ts`)
1. **Region-restricted search pagination leak**: When Deezer returned `items: []` with an upstream `total > 0` under `open: false`, `searchAlbums` and `searchArtists` returned inflated `total` / `hasMore: true`. Fixed so `paged.items.length === 0` clamps `total = itemsByKey.size` and `hasMore = false`; re-verified live on `/api/albums/search?q=Discovery` (`{"total": 1, "hasMore": false, "providerStatus": "unavailable", "reason": "region_restricted"}`).
2. **Duplicate Vault track rows in multi-file album view**: `Love Me Not / Love Is Blind` (`b3cfc258-a39c-425b-8aac-2cb80b7a6692`) showed duplicate rows (`1.1` and `1.1002`) pointing to the same `canonicalTrackId`. Fixed `getAlbumDetail` to deduplicate by `canonicalTrackId` (`tracksLen: 1`, `titles: ["Love Me Not"]` verified live).

---

## 5. Live Browser & Two-Context Private Jam Verification

> **Verification Harness Note:** Interactive browser verification ran against a temporary local Vite dev server (`http://localhost:5173` / `http://127.0.0.1:5173` with `VITE_ENABLE_DEV_LOGIN=true` proxying API/WS traffic to the Docker stack at `:8080`, then stopped after verification). Production builds do not expose dev-login personas.

### Solo Browser Walkthrough (`AliceHost` on `http://localhost:5173`)
- `/search`: Zero autofocus on mount (`focusedInputCount = 0`).
- **Search -> Albums (`Love`)**: Preserved query across tabs, rendered `catalog-provider-notice` (`region_restricted`), opened `Love Me Not / Love Is Blind` (`/album/b3cfc258-a39c-425b-8aac-2cb80b7a6692`), ran `Play All` (`Love Me Not`, timer `00:09 -> 01:57`), Seek (`200 OK`), and `Shuffle` (`200 OK`).
- **Deezer Catalog Album (`/album/deezer:302127`, `Discovery`)**: Rendered `2001-03-07`, `Album` badge, `14 tracks • 61:02` ordered `1..14`, clickable `Daft Punk` link; clicking `Play All` triggered honest toast `"No full-track streamable assets are currently available for this release."` without attempting 30s previews.
- **Search -> Artists (`Daft Punk` & `Ravyn Lenae`)**: Opened `Daft Punk` (`/artist/9830f8a7-1e4a-4efd-944c-f4f92a77d738`, `5,248,007 followers`, `Discovery` link) and `Ravyn Lenae` (`/artist/4b825b85-9bbb-41c9-8c94-0b8905723579`, `Top Tracks` 2 tracks, `Albums` card, `Play All` `00:00 -> 00:03`, Seek `01:46`, `Shuffle` `200 OK`).
- **Personal Playback Hot Cache Regression (`Midnight City`, `04:04`)**: `POST /api/me/playback/play` -> `200 OK`, timer advanced (`00:01 -> 00:03`), Pause (`00:21`), Resume (`00:22`, `200 OK`).
- **Browser Network Note**: 5 external Deezer CDN artwork requests (`cdn-images.dzcdn.net`) failed with `ERR_NAME_NOT_RESOLVED` due to local ISP DNS / regional restriction; **0 application JavaScript console errors**.

### Two-Context Private Jam Regression (`AliceHost` on `localhost:5173` + `BobDJ` on `127.0.0.1:5173`)
- Created room `M8.1 Jam Regression` (`74f5ff2d-3c66-43b6-bdc1-e03ae6ed1303`), Guest joined (`2` participants, `Private · Synced`).
- Album `Play All` (`Love Me Not`) streamed full `03:33.50` (`4461KiB`) via FFmpeg; Host switched to `M83 'Midnight City'` (`04:04`, Hot Cache, `200 OK`).
- Guest confirmed live sync (`00:56 -> 00:59`), Pause (`200 OK`, frozen `01:13 -> 01:13`), and Resume (`200 OK`, `01:18 -> 01:21`); Host confirmed continued timer advance (`02:36 -> 02:39 / 04:04`), clicked `End Jam` -> `Confirm End Jam` (`DELETE /api/rooms/74f5ff2d-3c66-43b6-bdc1-e03ae6ed1303` -> `200 OK`, DB `status = 'closed'`), and both Host and Guest returned cleanly to `/jam` with 0 console errors.

### Browser Screenshot Evidence
- Solo walkthrough: `C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/fe2be138-1350-49e1-ba93-c2f43a171fa4/final_step_48.png`
- Host Jam close: `C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/72b9f7df-bcd8-487e-a963-7e6acf799656/final_step_73.png`
- Guest Jam exit: `C:/Users/ASUS/.gemini/antigravity/brain/f72a2de1-4f0d-4a7d-b72f-b0e72da7737b/browser_evidence/102144bd-0edb-428b-a56b-53f867cfe37e/final_step_24.png`

---

`M8.1 APPLICATION VERIFICATION: PASS`  
`DEEzer LIVE PROVIDER AVAILABILITY: BLOCKED BY REGION`
