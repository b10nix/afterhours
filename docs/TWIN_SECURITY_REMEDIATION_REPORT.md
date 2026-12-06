# Twin Invitation Security Remediation Report

**Milestone:** M8.3.1 — Twin Invitation Security Remediation  
**Status:** Locally Complete (No commits, pushes, migrations on VPS, or deployments executed)  
**Verdict:** `READY FOR COMMIT` *(with full local client/security suites passing cleanly and two pre-existing host disk-headroom failures in `server/src/storage/` documented honestly in Section 11)*

---

## 1. Executive Summary

This report documents the security remediation of every Critical, High, and Medium finding raised against the Twin private two-person invitation system in [TWIN_FINAL_READINESS_AUDIT.md](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/docs/TWIN_FINAL_READINESS_AUDIT.md).

All remediated controls preserve Twin's approved product experience—meaningful language across romantic, friendship, music, midnight, aesthetic, and playful moods without random suffixes, alongside custom phrase creation, internal Jam schema/API compatibility, and historical invite code non-reuse—while hardening cryptographic phrase entropy, persistence, approval authorization, rate limiting, proxy IP trust, anti-enumeration, and secret log hygiene.

---

## 2. Remediated Findings & Architectural Summary

| Audit Finding | Severity | Remediation Implemented | Primary Files |
| --- | --- | --- | --- |
| Low generated phrase entropy (`8.49` min-entropy) & Pattern-3 hotspot | **CRITICAL** | Replaced multi-template generator with fixed 6-slot CSPRNG phrase grammar ($256^6 = 2^{48}$ combinations, uniform $48.0$-bit Shannon & min-entropy), zero suffixes, zero post-filtering | [twin-wordlists.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/twin-wordlists.ts), [twin-code.generator.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/twin-code.generator.ts) |
| Column `varchar(32)` truncation risk for 6-word phrases | **HIGH** | TypeORM migration widens `rooms.invite_code` safely from `varchar(32)` to `varchar(64)`, adds `is_custom_invite`, preserves all legacy codes & global `UNIQUE`, creates `room_join_requests` | [1700000000023-TwinSecurityInviteLengthAndApprovals.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000023-TwinSecurityInviteLengthAndApprovals.ts), [room.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/room.entity.ts), [room-join-request.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/room-join-request.entity.ts) |
| Custom low-entropy phrases could auto-admit guests | **HIGH** | Tagged custom invites (`isCustomInvite = true`) and enforced persistent server-side Host approval (`room_join_requests`) before inserting into `room_members` | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts), [rooms.controller.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/controllers/rooms.controller.ts) |
| Raw `QueryFailedError` (`23505`) escape & unchecked fallback phrase | **MEDIUM** | Wrapped exhausted `23505` retries in safe `ConflictException` (no SQL constraint leak) and removed unchecked fallback return in `generateUniqueInviteCode()` | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts) |
| User-only invite failure throttling; unthrottled `:id/join`; trusting arbitrary `X-Forwarded-For` | **HIGH** | Restricted Fastify `trustProxy` to `'loopback, linklocal, uniquelocal'`, made Redis `incrementWindow` atomic via Lua, enforced HTTP `room_join` guard + atomic dual user (`10/60s`) & IP (`20/60s`) failure throttling across both join endpoints | [main.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/main.ts), [redis-cache.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/cache/redis-cache.service.ts), [rate-limit.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.service.ts), [rate-limit.guard.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.guard.ts) |
| Existence oracle across expired / closed / full / invalid codes | **HIGH** | Unified external join errors on both `/api/rooms/join` and `/api/rooms/:id/join` to `NotFoundException('Invalid or unavailable Twin code')` while recording probe failures | [rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts) |

---

## 3. Exact Entropy & 48-Bit Meaningful Phrase Generator Math

Implemented in [twin-wordlists.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/twin-wordlists.ts) and [twin-code.generator.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/twin-code.generator.ts):

