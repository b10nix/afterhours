# Afterhours V2 — Architecture Decisions & Integration Matrix

**Document Version:** 1.3  
**Generated:** November 21, 2026  
**Status:** Canonical Decision Registry · Fully Reconciled with Pre-Implementation Alignment  

---

## 1. CONFIRMED DECISIONS

The following product decisions and architectural foundations have been formally confirmed and must be strictly preserved across all V2 design and implementation phases:

### 1.1 Core Architecture
- **Primary Technical Foundation:** ShareAux (`afterhours-reference/ShareAux/`) is the primary technical foundation for the backend and streaming pipeline.
- **Primary UI/UX Reference:** Rheoson (`afterhours-reference/Rheoson/`) is the primary visual and user experience design system reference.
- **Modular Monolith:** V2 will be built as a Modular Monolith in NestJS, avoiding premature microservice fragmentation.
- **Preserve ShareAux Infrastructure:** Retain ShareAux's existing TypeORM persistence, queue manager, and binary streaming infrastructure. Avoid introducing BullMQ or external queue brokers unless strictly required.
- **Platform Priority:** Telegram Mini App (TMA) first, with clean future expansion to standalone web browsers and mobile PWAs.
- **Attribution & Licenses:** Credit both original projects (ShareAux and Rheoson) and their authors in `README.md`. The user has personally obtained explicit permission from both project developers to adapt and reuse their code with README credit. All third-party dependency license notices must be preserved.

### 1.2 Music Resolution & Lyrics
- **Stream-Resolution Strategy:** Adopt ShareAux's music source and stream-resolution strategy.
- **Provider Adapters:** Use modular provider adapters rather than hardcoding a single streaming source.
- **Source Evaluation:** Evaluate YouTube Music (via Rheoson's `ytmusicapi` / ShareAux's Innertube / `yt-dlp`) as the primary stream provider adapter.
- **Lyrics Provider:** LRCLIB is the primary lyrics provider. Synchronized lyrics (LRC timestamps) are preferred; plain text lyrics serve as fallback.
- **Caching & Compliance:** Cache resolved stream metadata and URLs with strict TTLs. Respect external provider limits, terms, and caching restrictions.

### 1.3 Canonical Music Catalog
- **Internal UUID Track Identity:** Canonical tracks in Afterhours V2 use internal UUIDs independent of any external provider ID.
- **Separation of Source IDs:** External stream IDs (e.g., YouTube video IDs, Spotify IDs) and local FLAC file paths are separated from canonical track entities.
- **Recording Differentiation:** Handle original, live, remix, cover, and remastered recordings as distinct tracks; do not merge recordings of different performances automatically.
- **Metadata Matching:** Use ISRC when present; fallback to normalized track metadata (title, artist, album) and duration tolerance matching.

### 1.4 Playback & Audio Assets
- **Default Playback Quality Label:** "Standard" is the product's official default quality label. Initial standard encoder bitrate is governed by the active VPS preset (defaulting to 160 kbps under the Balanced preset).
- **FLAC Optionality & Protection:** Local lossless FLAC streaming is an optional tier available exclusively after Admin import and physical file verification.
- **Vault Protection:** Normal users must NEVER trigger on-demand Telegram Vault downloads.
- **Asset Preservation:** Preserve original FLAC files bit-for-bit without lossy compression.
- **Loudness Normalization:** Support configurable loudness normalization using stored LUFS and True Peak metadata extracted during track analysis.
- **Capability-Dependent Native Controls:** Media Session controls (`navigator.mediaSession`), background audio playback, and Wake Lock are treated as **capability-dependent features** requiring physical device validation across target mobile WebViews, rather than guaranteed universal features.

