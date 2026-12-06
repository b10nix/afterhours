# Twin Experience & Player Evolution — Final Security & Integration Readiness Audit

**Verdict:** `NEEDS FIX`

This audit inspects the local working tree (`afterhours-v2`, 38 modified files and added specs/docs; no commits, pushes, or VPS deployments executed) against security, concurrency, real-time audio stability, search integration, and repository hygiene requirements. No source code was modified during this audit; all unit/integration/build results below reflect the most recent verified runs on this exact source tree.

---

## 1. Twin Invitation Code Security Audit (CRITICAL)

### 1.1 Exact Candidate Space & Entropy Calculation (`twin-code.generator.ts`)

Audited `THEME_VOCAB`, `pickRandom()`, and `TwinCodeGenerator.generatePhrase()` in [twin-code.generator.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/twin-code.generator.ts).
Each concrete theme (`romantic`, `cosmic`, `late_night`, `warm_memory`) contains:
- `leads`: `12` words
- `adjectives`: `12` words
- `nouns`: `12` words
- `closers`: `12` words
- `actions`: `6` three-word clauses

`generatePhrase()` chooses a pattern via `crypto.randomInt(0, 5)` (equal `20%` probability per pattern) and filters candidates to `[12, 32]` uppercase A–Z characters (`TWIN_CODE_MAX_LENGTH = 32`):

| Scope | Pattern 0 (`L+A+N`) | Pattern 1 (`A+N+C`) | Pattern 2 (`L+A+N+C`) | Pattern 3 (`Act6×C`) | Pattern 4 (`L+Any48×N`) | Unique Valid Total | Shannon Entropy | Min-Entropy ($-\log_2 \max p$) | Highest-Prob Single Phrase |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `romantic` | `1,721 / 1,728` | `1,728 / 1,728` | `20,736 / 20,736` | **`72 / 72`** | `6,826 / 6,912` | **`29,362`** | **`13.09` bits** | **`8.49` bits** | **`1 / 360`** |
| `cosmic` | `1,716 / 1,728` | `1,728 / 1,728` | `20,736 / 20,736` | **`72 / 72`** | `6,868 / 6,912` | **`29,404`** | **`13.09` bits** | **`8.49` bits** | **`1 / 360`** |
| `late_night` | `1,710 / 1,728` | `1,728 / 1,728` | `20,736 / 20,736` | **`72 / 72`** | `6,879 / 6,912` | **`29,415`** | **`13.09` bits** | **`8.49` bits** | **`1 / 360`** |
| `warm_memory` | `1,720 / 1,728` | `1,728 / 1,728` | `20,736 / 20,736` | **`72 / 72`** | `6,868 / 6,912` | **`29,404`** | **`13.09` bits** | **`8.49` bits** | **`1 / 360`** |
| **`mixed` (all 4)** | — | — | — | `288` total | — | **`111,880`** | **`14.95` bits** | **`10.49` bits** | **`1 / 1,440`** |

**Critical Entropy Findings:**
1. **Insufficient guess resistance vs. legacy codes:** Compared with the previous 15-character base-31 token (`INVITE_CODE_ALPHABET`, $\log_2(31^{15}) \approx 74.3$ bits), the readable phrase generator provides **`8.49` bits min-entropy per single theme** (`10.49` bits in `mixed`) and **`29k–112k` total phrases** (`~14.95` Shannon bits).
2. **Pattern-3 hot-spot bias (`crypto.randomInt(0, 5)`):** Assigning `20%` weight equally to Pattern 3 (`6 × 12 = 72` items) causes every Pattern-3 phrase in a themed room to occur with probability `0.20 / 72 = 1 / 360` (`1 / 1,440` in `mixed`). An attacker guessing just the `288` `actions × closers` combinations covers ~20% of all auto-generated rooms.
3. **CSPRNG & No Suffix Verification:** `pickRandom()` strictly uses Node `crypto.randomInt()` (zero `Math.random()` usage), and no random alphanumeric suffixes are appended.

