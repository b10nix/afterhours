# Afterhours V2 — M6.9B-7C: Admin Music Source Controls & Credential Management Report

**Milestone:** M6.9B-7C — Admin Music Source Controls & Credential Management  
**Status:** Implemented and verified  
**Date:** 2026-11-30  

---

## 1. Executive Summary

Implemented a durable, server-enforced **Music Sources & Credential Management** control center inside the existing Afterhours V2 Admin Panel (`Music Sources` tab). Administrators can independently toggle **Telegram Vault**, **Deezer**, **SoundCloud**, and **YouTube** (`ON` / `FALLBACK_ONLY` / `OFF`) at runtime without server restarts, and manage **Deezer ARL** (encrypted at rest with AES-256-GCM) as well as **SoundCloud** and **YouTube** cookie credentials (add/replace/verify/delete).

---

## 2. Files Added & Modified

### Backend (`server/`)
- `server/src/storage/music-source-config.service.ts` *(added)* — Durable policy service persisted in `system_settings` (`key = 'music.sources.policy'`) with `system_setting_revisions` history, `expectedVersion` optimistic locking (`409 ConflictException`), 3-second TTL cache, and change listener hooks (`registerOnPolicyChanged`).
- `server/src/storage/storage.module.ts` *(modified)* — Registered and exported `MusicSourceConfigService` in `@Global()` `StorageModule`.
- `server/src/providers/adapters/deezer.provider.ts` *(added)* — `DeezerProvider` implementing `IMusicProvider` (`searchTracks`, `getTrackDetails`, `resolvePlayback` using official public Deezer API + preview streams, `verifyConnectionAndArl()`, and AES-256-GCM encrypted ARL file storage at `<DATA_DIR>/secrets/deezer.arl.enc` with `0600` file mode).
- `server/src/providers/providers.module.ts` *(modified)* — Registered and exported `DeezerProvider`.
- `server/src/providers/provider-manager.service.ts` *(modified)* — Registered `DeezerProvider`, injected `MusicSourceConfigService`, cleared `searchCache` on policy updates, and enforced `soundcloudEnabled`, `deezerEnabled`, and `youtubeMode` (`on` | `fallback_only` | `off`) in `searchTracks`, `searchDiscovery`, `resolvePlayback`, and `resolvePlaybackWithFallback`.
- `server/src/rooms/services/rooms-playback.service.ts` *(modified)* — Enforced `vaultEnabled` in `resolveTrackSource` (Vault-First check, Priority 1 `MediaAsset`, Priority 1b local Vault fallback, throwing `ServiceUnavailableException` for Vault-only tracks when Vault is disabled without deleting or modifying Vault files/metadata) and enforced `soundcloudEnabled`/`youtubeMode` in `enqueueHotCacheDownload`.
- `server/src/admin/services/cookie-operations.service.ts` *(modified)* — Added `deleteCookie(provider)` supporting admin-managed cookie deletion without touching read-only `/run/secrets/*` mounts.
- `server/src/admin/controllers/admin-operations.controller.ts` *(modified)* — Added `DELETE /api/admin/ops/cookies/:provider` with `adminAuditService` logging (`ops.cookie.deleted`).
- `server/src/admin/dto/admin-music-sources.dto.ts` *(added)* — Validation DTOs (`UpdateMusicSourcesPolicyDto`, `UpdateDeezerArlDto`).
- `server/src/admin/controllers/admin-music-sources.controller.ts` *(added)* — `@Controller('admin/sources')` protected by `JwtAuthGuard`, `RolesGuard`, `@Roles(GlobalRole.Admin)` with redacted `AdminAuditService` logging.
- `server/src/admin/admin.module.ts` *(modified)* — Registered `AdminMusicSourcesController`.
- `server/src/admin/admin-music-sources.spec.ts` *(added)* — Unit & security tests for policy persistence, provider enforcement, AES-256-GCM ARL storage, and cookie deletion.