### 1.5 Listening Rooms & Universal Stream
- **Universal Room Stream:** All room listeners receive the shared binary audio stream paced in real time by the server.
- **Binary Streaming Protocol:** ShareAux-style native binary WebSocket + fMP4/AAC real-time streaming with 1-byte OpCode prefixing.
- **Client Playback Engine:** MediaSource Extensions (MSE) with persistent `SourceBuffer`.
- **Host Control:** Active Host playback authoritatively controls the room stream. Playing a track from the user's Library while inside a room instantly updates the room's current track.
- **Owner vs Active Host Separation:** Distinct roles. The Room Owner (room creator) has immutable ownership. The Active Host is the member currently driving playback.
- **Successor Selection & Auto-Handover:** 90-second disconnect grace period. If the active host does not reconnect within 90s, the host role automatically transfers to an eligible, opted-in Moderator or DJ, or secondarily to an eligible opted-in participant. Automatic transfer of Room Ownership is strictly prohibited.
- **Empty-Room Timeout:** Rooms with 0 active participants automatically close after 5 minutes (configurable).

### 1.6 Telegram Mini App UX
- **BackButton Integration:** Seamless integration with Telegram's native `Telegram.WebApp.BackButton`.
- **Host Closing Confirmation:** Prompt confirmation dialog if an active Room Host attempts to leave or close the Mini App during an active stream.
- **Haptic Feedback:** Native Telegram haptic feedback (`impactOccurred`, `notificationOccurred`) for player actions, track switches, and room interactions.
- **WebView Lifecycle:** Robust handling of visibility changes, backgrounding, and lock-screen sleep.

### 1.7 User Profiles & Social
- **Favorite Genres:** Maximum of 5 selectable favorite genres.
- **Public Defaults:** Currently Listening status, Favorite Tracks, and Public Playlists are visible by default.
- **Profile Fields:** Editable username, display name, avatar, bio, and optional gender.
- **Identity Links:** Music identity tags and official Afterhours social channels.

### 1.8 Playlist Management
- **Format Support:** Import support for M3U, M3U8, and PLS playlist files.
- **Order & Duplicates:** Preserve original track order and duplicate tracks exactly.
- **Unmatched Tracks:** Tracks without confident stream matches become visual unavailable placeholders rather than being silently dropped.
- **Manual Match Correction:** Support multi-candidate selection, manual match correction, and batch re-matching later.

### 1.9 FLAC Manager (Admin-Only)
- **Restricted Access:** Telegram Vault audio import is strictly limited to the Admin role.
- **Background Ingestion & Physical Verification:** Queue-based background downloads verifying audio codec, container integrity, Mutagen metadata, and SHA-256 checksums before any track is marked as FLAC-ready. A Telegram Vault reference or indicator alone must NEVER mark a track as FLAC-ready.
- **Acoustic Analysis:** Automatic calculation and storage of integrated LUFS and True Peak values.
- **Storage Segregation:** FLAC storage is strictly isolated on the filesystem from transient audio caches.

### 1.10 Popular Track Cache & Storage Governance
- **Default Quota:** Default hot-cache quota of 40 GB, adjustable via Admin configuration.
- **Storage Dependency:** The effective cache quota is strictly governed by actual host storage capacity and cannot exceed available free disk space minus protected system reserves. An 80GB quota is prohibited without validating total disk capacity (requires 150GB+ disk).
- **Isolation:** Mechanically separated from the permanent FLAC library storage.
- **Eviction Strategy:** Hybrid popularity + recency LRU eviction algorithm.
- **Admin Control:** Manual track pinning (exempt from eviction) and unpinning.
- **Storage Safeguard:** Enforce a hard minimum free disk reserve on the host filesystem (e.g., 5GB or 10% disk).

### 1.11 VPS & Dynamic Settings
- **Four Standard Presets:** `Eco`, `Balanced` (Default), `Performance`, and `Custom` — all fully configurable.
- **Configurable Parameters:** Concurrent rooms, listeners per room, global listener cap, audio bitrate, bandwidth budget, headroom reserve, active room encoder capacity, background worker concurrency, cache quotas, provider priority, retry policies, room timeouts.
- **Bandwidth & Speed Cap Awareness:** Aware of VPS network constraints (e.g., 200 Mbps cap). Unlimited data transfer does not imply unlimited simultaneous throughput.
- **Configuration Management:** Support versioning, validation, rollback, and export/import without exposing credentials or secrets. Differentiate settings applied immediately vs at track transition vs on restart.

