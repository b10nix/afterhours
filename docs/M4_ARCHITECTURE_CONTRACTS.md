# Afterhours V2 — Milestone 4 (M4) Architecture & Integration Contracts
## Frontend Shell, Audio Player & Real-Time Client (Phase A Architecture Specification)

**Document Version:** 1.0  
**Phase:** Phase 2 · Milestone 4 (M4) — Frontend Shell, Audio Player & Real-Time Client  
**Date:** November 21, 2026  
**Status:** ARCHITECTURE READY — APPROVED FOR PHASE B (Phase A Finalized · Security Patched)  
**Target Workspace:** `C:\Users\ASUS\Documents\Afterhours\afterhours-v2\client\`  
**Reference Repositories (READ-ONLY):**  
- `afterhours/` (V1 Implementation)  
- `afterhours-reference/ShareAux/` (MSE Streaming & Binary WS Reference)  
- `afterhours-reference/Rheoson/` (Visual/UX & 5-Band EQ DSP Reference)  

---

## 1. Verified Current Project Structure

Physical inspection of `afterhours-v2/` establishes the verified baseline:

```
afterhours-v2/
├── client/                     # Empty target shell: currently contains only .gitkeep (57 bytes)
│   └── .gitkeep
├── server/                     # M1–M3 NestJS 11 + Fastify 5 Modular Monolith backend
│   ├── src/
│   │   ├── app.module.ts
│   │   ├── main.ts             # Fastify, helmet, cookie, CORS, prefix 'api', port 3000
│   │   ├── auth/               # M2 Authentication subsystem
│   │   │   ├── auth.controller.ts
│   │   │   ├── decorators/
│   │   │   ├── dto/
│   │   │   ├── guards/
│   │   │   ├── services/
│   │   │   └── telegram/
│   │   ├── rooms/              # M3 Universal Rooms & WebSocket subsystem
│   │   │   ├── controllers/rooms.controller.ts
│   │   │   ├── dto/
│   │   │   ├── gateway/
│   │   │   │   ├── rooms.gateway.ts
│   │   │   │   ├── room-presence.service.ts
│   │   │   │   ├── ws-broadcaster.service.ts
│   │   │   │   ├── ws-message-router.service.ts
│   │   │   │   └── ws-types.ts   # Canonical 32-byte binary protocol definition
│   │   │   └── services/
│   │   ├── audio/              # M3 FFmpeg fMP4/AAC streaming engine
│   │   │   ├── audio.service.ts
│   │   │   ├── mp4-box-parser.ts
│   │   │   └── interfaces/audio-stream.interface.ts
│   │   ├── database/           # PostgreSQL 16 TypeORM entities (17 canonical entities)
│   │   ├── health/             # Health, liveness & readiness controller
│   │   └── vps-settings/       # VPS resource quotas (Eco, Balanced, Performance, Max)
│   ├── package.json
│   ├── tsconfig.json
│   └── Dockerfile
├── deploy/                     # Docker Compose & Caddy reverse proxy
│   ├── Caddyfile.example       # /api/* -> server:3000, /ws* -> server:3000, /* -> client/dist
│   ├── docker-compose.yml      # afterhours-server (internal), afterhours-gateway (8080), afterhours-db (5432)
│   └── .env.example
├── docs/                       # Canonical architecture and decisions documents
└── scratch/                    # Live integration & verification scripts (FFmpeg, WS, Watchdog)
```

---

## 2. Final Proposed Frontend Folder Structure

The frontend application resides strictly in `afterhours-v2/client/`. It adopts a feature-oriented modular architecture with explicit boundaries between application shell, UI presentation, domain stores, transport clients, and the audio engine:

```
afterhours-v2/client/
├── index.html                   # HTML entry with viewport-fit=cover & Telegram WebApp script
├── package.json                 # Vite 5, React 18, TypeScript, Tailwind 3.4
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts               # Vite proxy (/api -> :8080/api, /ws -> ws://:8080/ws)
├── tailwind.config.ts           # 3-layer design tokens, custom font stacks & glassmorphism
├── postcss.config.js
└── src/
    ├── main.tsx                 # React DOM mount, Telegram SDK bootstrap, ErrorBoundary
    ├── App.tsx                  # App providers (QueryClient, AuthProvider, TelegramProvider, Router)
    ├── router.tsx               # Client-side routes (Library, Room, Playlist, Profile, etc.)
    │
    ├── assets/                  # Static SVG icons, default album artwork, placeholders
    ├── styles/                  # 3-layer CSS variable design tokens & global styles
    │   ├── tokens.css           # Layer 1 (primitives) & Layer 2 (semantic dark/light/accents)
    │   ├── glass.css            # Glassmorphism utilities & elevation surfaces
    │   └── globals.css          # Tailwind directives, base resets, focus-visible, scrollbars
    │
    ├── types/                   # Shared TypeScript contracts & domain models
    │   ├── api.types.ts         # User, Profile, Room, Track, Playlist, Session DTOs
    │   ├── ws.types.ts          # OpCodes, flags, binary frame structures, control events
    │   ├── player.types.ts      # Playback states, queue items, drift telemetry
    │   └── eq.types.ts          # EQBand, EQPreset, AudioEffectsChain contracts
    │
    ├── api/                     # HTTP API Client & service modules
    │   ├── client.ts            # Fetch wrapper: withCredentials, Bearer token, 401 interceptor
    │   ├── auth.api.ts          # loginWithTelegram, loginWithDev, getMe, logout, createWsTicket
    │   ├── rooms.api.ts         # getActiveRooms, getRoomById, createRoom, transferHost, reclaimHost, closeRoom
    │   └── health.api.ts        # getHealth, getReadiness
    │
    ├── realtime/                # Binary WebSocket transport & room protocol client
    │   ├── ws-client.ts         # WebSocket connection lifecycle, ticket handshake, backoff
    │   ├── frame-decoder.ts     # 32-byte binary frame parser & 6-byte control message decoder
    │   ├── frame-encoder.ts     # AuthHandshake (0x00), Chat (0x02), Heartbeat (0x04), Resync (0x05)
    │   └── room-socket.ts       # Room-scoped WebSocket manager (heartbeat, resync, room presence)
    │
    ├── audio/                   # Pure TypeScript Audio Playback Engine (Zero React dependencies)
    │   ├── audio-engine.ts      # Core facade: lifecycle, SourceBuffer queue, state dispatch
    │   ├── mse-player.ts        # MediaSource & ManagedMediaSource controller
    │   ├── buffer-manager.ts    # Adaptive buffering, stall detection, quota handling, drift snap
    │   ├── audio-effects.ts     # 5-band Web Audio EQ, 13 presets, compressor, analyser
    │   └── media-session.ts     # Media Session API integration (lock-screen & notification controls)
    │
    ├── stores/                  # Zustand state stores (domain & presentation state)
    │   ├── auth.store.ts        # Authenticated user, session state, token persistence
    │   ├── player.store.ts      # Authoritative playback state, currentTrack, volume, progress, buffering
    │   ├── room.store.ts        # Current active room, members list, host status, room chat
    │   ├── queue.store.ts       # Track queue, playback history, shuffle, repeat mode
    │   └── ui.store.ts          # Mini-player vs full-player expanded state, active sheet, theme
    │
    ├── hooks/                   # Custom React integration hooks
    │   ├── use-audio-player.ts  # Connects audio-engine to player.store & UI events
    │   ├── use-room-sync.ts     # Connects room-socket to room.store & audio-engine
    │   ├── use-equalizer.ts     # EQ presets, band gains, bass boost, bypass controls
    │   ├── use-telegram.ts      # Telegram WebApp environment, BackButton, haptic triggers
    │   └── use-media-query.ts   # Breakpoint detection (mobile bottom nav vs desktop layout)
    │
    ├── components/              # Component hierarchy
    │   ├── common/              # Reusable atomic UI primitives
    │   │   ├── Button.tsx
    │   │   ├── IconButton.tsx
    │   │   ├── Slider.tsx
    │   │   ├── Modal.tsx
    │   │   ├── Avatar.tsx
    │   │   └── Toaster.tsx
    │   ├── layout/              # Responsive application shell
    │   │   ├── RootLayout.tsx   # TopBar + Main viewport + MiniPlayer + BottomNav/Sidebar
    │   │   ├── TopBar.tsx       # Brand header, search trigger, profile status
    │   │   ├── BottomNav.tsx    # Mobile/TMA bottom navigation bar (64px)
    │   │   └── Sidebar.tsx      # Desktop adaptive navigation sidebar (240px)
    │   ├── player/              # Music player UI components
    │   │   ├── MiniPlayer.tsx   # Persistent floating player (80px), progress, play/pause
    │   │   ├── FullPlayer.tsx   # Fullscreen view: artwork blur, lyrics, queue, EQ tab
    │   │   ├── PlayerControls.tsx # Play, pause, seek, volume, shuffle, repeat buttons
    │   │   ├── ProgressBar.tsx  # Interactive scrubber bar with buffered range visualization
    │   │   ├── EqualizerPanel.tsx # 5-band vertical sliders, 13 preset dropdown, bypass toggle
    │   │   └── Visualizer.tsx   # Canvas-based frequency visualizer fed by AnalyserNode
    │   ├── room/                # Room UI components
    │   │   ├── RoomCard.tsx     # Room list item: live listener count, host badge, title
    │   │   ├── RoomHeader.tsx   # Room title, host controls, invite code copy, leave button
    │   │   ├── RoomMemberList.tsx # Member avatars, host indicator, role badges
    │   │   ├── RoomChat.tsx     # Real-time room chat messages and emoji reaction bar
    │   │   └── HostControlModal.tsx # Host handover, host reclaim, room close actions
    │   └── telegram/            # Telegram-specific wrappers
    │       └── TelegramBackButton.tsx # Native Telegram WebApp BackButton synchronization
    │
    └── pages/                   # Application page views
        ├── LibraryPage.tsx      # User music library & favorite tracks
        ├── RoomPage.tsx         # Active listening room view (audio + chat + members)
        ├── RoomsListPage.tsx    # Public listening rooms directory & "Create Room" modal
        ├── PlaylistPage.tsx     # Playlist view & track listing
        ├── ProfilePage.tsx      # User profile, theme switcher, audio settings, logout
        └── SearchPage.tsx       # Track & room search interface
