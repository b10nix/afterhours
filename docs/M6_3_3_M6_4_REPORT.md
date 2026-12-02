# Afterhours V2 — M6.3.3 Playback Correctness + M6.4 Visual Refinement Report

**Milestone:** M6.3.3 Playback Correctness & M6.4 Visual Refinement  
**Date:** November 23, 2026  
**Status:** Complete & Fully Verified  
**Environment:** Docker Compose (Gateway :8080, NestJS Server :3000, PostgreSQL :5432, Redis :6379, POT :4416)

---

## 1. Executive Summary

This milestone achieved two primary missions for Afterhours V2:

1. **Playback Correctness (M6.3.3)**:
   - Fixed the critical Pause-advances-queue bug: pausing now cleanly pauses audio and preserves playback position without advancing to the next queue item.
   - Fixed YouTube HTTP 404 error swallowing: resolved YouTube extraction challenges and properly classified platform verification gates into structured HTTP 400 responses with code `BOT_VERIFICATION_REQUIRED` instead of deceptive 404s. Pre-seeded search metadata into Redis cache to avoid redundant heavy extractions.
   - Implemented explicit playback transitions (`idle`, `resolving`, `loading`, `buffering`, `playing`, `paused`, `ended`, `stopped`, `error`) and distinguished natural track completion (`reason: 'ended'`) from user pause (`reason: 'paused'`).

2. **Visual & UX Refinement (M6.4)**:
   - **FullPlayer Redesign**: Implemented a balanced 5-slot primary transport layout `[Favorite (Heart), Previous (SkipBack), Primary Play/Pause, Next (SkipForward), Queue (ListMusic)]`. Centered Play/Pause on the true axis with pause icon toggle. Clean timeline with `00:42` (left) and `03:56` (right) in `font-mono tabular-nums`. Removed all developer telemetry clutter (`Drift`, `Buffer`, `MSE/fMP4`) from the consumer player.
   - **Profile & Settings Separation**: Replaced the cluttered combined page with a dedicated listener identity profile (avatar, handle, bio, listening metrics, favorite genres) and a top-header Gear icon leading to a dedicated `/settings` experience (Account Details, Privacy & 5-genre limit, 5-band DSP Equalizer launcher, and Sign Out).
   - **Music-First Discover Page**: Inverted the hierarchy from a room board to a music discovery experience: (1) Featured Track Selection hero with one-tap play, (2) Trending Tracks list, (3) Explore Moods soundscape grid, (4) Featured Releases, (5) Compact Live Rooms strip filtered below music omitting internal test rooms.
   - **Global Alignment & MiniPlayer Refinement**: Docked the 58px MiniPlayer cleanly 6px above BottomNav with Pause icon and quick-skip. Fixed TopBar avatar safe padding to eliminate edge clipping across mobile (390x844) and desktop (1440x900).

---

## 2. Root Cause Analysis & Technical Solutions

### 2.1 The Pause-Advance Bug
- **Root Cause**: In `client/src/components/layout/RootLayout.tsx`, the WebSocket handler for `WsEvent.PlaybackState` evaluated `if (!payload.isPlaying)` and immediately invoked `useQueueStore.getState().nextTrack()`. Whenever the backend paused and emitted `isPlaying: false`, the frontend assumed the track had completed and automatically advanced to the next song in the queue.
- **Solution**:
  - Extended `PlaybackStateEventPayload` with explicit `state` and `reason?: 'user_play' | 'paused' | 'resumed' | 'stopped' | 'ended'`.
  - Updated `PersonalPlaybackService` and `RoomsPlaybackService` to broadcast `reason: 'paused'` on pause, and `reason: 'ended'` only when the FFmpeg audio stream completes naturally (exit code 0).
  - Updated `RootLayout.tsx` to advance the queue ONLY when `payload.reason === 'ended'`.
  - Added non-destructive `pause()` in `AudioEngine` and `MsePlayer` to pause HTML5 audio without flushing `SourceBuffer` or resetting stream generation.