### 1.12 Resource Protection
- **Playback Priority:** Active room playback traffic strictly prioritized over background ingestion or metadata scraping.
- **Backpressure Protection:** Disconnect or drop stalled WebSocket clients to prevent unbounded Node.js memory buffers.
- **Lazy Spawning:** Spawn FFmpeg encoders lazily when listeners join; terminate idle pipelines.
- **Local File Acceleration:** Nginx/Caddy internal file redirection (`X-Accel-Redirect` / `X-Sendfile`) for authorized local audio assets.

---

## 2. PROVISIONAL DECISIONS

The following recommendations are based on technical audit findings and represent the planned implementation direction, subject to validation during Phase 2:

### 2.1 Room Synchronization & Drift Tolerances
- **Pacing vs Synchronization:** FFmpeg `-re` provides server-side input pacing; it does **not** guarantee client-side synchronization or microsecond audible alignment. Shared binary audio fragments do not produce identical audible timing across clients due to mobile network jitter, radio state transitions, and client audio buffer differences.
- **Mechanism:** Audible multi-client synchronization will be managed via server-authoritative timestamps (`server_timestamp_ms`), client buffer management, continuous drift measurement, and snap-seek resynchronization.
- **Tolerances:** Exact audible sync tolerances (drift threshold before seeking: provisional 3.0s–5.0s; target buffer lead: provisional 1.0s–2.0s) are **provisional** and will be empirically benchmarked across different mobile networks and devices during Phase 2 testing. Microsecond or exact synchronization is explicitly not claimed.

### 2.2 iOS Safari / Telegram WebView Playback Engine
- **Mechanism:** Feature-detect `ManagedMediaSource` and bind `audio.srcObject = ms.handle` (ShareAux pattern).
- **Status:** **Provisional acceptance gate.** `ManagedMediaSource` detection alone is **not proof of compatibility** across every Telegram iOS WebView version. Physical iPhone and iPad testing inside Telegram is a mandatory implementation acceptance gate in Phase 2. MSE limitations cannot be considered resolved until verified on actual hardware. HLS fallback remains a conditional architectural fallback if physical device testing demonstrates persistent MSE failure.

### 2.3 Room Owner Reclaiming Host Role
- **Mechanism:** Room Owner may reclaim the Host role from an active host via an authoritative command.
- **Status:** **Provisional** pending user interface review, transition toast design, and abuse-prevention UX testing.

### 2.4 Multi-Tier Cache Architecture
- **Separation:**
  1. *Stream URL Metadata Cache:* Short-lived in-memory/Redis TTL cache (1–6 hours) for resolved external provider streaming URLs.
  2. *Persistent Standard-Track Audio Cache:* 40GB default filesystem cache storing downloaded/cached provider audio files, governed by popularity and recency LRU. Used for solo playback and as input to Universal Room FFmpeg encoders.
  3. *Prepared/Transcoded fMP4 Segment Cache:* Optional short-lived segment cache for active room queues to reduce CPU re-encoding if identical tracks are played across multiple rooms.
  4. *RAM Preload Pool:* 50MB in-memory buffer pool (ShareAux `preload.service.ts`) holding initial audio fragments of upcoming tracks for seamless track transitions.
- **Status:** **Provisional** architecture to be tuned during streaming load benchmarks.

### 2.5 Background Job Reliability & Persistence
- **Mechanism:** Avoid external queue systems (BullMQ/Redis) by leveraging a lightweight PostgreSQL-backed `background_jobs` table managed by NestJS workers.
- **State Progression:** Jobs transition through `pending` → `processing` → `completed` / `failed`. On server restart, interrupted jobs (`processing`) are automatically detected and either resumed or safely marked for retry.
- **Status:** **Provisional** design for Admin FLAC import and metadata analysis tasks.