- **Fixed Grammatical Structure (Single Uniform Distribution):**
  `ADJECTIVE_1` (256) `-` `PLURAL_NOUN_1` (256) `-` `ADVERB` (256) `-` `TRANSITIVE_VERB` (256) `-` `ADJECTIVE_2` (256) `-` `PLURAL_NOUN_2` (256)
- **CSPRNG Draws:** Exactly `6` independent draws via `crypto.randomInt(0, 256)`. Zero `Math.random()`, zero template weighting hotspots, zero random suffixes, and zero post-selection filtering.
- **Exact Candidate Space:**
  $$256^6 = (2^8)^6 = 2^{48} = 281{,}474{,}976{,}710{,}656 \text{ distinct valid phrases}$$
- **Exact Entropy:**
  - Shannon entropy $H = \log_2(256^6) = 48.0\text{ bits}$
  - Min-entropy $H_\infty = -\log_2(2^{-48}) = 48.0\text{ bits}$
- **Bounded Length:** Worst-case slot lengths (`8 + 9 + 9 + 10 + 8 + 9`) plus `5` hyphens equal **`58` characters maximum**, fitting inside PostgreSQL `varchar(64)` and Telegram's 64-character `startapp` payload limit even with `jam_` (`62` chars) or `twin_` (`63` chars) prefixes.
- **Deterministic Normalization:**
  - `normalizeTwinPhrase(raw)`: Strips diacritics, converts whitespace/underscores to hyphens, strips punctuation, uppercases (`"quiet hearts always find gentle places!"` $\to$ `QUIET-HEARTS-ALWAYS-FIND-GENTLE-PLACES`).
  - `normalizeTwinCode(raw)`: Compact uppercase alphanumeric normalization for custom user phrases (`"our midnight story"` $\to$ `OURMIDNIGHTSTORY`).

---

## 4. Schema Migration & Persistent `RoomJoinRequest` Storage

- **Migration:** [1700000000023-TwinSecurityInviteLengthAndApprovals.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000023-TwinSecurityInviteLengthAndApprovals.ts)
  - Alters `rooms.invite_code` to `varchar(64)` without altering existing legacy codes or dropping the global `UNIQUE` constraint.
  - Adds `rooms.is_custom_invite boolean NOT NULL DEFAULT false`.
  - Creates `room_join_requests` (`id`, `room_id`, `requester_user_id`, `status`, `expires_at`, `decided_by_user_id`, `decided_at`, `cooldown_until`, `created_at`, `updated_at`), non-unique lookup indexes `IDX_room_join_requests_room_status` and `IDX_room_join_requests_requester`, and partial unique index `UQ_room_join_requests_pending` (`ON "room_join_requests" ("room_id", "requester_user_id") WHERE "status" = 'pending'`).
  - Clean reversible `down()` drops join-request indexes/table, drops `is_custom_invite`, and restores `varchar(32)`.
- **Entities:** [room.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/room.entity.ts) (`inviteCode` length `64`, `isCustomInvite`), [room-join-request.entity.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/room-join-request.entity.ts), registered in [entities/index.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/entities/index.ts) and [rooms.module.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/rooms.module.ts).
- **Verified with `pg-mem`:** Both `up()` and `down()`, legacy invite preservation (`aI24hcsh6loh`), 58-char phrase storage, global `UNIQUE` rejection of duplicate/closed-room codes, and partial unique pending-request enforcement passed in [twin-security-migration.spec.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/twin-security-migration.spec.ts).

---

## 5. Collision Safety & Historical Invite Non-Reuse

