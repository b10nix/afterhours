# Afterhours V2 — Consolidated Cross-Repository Audit Report

**Document Version:** 1.2  
**Generated:** November 21, 2026  
**Audited Repositories:**
- **Afterhours V1:** `https://github.com/softmountain83732/afterhours.git` (Commit `5201b64`, Branch `main`)
- **ShareAux:** `https://github.com/Protomothis/ShareAux.git` (Commit `6dec932`, Tag `v0.2.12`, Branch `main`)
- **Rheoson:** `https://github.com/picklem0b/Rheoson.git` (Commit `3d48e63`, Version `2.23.3`, Branch `main`)

---

## 1. Repository Identity & Commit Verification

### 1.1 Afterhours V1 (`afterhours/`)
- **Git Remote:** `https://github.com/softmountain83732/afterhours.git`
- **Branch:** `main` (clean working tree, commit `5201b64` — "loading fix", 2026-11-20)
- **Runtime:** Python 3.13 / FastAPI 0.115.6, Uvicorn 0.34.0, Node.js / Next.js 14.2.35
- **Database:** Supabase PostgreSQL (20 tables, 6 SQL migrations)
- **Test Suite:** 106 unit/integration tests passing (100% pass rate in 172.36s)
- **Role in V2:** Telegram Mini App lifecycle, Telegram HMAC-SHA256 authentication, user provisioning (HBTU), database schema precedent, and Telegram Vault ingestion patterns.

### 1.2 ShareAux (`afterhours-reference/ShareAux/`)
- **Git Remote:** `https://github.com/Protomothis/ShareAux.git`
- **Branch:** `main` (commit `6dec932`, Release Tag `v0.2.12`, 2026-06-09)
- **Runtime:** Node.js 22 / NestJS 11, TypeScript 5.7, Next.js 16.2.5 (React 19)
- **Database:** PostgreSQL 16 via TypeORM 0.3.28 (23 entities, 3 TypeORM migrations)
- **Audio & Streaming:** FFmpeg real-time fMP4/AAC encoder, native `ws` binary WebSocket gateway, MSE `SourceBuffer` client player, Cast/AirPlay ADTS stream.
- **License:** AGPL-3.0-only. *Notice: The user has personally obtained explicit permission from the ShareAux developer to reuse and adapt the code for Afterhours V2 with README credit.*
- **Role in V2:** Primary technical foundation, NestJS modular monolith architecture, real-time audio pipeline, binary WebSocket protocol, and room lifecycle manager.

### 1.3 Rheoson (`afterhours-reference/Rheoson/`)
- **Git Remote:** `https://github.com/picklem0b/Rheoson.git`
- **Branch:** `main` (commit `3d48e63`, Version `2.23.3`, 2026-10-29)
- **Runtime:** Python ≥3.13 / FastAPI ≥0.141, Vite 5.2 / React 18.3, TypeScript 5.4
- **Database:** MongoDB (Motor 3.5.0) + Redis 5.0.4 + SQLite sidecar
- **Frontend & UI:** 24 routes via React Router 6, 9 Zustand stores, 3-layer CSS variable design tokens, glassmorphism utilities, 5-band Web Audio DSP equalizer, Framer Motion spring physics.
- **License:** Apache-2.0. *Notice: The user has personally obtained explicit permission from the Rheoson developer to reuse and adapt the code for Afterhours V2 with README credit.*
- **Role in V2:** Primary visual and UX design system reference, component layout, settings primitives, player UI, DSP equalizer, and frontend state management patterns.

---

## 2. Developer Permissions & Licensing

1. **Explicit Developer Permissions:** The user has directly communicated with and obtained authorization from the developers of both ShareAux and Rheoson to adapt and incorporate their architectural patterns and code into Afterhours V2.
2. **Attribution Commitment:** Both original projects and authors will receive prominent attribution in the Afterhours V2 repository `README.md` and documentation.
3. **Third-Party Dependency Compliance:** All third-party libraries (MIT, Apache-2.0, BSD) utilized across the stack will maintain their respective copyright notices and license headers.

---

## 3. Authentication & Handshake Security