### Frontend (`client/`)
- `client/src/api/admin-music-sources.api.ts` *(added)* — Typed API client for `/api/admin/sources`, `/deezer/arl`, and `/deezer/verify`.
- `client/src/api/admin-ops.api.ts` *(modified)* — Added `deleteCookie(provider)`.
- `client/src/components/admin/AdminMusicSourcesSection.tsx` *(added)* — Music Sources UI tab with runtime source toggles, YouTube mode selector, confirmation modal, and Deezer/SoundCloud/YouTube credential cards.
- `client/src/pages/AdminPage.tsx` *(modified)* — Integrated `Music Sources` (`sources`) tab into desktop sidebar and mobile tab pills.
- `client/src/api/admin-music-sources.api.spec.ts` *(added)* — Vitest API client unit tests.

### Documentation (`docs/`)
- `docs/ADMIN_CONTROL_PANEL_SPEC_CHECKLIST.md` *(modified)* — Marked M6.9B-7C Music Sources and Credential Management items as Implemented.
- `docs/M6_9B_7C_MUSIC_SOURCES_AND_CREDENTIALS_REPORT.md` *(added)* — This report.

---

## 3. API Endpoints

All endpoints require Admin authentication (`JwtAuthGuard`, `RolesGuard`, `@Roles(GlobalRole.Admin)`):

- `GET /api/admin/sources` — Returns `{ policy, version, updatedAt, sources }` with sanitized credential metadata (no plaintext secrets).
- `PUT /api/admin/sources` — Updates `{ vaultEnabled?, deezerEnabled?, soundcloudEnabled?, youtubeMode?, expectedVersion? }` with optimistic locking (`409` on version mismatch) and audit logging (`music.sources.updated`).
- `GET /api/admin/sources/deezer/arl` — Returns masked `DeezerArlStatus` (`configured`, `syntacticallyValid`, `sha256Prefix`, `updatedAt`).
- `PUT /api/admin/sources/deezer/arl` — Encrypts and saves Deezer ARL at rest; logs `music.deezer_arl.updated` without the ARL value.
- `DELETE /api/admin/sources/deezer/arl` — Removes stored Deezer ARL file; logs `music.deezer_arl.deleted`.
- `POST /api/admin/sources/deezer/verify` — Probes Deezer public catalog reachability and optional ARL validity; logs `music.deezer.verified`.
- `DELETE /api/admin/ops/cookies/:provider` (`youtube` | `soundcloud`) — Deletes admin-managed cookie file in `<DATA_DIR>/secrets/` and records `ops.cookie.deleted`.

---

## 4. Source Toggle & YouTube Mode Behavior

- **Telegram Vault (`vaultEnabled`):** When `false`, Vault assets are excluded from `resolveTrackSource` (both Vault-First and `MediaAsset`/local Vault lookups); Vault-only tracks return `503 Service Unavailable`. Files and DB metadata remain untouched.
- **Deezer (`deezerEnabled`):** When `true`, Deezer participates in discovery search and playback resolution independently of whether an ARL is configured. When `false`, Deezer is excluded from search and resolution.
- **SoundCloud (`soundcloudEnabled`):** Preserves Go+ cookie authentication and primary search ordering when `true`; excluded from search, playback, fallback, and Hot Cache downloads when `false`.
- **YouTube (`youtubeMode`):**
  - `on`: Participates in secondary search and fallback resolution.
  - `fallback_only`: Excluded from `searchTracks` and `searchDiscovery`, used only by `resolvePlaybackWithFallback` when preferred sources fail.
  - `off`: Excluded from search, direct playback, fallback resolution, and Hot Cache downloads.

---

## 5. Credential Security (AES-256-GCM & Cookie Handling)

- **Deezer ARL:** Encrypted at rest using AES-256-GCM (`scryptSync`-derived 32-byte key from `DATA_ENCRYPTION_KEY` / `JWT_SECRET` + random 12-byte IV + 16-byte auth tag) in `<DATA_DIR>/secrets/deezer.arl.enc` (`0700` directory, `0600` file). Never written to PostgreSQL, Redis, audit logs, or HTTP responses; only `sha256Prefix` and `configured` state are exposed.
- **SoundCloud & YouTube Cookies:** Admin-managed uploads/deletions target `<DATA_DIR>/secrets/` (`youtube-cookies.txt` / `sc_cookies.txt`), leaving read-only `/run/secrets/*` Docker mounts untouched.