- Existing, closed, and expired `rooms.invite_code` entries remain permanently reserved by the table-wide `UNIQUE` index on `rooms.invite_code`—preventing historical codes from ever being reassigned to unrelated future Twin sessions.
- `RoomsService.createRoom()` serializes concurrent custom-phrase creation attempts on `custom_create:<normalized>` and checks both compact (`normalizeTwinCode`) and hyphenated (`normalizeTwinPhrase`) forms against existing rows, translating any race-induced PostgreSQL `23505` into `409 ConflictException`.
- Auto-generated creation retries `5` times on `23505` and throws `new ConflictException('Unable to allocate a unique Twin phrase. Please try again.')` upon exhaustion without ever surfacing raw TypeORM `QueryFailedError` / SQL constraint names.
- `generateUniqueInviteCode()` checks up to `20` CSPRNG candidates against the database and throws `ConflictException` if all collide (never returning an unverified candidate).
- `regenerateInvite()` immediately overwrites `inviteCode`, resets `inviteExpiresAt`, sets `isCustomInvite`, and cancels any pending `room_join_requests`.

---

## 6. Custom Phrase Security & Persistent Host Approval Lifecycle

- **Auto-generated 48-bit phrases (`isCustomInvite === false`):** Guests with a valid active invite join immediately (subject to capacity & dual rate limits).
- **Custom user-defined phrases (`isCustomInvite === true`):**
  1. Validated for length (`6..64` normalized chars), blocked/profane patterns, and strength assessment, with explicit client warning that host approval is required.
  2. Joining via `POST /api/rooms/join` or `POST /api/rooms/:id/join` creates (or returns idempotently on retry) a persistent `RoomJoinRequest` row (`status = 'pending'`, `120s` TTL) protected against concurrent duplicates by `UQ_room_join_requests_pending` (`23505` catch).
  3. External response returns strictly `{ joinStatus: 'pending_approval', requestId, roomId, expiresAt }`—without adding the requester to `room_members` and without exposing room `title`, `members`, `playback`, or `inviteCode`.
  4. Real-time host notification via `WsEvent.JoinRequestPending` (`sendSystemToUser`) targets only `room.hostId || room.ownerId`.
  5. **Host Controls & Guards:**
     - `GET /api/rooms/:id/join-requests` (Host/Owner only; auto-expires stale pending requests).
     - `POST /api/rooms/:id/join-requests/:requestId/approve` (Host/Owner only, cannot self-approve, blocked on closed room / expired invite / expired request / already-decided request, transactionally enforces capacity `<= 2` inside `runWithJoinLock`).
     - `POST /api/rooms/:id/join-requests/:requestId/reject` (Host/Owner only, enforces `60s` rejection `cooldownUntil` before requester can re-request).
     - `GET /api/rooms/join-requests/:requestId` (Requester only; exposes `room` payload only after `status === 'approved'` and room remains non-closed).
     - Anti-spam cap: max `10` active pending join requests per room (`429 TOO_MANY_REQUESTS`).
     - Room closure (`closeRoom()`), empty-room shutdown in [host-watchdog.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/host-watchdog.service.ts), and `regenerateInvite()` automatically mark pending requests `'cancelled'`.

---

## 7. Dual User + Trusted Source-IP Rate Limiting & Proxy Hardening

- **Proxy Trust Hardening ([main.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/main.ts)):** Changed Fastify `trustProxy` from `true` (blindly trusting attacker-supplied leftmost `X-Forwarded-For` headers) to `'loopback, linklocal, uniquelocal'`. Note: Fastify's `@fastify/proxy-addr` treats numeric hop-count values as fail-closed (`() => false`), whereas `'loopback, linklocal, uniquelocal'` trusts only internal loopback/private reverse-proxy hops (Caddy on Docker bridge) while rejecting client-spoofed headers when resolving `req.ip`.
- **Atomic Redis Window Increment ([redis-cache.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/providers/cache/redis-cache.service.ts)):** Upgraded `incrementWindow()` to execute atomic Lua `INCR` + `EXPIRE`/`TTL` via `eval` with safe `incr`/`expire` + in-memory fallback.
- **HTTP Guard Layer ([rate-limit.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.service.ts), [rate-limit.guard.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/common/rate-limit/rate-limit.guard.ts)):** Added dedicated `room_join` category (`30 req / 60s`) matching `POST /api/rooms/join` and `POST /api/rooms/:id/join`, checking **both** `ip:${ip}` and `user:${userId}` before entering controllers.
- **Service Probe Throttling ([rooms.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms.service.ts)):** Enforces `10` failed invite attempts per `userId` (`60s` window across all IPs) and `20` failed attempts per `sourceIp` (`60s` window across all accounts) across **both** `joinByInviteCode` and `joinRoom`. Operations serialize deterministically on sorted `ip:<ip>` / `user:<id>` probe locks so parallel brute-force bursts cannot bypass window caps before incrementing, while legitimate existing members and hosts/owners reconnecting to their room bypass failed-probe throttling cleanly.