### 3.1 Audit Findings by Repository

#### Afterhours V1 (`backend/app/auth.py`, `backend/app/services/user_service.py`)
- **Validation Algorithm:** `validate_telegram_init_data()` (`backend/app/auth.py:24`).
  - Calculates secret key: `HMAC-SHA256("WebAppData", bot_token)`.
  - Parses query string parameters, strips `hash` and Bot API 7/8 `signature`.
  - Formats `data_check_string` as sorted `k=v\n` pairs.
  - Verifies using constant-time `hmac.compare_digest()`.
  - Enforces 300-second freshness window with 60-second negative clock skew tolerance.
- **User Provisioning:** `UserService` (`backend/app/services/user_service.py`) follows the HBTU pattern:
  - Atomically creates or updates user in `auth.users` and `public.profiles`.
  - Syncs Telegram-owned fields (`first_name`, `last_name`, `username`, `avatar_url`) on every login.
  - Preserves user-customized application fields (custom bio, favorite genres, preferences).
- **Session Tokens:** HS256 JWT signed with `AUTH_SECRET`, 7-day expiration (`backend/app/auth.py:262`).
- **Dev Auth:** `POST /api/auth/dev` guarded to localhost IPs (`127.0.0.1`, `localhost`, `::1`). *Notice: This is strictly development-only tooling and must not be treated as production code.*

#### ShareAux (`server/src/auth/`, `server/src/rooms/ws-auth.service.ts`)
- **JWT Architecture:** Dual extraction via HTTP-only cookie (`sat`) and `Authorization: Bearer` header (`server/src/auth/jwt.strategy.ts`).
- **Token Lifecycle:** 15-minute access token (`sat`), 7-day refresh token (`sart`) tracked in `refresh_tokens` entity for immediate revocation.
- **WebSocket Upgrade Security:** ShareAux checks the `Origin` header against `CLIENT_URL`. However, inside Telegram WebViews, origins can vary (e.g. `null`, `https://web.telegram.org`).
  - *Hardening Requirement:* V2 must **never broadly trust `Origin: null`**. Instead, WebSocket handshakes must require an authenticated query-param ticket or JWT token validated on connection.

#### Rheoson (`api/app/core/auth.py`, `web/src/store/auth.store.ts`)
- **Primary Auth:** Hosted Clerk auth with JWKS RS256 token verification.
- **Guest-First Architecture:** Unauthenticated visitors can freely browse catalog, search, and listen. Authentication is only required when mutating state (favoriting, creating playlists, chat).
- **Client Synchronization:** `ClerkUserSync` updates `useAuthStore` and injects Bearer tokens into API client headers.

### 3.2 V2 Target Architecture
- **Authentication Guard:** Port V1's `validate_telegram_init_data()` into a NestJS Guard (`TelegramAuthGuard`).
- **WebSocket Upgrade Security:** Require cryptographically verified authentication tickets generated via HTTP API or signed JWT in the handshake subprotocol. Reject unauthenticated WebSocket connections.
- **Guest Access:** Adopt Rheoson's guest-first model: unauthenticated users can browse and listen; mutating actions prompt Telegram authentication.

---

## 4. Backend API, Database Schema & Job Reliability

### 4.1 Audit Findings by Repository

#### Afterhours V1 (`backend/app/`)
- **Architecture:** Monolithic FastAPI with 42 endpoints across 8 routers (`auth`, `tracks`, `rooms`, `playlists`, `favorites`, `users`, `streaming`, `telegram`).
- **Database:** Supabase PostgreSQL with 20 tables:
  - `auth.users`, `public.profiles`
  - `tracks`, `track_artwork`, `track_access`
  - `rooms`, `room_members`, `room_queue`, `room_queue_votes`, `room_messages`
  - `playlists`, `playlist_tracks`, `favorites`, `user_listen_history`
  - `vault_sync_checkpoints`, `vault_message_registry`
- **Data Access:** Direct PostgREST client calls (`supabase_service.py`) without an ORM.
- **Stored Procedures:** 4 raw SQL atomic queue procedures (`database/migrations/004_room_queue_atomicity_rpc.sql`) using `FOR UPDATE` row locks and monotonic revision counters.

