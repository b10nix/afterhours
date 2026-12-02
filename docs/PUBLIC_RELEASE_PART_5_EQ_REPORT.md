# Public Release Part 5 — EQ System & Admin Preset Management Report

**Date:** 2026-12-01  
**Scope:** Local development repository (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)  
**Status:** PASS

---

## 1. Architecture Overview

The EQ system runs **100% client-side in Web Audio API** downstream of the existing `Storage -> FFmpeg -> fMP4 -> WebSocket -> MSE -> HTMLAudioElement` pipeline. Server-side audio transcoding, binary WebSocket streaming, and Private Jam room synchronization remain completely untouched.

### Signal Chain (`client/src/audio/audio-effects.ts`)
`HTMLAudioElement` -> `MediaElementAudioSourceNode` (memoized via `WeakMap`, guaranteed single creation per element) -> `preAmp` (`GainNode` with automatic headroom/clipping trim) -> `eqFilters[0..15]` (`BiquadFilterNode` bank supporting 10-band Graphic and up to 16-band Parametric modes) -> `bassBoost` (`lowshelf` @ 120Hz) -> `compressor` (`DynamicsCompressorNode` normalization or `-1 dBFS` safety ceiling) -> `master` (`GainNode` with mono downmix) -> `analyser` (`AnalyserNode`) -> `AudioContext.destination`.

---

## 2. Implemented Features

- **10-Band Graphic EQ (`graphic10`):** Standard octave bands (`31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000 Hz`).
- **Parametric EQ (`parametric`):** Up to 16 configurable bands supporting `peaking`, `lowshelf`, `highshelf`, `lowpass`, `highpass`, and `notch` filters with frequency (`20–20000 Hz`), gain (`-18..+18 dB`), Q (`0.1–18`), and per-band enable toggle.
- **Preamp + Automatic Headroom / Clipping Protection:** `computeEffectivePreamp` computes peak positive boost across active EQ bands + Bass Boost and trims `effectivePreampDb = min(requestedPreampDb, -peakBoostDb)` when `autoHeadroom` is enabled. Both **Requested** and **Effective** preamp dB are displayed in `EqualizerPanel.tsx`.
- **Local-Only Private Jam Isolation:** EQ settings are never broadcast over room WebSockets; each Jam participant applies their own local device EQ graph independently.
- **Database-Backed Preset Catalog & User Persistence (`1700000000022-EqSystemAndPresets.ts`):**
  - `eq_presets`: Admin-managed public catalog with provenance/license metadata (`sourceName`, `sourceUrl`, `licenseName`, `attribution`), lifecycle (`isPublished`, `isFeatured`, `isRetired`, `version`). Seeded with 6 general presets (`Flat`, `Bass Boost`, `Warm`, `Vocal Focus`, `Bright`, `Neutral`) — zero invented headphone/IEM curves.
  - `user_eq_presets`: User custom presets with strict `userId` ownership enforcement.
  - `user_eq_favorites`: Per-user favorites for public and user presets.
  - `user_eq_preferences`: Per-user active EQ state with immutable `active_snapshot_json` preservation so unpublishing/retiring a public preset never breaks existing user playback.
- **Admin EQ Preset Management (`AdminEqPresetsSection.tsx` & `AdminEqController`):** Create, edit, publish, unpublish, soft-retire, and import AutoEQ / EqualizerAPO parametric text with mandatory `sourceName` and `licenseName` provenance metadata and full `AdminAuditService` logging.