```

---

## 3. Technology and Dependency Decisions

### 3.1 Core Stack
- **Bundler & Dev Server:** Vite 5 (`^5.4.0`) — ultra-fast HMR, ES module native bundling, optimal production minification.
- **UI Framework:** React 18 (`^18.3.1`) + React DOM (`^18.3.1`) — strict concurrency compatibility, seamless hook integration.
- **Language:** TypeScript 5 (`^5.7.0`) — strict type checking (`"strict": true`, `"noImplicitAny": true`).
- **Styling Engine:** Tailwind CSS 3.4 (`^3.4.17`) + PostCSS + Autoprefixer — lightweight utility-first styling consuming CSS variable design tokens.
- **Iconography:** `@phosphor-icons/react` (`^2.1.10`) — matching Rheoson's design language with thin/regular/fill weight variants.
- **Routing:** `react-router-dom` (`^6.28.0`) — client-side SPA routing with memory or browser history.
- **Client State Management:** `zustand` (`^4.5.5`) — minimal bundle footprint (3KB), zero context re-render overhead, slice-based modularity, persistent middleware support.
- **Server Cache & Querying:** `@tanstack/react-query` (`^5.60.0`) — stale-while-revalidate data fetching, background refetching, automatic cache invalidation.
- **Motion & Transitions:** `framer-motion` (`^11.11.0`) — iOS-style spring physics, `AnimatePresence` sheet transitions, swipe-to-dismiss gestures.
- **CSS Utility Helpers:** `clsx` (`^2.1.1`) + `tailwind-merge` (`^2.5.5`) — conflict-free dynamic class composition (`cn()` helper).

### 3.2 Audio & Streaming Engine
- **Media Engine:** Native `HTMLAudioElement` + `MediaSource` / `ManagedMediaSource` — zero third-party player dependencies (Howler is deliberately omitted for streaming because it cannot handle incremental fragmented MP4 byte streams).
- **Audio DSP:** Native `AudioContext`, `BiquadFilterNode`, `DynamicsCompressorNode`, `GainNode`, `AnalyserNode` via Web Audio API.
- **Real-Time Transport:** Native browser `WebSocket` with `binaryType = 'arraybuffer'`.

### 3.3 Strict Rule on Dependencies
Do **not** install heavyweight packages (e.g., Redux, Socket.IO client, Video.js, Shaka Player, or Moment.js). The entire frontend runtime will remain lean, performant, and under 250KB gzipped.

---

## 4. Application Architecture & Separation of Concerns

```mermaid
flowchart TD
    subgraph Presentation["Presentation Layer (React 18)"]
        UI["Application Shell<br/>• TopBar / BottomNav / Sidebar<br/>• Pages (Library, Room, Playlist, Profile)<br/>• MiniPlayer (80px) & FullPlayer Sheet"]
        COMPONENTS["Modular Components<br/>• EqualizerPanel, ProgressBar, Visualizer<br/>• RoomMemberList, RoomChat, HostControls"]
    end

    subgraph State["State Management Layer (Zustand & React Query)"]
        AUTH_STORE["useAuthStore<br/>• user, accessToken, session status"]
        PLAYER_STORE["usePlayerStore<br/>• playbackState, currentTrack, volume, progress, buffering"]
        ROOM_STORE["useRoomStore<br/>• currentRoom, members, host, role, chatMessages"]
        QUEUE_STORE["useQueueStore<br/>• trackQueue, history, shuffle, repeat"]
        QUERY_CACHE["React Query Cache<br/>• activeRooms, userProfile, health"]
    end

    subgraph Transport["Transport & Services Layer (Pure TypeScript)"]
        API_CLIENT["ApiClient (Fetch Wrapper)<br/>• Credentials, Bearer Auth, Error Normalization"]
        WS_CLIENT["RoomSocket (Native WebSocket)<br/>• In-band 0x00 AuthHandshake<br/>• Heartbeat Sweep, Resync Handler"]
        DECODER["Binary Protocol Decoder<br/>• 32-byte audio header & 6-byte control envelope"]
    end

    subgraph AudioEngine["Audio Pipeline (Pure TypeScript Facade)"]
        MSE["MsePlayer<br/>• ManagedMediaSource / MediaSource<br/>• Serialized SourceBuffer Append Queue<br/>• Discontinuity & Discard Logic"]
        DSP["AudioEffectsChain<br/>• 5-Band BiquadFilter EQ (13 Presets)<br/>• DynamicsCompressor & Analyser"]
        SESSION["MediaSessionService<br/>• Lock-screen metadata & Action handlers"]
    end

    UI --> COMPONENTS
    COMPONENTS <--> State
    State <--> Transport
    Transport --> AudioEngine
    AudioEngine -.->|Playback Events & Telemetry| PLAYER_STORE
    Transport -.->|Room & Presence Events| ROOM_STORE