#### ShareAux (`server/src/`)
- **Architecture:** NestJS 11 Modular Monolith with 13 domain modules:
  - `AuthModule`, `RoomsModule`, `PlayerModule`, `QueueModule`, `SearchModule`
  - `ServicesModule` (Audio, Preload, Lyrics, Translation, AutoDJ)
  - `AdminModule`, `FavoritesModule`, `TracksModule`, `PushModule`, `CaptchaModule`
- **Database:** PostgreSQL 16 via TypeORM 0.3.28 with 23 entities:
  - `User`, `Account`, `RefreshToken`, `BannedIp`
  - `Room`, `RoomMember`, `RoomPermission`, `RoomPlayback`, `RoomQueue`, `RoomBan`
  - `Track`, `TrackHistory`, `Favorite`, `Playlist`, `PlaylistItem`
  - `AuditLog`, `SystemSetting`, `ChatMute`
- **Concurrency & Job Management:** In-memory slot gates and mutexes for transient tasks.
  - *Reliability Requirement:* For long-running Admin FLAC imports, in-memory queues are insufficient because process restarts lose job progress. V2 introduces a PostgreSQL-backed `background_jobs` entity to maintain job persistence and resume interrupted tasks.

#### Rheoson (`api/app/`)
- **Architecture:** FastAPI with 50+ endpoints across 17 routers.
- **Database:** MongoDB (Motor async driver) for flexible document storage, Redis 5 for caching, SQLite sidecar for track ID resolution.
- **Background Tasks:** APScheduler managing keep-alive pings, library scans, yt-dlp updates, and job cleanups.

### 4.2 V2 Target Architecture
- **Framework:** NestJS 11 Modular Monolith with TypeORM entities, inheriting ShareAux's domain module structure.
- **Database Schema:** Port V1's essential relational schema (Users, Profiles, Rooms, Queue, Playlists, Vault Checkpoints) into TypeORM entities alongside ShareAux's RoomPlayback and RoomPermission entities, plus a new `BackgroundJob` entity (~27 entities total).
- **Persistent Job State:** Maintain job state in PostgreSQL with status transitions (`pending`, `processing`, `completed`, `failed`), enabling automatic recovery on server restarts without adding BullMQ or external brokers.

---

## 5. Music Resolution & Provider Adapters

### 5.1 Audit Findings by Repository

#### Afterhours V1
- Dedicated exclusively to Telegram Vault MTProto ingestion.
- Lacks external stream resolution, dynamic search providers, or YouTube fallbacks.

#### ShareAux (`server/src/services/`, `server/src/search/`)
- **Resolution Strategy:** Resolves audio streams via `yt-dlp` and YouTube Innertube scraper (`server/src/services/ytdlp.service.ts`).
- **Metadata Extraction:** Extracts title, artist, duration, thumbnail, and stream URLs.
- **Audio Pipe:** Pipes resolved audio streams directly into FFmpeg stdin.
- **Preload Cache:** 50MB in-memory buffer pool (`preload.service.ts`) holding the initial audio bytes of upcoming queue tracks for instantaneous playback transitions.

#### Rheoson (`api/app/services/stream_service.py`, `music/ytmusic.py`)
- **Resolution Strategy:** Leverages `ytmusicapi` for rich catalog metadata (artist albums, official releases, high-res artwork) combined with `yt-dlp` for audio stream extraction.
- **Fill Sessions:** Multi-client shared fill session buffer caching active streams in memory and IndexedDB.

### 5.2 V2 Target Architecture
- **Provider Adapter Interface:** Define a clean `IStreamProvider` interface in NestJS:
  ```typescript
  export interface IStreamProvider {
    readonly id: string;
    search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
    resolveTrack(sourceId: string): Promise<ResolvedStreamMetadata>;
    getStreamUrl(sourceId: string): Promise<string>;
  }
  ```