### 2.6 Frontend Shell: Rheoson Vite 5 SPA vs ShareAux Next.js 16
- **Recommendation:** Adopt Rheoson's Vite 5 + React 18 SPA shell as the frontend foundation, importing ShareAux's MSE client engine and binary WebSocket protocol handler.
- **Status:** **Provisional** — to be finalized upon initial TMA build and navigation benchmark in Phase 2.

### 2.7 Telegram MTProto Client for Admin FLAC Ingestion
- **Recommendation:** GramJS (TypeScript MTProto) within the NestJS backend as an admin background worker, with Python Telethon sidecar as fallback.
- **Status:** **Provisional** — Phase 2 spike will benchmark GramJS download stability for large FLAC files.

### 2.8 Database Deployment
- **Recommendation:** Self-hosted PostgreSQL 16 in Docker Compose (matching ShareAux pattern) with TypeORM migrations.
- **Status:** **Provisional** — to be verified against production VPS hosting specifications.

---

## 3. OPEN QUESTIONS

The following questions require operational or infrastructure confirmation during Phase 2:

1. **Target VPS Specifications:** What are the exact CPU core count, RAM, and SSD disk size of the target deployment VPS? (Determines initial preset configuration and cache ceilings).
2. **Admin UI Delivery Scope:** Should the Admin Dashboard (FLAC Manager, Cache Monitor, VPS Settings) be built directly into the TMA interface (restricted by Admin role) or served as a standalone desktop web route?
3. **Physical Device Matrix:** What specific iOS versions and Android devices are available for Mini App audio playback acceptance testing?

---

## 4. REJECTED / DEFERRED

The following approaches have been audited and explicitly rejected or deferred:

- ❌ **Unconditional / Unauthenticated Dev Auth in Production:** Rejected. Development auth bypass must be strictly restricted to local development environments (`NODE_ENV === 'development'` and localhost IP).
- ❌ **Permissive `Origin: null` WebSocket Trust:** Rejected. WebSocket upgrades must not broadly trust null or arbitrary origin headers; authentication must be enforced via cryptographically signed tokens or handshake tickets.
- ❌ **Automatic Ownership Transfer:** Rejected. Room ownership (`owner_id`) is permanently bound to the room creator and is never transferred during host handover.
- ❌ **Unverified Zero-Downtime Migration Claim:** Rejected. V1 migration is structured as a staged, reversible cutover with a 48-hour parallel rollback window rather than claiming unverified zero-downtime.
- ❌ **Automatic FLAC Status from V1 Metadata:** Rejected. No track will be flagged as FLAC-ready without verified physical audio files on disk.
- ❌ **Next.js SSR for TMA Frontend:** Rejected due to unnecessary server rendering overhead and hydration complexity in a pure WebView context.
- ❌ **Howler.js for Room Streaming:** Rejected because Howler relies on standard HTML5 `<audio>` HTTP range streaming and does not support real-time binary WebSocket MSE chunk appending.
- ❌ **Supabase Realtime for Room Playback Sync:** Rejected in favor of ShareAux's native binary WebSocket with lower latency and binary payload support.
- ❌ **Clerk Authentication:** Rejected in favor of native Telegram HMAC-SHA256 validation.
- ❌ **Google OAuth / Password Auth for MVP:** Deferred to future non-Telegram web expansion.
- ❌ **AI DJ (Gemini) Integration:** Deferred to Phase 3.
- ❌ **Native Mobile Builds (Capacitor/APK):** Deferred; TMA provides immediate native iOS/Android distribution via Telegram.

---

## 5. COMPONENT CLASSIFICATION & INTEGRATION MATRIX

Every major module, service, and component across the three repositories has been audited and classified according to the standard taxonomy:

- `REUSE_AS_IS` — Direct port with minimal wiring changes.
- `MODIFY` — Reusable architectural pattern requiring targeted modifications.
- `REPLACE_WITH_RHEOSON_UI` — Discard source UI; adopt Rheoson design system equivalent.
- `BUILD_NEW` — New development to satisfy V2 requirements.
- `DO_NOT_REUSE` — Outdated, incompatible, or unnecessary component.