---

## 6. Verification Results

### Automated Unit & Build Checks
- **Backend Build (`cd server && npm run build`):** Passed (`0` TypeScript errors).
- **Backend Jest Suite (`cd server && npm test`):** **58/58 test suites passed, 443/443 tests passed** (including `src/admin/admin-music-sources.spec.ts` and `src/admin/admin-operations.spec.ts`).
- **Frontend Build (`cd client && npm run build`):** Passed (`tsc -b && vite build`, `1703` modules, `0` errors).
- **Frontend Vitest Suite (`cd client && npm test`):** **20/20 test files passed, 125/125 tests passed** (including `src/api/admin-music-sources.api.spec.ts`).

### Live Docker API Verification (`http://127.0.0.1:3000/api`)
- Verified `401 Unauthorized` (unauthenticated) and `403 Forbidden` (non-admin user) on `/api/admin/sources` and `DELETE /api/admin/ops/cookies/youtube`.
- Verified `GET /api/admin/sources` defaults and `PUT /api/admin/sources` `409 Conflict` on stale `expectedVersion`.
- Verified runtime enforcement without container restart via `/api/search`:
  - `youtubeMode = 'off'`: `0` YouTube tracks returned.
  - `youtubeMode = 'fallback_only'`: `0` YouTube tracks returned in search.
  - `youtubeMode = 'on'` (with SoundCloud disabled for isolation): `4` YouTube tracks returned.
  - `deezerEnabled = false` and `soundcloudEnabled = false`: `0` tracks from disabled providers.
- Verified Deezer ARL AES-256-GCM save (`0600` file mode, no plaintext ARL in file/responses), `POST /api/admin/sources/deezer/verify` (`providerReachable: true`), and `DELETE /api/admin/sources/deezer/arl`.
- Verified `PUT` + `DELETE /api/admin/ops/cookies/youtube` managed `<DATA_DIR>/secrets/youtube-cookies.txt` while keeping `/run/secrets/youtube-cookies.txt` intact.
- All temporary test users, sessions, policy revisions, and audit records were cleaned up after verification.

### Live Browser Verification (`http://localhost:8080/admin?tab=sources`)
- Verified via browser subagent at desktop (`1280x800`) and mobile (`390x844`):
  - Rendered all 4 source cards (`Telegram Vault`, `Deezer`, `SoundCloud (Primary Search)`, `YouTube Mode`) and credential cards (`Deezer ARL`, `SoundCloud Go+ Cookies`, `YouTube Cookies`).
  - Interactive UI toggle (`FALLBACK_ONLY` -> `Apply Policy` -> reload persistence -> restored to `ON`) succeeded (`PUT /api/admin/sources` -> `200 OK`).
  - `0` console errors, `0` unexpected 4xx/5xx errors, and clean responsive stacking at `390x844` without horizontal overflow.
  - Temporary browser test credentials/sessions cleaned up after test.

---

## 7. Known Limitations & M8 Follow-ups

- **Regional Deezer Catalog Availability:** Live check against `https://api.deezer.com/infos` from the current host egress region (`IN`) returned `open: false`, causing `/search/track` to return `0` items while `/track/:id` metadata lookups returned `200 OK`. In regions where Deezer public catalog is open, search returns tracks normally.
- **Deezer Full-Stream Playback:** Public Deezer integration resolves official 30-second preview URLs when available; full licensed streaming without DRM bypass requires licensed stream integration outside M6.9B-7C scope.
- **M7 / M8 Follow-ups:** Dynamic provider priority/timeout/concurrency overrides, outbound proxy/WARP routing, and failed extraction queue dashboards remain scheduled for M7 / M8.