```

### Architectural Isolation Principles:
1. **Audio Engine Independence:** `AudioEngine`, `MsePlayer`, and `AudioEffectsChain` have zero imports from React or Zustand. They communicate through standard JavaScript callback interfaces and typed event listeners.
2. **WebSocket Decoupling:** `RoomSocket` handles raw networking, frame serialization/deserialization, and ticket consumption. It routes binary audio buffers to `AudioEngine.pushFrame()` and control messages to `useRoomStore`.
3. **Shell Resilience:** The application shell (`RootLayout`) renders fully even when there is no active audio session, network offline, or unauthenticated user state.

---

## 5. Design Token & UI Component Architecture (Afterhours // OMNI-NET)

The visual design system merges the **OMNI-NET** aesthetic with Rheoson's 3-layer CSS variable token hierarchy, creating a dark, premium, Apple-like music interface with a midnight-blue visual foundation.

### 5.1 Three-Layer CSS Variable Architecture

#### Layer 1: Primitives (`src/styles/tokens.css`)
```css
:root {
  /* Brand Accent: Crimson / Electric Coral (RGB Triplets for Tailwind opacity modifiers) */
  --accent-rgb: 228 37 59;
  --accent-soft-rgb: 235 62 82;
  --accent-deep-rgb: 165 29 45;

  /* Neutral Ramp: Tinted Midnight Cool-Gray, Never Pure Black */
  --gray-0: 255 255 255;
  --gray-25: 250 250 251;
  --gray-50: 245 245 246;
  --gray-100: 236 236 238;
  --gray-200: 217 217 220;
  --gray-300: 190 190 195;
  --gray-400: 152 152 158;
  --gray-500: 116 116 122;
  --gray-600: 88 88 94;
  --gray-700: 60 60 65;
  --gray-800: 38 38 42;
  --gray-850: 26 26 30;
  --gray-900: 17 17 21;       /* Midnight blue-black */
  --gray-925: 12 12 16;
  --gray-950: 8 8 12;         /* Deep background */

  /* Motion Curves */
  --ease-ios: cubic-bezier(0.32, 0.72, 0, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --ease-out: cubic-bezier(0, 0, 0.2, 1);

  /* Durations */
  --duration-fast: 120ms;
  --duration-base: 200ms;
  --duration-slow: 320ms;

  /* Fonts */
  --font-body: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
```

#### Layer 2: Semantic Dark Theme (Default)
```css
:root {
  --accent: rgb(var(--accent-rgb));
  --accent-subtle: rgb(var(--accent-rgb) / 0.14);
  --accent-border: rgb(var(--accent-rgb) / 0.32);

  /* Elevation Surfaces */
  --bg-base: rgb(var(--gray-950));
  --bg-surface: rgb(var(--gray-900));
  --bg-elevated: rgb(var(--gray-850));
  --bg-overlay: rgb(var(--gray-800));

  /* Hairline Borders */
  --border: rgb(var(--gray-0) / 0.08);
  --border-strong: rgb(var(--gray-0) / 0.16);

  /* Typography */
  --text-primary: rgb(var(--gray-25));
  --text-secondary: rgb(var(--gray-400));
  --text-muted: rgb(var(--gray-600));

  /* Glass Materials */
  --glass-bg: rgb(var(--gray-900) / 0.75);
  --glass-border: rgb(var(--gray-0) / 0.08);
  --glass-highlight: rgb(var(--gray-0) / 0.04);
  --glass-blur: blur(20px);

  /* Elevation Shadows */
  --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.28);
  --shadow-md: 0 4px 16px rgb(0 0 0 / 0.35);
  --shadow-lg: 0 12px 40px rgb(0 0 0 / 0.45);
  --shadow-glow: 0 0 24px rgb(var(--accent-rgb) / 0.22);

  /* Radius Scale */
  --radius-xs: 6px;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 16px;
  --radius-xl: 24px;
  --radius-full: 9999px;

  /* Z-Index Tiers */
  --z-base: 0;
  --z-nav: 20;
  --z-mini-player: 30;
  --z-sheet: 40;
  --z-modal: 50;
  --z-toast: 60;
}
```

#### Layer 3: Component Bindings
- `--player-height: 80px` (Persistent floating Mini-Player)
- `--nav-height: 64px` (Mobile bottom navigation bar)
- `--sidebar-width: 240px` (Desktop navigation bar)
- `--safe-area-bottom: env(safe-area-inset-bottom, 0px)`

---

## 6. Backend API Integration Contracts

Inspection of `server/src/` identifies the verified backend controllers and endpoints:

### 6.1 Authentication Endpoints (`/api/auth`)

| Method | Endpoint | Auth | Request Body | Response (200 OK) | Description |
|:---|:---|:---:|:---|:---|:---|
| `POST` | `/api/auth/telegram` | Public | `{ initData: string }` | `AuthResponseDto` + Set `sat` Cookie | Authenticates Telegram WebApp user |
| `POST` | `/api/auth/dev` | Public (Dev only) | `{ username?: string, role?: string }` | `AuthResponseDto` + Set `sat` Cookie | Development auth bypass |
| `GET` | `/api/auth/me` | Bearer / Cookie | None | `SafeUserDto` | Retrieves authenticated user profile |
| `POST` | `/api/auth/logout` | Bearer / Cookie | None | `{ message: string }` + Clear `sat` Cookie | Revokes session & clears cookie |
| `POST` | `/api/auth/ws-ticket` | Bearer / Cookie | None | `{ ticket: string, expiresInSec: number, expiresAt: string }` | Generates single-use WS ticket (60s TTL) |

#### TypeScript DTO Specifications:
```typescript
export interface SafeProfileDto {
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  favoriteGenres: string[];
  isPublic: boolean;
  currentlyListeningVisibility: 'public' | 'friends' | 'private';
}

export interface SafeUserDto {
  id: string;
  globalRole: 'user' | 'admin';
  status: 'active' | 'suspended';
  profile: SafeProfileDto;
  createdAt: string;
}

export interface AuthResponseDto {
  accessToken: string;
  expiresInSec: number;
  user: SafeUserDto;
}

export interface WsTicketDto {
  ticket: string; // 64-character lowercase hex token
  expiresInSec: number; // 60 seconds
  expiresAt: string; // ISO 8601 date string
}
```

### 6.2 Rooms Endpoints (`/api/rooms`)

| Method | Endpoint | Auth | Query / Param | Request Body | Response (200 OK) | Description |
|:---|:---|:---:|:---|:---|:---|:---|
| `POST` | `/api/rooms` | Bearer / Cookie | None | `CreateRoomDto` | `RoomDto` (201 Created) | Creates a new listening room |
| `GET` | `/api/rooms` | Bearer / Cookie | `?isPrivate=false` | None | `RoomDto[]` | Lists active listening rooms |
| `GET` | `/api/rooms/:id` | Bearer / Cookie | `:id` (UUIDv4) | None | `RoomDto` | Gets detailed room data |
| `POST` | `/api/rooms/:id/transfer-host` | Bearer / Cookie | `:id` (UUIDv4) | `{ targetUserId: string }` | `RoomDto` | Delegates active host |
| `POST` | `/api/rooms/:id/reclaim-host` | Bearer / Cookie | `:id` (UUIDv4) | None | `RoomDto` | Owner reclaims host role |
| `DELETE`| `/api/rooms/:id` | Bearer / Cookie | `:id` (UUIDv4) | None | `RoomDto` | Owner closes the room |

#### TypeScript Room DTO Specifications:
```typescript
export interface CreateRoomDto {
  title: string;
  isPrivate?: boolean;
  maxMembers?: number;
  emptyTimeoutSec?: number;
  hostGraceSec?: number;
}

export interface RoomDto {
  id: string;
  ownerId: string;
  owner?: SafeUserDto;
  hostId: string | null;
  host?: SafeUserDto | null;
  title: string;
  inviteCode: string;
  isPrivate: boolean;
  maxMembers: number;
  status: 'active' | 'idle' | 'closed';
  emptyTimeoutSec: number;
  hostGraceSec: number;
  hostDisconnectedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
```

### 6.3 Feature Backend Readiness Classification

| Feature | Backend Status | M4 Frontend Strategy |
|:---|:---:|:---|
| **Authentication (Telegram & Dev)** | ✅ Fully Supported | Live API integration via `/api/auth/*` |
| **User Profile Retrieval** | ✅ Fully Supported | Live API integration via `GET /api/auth/me` |
| **Room Creation & Discovery** | ✅ Fully Supported | Live API integration via `GET /api/rooms` & `POST /api/rooms` |
| **Room Host Delegation & Reclaim**| ✅ Fully Supported | Live API integration via `/api/rooms/:id/transfer-host` & `reclaim-host` |
| **Binary Audio & Realtime Sync** | ✅ Fully Supported | Live WebSocket integration at `/ws` |
| **Room Playback Trigger (Host)** | ⚠️ Missing in M3 Backend | Implemented in M4 Pre-Delegation Bridge (`POST /api/rooms/:id/playback/play`) |
| **Track Catalog & Search** | ⚠️ Future Backend Work (M5) | Honest empty state with "Music Catalog API Planned (Milestone 5)" badge |
| **Custom Playlist Management** | ⚠️ Future Backend Work (M5) | Local client storage with "Local Playlist (Cloud Sync Planned)" badge |
| **Profile Editing & Avatar Upload**| ⚠️ Future Backend Work (M6) | Read-only profile view with planned indicators |

---

### 6.4 Secure Development Playback Bridge & Call Graph Contract

#### 6.4.1 Playback Initiation Call Graph Tracing
Tracing from a user playback action to FFmpeg and WebSocket distribution:
1. **User Action:** Room Host clicks "Start Test Audio Stream" in Room UI (`HostControlModal.tsx` or `RoomPage.tsx`).
2. **Track/Source Resolution:** In M1–M3, no music ingestion, catalog, or resolver service exists (`/api/tracks` and `/api/search` do not exist; strictly M5 scope).
3. **RoomPlayback State Update:** PostgreSQL entity `RoomPlayback` contains: `roomId` (PK), `trackId` (nullable FK), `isPlaying` (boolean), `basePositionMs` (int), `startedAt` (timestamptz), `playbackRate` (real), `streamGeneration` (int), and `version` (VersionColumn). In M3, `RoomsService` has zero methods to mutate playback state, and `RoomsController` has zero playback endpoints.
4. **AudioService.startStream():** Fully implemented in `server/src/audio/audio.service.ts` with real FFmpeg fMP4 emission, but has zero runtime callers outside test scripts.
5. **FFmpeg Process Spawning:** Spawned by `AudioService.startStream()` inside the server container (`/usr/bin/ffmpeg`) using real-time pacing (`-re`).
6. **Binary WebSocket Audio Broadcast:** `AudioService` emits `initSegment` and `mediaFragment` events -> `WsBroadcasterService` broadcasts via OpCode 0x01 binary frames to listeners subscribed to `roomId`.

#### 6.4.2 Secure Playback Bridge Specification (Coordinator-Owned Pre-Delegation Bridge)
To allow authorized room hosts to verify live audio playback without introducing remote command injection or arbitrary file read vulnerabilities, the playback endpoint strictly uses **server-controlled source identifiers**:

- **Endpoint:** `POST /api/rooms/:id/playback/play`
  - **Auth Guard:** `JwtAuthGuard`
  - **Request DTO:**
    ```typescript
    export class PlaybackPlayDto {
      @IsString()
      @IsNotEmpty()
      sourceId!: string;
    }
    ```
  - **Example Request:**
    ```json
    {
      "sourceId": "development-sine"
    }
    ```

#### 6.4.3 Security & Authorization Constraints
1. **Host Authorization & Room Ownership:**
   - Caller must be authenticated via JWT / session cookie.
   - Server loads `Room` with its `playback` relation.
   - Enforces: `caller.id === room.hostId || (room.hostId === null && caller.id === room.ownerId)`.
   - If unauthorized, throws `ForbiddenException('Only the active room host or room owner can control playback')`.
   - Room status must be `RoomStatus.Active`. If `RoomStatus.Closed`, throws `BadRequestException('Cannot start playback in a closed room')`.
2. **Server-Controlled Allowlisted Source Resolution:**
   - Clients **never** submit filesystem paths, URLs, FFmpeg protocols (`pipe:`, `file:`, `concat:`), or command arguments. Any request attempting to supply arbitrary paths or URIs is rejected at DTO validation.
   - The server maintains an explicit, immutable allowlist:
     ```typescript
     export interface PlaybackSourceDefinition {
       id: string;
       title: string;
       artist: string;
       path: string;
       environment: 'development' | 'test';
     }

     export const ALLOWED_PLAYBACK_SOURCES: Record<string, PlaybackSourceDefinition> = {
       'development-sine': {
         id: 'development-sine',
         title: 'Deterministic Test Sine Tone (440Hz)',
         artist: 'Afterhours Test Rig',
         path: process.env.TEST_AUDIO_PATH || '/app/test-data/sine.wav',
         environment: 'development',
       },
     };
     ```
3. **Environment Isolation (Production Rejection):**
   - If `source.environment === 'development'` and `process.env.NODE_ENV === 'production'`:
     `throw new ForbiddenException('Development playback bridge is disabled in production')`.
   - Test fixtures are strictly barred from being exposed or accessed in production environments.
4. **Filesystem Integrity Check:**
   - Before spawning FFmpeg, the server verifies `fs.existsSync(source.path)`.
   - If missing, throws `InternalServerErrorException('Configured test audio fixture not found')`.
5. **Atomic State Transitions & Optimistic Locking:**
   - Updates `RoomPlayback` entity:
     * `isPlaying = true`
     * `streamGeneration = (playback.streamGeneration || 1) + 1`
     * `startedAt = new Date()`
     * `basePositionMs = 0`
   - TypeORM `@VersionColumn` increments `version` atomically to prevent concurrent race conditions.
6. **Error Propagation on FFmpeg Failure:**
   - If `AudioService.startStream()` throws (e.g. active encoder quota reached, invalid audio format), the server catches the exception, resets `RoomPlayback.isPlaying = false`, persists the rollback, and propagates a clean `500 Internal Server Error` to the client.
7. **WebSocket Playback Status Broadcast:**
   - On successful start, broadcasts an OpCode `0x03 System` message to all room listeners:
     ```json
     {
       "event": "room:playback_started",
       "roomId": "<room-uuid>",
       "streamGeneration": 2,
       "sourceId": "development-sine",
       "title": "Deterministic Test Sine Tone (440Hz)",
       "artist": "Afterhours Test Rig",
       "isPlaying": true,
       "startedAt": "2026-11-21T14:40:00.000Z"
     }
     ```
- **Stop Endpoint:** `POST /api/rooms/:id/playback/stop`
  - **Auth Guard:** `JwtAuthGuard` (Host or Owner only).
  - Updates `RoomPlayback`: `isPlaying = false`, `startedAt = null`.
  - Calls `audioService.stopStream(roomId)` which terminates the child FFmpeg process immediately, resets parser, resets stream generation, and resets listener sync flags.
  - Broadcasts OpCode `0x03 System` message `room:playback_stopped`.

#### 6.4.4 Explicit Pause/Resume Specification
- **AudioService Reality:** Inspection of `audio.service.ts` shows `pauseStream()` only sets `room.isPaused = true`, causing incoming `mediaFragment` boxes to be discarded while FFmpeg continues to run in the background. It does **not** suspend FFmpeg, does not freeze the track position, and on resume listeners experience a time leap without synchronization.
- **Contract Decision:** **True Pause/Resume is NOT supported by the existing AudioService.**
- In M4, the client player UI **must not expose a functional server Pause control**.
- The M4 player UI exposes only **Play** and **Stop** controls for room playback. Local listener pause is handled strictly via client-side audio element muting (`AudioEngine.setMuted(true)` or `ListenerStatus { listening: false }`) without pretending to pause the server room stream. Real collaborative track Pause/Resume with position seeking is strictly scheduled for Milestone 5.

#### 6.4.5 Milestone Ownership & Frontend Scope
- **Backend Ownership:** Minimal playback bridge endpoints and server-side allowlist are exclusively owned and implemented by the **Coordinator** in `server/src/rooms/controllers/rooms.controller.ts` during the M4 Pre-Delegation Stage.
- **Frontend Presentation:** The M4 test-stream action in `HostControlModal.tsx` / `RoomPage.tsx` must be explicitly styled as a **Development Test Feature** with a visible badge (`[DEV ONLY TEST TONE (440Hz)]`). It must never be presented as real music or catalog audio.
- **M4 vs M5 Boundary:** Track catalog ingestion, YouTube Music extraction, FLAC stream resolution, search APIs, and cloud-synced playlists belong strictly in **Milestone 5 (M5)**.

---

## 7. M2 Authentication Integration & Browser Strategy

The client implements environment-aware authentication with strict production security:

### 7.1 Telegram Mini App Environment (Primary Production Path)
- **Detection:** Detects `window.Telegram?.WebApp?.initData`.
- **Authentication:** Posts `{ initData }` to `POST /api/auth/telegram`.
- **Validation:** Backend verifies the HMAC-SHA256 signature against `BOT_TOKEN`.
- **Session:** Returns JWT `accessToken` (stored in client memory) and sets HTTP-only session cookie `sat`.

### 7.2 Standalone Desktop Browser Environment (Outside Telegram)
- **Production Experience:**
  - In production (`NODE_ENV === 'production'`), `POST /api/auth/dev` is strictly disabled by the backend (`ForbiddenException: Dev login is only allowed in development`).
  - Standalone desktop login (e.g. Telegram Login Widget, QR-code session exchange bot) is not implemented in M2 backend and is formally deferred to Milestone 6.
  - When accessed directly in a desktop browser without an active session cookie:
    1. The app renders a clean "Open in Telegram Mini App" modal.
    2. Displays a dynamic QR code linking to `https://t.me/<BOT_USERNAME>/app`.
    3. Provides a direct "Launch in Telegram" deep link button.
    4. Explains that Afterhours is designed as a Telegram Mini App with desktop browser login arriving in a future milestone.
- **Development Experience (`import.meta.env.DEV`):**
  - Displays a "Dev Login Bypass" panel with quick-switch personas: "Alice (Host)", "Bob (Listener)", "Dave (Admin)".
  - Calls `POST /api/auth/dev`, setting the session cookie for local frontend development.
  - The Dev Login UI is conditionally compiled and completely excluded from production client builds.

### 7.3 Session Restoration (`GET /api/auth/me`)
- On application boot, client executes `GET /api/auth/me` with `credentials: 'include'`.
- If a valid `sat` cookie is present, user profile is restored instantly without re-authentication.

---

## 8. M3 Binary WebSocket Protocol Integration

The frontend connects to the WebSocket gateway at `ws(s)://<host>/ws` using the exact binary framing specified in `ws-types.ts`.

### 8.1 In-Band Authentication Handshake (OpCode 0x00)
1. Request a single-use ticket via `POST /api/auth/ws-ticket` (returns 64-hex ticket, 60s validity).
2. Open WebSocket connection to `/ws` (clean URL, zero tickets in query string).
3. Encode binary buffer:
   - `[0]`: `0x01` (Protocol Version)
   - `[1]`: `0x00` (OpCode: AuthHandshake)
   - `[2..3]`: Payload length $N$ as 16-bit uint BE
   - `[4..4+N]`: UTF-8 JSON: `{"ticket": "<64-hex>", "roomId": "<uuid>"}`
4. Send immediately upon socket `onopen`. If handshake fails or takes $>5\text{s}$, server closes connection (`4001 Unauthorized`).

### 8.2 32-Byte Binary Audio Frame Decoder (OpCode 0x01)
Audio frames emitted by the server adhere to this layout:

```
Offset  Bytes  Type       Field Name        Description
0       1      uint8      Version           Must equal 0x01
1       1      uint8      OpCode            Must equal 0x01 (Audio)
2       1      uint8      Flags             0x01: IsInitSegment, 0x02: IsMediaFragment, 0x04: Discontinuity
3       1      uint8      Reserved          0x00
4       16     bytes      Room UUID         16 raw bytes representing the Room UUID
20      4      uint32 BE  StreamGeneration  Monotonically incrementing track/stream generation ID
24      4      uint32 BE  SequenceNumber    0 for InitSegment, incrementing integer for media fragments
28      4      uint32 BE  PayloadLength     Byte count N of following fMP4 box payload
32      N      bytes      Payload           Raw fMP4 boxes (ftyp+moov or moof+mdat)
```

### 8.3 6-Byte Control Message Envelope (OpCode 0x02..0x09)
```
Offset  Bytes  Type       Field Name        Description
0       1      uint8      Version           Must equal 0x01
1       1      uint8      OpCode            0x02 Chat, 0x03 System, 0x04 Heartbeat, 0x05 Resync, etc.
2       4      uint32 BE  PayloadLength     Length N of following UTF-8 JSON payload
6       N      UTF-8      JSON Payload      Message payload object
```

### 8.4 Client-to-Server Protocol OpCodes:
- `0x00 AuthHandshake`: Binary credentials handshake.
- `0x02 Chat`: `{ "message": "hello room" }`.
- `0x04 Heartbeat`: Sent periodically every 30 seconds to prevent 60-second server timeout (`4003`).
- `0x05 Resync`: Sent when `room:resync_required` is received or client encounters a buffer gap.
- `0x06 ListenerStatus`: `{ "listening": boolean }` to pause/resume audio subscription.
- `0x07 Reaction`: `{ "emoji": "🔥" }`.
- `0x08 PingMeasure`: Ping latency probe.

---

## 9. Audio Player Lifecycle & MSE Architecture

### 9.1 MIME Type & Codec Verification
Analysis of the server FFmpeg output (`audio.service.ts` line 230: `-c:a aac -b:a 128k -ar 48000 -ac 2 -f mp4`) confirms:
- **Container:** Fragmented MP4 (`fMP4`) with `empty_moov + default_base_moof`.
- **Audio Codec:** AAC-LC (MPEG-4 Audio profile 2).
- **Exact MIME Type String:**  
  `audio/mp4; codecs="mp4a.40.2"`  
  *(Both `audio/mp4; codecs="mp4a.40.2"` and `audio/mp4; codecs=mp4a.40.2` must be tested via `MediaSource.isTypeSupported()`)*.

### 9.2 SourceBuffer Operation Queue & Serialized Append
Direct parallel appends to a `SourceBuffer` throw `InvalidStateError`. The client implements a strict serialized operation queue:

```typescript
class SourceBufferQueue {
  private queue: ArrayBuffer[] = [];
  private isAppending = false;
  private sb: SourceBuffer | null = null;

  public attach(sb: SourceBuffer): void {
    this.sb = sb;
    this.sb.addEventListener('updateend', () => {
      this.isAppending = false;
      this.flush();
    });
  }

  public push(buffer: ArrayBuffer): void {
    this.queue.push(buffer);
    this.flush();
  }

  private flush(): void {
    if (!this.sb || this.isAppending || this.sb.updating || this.queue.length === 0) return;
    this.isAppending = true;
    const chunk = this.queue.shift()!;
    try {
      this.sb.appendBuffer(chunk);
    } catch (err: unknown) {
      this.isAppending = false;
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        this.handleQuotaExceeded();
      }
    }
  }

  private handleQuotaExceeded(): void {
    // Evict old buffered ranges (keep last 10 seconds behind playhead)
    if (!this.sb || this.sb.updating) return;
    const currentTime = this.audioElement.currentTime;
    if (this.sb.buffered.length > 0 && this.sb.buffered.start(0) < currentTime - 10) {
      this.sb.remove(this.sb.buffered.start(0), currentTime - 10);
    }
  }
}
```

### 9.3 Stream Generation Invalidation & Resync Flow
1. **Generation Mismatch:** When a binary audio frame arrives with `streamGeneration > activeGeneration`, the client:
   - Sets `activeGeneration = frame.streamGeneration`.
   - Clears pending queue buffers.
   - If `flags & AudioFrameFlags.IsInitSegment`, resets `gotInit = true` and appends the new InitSegment immediately.
   - If the first received frame is a media fragment without an InitSegment, it discards the fragment and dispatches `OpCode 0x05 Resync`.
2. **Backpressure & Discontinuity (`Flags 0x05`):**
   - Server sends `Flags = 0x05 (IsInitSegment | Discontinuity)`.
   - Client invokes `SourceBuffer.abort()`, clears stale ranges via `sb.remove(0, audio.currentTime)`, resets decoder timestamp offset, and appends the fresh InitSegment.

---

## 10. Browser Capability, Mobile Safari & Telegram Mini App Compatibility

### 10.1 Browser Compatibility Matrix & Real Statuses
All statuses are strictly classified by verifiable evidence and standards compliance:

| Browser / Environment | Engine Target | Verified Status | Fallback / Limitation | Required Action |
|:---|:---:|:---:|:---|:---|
| **Chrome / Edge / Chromium (Desktop & Android)** | Full MSE (`MediaSource`) | `Supported by Browser API Standards (Target)` | None; full fMP4/AAC streaming supported | Primary development target |
| **Firefox (Desktop & Android)** | Full MSE (`MediaSource`) | `Supported by Browser API Standards (Target)` | None; full fMP4/AAC streaming supported | Standard MSE API |
| **Safari Desktop (macOS 15+)** | Full MSE (`MediaSource`) | `Supported by Browser API Standards (Target)` | None; full fMP4/AAC streaming supported | Standard MSE API |
| **Safari Mobile (iOS 17.1+)** | `ManagedMediaSource` | `Candidate (Requires Physical Device Test)` | Requires `audio.disableRemotePlayback = true` and `srcObject = ms.handle` | Explicit MMS detection & AirPlay disabling |
| **Telegram iOS WebView (iOS 17+)** | `ManagedMediaSource` | `Candidate (Requires Physical Device Test)` | Background playback suspended if WebView unmounts | Media Session API handlers + haptic warning on minimize |
| **Legacy iOS Safari (< 17.0)** | Unsupported | `Unsupported (Graceful Fallback)` | iOS `<audio>` does not support MSE without HLS | Display persistent banner; prevent infinite retry |

### 10.2 Independent Engine Detection
`ManagedMediaSource` and standard `MediaSource` must be detected independently to avoid prototype confusion:

```typescript
export const hasMMS = typeof window !== 'undefined' && 'ManagedMediaSource' in window;
export const hasMSE = typeof window !== 'undefined' && 'MediaSource' in window;

export function getAudioEngineType(): 'mse' | 'mms' | 'unsupported' {
  if (hasMMS) return 'mms';
  if (hasMSE) return 'mse';
  return 'unsupported';
}
```

### 10.3 MIME Type & Codec Verification
Both quoted and unquoted codec strings must be tested before instantiation:
```typescript
export function isAudioFormatSupported(): boolean {
  if (hasMSE) {
    if (MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')) return true;
    if (MediaSource.isTypeSupported('audio/mp4; codecs=mp4a.40.2')) return true;
  }
  if (hasMMS && typeof ManagedMediaSource !== 'undefined') {
    if (ManagedMediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')) return true;
    if (ManagedMediaSource.isTypeSupported('audio/mp4; codecs=mp4a.40.2')) return true;
  }
  return false;
}
```

### 10.4 Safari MMS Conditions & AirPlay Remote Playback
On iOS Safari 17.1+ and Telegram iOS:
1. **Disable Remote Playback:** `audioElement.disableRemotePlayback = true;` must be set immediately on the HTMLAudioElement before assigning `srcObject`. Without this, iOS routes audio to an AirPlay pipeline that rejects raw fMP4 `ManagedMediaSource` feeds.
2. **Handle Streaming State:** Listen to `startstreaming` and `endstreaming` events on `ManagedMediaSource` to manage network backpressure and memory eviction during system low-power mode.
3. **Handle Attachment:** Attach via `audioElement.srcObject = mms.handle` (or `URL.createObjectURL(mms)` when `srcObject` handle is unavailable).

### 10.5 Graceful Fallback Strategy
If `getAudioEngineType() === 'unsupported'` or `isAudioFormatSupported() === false`:
- The client does NOT enter an infinite reconnect loop.
- It displays a persistent, non-dismissible banner:  
  *"Your current browser or OS version does not support fragmented MP4 audio streaming. For the best listening experience, please open Afterhours in Telegram Desktop, Chrome, Firefox, or Safari on iOS 17+."*
- WebSocket presence and chat remain active, but audio subscription (`ListenerStatus { listening: false }`) is suspended to avoid wasting bandwidth.

---

## 11. Five-Band Web Audio DSP Equalizer & Verified Rheoson Presets

### 11.1 Audio Graph Topology
All audio routes through a single, shared Web Audio graph. To avoid browser memory leaks and the strict limit on concurrent `AudioContext` instances, nodes are created **once** and memoized with a `WeakMap<HTMLAudioElement, AudioChain>`:

```
<audio> (HTMLAudioElement)
  │
  ▼
MediaElementAudioSourceNode
  │
  ▼
GainNode (Pre-Amp: -12dB to +12dB)
  │
  ▼
BiquadFilterNode #1 (60 Hz, lowshelf, Q = 1.4)
  │
  ▼
BiquadFilterNode #2 (230 Hz, peaking, Q = 1.4)
  │
  ▼
BiquadFilterNode #3 (910 Hz, peaking, Q = 1.4)
  │
  ▼
BiquadFilterNode #4 (3600 Hz, peaking, Q = 1.4)
  │
  ▼
BiquadFilterNode #5 (14000 Hz, highshelf, Q = 1.4)
  │
  ▼
BiquadFilterNode (Bass Boost: 120 Hz, lowshelf, +6dB toggle)
  │
  ▼
DynamicsCompressorNode (Volume Normalization: threshold -24dB, ratio 4:1)
  │
  ▼
GainNode (Master Volume & Mono Down-mix)
  │
  ▼
AnalyserNode (FFT Size 2048, Smoothing 0.75 -> Visualizer)
  │
  ▼
AudioContext.destination (Speakers / Headphones)
```

### 11.2 The Verified 13 Rheoson Audio Presets
Direct inspection of `Rheoson/web/src/lib/audioEffects.ts` confirms the exact canonical 13 presets and 5 band frequencies:

```typescript
export interface EQPreset {
  id: string;
  name: string;
  gains: [number, number, number, number, number]; // 60Hz, 230Hz, 910Hz, 3600Hz, 14000Hz
}

export const EQ_PRESETS: EQPreset[] = [
  { id: 'flat',       name: 'Flat',         gains: [0,  0,  0,  0,  0] },
  { id: 'bass',       name: 'Bass Boost',   gains: [8,  5,  0,  0,  0] },
  { id: 'treble',     name: 'Treble Boost', gains: [0,  0,  2,  5,  8] },
  { id: 'vocal',      name: 'Vocal',        gains: [-2, 2,  6,  4,  0] },
  { id: 'electronic', name: 'Electronic',   gains: [7,  2, -1,  3,  6] },
  { id: 'hiphop',     name: 'Hip-Hop',      gains: [9,  4,  1,  2,  3] },
  { id: 'rock',       name: 'Rock',         gains: [5,  3,  4,  5,  4] },
  { id: 'jazz',       name: 'Jazz',         gains: [3,  1,  2,  3,  4] },
  { id: 'classical',  name: 'Classical',    gains: [4,  2,  0, -1,  2] },
  { id: 'podcast',    name: 'Podcast',      gains: [-2, 3,  6,  4, -1] },
  { id: 'acoustic',   name: 'Acoustic',     gains: [3,  2,  3,  4,  5] },
  { id: 'loudness',   name: 'Loudness',     gains: [6,  2,  0,  2,  6] },
  { id: 'night',      name: 'Night Mode',   gains: [-4, -1, 2, -1, -3] },
];
```

---

## 12. Playback State Machine Model

To prevent conflicting or tearing playback states across UI surfaces, the client uses an authoritative finite state machine within `player.store.ts`:

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Loading : selectTrack() / joinRoom()
    Loading --> Buffering : initSegmentReceived()
    Buffering --> Playing : bufferTargetReached (2.0s)
    Playing --> Buffering : onWaiting / underrun
    Playing --> Paused : userPause() / hostPause()
    Paused --> Playing : userPlay() / hostResume()
    Playing --> Resynchronizing : backpressure / drift > 5s
    Buffering --> Resynchronizing : bufferTimeout (5s)
    Resynchronizing --> Buffering : freshInitSegmentReceived
    Playing --> Error : demuxerCrash / fatalNetwork
    Error --> Idle : reset()
```

---

## 13. Responsive Layout & Telegram Mini App Integration

### 13.1 Responsive Breakpoints
- **Mobile (< 768px) & Telegram Mini App:**
  - Compact `TopBar` (56px) with room indicator.
  - Persistent floating `MiniPlayer` (80px) anchored at `bottom: calc(64px + env(safe-area-inset-bottom))`.
  - Compact `BottomNav` (64px) with 4 tabs: Library, Room, Playlist, Profile.
  - Fullscreen `NowPlaying` opens as an animated sheet sliding up from bottom.
- **Desktop (>= 768px):**
  - Left navigation `Sidebar` (240px).
  - Floating or docked bottom `PlayerBar` spanning content width.
  - Right-hand side drawer for active room chat and member presence.

### 13.2 Telegram Mini App SDK Lifecycles
- Calls `Telegram.WebApp.ready()` and `Telegram.WebApp.expand()` on mount.
- Sets background and header colors to `--gray-950` (`#08080c`).
- Synchronizes native `Telegram.WebApp.BackButton` with router history (shows when on child pages, hides on root tabs).
- Invokes `Telegram.WebApp.HapticFeedback.impactOccurred('light')` on player clicks and tab switching.

---

## 14. Testing and Verification Strategy

### 14.1 Unit Testing Suite (Vitest)
- Binary protocol decoder: parses 32-byte header, flags, stream generation, seq numbers.
- Binary handshake encoder: encodes OpCode 0x00 with ticket and room UUID.
- Audio queue: FIFO serialization, `updateend` progression, buffer removal.
- EQ presets: verifies exact frequency and gain mappings for all 13 presets.
- Playback state machine: verifies valid transitions and rejects invalid state jumps.

### 14.2 Integration Testing
- Real M2 auth login via `POST /api/auth/dev` and `POST /api/auth/telegram`.
- Real WS ticket creation via `POST /api/auth/ws-ticket`.
- Real WebSocket connection to `/ws` with clean URL, in-band ticket handshake, and reception of `room:joined`.
- Real audio streaming: connects to active room, verifies reception of binary InitSegment and sequential media fragments.

### 14.3 Manual Browser Testing Gate
- Chrome/Edge: live fMP4 playback with EQ manipulation while stream is active.
- Firefox: live playback and reconnection.
- Safari: ManagedMediaSource detection on macOS/iOS.

---

## 15. Three-Worker Swarm Plan & File Ownership Boundaries

Before Phase B execution, strict file ownership boundaries are locked to guarantee zero merge conflicts and completely disjoint write sets:

### 15.1 Coordinator Exclusive Ownership (LOCKED)
The Coordinator exclusively authors these shared files during the Pre-Delegation Stage prior to launching workers, and merges/wires them in Stage 3:
- `afterhours-v2/client/package.json` & `package-lock.json`
- `afterhours-v2/client/vite.config.ts`
- `afterhours-v2/client/tsconfig.json` & `tsconfig.node.json`
- `afterhours-v2/client/tailwind.config.ts` & `postcss.config.js`
- `afterhours-v2/client/index.html`
- `afterhours-v2/client/src/main.tsx`, `src/App.tsx`, `src/router.tsx`
- `afterhours-v2/client/src/types/*` (Shared contracts and DTOs — FROZEN)
- `afterhours-v2/client/src/api/client.ts` (Core HTTP fetch wrapper — FROZEN)
- `afterhours-v2/client/src/styles/tokens.css` (Layer 1 & Layer 2 design tokens — FROZEN during pre-delegation)
- `afterhours-v2/server/` (Coordinator pre-delegation playback bridge in `rooms.controller.ts`)
- `afterhours-v2/docs/*`

### 15.2 Worker 1 — Shell & Design System (`worker-shell`)
**Domain:** Application shell, navigation, glassmorphism styling, atomic components, and shell pages.
**Exclusively Owned Files & Directories:**
- `src/styles/glass.css` & `src/styles/globals.css` *(Worker 1 strictly DOES NOT modify `tokens.css`)*
- `src/components/common/` (`Button.tsx`, `IconButton.tsx`, `Slider.tsx`, `Modal.tsx`, `Avatar.tsx`, `Toaster.tsx`)
- `src/components/layout/` (`RootLayout.tsx`, `TopBar.tsx`, `BottomNav.tsx`, `Sidebar.tsx`)
- `src/components/telegram/` (`TelegramBackButton.tsx`, `TelegramLoginModal.tsx`)
- `src/pages/` (`LibraryPage.tsx`, `PlaylistPage.tsx`, `ProfilePage.tsx`, `SearchPage.tsx`, `RoomsListPage.tsx`) *(strictly NO `RoomPage.tsx`)*
- `src/hooks/use-telegram.ts`, `src/hooks/use-media-query.ts`
- `src/stores/auth.store.ts`, `src/stores/ui.store.ts`
- `src/api/auth.api.ts`

### 15.3 Worker 2 — Audio Player & DSP (`worker-audio`)
**Domain:** MSE playback engine, 5-band EQ, Media Session API, player state store, and player UI.
**Exclusively Owned Files & Directories:**
- `src/audio/` (`audio-engine.ts`, `mse-player.ts`, `buffer-manager.ts`, `audio-effects.ts`, `media-session.ts`)
- `src/components/player/` (`MiniPlayer.tsx`, `FullPlayer.tsx`, `PlayerControls.tsx`, `ProgressBar.tsx`, `EqualizerPanel.tsx`, `Visualizer.tsx`)
- `src/stores/player.store.ts`, `src/stores/queue.store.ts`
- `src/hooks/use-audio-player.ts`, `src/hooks/use-equalizer.ts`

### 15.4 Worker 3 — Realtime Rooms Client (`worker-rooms`)
**Domain:** Binary WebSocket transport, frame decoder, presence tracking, room state store, and room UI.
**Exclusively Owned Files & Directories:**
- `src/realtime/` (`ws-client.ts`, `frame-decoder.ts`, `frame-encoder.ts`, `room-socket.ts`)
- `src/components/room/` (`RoomCard.tsx`, `RoomHeader.tsx`, `RoomMemberList.tsx`, `RoomChat.tsx`, `HostControlModal.tsx`)
- `src/pages/RoomPage.tsx` *(Worker 3 exclusively owns the listening room page)*
- `src/stores/room.store.ts`
- `src/hooks/use-room-sync.ts`
- `src/api/rooms.api.ts`

---

## 16. Coordinator Responsibilities & Execution Sequence

```mermaid
flowchart TD
    C1["1. Coordinator Pre-Delegation Setup<br/>• Implement minimal playback bridge in server/rooms.controller.ts<br/>• Stage deterministic test audio in server container<br/>• Initialize Vite + React 18 + TS in client/<br/>• Author frozen shared types, API client & tokens.css<br/>• Verify clean build (npm run build)"]
    
    C1 --> W1["Worker 1 (Shell & Design System)<br/>• Layout, BottomNav, Sidebar<br/>• Atomic UI components<br/>• Auth store & Telegram modal<br/>• Library, Playlist, Profile shells"]
    C1 --> W2["Worker 2 (Audio Player & DSP)<br/>• MSE / MMS engine & queue<br/>• 5-band EQ & 13 presets<br/>• MiniPlayer & FullPlayer<br/>• Player store & MediaSession"]
    C1 --> W3["Worker 3 (Realtime Rooms Client)<br/>• Binary WS client & framing<br/>• In-band ticket handshake<br/>• Room store & RoomPage.tsx<br/>• Host delegation & playback controls"]

    W1 --> C2["2. Coordinator Integration & Wiring<br/>• Wire App.tsx router to pages & components<br/>• Connect RoomSocket audio stream with AudioEngine<br/>• Full Vite build & Vitest test suite"]
    W2 --> C2
    W3 --> C2
    
    C2 --> C3["3. End-to-End Live Verification<br/>• Connect to Docker afterhours-server<br/>• Host triggers test audio playback via REST bridge<br/>• Verify live binary fMP4 streaming & 5-band EQ in browser<br/>• Verify host delegation and watchdog handover"]
```

---

## 17. Dependency Graph & Implementation Order

1. **Stage 1 (Pre-Delegation — Coordinator Only):**
   - Implement minimal `POST /api/rooms/:id/playback/play` and `stop` endpoints on backend.
   - Stage deterministic test tone in server container (`/app/test-data/sine.wav`).
   - Initialize package dependencies, TypeScript config, Vite config with proxy rules in `client/`.
   - Author and freeze `src/types/*.ts`, `src/api/client.ts`, and `src/styles/tokens.css`.
   - Confirm strict compilation and clean build (`npm run build`).
2. **Stage 2 (Parallel Swarm Execution):**
   - Worker 1 builds the visual shell, design system styles, navigation, and page skeletons.
   - Worker 2 builds the standalone MSE player, 5-band Web Audio EQ chain, and player controls.
   - Worker 3 builds the binary WebSocket client, frame decoder, ticket handshake, and RoomPage UI.
3. **Stage 3 (Coordinator Assembly):**
   - Connect `RoomSocket` audio frame stream to `AudioEngine.pushFrame()`.
   - Mount `MiniPlayer` into `RootLayout`.
   - Run complete unit test suite and execute browser verification.

---

## 18. Real Product Functionality, Known Limitations & Decisions

### 18.1 Honest Empty States vs Planned Feature Badges
- **Library & Search:**
  - Will NOT render fake hardcoded songs.
  - Search page provides a functional search input that filters active rooms and local playlists, and displays an honest empty state with a clear badge: *"Music Catalog & Streaming Search (YouTube Music / FLAC) is scheduled for Milestone 5."*
  - Library displays: *"Your library is empty. Track catalog and saved music will be available in Milestone 5."*
- **Local Playlists with Planned Cloud Sync:**
  - Users can create and edit playlists saved in browser `localStorage`.
  - Each playlist clearly displays a visual badge: *"Local Playlist (Cloud Sync Planned)"*.
- **Live Room Discovery & Management:**
  - Room listing, creation, member presence, chat, and host transfer/reclaim are 100% real and backed by live M1–M3 database and WebSocket APIs.
- **End-to-End Playable Music Session (Development Test Stream):**
  - With the Coordinator pre-delegation secure playback bridge (`POST /api/rooms/:id/playback/play` with `sourceId: "development-sine"`) and the server container's deterministic PCM audio (`/app/test-data/sine.wav`), the Room Host can click "Start Test Audio Stream".
  - The entire audio pipeline runs live: FFmpeg transcode -> incremental fMP4 -> Mp4BoxParser -> WebSocket 32-byte binary frames -> client MSE demuxer -> Web Audio 5-band EQ -> real audible sound in the browser!
  - This proves that M4 genuinely delivers a complete, playable, real-time music listening room experience while keeping development test fixtures strictly isolated from production.

### 18.2 Mobile Safari & Background Playback Limitations
- **iOS Background Audio in Telegram WebApp:** iOS WebViews may throttle or suspend JavaScript execution when the Telegram app is minimized. The Media Session API provides lock-screen audio controls, but continuous streaming relies on iOS not tearing down the WebView connection. This requires physical device verification during acceptance.
- **iOS 17+ Remote Playback:** `disableRemotePlayback = true` is enforced on `<audio>` elements to prevent AirPlay conflicts with `ManagedMediaSource`.

---

### Architectural Sign-Off Status
**ARCHITECTURE READY — APPROVED FOR PHASE B**
*M4 Phase A architecture, security patch, integration contracts, and three-worker Swarm boundaries are formally finalized and approved. Ready for Phase B Pre-Delegation execution.*
