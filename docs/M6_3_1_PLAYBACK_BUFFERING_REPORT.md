# Milestone 6.3.1 — Critical Playback Buffering Investigation & Fix Report

**Project:** Afterhours // OMNI-NET V2  
**Milestone:** M6.3.1 — Critical Playback Buffering Investigation & Fix  
**Date:** November 23, 2026  
**Status:** **RESOLVED & VERIFIED**

---

## 1. Executive Summary

During Milestone 6.3 validation, music playback in the Full Player stalled indefinitely in `Status: Buffering...` with `Buffer: 0.0s`, `Drift: 0.0s`, and displayed `PLAYING FROM ROOM — Personal Library` instead of transitioning into active audio playback.

This investigation traced the failure end-to-end through all 5 layers of the playback pipeline, identified the exact root cause in the client MSE audio consumer, resolved the playback context header misnomer, diagnosed yt-dlp direct extraction failures, and confirmed 100% playback recovery in both automated test suites and live browser runtimes.

---

## 2. Diagnostic Investigation & Root Cause Analysis

### 2.1 The Failing Track Identity
- **Track Title:** `Never Gonna Give You Up (UNOFFICIAL DRILL REMIX)`
- **Artist:** `STARK MADE THIS`
- **Track ID:** `0ca14a22-7829-4fd8-8add-4cf4efd92a30`
- **Track Source ID:** `2fafe1e7-8dfb-42f3-93fc-de9078b9d6a7`
- **Provider:** `audius` (External Stream via Audius CDN / Cloudflare R2)
- **External ID:** `gmE6Yz9`
- **Critical Finding:** Despite the title mentioning "Never Gonna Give You Up", this track was an external Audius catalog asset, **not** a YouTube video or local Telegram Vault track.

### 2.2 Playback Context Header Analysis
- **Observed Header:** `PLAYING FROM ROOM — Personal Library`
- **Root Cause:**
  1. In `client/src/components/player/FullPlayer.tsx` (lines 128–132), the subheader label was hardcoded to `Playing from Room` regardless of whether playback was in a collaborative room or Personal Listening mode.
  2. In Personal Listening mode, `playback.service.ts` sets `album: albumTitle || 'Personal Library'` when album metadata is empty.
  3. Consequently, the player displayed `Playing from Room` above `Personal Library`.

### 2.3 5-Layer Pipeline Trace

| Layer | Component | Status | Finding |
|---|---|---|---|
| **Layer 1** | Frontend Playback Request | **PASSED** | `playbackService.playTrack` called `POST /api/me/playback/play` with track ID, returning `200 OK`. |
| **Layer 2** | Room/WS Session Init | **PASSED** | Ticket was consumed, `/ws` opened, OpCode 0x00 AuthHandshake completed, server returned `room:joined` (`isPersonal: true`). |
| **Layer 3** | Backend Media Source & FFmpeg | **PASSED** | Audius stream URL resolved; FFmpeg actively transcoded audio to fMP4 fragments (`speed=1.01x`). |
| **Layer 4** | M3 Binary Protocol Transmission | **PASSED** | `AudioService` framed the fMP4 `initSegment` (`ftyp + moov`) with flags `IsInitSegment \| Discontinuity` (0x05) and dispatched media fragments over WebSocket. |
| **Layer 5** | Browser MSE / SourceBuffer Pipeline | **FAILED** | **Critical Root Cause:** `mse-player.ts` dropped the initialization segment because `isDiscontinuity` was checked before `isInitSegment`. |

### 2.4 Detailed Root Cause: Discontinuity vs. InitSegment Early Return

In `client/src/audio/mse-player.ts`:
1. The backend builds stream initialization segments with combined flags:  
   `AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity` (`0x01 | 0x04 = 0x05`).
2. In `mse-player.ts` (lines 338–343):
   ```typescript
   // Check discontinuity flag
   const isDiscontinuity =
     frame.isDiscontinuity || (frame.flags & AudioFrameFlags.Discontinuity) !== 0;
   if (isDiscontinuity) {
     this.handleDiscontinuity(frame.streamGeneration);
     return; // <--- EARLY RETURN DROPPED THE INIT SEGMENT!
   }
   ```
3. Because `isDiscontinuity` caused an immediate `return;`, the initialization segment's payload (`ftyp + moov`) was **never extracted or enqueued**. `this.hasInitSegment` remained `false`.
4. When subsequent media fragments arrived (with flag `0x00`), lines 349–352 executed:
   ```typescript
   if (!this.hasInitSegment && !isInit) {
     // Stale or out-of-order fragment before initSegment — drop
     return;
   }
   ```
5. Every single media fragment was discarded. Zero bytes reached `SourceBuffer.appendBuffer`.
6. Result: `sb.buffered.length === 0`, `Buffer: 0.0s`, `Drift: 0.0s`, and the player remained stalled in `Buffering...`.
7. Additionally, in `BufferManager.setSourceBuffer(sb)`, `processQueue()` was not triggered upon `SourceBuffer` attachment, stalling any segment queued while `MediaSource` was opening.

### 2.5 YouTube Direct Extraction (Exit Code 1) Analysis
- **Infrastructure Status:**
  - `yt-dlp==2026.10.26` is pinned, installed, and functional.
  - Node runtime `/usr/local/bin/node` is available.
  - `bgutil-pot` sidecar is operational at `http://bgutil-pot:4416` and returns 200 OK.
  - Public/unrestricted tracks (e.g. `dQw4w9WgXcQ`, `6aouLxiL4Cw`) extract with 100% success using PO tokens.