**Safe Solution (Without Random Suffixes):**
- Eliminate the tiny 72-phrase `actions × closers` bucket and eliminate flat pattern weighting (weight by true sub-space size, or sample uniformly from a single deep 4–5-word grammar).
- Expand each word slot from `12` words to **`>= 128–256` curated evocative words per slot** across 4–5 short words (e.g., 5–6 char avg words fit in `varchar(48)`/`varchar(64)`, where `128^4 = 2^28 ≈ 268M` phrases or `128^5 = 2^35 ≈ 34.4B` phrases, or EFF-Diceware-style 4–5 words with `~2^38–2^50` uniform combinations), **AND** enforce strict source-IP + user-ID failure throttling plus uniform invalid-code errors so online brute force is bounded to `< 10` guesses/min per IP/user.

### 1.2 Database Uniqueness, Concurrency, Expiration & Invalidation

| Control | Audited File / Line | Result | Details |
| --- | --- | --- | --- |
| DB-level `UNIQUE` index | [room.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/room.entity.ts#L46-L48), [1700000000000-InitialFoundationSchema.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000000-InitialFoundationSchema.ts#L117) | **PASS** | `invite_code` column (`varchar(32)`) has `"invite_code" varchar(32) NOT NULL UNIQUE` and `@Index({ unique: true })`. |
| Concurrent custom phrase race | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L155-L171), [#L623-L646](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L623-L646) | **PASS** | `createRoom()` and `regenerateInvite()` normalize via `validateCustomTwinPhrase()`, pre-check `findOne()`, and catch PostgreSQL `23505` inside transactional save to raise `409 ConflictException` instead of inserting duplicates. |
| Collision retry `23505` handling | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L173-L193), [#L850-L873](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L850-L873) | **NEEDS FIX** | Outer commit retries `5` times on `23505`, **but** lines `188–191` execute `throw lastErr instanceof Error ? lastErr : new ConflictException(...)`. Because TypeORM's `QueryFailedError` for `23505` is an `instanceof Error`, exhausting 5 collisions throws an unhandled `500 Internal Server Error` instead of `409 ConflictException`. Also line `872` returns an unverified phrase if all `20` pre-checks collide. |
| Closed-room code retention / exhaustion | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L710-L745), [host-watchdog.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/host-watchdog.service.ts#L373-L376) | **PARTIAL / RISK** | Table-wide `UNIQUE` on `invite_code` plus `closeRoom()` / empty-timeout keeping `inviteCode` populated prevents old-code reuse, **but** permanently consumes custom phrases (e.g. `OURMIDNIGHTCOFFEE`) and steadily shrinks the `111,880`-phrase generated pool over time unless a partial unique index `WHERE status <> 'closed'` or closed-room tombstoning is introduced. |
| Expiration & regeneration invalidation | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L524-L526), [#L584-L586](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L584-L586), [#L632-L638](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L632-L638) | **PASS** | `regenerateInvite()` overwrites `inviteCode` and resets `inviteExpiresAt`. `joinRoom()` enforces `inviteExpiresAt` for non-member/non-host callers, and `leaveRoom()` / `closeRoom()` delete `RoomMember` rows so former guests cannot reuse expired/ended invites. |

### 1.3 Rate-Limiting, Trusted Proxy, Enumeration Oracle & Log Hygiene

| Check | Audited File / Line | Result | Details |
| --- | --- | --- | --- |
| Trusted proxy configuration | [main.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/main.ts#L25), [Caddyfile.vps](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/deploy/Caddyfile.vps#L22-L23) | **PASS** | Fastify configures `trustProxy: true`; Caddy sets `X-Real-IP {remote_host}` and `X-Forwarded-For {remote_host}` cleanly (assuming Fastify port `3000` is unreachable outside Docker network). |
| Failed invite rate limit (User **AND** Source IP) | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L418-L443), [rate-limit.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.service.ts#L100-L133), [rate-limit.guard.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.guard.ts#L54-L57) | **NEEDS FIX** | 1) `RoomsService` limits failed attempts (`10 / 60s`) by **`userId` only** (`failedInviteAttempts` in-memory `Map`) and **does not enforce it in `joinRoom()`** (`POST /api/rooms/:id/join`).<br>2) `RateLimitService.classifyRoute()` assigns `POST /api/rooms/join` and `POST /api/rooms/:id/join` to `'default'` (`240 req / 60s`), and `RateLimitGuard` keys `'default'` by **`user:${userId}`** whenever authenticated—ignoring source IP. Multi-account attacks from one IP bypass invite throttling. |
| Invalid-code enumeration non-disclosure | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L488-L494), [#L524-L534](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts#L524-L534) | **NEEDS FIX** | `joinByInviteCode()` returns `404 Invalid Twin code` for nonexistent/closed rooms, **but** delegates matched rooms to `joinRoom()`, which returns `400 This Twin code has expired.` (`L525`) or `409 This Jam is full` (`L533`) **without** calling `recordFailedInviteAttempt()`. Guessing expired/full phrases via `/rooms/join` acts as a blind existence oracle. |
| Logs & telemetry secrecy | [logging.interceptor.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/interceptors/logging.interceptor.ts#L31-L49), [http-exception.filter.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/filters/http-exception.filter.ts#L66-L86), `rooms/**/*.ts`, `client/src/**` | **PASS** | Verified zero server logger calls or client console logs emit `inviteCode`, `customCode`, `inviteUrl`, or `startapp` tokens; HTTP logging records method/redacted URL/status/timing only (without request bodies). |

---

## 2. Jam Stutter Readiness Review

Audited [jam-state-coordinator.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/jam-state-coordinator.service.ts#L62-L64), [rooms-playback.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms-playback.service.ts#L219-L226), [jam-sync-controller.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/jam-sync-controller.ts#L20-L32), and [mse-player.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/mse-player.ts#L601-L614):

- **Start Latency & Buffering Assessment:**
  - Server pre-roll lead increased from `180ms` to `450ms` (`MAX_SCHEDULED_START_LEAD_MS = 850ms`) and client `minReadyBufferedSec` increased from `0.15s` to `0.35s` (requiring ~2× `200ms` fMP4 fragments before reporting `stream_ready`).
  - **Latency impact:** Adds roughly **`+270ms–300ms`** initial / seek transition start delay compared with the `180ms` baseline (`~450–850ms` total lead), which remains well below Personal Playback's `1.0s` startup buffer (`BUFFER_STARTUP_THRESHOLD`) and prevents single-fragment start underruns under `-re` real-time pacing. No runaway buffering loops exist: `waiting` escalation to `adaptiveJamBufferSec` (`max 1.6s`) now triggers only on true underruns (`!this.hasAppendedMedia || bufferedAhead < 0.35`, [mse-player.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/mse-player.ts#L827)).
  - **Hysteresis & Seek Safety:** `deadbandMs: 140` / `exitDeadbandMs: 65`, softened rates (`1.0 ± 0.015` / `0.025`), `minCatchupBufferSec: 0.8` inside seek cooldown, `minSeekHeadroomSec: 0.55` for forward seeks, and `0.75s` active-play `scheduleJamStart` seek suppression coherently prevent oscillation and buffer-tail flushes.
- **Verified Locally vs. Unverified Live Two-Device Behavior:**
  - **Verified locally (`PASS`):** Deterministically tested in `28/28` client Vitest specs (including 100s simulated two-participant jitter in `m830-twin-stability.spec.ts`) and `61/61` server Jest specs (`twin-playback-stability.spec.ts`, `rooms-playback.service.spec.ts`, `audio.service.spec.ts`).
  - **Unverified (`NOT TESTED`):** Real 10–15 minute multi-device VPS playback session with live FFmpeg `-re` streaming, WebSocket clock skew, mobile/desktop Chromium MSE decoders, and real wireless network jitter has **not** run and must **not** be claimed passed.

---

## 3. SoundCloud Search Integration Readiness

Audited [soundcloud.provider.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/adapters/soundcloud.provider.ts#L179-L268), [provider-manager.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/provider-manager.service.ts#L382-L448), [search.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/search/search.service.ts#L203-L250), and [SearchPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/SearchPage.tsx#L91-L182):

- **End-to-End Code Wiring Verified (`PASS`):**
  1. `SoundCloudProvider.runYtdlp()` uses a primary cookie timeout budget (`55%`, min `4000ms`), falls back once to cookie-less public mode across `429`/auth/timeout failures or zero cookie results, appends `--socket-timeout 8`, sanitizes error text, and preserves circuit breaker state across fallback failures.
  2. `ProviderManagerService.searchDiscovery()` removed the previous `8500ms` ceiling clamp, honors `getSearchTimeoutMs()` (`12000ms` default in config / `docker-compose.vps.yml`, capped at `15000ms`), respects `providerFilter = 'soundcloud'` (`mode: 'full'`), and leaves YouTube decoupled.
  3. `SearchService.search()` forwards `searchMode` and `providerFilter` cleanly and returns `externalTracks` + `providerTelemetry`.
  4. `SearchPage.tsx` fans out `['local', 'deezer', 'soundcloud', 'youtube']` concurrently, keeps `PINNED_TOP_RESULTS = 2`, splices distinct late-arriving SoundCloud results immediately beneath Top-2, and merges duplicate signatures into `sourceProviders` badges (`Deezer · SoundCloud`).
- **Scope Clarification & Production Gap:**
  - The local CLI test (`yt-dlp --no-warnings --socket-timeout 8 --dump-json --flat-playlist --ignore-errors "scsearch12:midnight city m83"` → `12` raw / `11` non-preview tracks) exercised **only direct `yt-dlp` binary extraction**, **not** a live HTTP `GET /api/search` request through `SearchController → SearchService → ProviderManagerService → SoundCloudProvider` with PostgreSQL/Redis running. (Full stack unit/integration coverage came from mocked `child_process.execFile` and service unit tests in [m830-soundcloud-reliability.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/m830-soundcloud-reliability.spec.ts) and [m830-soundcloud-search-ux.spec.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/m830-soundcloud-search-ux.spec.tsx).)
  - **VPS Cookie-Authenticated SoundCloud Search:** **`NOT TESTED`**. Live VPS behavior with `/run/secrets/sc_cookies.txt` against production outbound IPs remains unverified until deployment.

---

## 4. Final Repository Hygiene & Changed-File Inventory

- `git diff --check`: **PASS** (zero whitespace/conflict errors across 38 modified files; `1,116 insertions(+), 371 deletions(-)`).
- Repository pollution check (`git status --short -uall`): Zero temporary Playwright scripts, screenshots, mock servers, or `.env`/cookie secrets reside inside `afterhours-v2` (Playwright & entropy scratch files were isolated under the external artifact `scratch/` directory).

<details>
<summary>Exact Changed & Added Files (53 total: 38 Modified, 15 Untracked)</summary>

**Modified Client (28):**
- `client/src/api/rooms.api.ts`
- `client/src/audio/jam-sync-controller.ts`
- `client/src/audio/mse-player.ts`
- `client/src/components/common/TrackActionSheet.tsx`
- `client/src/components/layout/RootLayout.tsx`
- `client/src/components/layout/Sidebar.tsx`
- `client/src/components/layout/TopBar.tsx`
- `client/src/components/player/EditorialPlayerCards.tsx`
- `client/src/components/player/EqualizerPanel.tsx`
- `client/src/components/player/FullPlayer.tsx`
- `client/src/components/player/MiniPlayer.tsx`
- `client/src/components/player/ProgressBar.tsx`
- `client/src/components/player/index.ts`
- `client/src/hooks/use-room-sync.ts`
- `client/src/pages/AdminLoginPage.tsx`
- `client/src/pages/JoinJamPage.tsx`
- `client/src/pages/LibraryPage.tsx`
- `client/src/pages/RoomPage.tsx`
- `client/src/pages/RoomsListPage.tsx`
- `client/src/pages/SearchPage.tsx`
- `client/src/pages/SettingsPage.tsx`
- `client/src/router.tsx`
- `client/src/services/playback.service.ts`
- `client/src/services/services.spec.ts`
- `client/src/services/telegram.service.ts`
- `client/src/styles/glass.css`
- `client/src/types/api.types.ts`
- `client/src/types/player.types.ts`

**Modified Server (10):**
- `server/src/providers/adapters/soundcloud.provider.ts`
- `server/src/providers/m823-hotfix.spec.ts`
- `server/src/providers/provider-manager.service.ts`
- `server/src/rooms/controllers/rooms.controller.ts`
- `server/src/rooms/dto/create-room.dto.ts`
- `server/src/rooms/rooms.module.ts`
- `server/src/rooms/rooms.spec.ts`
- `server/src/rooms/services/jam-state-coordinator.service.ts`
- `server/src/rooms/services/rooms-playback.service.ts`
- `server/src/rooms/services/rooms.service.ts`

**Added Untracked Files (15):**
- `client/src/audio/m830-twin-stability.spec.ts`
- `client/src/components/player/TwinModal.tsx`
- `client/src/components/player/m830-interactive-seekbar.spec.tsx`
- `client/src/pages/m830-soundcloud-search-ux.spec.tsx`
- `client/src/pages/m830-twin-ux.spec.tsx`
- `client/src/utils/twin-phrase.ts`
- `server/src/providers/m830-soundcloud-reliability.spec.ts`
- `server/src/rooms/services/twin-code.generator.spec.ts`
- `server/src/rooms/services/twin-code.generator.ts`
- `server/src/rooms/services/twin-playback-stability.spec.ts`
- `docs/INTERACTIVE_SEEKBAR_REPORT.md`
- `docs/SOUNDCloud_SEARCH_RELIABILITY_REPORT.md`
- `docs/TWIN_FINAL_READINESS_AUDIT.md` (this report)
- `docs/TWIN_PLAYBACK_STABILITY_REPORT.md`
- `docs/TWIN_PRODUCT_IMPLEMENTATION_REPORT.md`

</details>

---

## 5. Final Tests & Build Status (Unchanged Source Since Prior Green Runs)

| Check | Result | Scope / Conditions |
| --- | --- | --- |
| Server Full Suite (`cd server && npm test && npm run build`) | **PASS** | `77/77` suites, `521/521` tests + `nest build` clean (`yt-dlp`/DB/Redis mocked in unit specs) |
| Client Full Suite (`cd client && npm test && npm run lint && npm run build`) | **PASS** | `38/38` files, `208/208` tests + ESLint (`0` errors) + `tsc -b && vite build` clean |
| Chromium Playwright (`verify_twin_and_seekbar.py` vs built `client/dist`) | **PASS** | Desktop (`1280x800`) + Mobile (`390x844`), light/dark themes, single seek on drag release, `TwinModal` flow, `0` console/page errors |
| Direct local `yt-dlp` SoundCloud CLI probe | **PASS** | Direct extraction only (`12` raw / `11` non-preview), NOT live Nest HTTP `/api/search` |
| Live VPS multi-client 10–15 min Jam MSE & SoundCloud `sc_cookies.txt` check | **NOT TESTED** | Out of scope pre-deploy |

---

## 6. Production Deployment Risks & Required Pre-Commit Fixes

| Severity | Issue | Recommended Remediation |
| --- | --- | --- |
| **CRITICAL** | Low invite phrase entropy (`8.49` bits min-entropy per concrete theme, `10.49` bits `mixed`; only `29k–112k` distinct phrases; Pattern-3 `72`-item hotspot at `1/360`) | Remove low-cardinality Pattern 3 (`actions × closers`), weight templates strictly by candidate count, and widen wordpools / 4–5-word non-suffixed phrase composition (`>= 128` words/slot, e.g. PostgreSQL `varchar(48)`/`varchar(64)`) to reach `>= 28–35+` bits cleanly without random suffixes. |
| **HIGH** | Missing source-IP invite throttling & unthrottled `/rooms/:id/join` | Enforce **both** `ip` (`req.ip` backed by `trustProxy: true`) and `userId` throttling (`~10–15 failed attempts / 60s`) in Redis/RateLimitGuard across both `POST /api/rooms/join` and `POST /api/rooms/:id/join`. |
| **HIGH** | Existence oracle on `POST /api/rooms/join` (`400 expired` / `409 full` vs `404 Invalid Twin code`) | Record failed/blocked lookup attempts cleanly and return uniform `NotFoundException('Invalid Twin code')` (or generic non-identifying failure) from blind `joinByInviteCode()` probes so attackers cannot tell valid/expired/full phrases apart. |
| **MEDIUM** | `lastErr instanceof Error` throws raw TypeORM `QueryFailedError` (HTTP `500`) if generated-code retries exhaust; closed rooms lock phrases globally | Convert `lastErr?.code === '23505'` into `ConflictException` (and check uniqueness on line `872` fallback), and consider clearing/versioning closed room codes or moving to partial `UNIQUE (invite_code) WHERE status <> 'closed'`. |
| **MEDIUM** | Live 10–15 min 2-device Jam MSE stability and VPS `sc_cookies.txt` search behavior unverified | Run post-deploy canary test across two real mobile/desktop clients and execute live `GET /api/search?q=midnight+city&provider=soundcloud` against VPS container logs (`[SoundCloudTelemetry]`). |