---

### 5.1 Authentication & Security

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **Telegram HMAC-SHA256 Validator** | V1 | `backend/app/auth.py:24` | `MODIFY` | LOW | **Evidence:** Robust Bot API 7/8 validation, secret key derivation, 300s window.<br>**Mods:** Port from Python to TypeScript NestJS Guard (`@UseGuards(TelegramAuthGuard)`). |
| **User Identity Provisioning (HBTU)** | V1 | `backend/app/services/user_service.py` | `MODIFY` | LOW | **Evidence:** Atomic upsert preserving user-customized fields.<br>**Mods:** Port to TypeORM entity operations with Telegram metadata sync. |
| **JWT Session Strategy** | ShareAux | `server/src/auth/jwt.strategy.ts` | `MODIFY` | LOW | **Evidence:** Dual extraction (`sat` cookie + Bearer header).<br>**Mods:** Remove Google OAuth; add Telegram claims (`telegramId`, `username`, `role`). |
| **Guest Authentication** | V1 / Rheoson | `backend/app/routers/auth.py` | `MODIFY` | LOW | **Evidence:** Rheoson's guest-first browsing + V1's anonymous session creation.<br>**Mods:** Issue guest JWT allowing browse and listen; prompt login on mutate. |
| **Local Dev Auth Bypass** | V1 | `backend/app/routers/auth.py:31` | `MODIFY` | LOW | **Evidence:** Guarded to localhost IPs.<br>**Mods:** Reclassified strictly as development-only tooling (`NODE_ENV === 'development'`). Completely disabled in production builds. |
| **WebSocket Upgrade Auth** | ShareAux | `server/src/rooms/ws-auth.service.ts` | `MODIFY` | MEDIUM | **Evidence:** ShareAux checks Origin against `CLIENT_URL`.<br>**Mods:** Do NOT trust `Origin: null`. Require cryptographically signed ticket or JWT in handshake query/subprotocols. |
| **Google OAuth 2.0** | ShareAux | `server/src/auth/strategies/google.strategy.ts` | `DO_NOT_REUSE` | — | Not needed for Telegram Mini App first focus. |
| **Clerk Auth Integration** | Rheoson | `api/app/core/auth.py` | `DO_NOT_REUSE` | — | External SaaS auth incompatible with Telegram HMAC. |
| **PoW CAPTCHA** | ShareAux | `server/src/captcha/` | `DO_NOT_REUSE` | — | Unnecessary friction inside Telegram authenticated WebView. |

---

