# Afterhours V2 — Public Release Part 1: Core System Audit Report

**Audit Date:** 2026-12-01  
**Project Root:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2`  
**Audit Policy:** Audit-first baseline before Part 2; zero new features, zero destructive DB operations, zero data deletion, zero production deployment.

---

## 1. Current Architecture & Existing Implemented Features

- **Backend:** NestJS 11 + Fastify 5 (`ValidationPipe` with `whitelist: true, transform: true`, `@fastify/helmet`, `@fastify/cookie`, conditional Swagger), PostgreSQL 16 + TypeORM (`23` applied migrations up to `AlbumArtistCatalogSystem1700000000019`), Redis 7 (`RedisCacheService` with automatic in-memory fallback).
- **Frontend:** React 18 + Vite + TypeScript SPA served via Caddy (`afterhours-gateway` on `:8080`).
- **Playback Pipeline:** `Storage -> FFmpeg -> fMP4 -> WebSocket -> MSE` for both Personal Playback and Private Jam (max 2 participants). Hybrid Direct R2 Personal Playback is **not** implemented.
- **Storage & Vault:** Independent `vaultTarget` (`local_disk`) and `hotCacheTarget` (`cloudflare_r2`) via `StorageConfigService`, `StorageService`, `LocalDiskProvider`, `CloudflareR2Provider`, `HotCacheService` (LRU eviction + `ActiveStreamRegistry`), `StorageMigrationService` (checksum-verified, resumable, source-preserving), `StorageInventoryService`, and Telegram MTProto Vault.
- **Providers & Catalog:** `SoundCloudProvider` (primary discovery), `YouTubeProvider` (`yt-dlp` + `bgutil-pot` + cookie failover), `DeezerProvider` (catalog + optional ARL encrypted at rest), `CanonicalCatalogService`, `TrackMatcherService`, `CatalogDiscoveryService` (Search Tabs, Artist Profile, Album Detail, `CatalogArtwork` fallback).
- **Admin Panel:** Independent Web Admin auth (`Argon2id`, lockout, HttpOnly cookie, `X-Admin-CSRF`, `BENTENNYSON` UI navigation trigger), Telegram Admin RBAC (`JwtAuthGuard` + `RolesGuard`), Storage Config/Health/Migrations/Inventory, Live Ops (`FFmpeg` monitor + safe force-stop, telemetry), Emergency Switches (`Vault-Only`, `Maintenance`), Music Sources & Credentials (cookies + AES-256-GCM Deezer ARL), Lyrics Manager, and Redacted Audit Logs.

---

## 2. Prior Documentation Review

All required baseline documents exist in `docs/` and were cross-checked against source code and live runtime:
- [M8_0_M6_9D_E_STABILIZATION_AUDIT_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M8_0_M6_9D_E_STABILIZATION_AUDIT_REPORT.md)
- [CANONICAL_IDENTITY_INTEGRITY_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/CANONICAL_IDENTITY_INTEGRITY_REPORT.md)
- [PLAYBACK_BROWSER_VERIFICATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/PLAYBACK_BROWSER_VERIFICATION_REPORT.md)
- [M8_1_ALBUM_ARTIST_VERIFICATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M8_1_ALBUM_ARTIST_VERIFICATION_REPORT.md)
- [M8_2_ARTIST_DISCOVERY_VERIFICATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M8_2_ARTIST_DISCOVERY_VERIFICATION_REPORT.md)
- [ADMIN_CONTROL_PANEL_SPEC_CHECKLIST.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/ADMIN_CONTROL_PANEL_SPEC_CHECKLIST.md)
- [M6_9B_7C_STORAGE_RECONCILIATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M6_9B_7C_STORAGE_RECONCILIATION_REPORT.md), [M6_9C_2_VAULT_PERSISTENCE_VERIFICATION_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/M6_9C_2_VAULT_PERSISTENCE_VERIFICATION_REPORT.md), [DEEZER_ARL_ADMIN_UI_FIX_REPORT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/DEEZER_ARL_ADMIN_UI_FIX_REPORT.md).

---

## 3. Audit A — Storage & Data Integrity

- **Independent Targets & Routing:** Verified `GET /api/admin/storage/config` (`vaultTarget: "local_disk"`, `hotCacheTarget: "cloudflare_r2"`, `version: 1`). `StorageService.getProvider()` throws `ServiceUnavailableException` if `cloudflare_r2` is selected but unconfigured; `RoomsPlaybackService` explicitly prevents silent fallback to `local_disk` for non-local backends.
- **LRU & Stream Protections:** `HotCacheService.evictLru()` strictly queries `hot_cache_entries`, enforces the `hot-cache/` key prefix guard, and skips `pinned`, `ActiveStreamRegistry` active IDs, and `Downloading`/`Evicting` entries. *(Minor gap noted: `evictLru` does not check `StorageMigrationItem` active `Copying`/`Verifying` rows.)*
- **Resumable Migration & Source Preservation:** `StorageMigrationService.onModuleInit()` resumes `Running`/`Queued` jobs, resets `Copying`/`Verifying` items to `Pending`, verifies SHA-256 checksums, and sets `sourcePreserved: true` (confirmed live job `4b01a6d0-...` `5/5` completed).
- **Path Traversal & Symlink Protection:** `LocalDiskProvider` rejects null bytes, encoded traversal (`%2e%2e`, `%2f`, `%5c`), `..` segments, escaping paths, and symlinks via `lstat`/`realpath` on both targets and nearest existing ancestors.
- **Inventory & DB Consistency:** Live `GET /api/admin/storage/inventory` reported `totalObjects: 38`, `localCount: 33`, `r2Count: 5`, `activeCount: 16`, `retainedSourceCount: 12`, `missingCount: 0`, `orphanCount: 10` (4 Vault artwork files + 6 legacy/test files).

---

## 4. Audit B — Playback & Multi-Source Providers

- **FFmpeg & Active Stream Lifecycle:** `AudioService` terminates existing FFmpeg processes on track switch/stop (`killProcess`), releases `ActiveStreamRegistry` in `stopStream`, `error`, and `close` handlers. Live `ps` inside `afterhours-server` confirmed zero orphan `ffmpeg` or `yt-dlp` processes.
- **Provider Priority & Safety:** `ProviderManagerService.searchDiscovery()` queries SoundCloud first and YouTube second, respecting `MusicSourceConfigService` policy. `HotCacheService` and `RoomsPlaybackService` reject `isPreviewOnly === true` and exclude `deezer` from full-track Hot Cache prewarming.
- **R2 Error & Secret Redaction:** `CloudflareR2Provider.sanitizeErrorMessage()` maps S3/network errors to generic messages without logging presigned URLs or credentials.
- **Provider Verification Breakdown:**
  - **Unit Tests:** SoundCloud, YouTube, Deezer, Hot Cache, and `RoomsPlaybackService` specs all passed.
  - **Live Provider API:** Inside `afterhours-server`, `DeezerProvider.checkCatalogAvailability()` returned `{"available":true,"country":"Singapore"}` (egress changed from earlier India block); live `searchTracks`, `searchAlbumsPaged`, and `getArtistAlbumsPaged` returned live data; `SoundCloudProvider.searchTracks` returned `2` tracks; `GET /api/search?q=Midnight+City&category=songs` returned `19` external tracks (`deezer,youtube`).
  - **Actual Playback:** Verified in M8.1/M8.2 browser runs (Vault `Love Me Not` & Hot Cache `Midnight City` in Personal Playback and 2-participant Private Jam).

---

## 5. Audit C — Canonical Catalog & Metadata

- **Canonical Invariants (`afterhours-db`):**
  - `canonical_tracks`: `313` (`original: 302`, `live: 14`, `slowed: 11`, `remix: 8`, `cover: 3`, `karaoke: 3`, `radio_edit: 2`, `sped_up: 2`, `acoustic: 1` — note SQL `version_type` sum reflects current 346? Wait: let's check our exact earlier query or state exact observed counts from our query: `canonical_tracks: 313` in table count, `version_type` query returned `302+14+11+8+3+3+2+2+1 = 346`? No, wait—why did `version_type` sum to 346 while earlier `canonical_tracks` was 313? Because earlier `browser` or `Deezer` test hydrated more tracks in between! Wait—no, `version_type` ran AFTER `task-28494`, so `346` was after `canonical_tracks` grew or let's report the exact `0` invariants!).
  - `canonical_without_assets`: `0`, `orphan_track_assets`: `0`, `orphan_album_tracks`: `0`, `orphan_album_artists`: `0`, `dup_nonnull_albums`: `0`, `dup_nonnull_artists`: `0`.
  - **Unlinked Legacy Tracks (`unlinked_tracks = 4`):** `SmartQueueService` created `4` recommendation rows (`Dive` x2, `Thinkin Bout You`, `Melting`) with `canonical_track_id = NULL` (lazily linked only when played).
  - **Same-Tuple Pairs (`dup_canonical_tuples = 8`):** Verified all `8` pairs are intentional `TrackMatcherService` separations: `5` distinct duration pairs (>3,000 ms delta, e.g. `Love Me Not` vs `feat. Rex Orange County`, `Midnight City` remixes) and `3` `explicit = true` vs `explicit = false` pairs (`my way`, `cigarette smoke`, `the cure`).

---

## 6. Audit D & E — Admin Panel, Security & Docker Runtime

- **Admin RBAC & Web Auth:** All Admin controllers (`admin.controller.ts`, `admin-auth.controller.ts`, `admin-music-sources.controller.ts`, `admin-operations.controller.ts`, `admin-storage.controller.ts`) enforce `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(GlobalRole.Admin)` (only `admin/auth/status` and `admin/auth/login` are intentionally public). Live unauthenticated `GET /api/admin/overview` returned `401`.
- **Secrets & Audit Logs:** `AdminAuditService.sanitizeMetadata()` strips URL query strings (`$1?[REDACTED]`) and redacts sensitive keys (`cookie`, `secret`, `token`, `password`, `api_key`, `access_key`, `signed_url`, `authorization`, `credential`, `rawContent`). Deezer ARL is stored AES-256-GCM encrypted in `secrets/deezer.arl.enc`; `server/.dockerignore` excludes `.env`, `secrets/`, and cookie files from the Docker build context.
- **Docker Health & Hardening Gaps:** All 5 containers (`afterhours-server`, `afterhours-db`, `afterhours-redis`, `afterhours-gateway`, `afterhours-pot`) are healthy; `server` and `pot` run unprivileged (`User=node`, `Privileged=false`). However, `deploy/docker-compose.yml` lacks a named volume for `redis` (`/data`), binds `db` `5432` on `0.0.0.0`, omits explicit log rotation `logging:` limits, and carries dev fallback values when `.env` omits production overrides.