### 2.2 YouTube HTTP 404 Extraction Error Swallowing
- **Root Cause**: `YouTubeProvider.getTrackDetails` caught `YtdlpClassifiedError(BOT_VERIFICATION_REQUIRED)` and swallowed the exception, returning `null`. When `RoomsPlaybackService.resolveTrackAudioSource` received `null`, it threw `NotFoundException` (`404: Track "..." not found on provider youtube`).
- **Solution**:
  - Modified `YouTubeProvider.getTrackDetails` to re-throw structured `BadRequestException` when bot verification or age restrictions are encountered.
  - In `YouTubeProvider.searchTracks`, pre-seeded individual track metadata into Redis cache so that selecting a search result uses cached metadata and bypasses heavy redundant `getTrackDetails` invocations.
  - In `YouTubeProvider.resolvePlayback`, normalized the `expiresAt` unit calculation to seconds since epoch and enforced a 2-minute safe TTL.

---

## 3. UI/UX Refinement Architecture

| Component | Before Refinement | After Refinement |
| :--- | :--- | :--- |
| **FullPlayer Transport** | Asymmetric 3-button controls with square stop button and volume slider crammed into transport | Balanced 5-slot layout: `[Heart, SkipBack, Play/Pause, SkipForward, Queue]` with separate subtle volume slider below |
| **Timeline Progress** | Raw time with inline `Buf: 1.2s` and `Drift: 0.1s` developer telemetry | Clean consumer timeline: `00:42` (left) / `03:56` (right) in `font-mono tabular-nums` with smooth seeking |
| **Telemetry Footer** | Large technical footer showing `Engine: MSE`, `Buffer`, `Health %`, `Drift` | Completely removed from consumer player view |
| **Profile Page** | Mixed identity with large inline forms, dev diagnostics, and settings inputs | Pure listener identity: Avatar, name, `@handle`, role, member since, listening privacy, and top genres |
| **Settings Page** | None (crammed inside Profile) | Dedicated `/settings` route with Account Details, Privacy, Equalizer launcher, and Sign Out |
| **Discover Page** | Live rooms and room creation hero placed above music content | Music-first hierarchy: (1) Featured Track Hero, (2) Trending Tracks, (3) Moods, (4) Albums, (5) Compact Live Rooms strip |
| **MiniPlayer** | Square Stop button, tight right edge margin | Pause icon when playing, quick Next skip, 58px height, docked 6px above BottomNav |

---

## 4. Verification Evidence & Test Results

### 4.1 Automated Backend Verification (`m6-3-3-pause-resume-verification.cjs`)
All 6 playback semantics & error handling checks passed with 100% success:
- **Dev Authentication**: Logged in successfully as test user.
- **Start Playback**: Started personal playback (`isPlaying: true, streamGeneration: 5`).
- **Pause Playback**: Paused playback cleanly (`isPlaying: false, basePositionMs: 1558ms` preserved).
- **Resume Playback**: Resumed stream from preserved timestamp (`isPlaying: true, streamGeneration: 6`).
- **Stop Playback**: Stopped playback and reset position (`isPlaying: false, basePositionMs: 0ms`).
- **YouTube Error Handling**: Verified structured HTTP 400 response for platform challenges (no deceptive 404).

### 4.2 Visual Browser Verification Evidence

| Test View | Viewport | Verification Finding | Artifact File |
| :--- | :--- | :--- | :--- |
| **Discover Desktop** | 1440x900 | Featured Selection Hero, Trending Tracks, Moods, Live Rooms below music | `step_6_shot_1.png` |
| **FullPlayer Expanded** | 1440x900 | 5-Slot transport controls, clean duration `00:02 / 04:54`, zero telemetry | `step_32_shot_1.png` |
| **FullPlayer Paused** | 1440x900 | Pause toggled to Play, playback paused at `00:04`, no queue advance | `step_36_shot_2.png` |
| **Up Next Queue Drawer** | 1440x900 | Queue drawer opened via Slot 5 showing active queue and controls | `step_59_shot_1_step_58_queue.png` |
| **Profile Page** | 1440x900 | Pure listener identity, stats, top genres, header Gear icon | `step_61_shot_1_step_60_profile.png` |
| **Dedicated Settings** | 1440x900 | Account Details, Privacy (5-genre selector), Equalizer, Sign Out | `step_63_shot_1_step_62_settings.png` |
| **Mobile Discover** | 390x844 | Zero horizontal overflow, TopBar avatar safe padding, MiniPlayer above BottomNav | `step_94_shot_1_step_mobile_discover.png` |
| **Mobile FullPlayer** | 390x844 | FullPlayer overlay sheet responsive and fully playable on mobile viewport | `step_94_shot_2_step_mobile_fullplayer.png` |