### 5.2 Audio Streaming Pipeline

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **FFmpeg fMP4 Stream Encoder** | ShareAux | `server/src/services/audio.service.ts` | `REUSE_AS_IS` | LOW | **Evidence:** `-re` real-time pacing, `empty_moov+default_base_moof`, 1s fragment duration, stdout fMP4 pipe.<br>**Mods:** Connect input from provider adapter stream URL or cached file. |
| **Init Segment Parser (`ftyp+moov`)** | ShareAux | `server/src/services/audio.service.ts:314` | `REUSE_AS_IS` | LOW | **Evidence:** Extracts and caches MP4 initialization segment for late-joining clients.<br>**Mods:** Reuse exact binary buffer slice logic. |
| **Binary WS Audio Dispatcher** | ShareAux | `server/src/rooms/rooms.gateway.ts` | `REUSE_AS_IS` | LOW | **Evidence:** OpCode `0x01` binary frame wrapping, buffer broadcast.<br>**Mods:** Reuse as-is in NestJS gateway. |
| **Cast / AirPlay ADTS Streamer** | ShareAux | `server/src/rooms/stream.controller.ts` | `REUSE_AS_IS` | LOW | **Evidence:** Secondary ADTS AAC stream on `pipe:3` for external HTTP clients.<br>**Mods:** Retain for HTTP audio fallback. |
| **MSE Client Audio Engine** | ShareAux | `client/src/hooks/useAudio.ts` | `MODIFY` | MEDIUM | **Evidence:** Persistent `SourceBuffer`, startup/steady buffering phases, drift correction.<br>**Mods:** Detach from Next.js; wire into Vite player store and Rheoson DSP chain. Add drift measurement instrumentation. |
| **ManagedMediaSource Utility** | ShareAux | `client/src/lib/mse.ts` | `MODIFY` | MEDIUM | **Evidence:** Feature-detects `ManagedMediaSource` for iOS Safari 17+.<br>**Mods:** Provisional engine; subject to mandatory physical iOS testing acceptance gate. |
| **5-Band Web Audio Equalizer** | Rheoson | `web/src/lib/audioEffects.ts` | `REUSE_AS_IS` | LOW | **Evidence:** 60/230/910/3600/14000 Hz BiquadFilters + 13 presets.<br>**Mods:** Connect `MediaElementSourceNode` downstream of MSE audio element where supported. |
| **HTTP 206 Static Streaming** | V1 | `backend/app/routers/streaming.py` | `DO_NOT_REUSE` | — | Replaced by ShareAux binary WebSocket streaming. |
| **Howler.js Singleton** | Rheoson | `web/src/hooks/usePlayer.ts` | `DO_NOT_REUSE` | — | Replaced by MSE `SourceBuffer` engine. |

---

### 5.3 Music Resolution & Catalog

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **Stream Provider Adapter Interface** | ShareAux / Rheoson | Architecture Design | `BUILD_NEW` | MEDIUM | **Evidence:** ShareAux uses yt-dlp; Rheoson uses ytmusicapi + yt-dlp.<br>**Action:** Create `IStreamProvider` interface with search, metadata, and stream URL extraction. |
| **YouTube Music Adapter** | Rheoson / ShareAux | `api/app/services/stream_service.py` | `MODIFY` | MEDIUM | **Evidence:** High metadata quality, album artwork, stream extraction.<br>**Mods:** Port extraction logic into NestJS provider service with TTL stream URL caching. |
| **LRCLIB Lyrics Service** | New Requirement | Architecture Design | `BUILD_NEW` | LOW | **Evidence:** LRCLIB REST API (`https://lrclib.net/api/get`).<br>**Action:** Build NestJS service with TTL caching, synchronized timestamps, and plain text fallback. |
| **Canonical Track Entity** | V1 / ShareAux | `server/src/entities/track.entity.ts` | `MODIFY` | LOW | **Evidence:** TypeORM track entity.<br>**Mods:** Add internal UUID, ISRC, recording type flags, LUFS/True Peak fields, artwork URLs. |

---

### 5.4 Audio Asset Management & Caches

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **Telegram Vault Listener** | V1 | `backend/app/services/vault_listener.py` | `MODIFY` | HIGH | **Evidence:** MTProto event listener, SHA-256 deduplication, checkpointing.<br>**Mods:** Restrict to Admin FLAC Manager; run via GramJS or Python sidecar. |
| **FLAC Manager Service** | New Requirement | Architecture Design | `BUILD_NEW` | MEDIUM | **Evidence:** Admin import verification, ffprobe integrity checks, LUFS calculation.<br>**Action:** Build NestJS service with PostgreSQL job persistence and disk quota enforcement. A Vault reference alone never marks a track FLAC-ready. |
| **Popular Track Cache (40GB)** | V1 / ShareAux | `backend/app/services/file_cache.py` | `MODIFY` | MEDIUM | **Evidence:** V1's SQLite-indexed LRU cache with stream pinning.<br>**Mods:** Default 40GB quota bounded by available storage, popularity scoring, admin pinning, and disk reserve guard. |
| **In-Memory Preload Pool** | ShareAux | `server/src/services/preload.service.ts` | `REUSE_AS_IS` | LOW | **Evidence:** 50MB RAM pool for immediate playback startup.<br>**Mods:** Retain for low-latency track transitions. |