- **Primary Provider Adapter:** Implement YouTube Music adapter utilizing ShareAux's streaming engine and Rheoson's catalog metadata extraction patterns.
- **LRCLIB Integration:** Build dedicated `LyricsService` querying LRCLIB API (`https://lrclib.net/api/get`) with track title, artist, album, and duration. Cache synchronized LRC lyrics with plain text fallback.
- **Catalog Separation:** Store tracks with internal UUIDs, mapping external provider references (e.g., `source_provider: 'ytmusic'`, `source_id: '...'`) in an extensible relationship.

---

## 6. Audio Streaming Pipeline & Room Synchronization

### 6.1 Audit Findings & Technical Clarification

#### Real-Time Streaming Reality: Pacing vs Synchronization
- **FFmpeg `-re` Functionality:** The `-re` flag instructs FFmpeg to read input at native frame rate (real-time stream pacing). This prevents the encoder from bursting chunks into the socket faster than real time.
- **No Inherent Microsecond Synchronization:** Shared binary chunks delivered over WebSocket do **not** guarantee identical audible timing across clients. Differences in mobile radio latency, OS audio buffer depths, hardware DAC latency, and MSE `SourceBuffer` append timing introduce audible phase shifts and drift (typically 100ms–1500ms).
- **V2 Synchronization Model:**
  1. *Server-Authoritative Timestamps:* Every audio chunk and state broadcast carries monotonic server timestamps (`server_timestamp_ms`).
  2. *Continuous Client Drift Measurement:* Client compares local playhead against server playback timeline.
  3. *Adaptive Buffering:* Target a steady-state buffer (e.g. 1.0s–2.0s) to prevent starvation under packet jitter.
  4. *Snap-Seek Recovery:* If client drift exceeds an established threshold (e.g. >3.0s–5.0s), the client seeks to the live edge buffer window.
  5. *Tolerances:* Exact audible sync tolerances are **provisional** and will be benchmarked on physical devices during Phase 2. Microsecond claims are explicitly rejected.

#### FFmpeg Pipeline (ShareAux Pattern)
```
Input (Provider Stream / Cached File) 
   │
   ▼
FFmpeg (-re -vn -c:a aac -b:a {preset_bitrate} -ar 48000 -ac 2)
   ├── stdout (pipe:1): fMP4 fragments (-movflags empty_moov+default_base_moof -frag_duration 1000000 -flush_packets 1)
   │     │
   │     ▼
   │   Binary WS Dispatch (OpCode 0x01) → Client MSE SourceBuffer
   │
   └── fd:3 (pipe:3): ADTS AAC → HTTP Chunked Stream (Cast/AirPlay fallback)
```

#### Client MSE & iOS Safari Acceptance Gate
- **Engine:** Persistent HTML5 `<audio>` with a single instantiated `MediaSource` and `SourceBuffer`.
- **iOS Safari (`ManagedMediaSource`):** Feature-detects `ManagedMediaSource` and binds `audio.srcObject = ms.handle` (ShareAux `mse.ts`).
- **Physical Device Acceptance Requirement:** `ManagedMediaSource` API availability does not guarantee flawless audio output across all Telegram iOS WebViews. **Physical iPhone and iPad testing inside Telegram is established as a mandatory Phase 2 implementation acceptance gate**. MSE limitations cannot be considered resolved until verified on actual hardware.

#### DSP Equalizer (Rheoson Pattern)
- Downstream Web Audio API chain connected to `<audio>` output:
  `MediaElementSourceNode → PreampGain → 5-Band BiquadFilter (60, 230, 910, 3600, 14000 Hz) → DynamicsCompressor → MasterGain → AudioDestination`.
- Supports 13 presets. Capability-gated: enabled only when Web Audio API is supported by the client WebView.

---

## 7. Multi-Tier Cache Architecture & Asset Management

### 7.1 Separation of Cache Tiers