---

## 8. Anti-Enumeration & Privacy Controls

- Unknown phrases, wrong codes, closed sessions, expired invites, and full 2-person sessions on both `joinByInviteCode()` (`POST /api/rooms/join`) and outsider `joinRoom()` (`POST /api/rooms/:id/join`) record a failed probe and return the uniform error `NotFoundException('Invalid or unavailable Twin code')` (`HTTP 404`).
- Request bodies (`inviteCode`, `customCode`) and returned `inviteUrl` tokens are never logged. Verified via `Select-String` across `server/src` and `client/src` (0 matches).

---

## 9. Client UX, Deep Links & Legacy Jam Compatibility

- Updated [twin-phrase.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/utils/twin-phrase.ts) (`TWIN_CODE_MAX_LENGTH = 64`, `normalizeTwinPhrase`, explicit custom-phrase approval warning) alongside [api.types.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/types/api.types.ts), [ws.types.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/types/ws.types.ts), [rooms.api.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/api/rooms.api.ts), and [use-room-sync.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/hooks/use-room-sync.ts).
- Updated [TwinModal.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/components/player/TwinModal.tsx), [RoomsListPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/RoomsListPage.tsx), [JoinJamPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/JoinJamPage.tsx), and [RoomPage.tsx](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/pages/RoomPage.tsx) to:
  - Inform hosts that custom phrases require explicit approval before admitting guests.
  - Display a clean `"Waiting for host approval..."` state for custom-phrase joiners with background status polling (`2.5s`) and no leaked room metadata until approval.
  - Render real-time host **Approve / Decline** controls in both `RoomPage` and `TwinModal`.
- Both `jam_` and `twin_` Telegram Mini App deep links and legacy alphanumeric Jam invite codes resolve cleanly.

---

## 10. Changed & Added File Inventory (Twin Security Remediation)

**Server Created:**
- `server/src/rooms/services/twin-wordlists.ts`
- `server/src/database/entities/room-join-request.entity.ts`
- `server/src/database/migrations/1700000000023-TwinSecurityInviteLengthAndApprovals.ts`
- `server/src/database/migrations/twin-security-migration.spec.ts`
- `server/src/rooms/twin-security-remediation.spec.ts`

**Server Modified:**
- `server/src/main.ts`
- `server/src/common/rate-limit/rate-limit.service.ts`
- `server/src/common/rate-limit/rate-limit.guard.ts`
- `server/src/common/rate-limit/rate-limit.guard.spec.ts`
- `server/src/providers/cache/redis-cache.service.ts`
- `server/src/database/entities/index.ts`
- `server/src/database/entities/room.entity.ts`
- `server/src/database/entities/entities.spec.ts`
- `server/src/rooms/dto/create-room.dto.ts`
- `server/src/rooms/gateway/ws-broadcaster.service.ts`
- `server/src/rooms/gateway/ws-types.ts`
- `server/src/rooms/rooms.module.ts`
- `server/src/rooms/services/host-watchdog.service.ts`
- `server/src/rooms/services/twin-code.generator.ts`
- `server/src/rooms/services/twin-code.generator.spec.ts`
- `server/src/rooms/services/rooms.service.ts`
- `server/src/rooms/controllers/rooms.controller.ts`
- `server/src/rooms/rooms.spec.ts`