- **Root Cause of Exit Code 1:**
  - YouTube enforces server-side bot-detection challenges on specific bot-gated, age-restricted, or VEVO tracks (e.g. `5SZYz7lZRRI`) when accessed unauthenticated from data center IP ranges:
    `ERROR: [youtube] 5SZYz7lZRRI: Sign in to confirm you’re not a bot. This helps protect our community. Use --cookies-from-browser or --cookies for the authentication.`
  - In `ProviderManagerService.resolvePlayback`, this error was previously swallowed into `null`, causing an uninformative generic error. It is now categorized as `BOT_VERIFICATION_REQUIRED` and surfaced as a structured client error.
  - In `deploy/docker-compose.yml`, `bgutil-pot` had a legacy `wget` healthcheck command that timed out because `wget` is absent from the container. The healthcheck was updated to a native Node HTTP probe and is now reporting `healthy`.

---

## 3. Code Modifications

### 3.1 `client/src/audio/mse-player.ts`
- Evaluated `isInit` first. Initialization segments carrying `AudioFrameFlags.Discontinuity` are preserved, parsed, and enqueued into `BufferManager` with `this.hasInitSegment = true`.
- Only media fragments with discontinuity (`isDiscontinuity && !isInit`) trigger asynchronous discontinuity handling.
- Wired `onBufferedChange` in `BufferManagerCallbacks` to immediately call `attemptAutoPlay()` as soon as `updateend` completes.

### 3.2 `client/src/audio/buffer-manager.ts`
- Added `onBufferedChange?: () => void;` to `BufferManagerCallbacks`.
- In `setSourceBuffer(sb)`: Immediately called `this.processQueue()` if `this.queue.length > 0` to append segments queued during `MediaSource` attachment.
- In `handleUpdateEnd`: Invoked `this.callbacks.onBufferedChange?.()`.

### 3.3 `client/src/realtime/room-socket.ts`
- Guarded `handleAudioFrame`: Only called `handleDiscontinuity` if `frame.isDiscontinuity && !frame.isInitSegment`, preventing asynchronous buffer eviction from clobbering the init segment.

### 3.4 `client/src/components/player/FullPlayer.tsx` & `use-audio-player.ts`
- Integrated `currentRoom` and `isRoomPlayback` from `useRoomStore` and `roomSocket`.
- If playing in a Room: Displays `Playing from Room` and the room's title.
- If in Personal Listening mode: Displays `Personal Listening` and the track's artist or album. Never displays `Playing from Room — Personal Library`.

### 3.5 `server/src/providers/provider-manager.service.ts`
- Intercepted `YtdlpClassifiedError` with `BOT_VERIFICATION_REQUIRED` in `resolvePlayback`, mapping it to a descriptive `BadRequestException` indicating that cookie authentication is required.

### 3.6 `deploy/docker-compose.yml`
- Fixed `bgutil-pot` healthcheck to use `node -e` HTTP check instead of `wget`.

---

## 4. Verification Evidence

### 4.1 Live Browser Verification Screenshots
1. **Failing Track (`Never Gonna Give You Up (UNOFFICIAL DRILL REMIX)`):**
   - **Header:** `PERSONAL LISTENING`
   - **Subheader:** `STARK MADE THIS`
   - **Status:** Playing, visualizer active, playhead advancing.
   - **Buffer:** Active buffer confirmed non-zero.
   - **Evidence File:** `browser_evidence/m6_3_1/failing_track_playing.png`

2. **YouTube Track (`Rick Astley - Never Gonna Give You Up`):**
   - **Header:** `PERSONAL LISTENING`
   - **Subheader:** `Rick Astley`
   - **Status:** Playing, active visualizer frequency bars, playhead advancing.
   - **Telemetry:** `Drift: 2.2s`, `Buffer: 2.2s`.
   - **Evidence File:** `browser_evidence/m6_3_1/youtube_track_playing.png`

### 4.2 Automated Test Suites

1. **M6.3.1 Playback Buffering Regression Suite (`m6-3-1-playback-buffering-verification.cjs`):**
   - Healthcheck & service readiness: **PASS**
   - Exact failing track personal playback: **PASS**
   - WebSocket streaming reception: **PASS** (13 audio frames, valid fMP4 init segment with flag 0x05)
   - YouTube direct playback: **PASS** (4 audio frames, 729-byte init segment)
   - Bot-gated video error handling: **PASS** (structured 404/400 client error)
   - **Result: 12 / 12 passed (100%)**

2. **M6.3 YouTube Provider E2E Suite (`m6-3-youtube-verification.cjs`):**
   - **Result: 17 / 17 passed (100%)**

3. **Server Jest Test Suite:**
   - **Result: 33 / 33 test suites passed, 256 / 256 tests passed (100%)**

4. **Client Vitest Test Suite:**
   - **Result: 7 / 7 test suites passed, 60 / 60 tests passed (100%)**

5. **Docker Infrastructure:**
   - `afterhours-gateway`: Running (Caddy 2, port 8080)
   - `afterhours-server`: Healthy (NestJS 11 + Fastify)
   - `afterhours-db`: Healthy (PostgreSQL 16)
   - `afterhours-redis`: Healthy (Redis 7 Alpine)
   - `afterhours-pot`: Healthy (bgutil PO token v2.0.2)