---

### 5.5 Listening Rooms & Real-Time Sync

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **Room Controller & Service** | ShareAux | `server/src/rooms/rooms.controller.ts` | `MODIFY` | LOW | **Evidence:** CRUD operations, invite codes, room password support.<br>**Mods:** Add separate `ownerId` and `hostId` fields. |
| **Owner / Host Separation Logic** | New Requirement | Architecture Design | `BUILD_NEW` | MEDIUM | **Evidence:** Distinguishes immutable creator from active playback driver.<br>**Action:** Implement transfer host, permission checks, and provisional reclaim host action. |
| **Auto-Handover Service** | ShareAux | `server/src/rooms/rooms.service.ts` | `MODIFY` | LOW | **Evidence:** 30s disconnect watchdog.<br>**Mods:** Extend to 90s grace period; reassign strictly to eligible/opted-in Moderator/DJ or opted-in participant. Never transfer ownership. |
| **Empty Room Closer** | ShareAux | `server/src/rooms/rooms.service.ts` | `MODIFY` | LOW | **Evidence:** Idle room cleanup.<br>**Mods:** Configure 5-minute timeout when listener count hits zero. |
| **Queue Management (Versioned)** | ShareAux | `server/src/queue/queue.service.ts` | `MODIFY` | LOW | **Evidence:** Optimistic locking, per-user limits, replay cooldown.<br>**Mods:** Add normalized vote tracking (`room_queue_votes`). |
| **WebSocket OpCode Router** | ShareAux | `server/src/rooms/ws-message-router.service.ts` | `REUSE_AS_IS` | LOW | **Evidence:** 9 binary OpCodes, efficient switch dispatch.<br>**Mods:** Retain protocol framing. |
| **In-Room Binary Chat** | ShareAux | `server/src/rooms/ws-message-router.service.ts` | `REUSE_AS_IS` | LOW | **Evidence:** OpCode `0x02`, anti-spam rate limiting, 50-message ring buffer.<br>**Mods:** Wire to Rheoson chat sheet UI. |
| **Supabase Realtime Broadcast** | V1 | `backend/app/services/room_sync.py` | `DO_NOT_REUSE` | — | Replaced by ShareAux native WebSocket gateway. |
| **NTP Client Clock Sync** | V1 | `src/hooks/use-room-sync.ts` | `DO_NOT_REUSE` | — | Replaced by server `-re` pacing, server timestamps, and client drift measurement. |

---

### 5.6 Frontend UI & Design System

