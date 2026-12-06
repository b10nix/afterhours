# SoundCloud Search Reliability Report

**Status:** `PASS` (Verified across unit/integration test suites, progressive search UI tests, and live local `yt-dlp` SoundCloud extraction checks; production VPS execution deferred to deployment).

## 1. Root Causes of Missing SoundCloud Results

Investigated the full SoundCloud discovery pipeline from client slice scheduling through NestJS `SearchService`, `ProviderManagerService`, and `SoundCloudProvider` (`yt-dlp`):

1. **Aggressive `8500ms` Provider Timeout Clamp (`ProviderManagerService.searchDiscovery`):**
   - While `SOUNDCLOUD_SEARCH_TIMEOUT_MS` defaults to `12000ms` (`configuration.ts`, `docker-compose.vps.yml`), `ProviderManagerService.searchDiscovery` clamped SoundCloud searches to `Math.min(8500, ...)`. Under cold `yt-dlp` startup or retry fallback, valid searches completing around `9–11s` were dropped as `timeout`.
2. **Cookie `429` / Timeout / Empty Fallback Gap (`SoundCloudProvider.runYtdlp`):**
   - When `sc_cookies.txt` exists in deployment secrets, `SoundCloudProvider.runYtdlp` ran all searches with `--cookies`. If the cookie session triggered HTTP `429`, timeout, or non-`401/403` cookie failure, `runYtdlp` threw `SoundCloudRateLimitError` and opened the 60-second circuit breaker **without retrying public cookie-less search**.
   - Even when `401/403` retried cookie-less mode, the initial attempt consumed the timeout budget and breached the `8500ms` manager clamp.
3. **Progressive UI Merge Hiding & Burying SoundCloud Results (`SearchPage.tsx`):**
   - Progressive discovery runs `local`, `deezer`, `soundcloud`, and `youtube` slices concurrently. `deezer` and `youtube` settle first; when `soundcloud` settles later:
     - Duplicate signature matches merged `sourceProviders: ['deezer', 'soundcloud']`, yet the track row badge only rendered `ext.sourceAttribution` (`"Deezer"`), hiding SoundCloud availability.
     - Distinct SoundCloud tracks were pushed to the end of `externalTracks` underneath all `deezer` and `youtube` results instead of appearing immediately below the Top-2 pinned items.

## 2. Fixes Implemented

- **`SoundCloudProvider` (`server/src/providers/adapters/soundcloud.provider.ts`):**
  - Updated `runYtdlp` to budget primary cookie attempt timeouts (`~55%` when fallback allowed) and fall back once to cookie-less public mode across auth, `429` rate-limit, and timeout failures before incrementing `consecutiveRateLimits` / circuit breaker state.
  - Added `--socket-timeout 8` on `scsearch` calls, public retry if a cookie search returns `0` raw entries, safe numeric duration normalization, and non-sensitive `[SoundCloudTelemetry]` debug logging (`status`, `ms`, `raw`, `previewsFiltered`, `normalized`, `out`, `cookies` status).
- **`ProviderManagerService` (`server/src/providers/provider-manager.service.ts`):**
  - Removed the `8500ms` ceiling clamp so configured SoundCloud search timeouts up to `15000ms` (default `12000ms`) and `limit <= 15` are respected while keeping `youtube` completely decoupled.
- **Progressive Search Merge & Attribution (`client/src/pages/SearchPage.tsx`):**
  - Preserved Top-2 pinned rows (`PINNED_TOP_RESULTS = 2`), inserted distinct late-arriving SoundCloud hits directly underneath Top-2 (ahead of long-tail Deezer and YouTube items), and rendered merged `sourceProviders` labels (e.g. `Deezer · SoundCloud`). No Redis SWR search caching was added.

## 3. Verification Results

| Check | Scope | Result | Notes |
| --- | --- | --- | --- |
| Live `yt-dlp --no-warnings --socket-timeout 8 --dump-json --flat-playlist --ignore-errors "scsearch12:midnight city m83"` | Direct unauthenticated SoundCloud search via local `yt-dlp` (`2026.10.26`) | **PASS** | Returned `12` raw entries, `11` non-preview tracks (`>31s`), top full match `Midnight City` |
| `npx jest src/providers/m830-soundcloud-reliability.spec.ts src/providers/m830-search-reliability.spec.ts src/providers/adapters/soundcloud.provider.spec.ts src/search/m824-search.spec.ts src/search/search.service.spec.ts` | Server cookie fallback, `9.2s` timeout allowance, YouTube decoupling, redaction, ranking | **PASS (5 suites, 25/25)** | Cookie `429` cleanly fell back to public mode |
| `npx vitest run src/pages/m830-soundcloud-search-ux.spec.tsx src/pages/m830-progressive-search.spec.tsx src/api/search.api.spec.ts` | Client progressive merge, Top-2 pinning, SoundCloud insertion & attribution, race safety | **PASS (3 files, 4/4)** | Verified Top-2 stay fixed & SC appears at index 2 + merged badge |
| Live VPS container execution (`sc_cookies.txt` runtime against Docker network) | Production host check | **NOT TESTED** | Out of scope locally |