To eliminate confusion between ephemeral stream data, permanent files, and transient playback buffers, Afterhours V2 establishes four distinct cache tiers:

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│                               AFTERHOURS V2 CACHE TIERS                              │
├─────────────────────────┬──────────────────────────┬─────────────────────────────────┤
│ CACHE TIER              │ STORAGE & RETENTION      │ USAGE & CONSUMERS               │
├─────────────────────────┼──────────────────────────┼─────────────────────────────────┤
│ 1. Stream URL Cache     │ In-Memory / Redis (1-6h) │ Resolved external stream URLs   │
├─────────────────────────┼──────────────────────────┼─────────────────────────────────┤
│ 2. Hot-Cache (Standard) │ 40GB Default Disk (LRU)  │ Solo playback & Room FFmpeg in  │
├─────────────────────────┼──────────────────────────┼─────────────────────────────────┤
│ 3. Transcoded fMP4 Segs │ Disk / RAM (Optional)    │ Reusable fMP4 chunks (multi-rm) │
├─────────────────────────┼──────────────────────────┼─────────────────────────────────┤
│ 4. RAM Preload Pool     │ 50MB RAM Pool            │ Immediate start of next track   │
├─────────────────────────┼──────────────────────────┼─────────────────────────────────┤
│ 5. Permanent FLAC Lib   │ Permanent Isolated Disk  │ Admin-verified lossless archive │
└─────────────────────────┴──────────────────────────┴─────────────────────────────────┘
```

1. **Stream URL Metadata Cache:** Caches external provider stream URLs for 1–6 hours to avoid repeated scraping for immediate plays.
2. **Persistent Standard-Track Audio Cache (Hot-Cache):**
   - 40GB default filesystem quota, strictly governed by actual host storage capacity.
   - Holds downloaded/cached standard audio files for instant playback.
   - Solo listeners stream directly or via range requests; Universal Room FFmpeg encoders use cached files as input to avoid external network fetches.
   - Eviction: Hybrid popularity + recency score. Manual pinning supported.
   - Hard Safeguard: Mandatory minimum free disk reserve (5GB or 10%). On a 100GB disk, a 40GB quota is maximum; an 80GB quota is prohibited without 150GB+ validated storage.
3. **Prepared/Transcoded fMP4 Segment Cache (Optional):** Short-lived segment cache for upcoming room queue tracks to eliminate re-encoding if multiple rooms stream identical tracks simultaneously.
4. **RAM Preload Pool (ShareAux `preload.service.ts`):** 50MB in-memory buffer holding the first 500KB–1MB of upcoming queue items for instant track transitions.
5. **Permanent FLAC Storage:** Isolated storage volume for admin-verified lossless FLAC files. Never subject to LRU eviction.

### 7.2 FLAC Manager Implementation & Verification Suite
- **Admin-Only Ingestion:** Normal listeners cannot trigger Telegram Vault downloads.
- **Verification Gate:** `ffprobe` checks container integrity, sample rate, bit depth, and calculates SHA-256 and integrated LUFS/True Peak values.
- **V1 Migration Realism:** **No V1 track is marked FLAC-ready simply because V1 possessed a Telegram Vault message reference.** Tracks are only marked FLAC-ready after V2 downloads, inspects, and verifies the physical asset on disk.

---

## 8. Listening Rooms & Real-Time Sync

### 8.1 Room Entity & Permission Model

```mermaid
erDiagram
    Room ||--o{ RoomMember : has
    Room ||--|| RoomPlayback : tracks
    Room ||--o{ RoomQueue : contains
    Room ||--o{ RoomPermission : defines
    User ||--o{ RoomMember : joins
    User ||--o{ Room : owns

    Room {
        uuid id PK
        uuid owner_id FK "Immutable Room Creator"
        uuid host_id FK "Active Playback Driver"
        string title
        string invite_code UK
        boolean is_private
        int max_members
        int empty_timeout_seconds
    }

    RoomPlayback {
        uuid room_id PK, FK
        uuid track_id FK
        boolean is_playing
        int position_ms
        timestamp started_at
    }

    RoomMember {
        uuid room_id PK, FK
        uuid user_id PK, FK
        string role "owner | host | moderator | dj | listener"
        boolean is_opted_in_dj
        timestamp joined_at
    }
```

### 8.2 Room Lifecycle & Reconciled Handover Rules
1. **Creation:** User creates room → assigned as immutable `owner_id` and initial `host_id`.
2. **Playback Control:**
   - Active Host actions (Play, Pause, Seek, Skip, Enqueue) immediately update `RoomPlayback` and broadcast OpCodes to the room.
   - Playing any track from Library while in a room updates the room's current track.
3. **Host Disconnect & Reconciled Auto-Handover:**
   - 90-second grace period starts when Host socket drops.
   - If Host reconnects within 90s, control resumes seamlessly.
   - If 90s expires, server automatically selects successor using strict priority:
     1. Highest-ranking **eligible, opted-in Moderator or DJ** active in the room.
     2. Earliest-joined **explicitly eligible, opted-in participant**.
     3. If no participant is opted in, room pauses playback until an eligible member claims host or the empty-timeout fires.
   - **Ownership Immutability:** Room Ownership (`owner_id`) is **never transferred automatically**.
   - **Owner Reclaiming Host:** Reclaiming Host status by the Room Owner is classified as **provisional** pending UX abuse-prevention review.
4. **Empty Room Closure:** When active listener count remains at 0 for 5 minutes, room automatically deactivates and terminates active FFmpeg processes.

---

## 9. Frontend Architecture & Design System

### 9.1 Framework Selection: Vite 5 SPA Shell
- **SPA Alignment:** Telegram Mini Apps run inside an iframe/WebView. Server-Side Rendering (SSR) adds server rendering latency and hydration overhead without providing SEO value.
- **Component Reusability:** Rheoson's complete UI component suite (PlayerBar, NowPlaying, SettingsPrimitives, 3-layer CSS variable tokens, glassmorphism) is 85%+ reusable directly in Vite.
- **Engine Integration:** ShareAux's `useAudio.ts` MSE engine and binary WebSocket protocol handler are pure TypeScript and integrate cleanly into Vite without Next.js framework lock-in.

### 9.2 Capability-Gated Native Integration
- **Telegram BackButton:** Synced to router navigation stack; closes modals and drawers before exiting app.
- **Telegram Haptics:** Bound to transport buttons, track changes, and queue reordering.
- **Media Session & Wake Lock:** Treated as **capability-dependent features**. If supported by the WebView container, inject metadata and retain wake locks; gracefully degrade if blocked by WebView sandbox security.

---

## 10. VPS Dynamic Settings & Concurrency Reconciliation

To ensure room limits cannot exceed available encoder capacity without a defined fallback, and that hot-cache quotas do not violate available disk constraints, the standard presets are reconciled as follows:

| Parameter | Eco Preset | Balanced Preset (Default) | Performance Preset | Custom Preset |
|:---|:---|:---|:---|:---|
| **Audio Bitrate (Standard)** | 96 kbps AAC | 160 kbps AAC | 256 kbps AAC | 64 – 320 kbps |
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

*\*Performance Preset Storage Constraint: 80GB hot-cache quota is only valid on hosts with 150GB+ validated SSD storage to safeguard OS, database, FLAC assets, and the mandatory 5GB/10% disk safety reserve.*

---

## 11. Staged & Reversible V1 Migration Plan

Rather than claiming risky zero-downtime cutover without proven infrastructure, V1 migration is structured as a **staged, reversible process**:

1. **Stage 1 — Schema Initialization & Parallel Run:**
   - Deploy V2 stack in parallel staging environment.
   - Run TypeORM migrations on V2 PostgreSQL.
2. **Stage 2 — User & Profile Synchronization:**
   - Export V1 users and profiles; map into V2 schema preserving Telegram IDs and preferences.
3. **Stage 3 — Catalog & Playlist Ingestion:**
   - Export playlists and favorites.
   - Ingest canonical track metadata with initial external provider stream mappings.
   - *FLAC Asset Rule:* Existing tracks are initially flagged `is_flac_available = false` until physical files are downloaded and verified by the V2 FLAC Manager.
4. **Stage 4 — Controlled Cutover:**
   - Update Telegram Bot WebApp URL configuration to point to V2 gateway.
   - Keep V1 database and Heroku instance online in read-only maintenance mode for 48 hours for immediate rollback if blocking issues arise.