**Client Created / Modified:**
- `client/src/utils/twin-phrase.ts`
- `client/src/types/api.types.ts`
- `client/src/types/ws.types.ts`
- `client/src/api/rooms.api.ts`
- `client/src/hooks/use-room-sync.ts`
- `client/src/pages/JoinJamPage.tsx`
- `client/src/pages/RoomsListPage.tsx`
- `client/src/pages/RoomPage.tsx`
- `client/src/components/player/TwinModal.tsx`
- `client/src/pages/m830-twin-ux.spec.tsx`
- `client/src/pages/telegram-invite-flow.spec.tsx`

---

## 11. Verification Ledger & `PASS / PARTIAL / FAIL / NOT TESTED` Matrix

| Check / Command | Status | Exact Observed Scope & Notes |
| --- | --- | --- |
| Curated wordlist verification (`check_wordlists.js`) | **PASS** | All 6 slots verified `256/256` unique uppercase `[A-Z]+`, max lengths bounded so worst-case phrase is `58` chars (`<= 64`). |
| Server Security, Rooms & Migration Targeted Jest Run (`npx jest src/rooms/twin-security-remediation.spec.ts src/rooms/services/twin-code.generator.spec.ts src/rooms/rooms.spec.ts src/database/migrations/twin-security-migration.spec.ts src/common/rate-limit/rate-limit.guard.spec.ts src/rooms/services/telegram-invite-link.service.spec.ts`) | **PASS** | `6/6` suites, `69/69` tests passed (mocked repos/Redis/Fastify inject/`pg-mem`; no server source edits afterward). |
| Server Full Test Suite (`cd server && npm test`) | **PARTIAL** | **`77/79` suites, `530/532` tests passed.** Both failures are in untouched `server/src/storage/` (`hot-cache.service.spec.ts:112`, `hot-cache-fast-playback.spec.ts:150`). Root cause verified directly: host `C:` drive has `4.99 GB` free while `HotCacheService.enforceQuota()` defaults `cache_min_free_disk_gb = 5` GB, causing `evictLru` to immediately evict newly cached local-disk test entries during the test. |
| Server Production Build (`cd server && npm run build`) | **PASS** | `nest build` exited with code `0` cleanly. |
| Client Targeted Twin & API Vitest Suites (`npx vitest run src/pages/m830-twin-ux.spec.tsx src/pages/telegram-invite-flow.spec.tsx src/api/api.spec.ts`) | **PASS** | `3/3` files, `17/17` tests passed. |
| Client Full Verification (`cd client && npm test && npm run lint && npm run build`) | **PASS** | **`38/38` files, `210/210` tests passed**, ESLint passed (`0` errors), `tsc -b && vite build` succeeded cleanly after final edit. |
| Invite Secret Log Hygiene Audit (`Select-String` across `server/src` & `client/src`) | **PASS** | `0` logger/console calls referencing `inviteCode`, `customCode`, or `inviteUrl`. |
| Repository Formatting (`git diff --check`) | **PASS** | Exit code `0`, zero conflict markers or trailing whitespace errors, zero temporary files or secrets in `afterhours-v2`. |
| Live PostgreSQL + Redis + Caddy End-to-End VPS Test (live migration `0023` + live two-client custom-approval flow) | **NOT TESTED** | Local PostgreSQL/VPS deployment is out of scope pre-commit; `pg-mem` and mocked Redis verified locally. |

---

## 12. Rollout & Verification Checklist (Pre-Deploy Reference)

1. Run TypeORM migration `1700000000023-TwinSecurityInviteLengthAndApprovals` on target database (`rooms.invite_code` $\to$ `varchar(64)`, `rooms.is_custom_invite`, `room_join_requests`).
2. Confirm `TELEGRAM_BOT_USERNAME` is configured in production environment for canonical `t.me/<bot>?startapp=...` links.
3. Confirm Caddy forwards client IPs over internal Docker network (`loopback/uniquelocal`) and Redis is online for cross-worker `incrementWindow` rate limiting.
4. Smoke test one auto-generated Twin join and one custom-phrase Host approve/decline flow post-deploy.
