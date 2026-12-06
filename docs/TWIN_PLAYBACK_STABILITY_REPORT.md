# Twin / Jam Playback Stability Report

**Status:** `PASS` (Root causes diagnosed from source code and verified with deterministic client/server regression suites and 100-second simulated multi-participant jitter runs; live production VPS verification deferred to deployment).

## 1. Investigated Symptoms & Evidence-Based Root Causes

Audited the end-to-end Jam audio pipeline across:
- [AudioService](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/audio/audio.service.ts) (`-re` real-time FFmpeg fMP4 pipe, `-frag_duration 200000`, `Mp4BoxParser`)
- [JamStateCoordinatorService](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/jam-state-coordinator.service.ts) and [RoomsPlaybackService](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/rooms/services/rooms-playback.service.ts)
- [MsePlayer](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/mse-player.ts), [BufferManager](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/buffer-manager.ts), [jam-sync-controller.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/audio/jam-sync-controller.ts), and [playback.service.ts](file:///C:/Users/ASUS/Documents/Afterhours/afterhours-v2/client/src/services/playback.service.ts)

Four interlocking root causes of minor periodic Jam stuttering were identified:

1. **Razor-thin MSE startup cushion before synchronized start:**
   - `DEFAULT_JAM_DRIFT_CONFIG.minReadyBufferedSec` was `0.15s` (triggering `room:stream_ready` after a single 200ms fragment), and `DEFAULT_SCHEDULED_START_LEAD_MS` was `180ms`. Under FFmpeg `-re` (1.0x real-time pacing), clients started playback with only ~`0.20s–0.40s` buffered ahead (compared to `1.0s` in Personal Playback), causing frequent initial and post-seek underruns.
2. **Controlled seeks landing with only 80ms headroom:**
   - `evaluateJamDriftCorrection` previously used `isPositionBuffered(expectedPosSec, bufferedRanges, 0.08)`, allowing forward catch-up seeks when only `0.08s` remained buffered ahead. Seeking MSE near the buffer tail flushes the audio decoder and induces an immediate rebuffer stall.
3. **Cooldown speed-up bypass & missing rate-nudge hysteresis:**
   - Inside `seekCooldownMs`, `evaluateJamDriftCorrection` returned `rate_nudge` (`1.0 + 0.035`) without checking `minCatchupBufferSec` (`0.8s`), accelerating consumption on a thin buffer.
   - Without deadband hysteresis, clock jitter around `120ms` flipped `audio.playbackRate` rapidly between `1.0` and `1.02–1.035`, engaging/bypassing Chromium's time-stretcher every 500ms tick.
4. **Over-eager active-playback seek & unguarded `waiting` escalation:**
   - `MsePlayer.scheduleJamStart` forced `this.audio.currentTime = clampedPos` for `> 50ms` differences even when the active generation was already playing smoothly.
   - `waiting` events incremented `adaptiveJamBufferSec` unconditionally, even when `bufferedAhead >= 0.35s`.

## 2. Implemented Fixes

- **Server Pre-Roll Synchronization Lead (`jam-state-coordinator.service.ts`, `rooms-playback.service.ts`):**
  - Raised `DEFAULT_SCHEDULED_START_LEAD_MS` from `180ms` to `450ms` (`MAX_SCHEDULED_START_LEAD_MS` raised to `850ms`), and `RoomsPlaybackService.getScheduledStartLeadMs()` default to `450ms`, giving FFmpeg time to accumulate ~`0.85s–1.0s` total MSE buffer ahead across participants before `startAtServerMs`.
- **Client Ready Cushion & Drift Controller (`jam-sync-controller.ts`, `playback.service.ts`):**
  - Raised `minReadyBufferedSec` from `0.15s` to `0.35s` (minimum 2 fMP4 fragments before `stream_ready`).
  - Added deadband hysteresis (`deadbandMs: 140`, `exitDeadbandMs: 65`, `currentRate` parameter) and gentler rate steps (`nudgeSoftRateDelta: 0.015`, `nudgeFirmRateDelta: 0.025`, `nudgeMaxDriftMs: 650`).
  - Enforced `minSeekHeadroomSec: 0.55` for forward catch-up seeks and `minCatchupBufferSec: 0.8` inside seek-cooldown nudging via shared `computeBufferedAheadSec()`.
- **MSE Execution & Telemetry (`mse-player.ts`, `player.types.ts`):**
  - Avoided mid-playback hard `currentTime` seeks inside `scheduleJamStart` when already actively playing within `0.75s` tolerance, and used a safer tail margin when starting from pause.
  - Filtered transient `waiting` escalation when `bufferedAhead >= 0.35s`.
  - Exposed safe non-sensitive stability telemetry (`rateNudgeCount`, `seekCorrectionCount`, `resyncCount`, `bufferedAheadSec`, plus `frags` / `fragGapMax` in server `JamTransition` logs).

## 3. Verification Results

| Check | Scope | Result | Notes |
| --- | --- | --- | --- |
| `npx vitest run src/audio/m830-twin-stability.spec.ts src/audio/m822-jam-stability.spec.ts src/audio/mse-player.spec.ts` | Client MSE, drift hysteresis, startup cushion, 100s 2-participant simulation | **PASS (28/28)** | Zero underruns, zero suicide seeks, max inter-client skew `< 200ms` |
| `npx jest src/rooms/services/twin-playback-stability.spec.ts src/rooms/services/rooms-playback.service.spec.ts src/audio/audio.service.spec.ts` | Server pre-roll lead, FFmpeg args, Jam transitions, listener sync | **PASS (61/61)** | Verified server startup lead `>= 400ms` |
| Production VPS live multi-client session | Live network deployment check | **NOT TESTED** | Out of scope (no VPS deploy permitted) |