| Component | Source Repository | File Path | Classification | Risk Level | Evidence & Required Modifications |
|:---|:---|:---|:---|:---|:---|
| **3-Layer Design Tokens (`index.css`)**| Rheoson | `web/src/index.css` | `MODIFY` | LOW | **Evidence:** Primitives → Semantics → Components CSS hierarchy.<br>**Mods:** Inject Telegram WebApp theme variables (`--tg-theme-bg-color`, etc.). |
| **Glassmorphism Utilities** | Rheoson | `web/src/index.css` | `REUSE_AS_IS` | LOW | **Evidence:** `.glass`, `.glass-strong` with backdrop blur and saturations.<br>**Mods:** Use as-is. |
| **PlayerBar (Floating Mini-Player)** | Rheoson | `web/src/components/player/PlayerBar.tsx` | `MODIFY` | LOW | **Evidence:** Glass card, spring entry, integrated progress, like button.<br>**Mods:** Wire to MSE audio manager; add Room badge when in collaborative session. |
| **NowPlaying (Fullscreen Player)** | Rheoson | `web/src/pages/nowplaying/NowPlaying.tsx` | `MODIFY` | MEDIUM | **Evidence:** Blurred artwork background, three-tab layout (Queue/Lyrics/Artist).<br>**Mods:** Connect lyrics tab to LRCLIB; add Room participant/chat drawer. |
| **PlayerControls & Sliders** | Rheoson | `web/src/components/player/PlayerControls.tsx`| `REUSE_AS_IS` | LOW | **Evidence:** Play, pause, seek, volume, shuffle, repeat controls.<br>**Mods:** Use as-is. |
| **Settings Primitives Kit** | Rheoson | `web/src/pages/settings/components/SettingsPrimitives.tsx`| `REUSE_AS_IS` | LOW | **Evidence:** iOS-style Toggle, Radio, SettingsGroup, SettingsRow.<br>**Mods:** Use for Settings, VPS Presets, and Room config. |
| **BottomNav & Sidebar Layout** | Rheoson | `web/src/components/layout/BottomNav.tsx` | `MODIFY` | LOW | **Evidence:** Mobile bottom navigation with animated active pill.<br>**Mods:** Add "Rooms" tab; wire to Telegram BackButton. |
| **Telegram TMA Integration Context** | V1 | `src/contexts/telegram-context.tsx` | `MODIFY` | LOW | **Evidence:** WebApp detection, haptics, theme binding, BackButton management.<br>**Mods:** Port from React Context into Zustand store (`useTelegramStore`). |
| **Room Discovery & Jam View** | New Requirement | Architecture Design | `BUILD_NEW` | HIGH | **Evidence:** Collaborative room interface matching Rheoson glass styling.<br>**Action:** Build room card grid, member strip, host controls, synchronized queue. |
| **Playlist Import Modal** | New Requirement | Architecture Design | `BUILD_NEW` | LOW | **Evidence:** M3U / M3U8 / PLS file drop and parsing.<br>**Action:** Build modal with candidate match preview and correction controls. |
| **FLAC & VPS Admin Dashboard** | New Requirement | Architecture Design | `BUILD_NEW` | MEDIUM | **Evidence:** Preset selector, cache usage bar, FLAC import queue.<br>**Action:** Build using Rheoson's `SettingsPrimitives`. |

---

### 5.7 VPS Presets & Concurrency Reconciliation

To ensure room limits never exceed available encoder capacity without a defined fallback, and that hot-cache quotas do not violate available disk constraints, the standard presets are reconciled as follows:

| Parameter | Eco Preset | Balanced Preset (Default) | Performance Preset | Custom Preset |
|:---|:---|:---|:---|:---|
| **Audio Bitrate (Standard)** | 96 kbps AAC | 160 kbps AAC | 256 kbps AAC | 64 – 320 kbps (Configurable) |
| **Active Room FFmpeg Encoders** | **3 encoders** | **10 encoders** | **25 encoders** | Configurable |
| **Max Concurrent Rooms** | **3 rooms** (1:1 with encoders) | **10 rooms** (1:1 with encoders) | **25 rooms** (1:1 with encoders) | ≤ Available Encoders |
| **Background FFmpeg Concurrency** | **1 worker** (throttled) | **2 workers** | **4 workers** | Configurable |
| **Max Listeners / Room** | 10 listeners | 30 listeners | 100 listeners | Configurable |
| **Global Listener Cap** | 25 listeners | 100 listeners | 300 listeners | Configurable |
| **Bandwidth Budget (200 Mbps cap)**| 25 Mbps | 80 Mbps | 160 Mbps (20% headroom) | Up to 180 Mbps |
| **Bandwidth Headroom Reserve** | 40% reserve | 25% reserve | 20% reserve | Configurable (≥15%) |
| **Hot-Cache Quota** | 10 GB (or ≤20% free disk) | 40 GB (or ≤40% free disk) | 80 GB (or ≤60% free disk)* | Storage-governed |
| **Prefetching Strategy** | Disabled | Next track only | 2 tracks ahead | Toggleable |
| **Host Grace Period** | 60 seconds | 90 seconds | 120 seconds | Configurable |

*\*Note on Performance Quota: An 80GB hot-cache quota requires a minimum verified disk size of 150GB+ to accommodate OS, PostgreSQL data, FLAC storage, temporary buffers, and the mandatory 5GB/10% minimum free-space safety reserve.*
