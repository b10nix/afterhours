# Afterhours V2 — Database Schema & Architecture Guide

**Document Version:** 1.1  
**Generated:** November 21, 2026  
**Status:** Milestone 2 Authentication & Identity Schema  

---

## 1. Executive Overview

Afterhours V2 adopts PostgreSQL 16 managed through TypeORM with strictly explicit migrations (`synchronize: false` across all environments). All canonical entities utilize internal UUIDv4 identifiers, separating internal domain identities from external third-party IDs (e.g., Telegram User IDs, YouTube Video IDs, ISRC codes).

### Core Invariants & Rules
1. **No Destructive Synchronization:** `synchronize: false` in development, test, and production.
2. **Explicit Migrations:** All schema alterations are authored as numbered migrations with verified `up()` and `down()` methods.
3. **Internal UUID Identity:** Canonical Users, Tracks, Playlists, and Rooms are identified by internal UUIDs. External IDs are modeled as provider mappings.
4. **Timezone Awareness:** All timestamps use PostgreSQL `timestamptz`.
5. **Duplicate Track Preservation:** Playlists permit identical tracks to appear multiple times across distinct sequence positions (`position`).
6. **Room Authority Separation:** Distinct `owner_id` (immutable creator) and `host_id` (active playback driver) on Room records.
7. **Storage Decoupling:** File assets reference internal relative storage keys rather than exposing physical host paths.
8. **Genre Boundary Constraint:** Profile `favorite_genres` is strictly constrained to a maximum of 5 items via both application validation and PostgreSQL check constraints.
9. **Atomic WebSocket Ticket Consumption:** Single-use tickets are consumed via an atomic `UPDATE ... RETURNING` query against `ws_tickets`, preventing double-spend and race conditions across multi-instance nodes.
10. **Dual-Transport Auth Sessions:** Session tracking supports both Bearer tokens and HTTP-only cookies (`sat`) via `user_sessions`, enabling instant multi-device revocation.

---

## 2. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o{ AuthIdentity : "has identities"
    User ||--|| Profile : "has profile"
    User ||--o{ UserSession : "holds sessions"
    User ||--o{ WsTicket : "issues ws tickets"
    User ||--o{ Room : "owns (immutable)"
    User ||--o{ Room : "hosts (mutable)"
    User ||--o{ RoomMember : "participates in"
    User ||--o{ Playlist : "creates"
    User ||--o{ SystemSetting : "updates"
    User ||--o{ SystemSettingRevision : "authors"
    User ||--o{ AuditLog : "initiates"

    Room ||--o{ RoomMember : "contains"
    Room ||--|| RoomPlayback : "controls"

    Track ||--o{ TrackSource : "resolves via"
    Track ||--o{ PlaylistItem : "referenced in"
    Track ||--o{ RoomPlayback : "currently playing"

    MediaAsset ||--o{ TrackSource : "stored in"

    Playlist ||--o{ PlaylistItem : "contains"

    User {
        uuid id PK
        varchar global_role "user | admin"
        varchar status "active | suspended"
        boolean is_suspended
        timestamptz created_at
        timestamptz updated_at
    }

    AuthIdentity {
        uuid id PK
        uuid user_id FK
        varchar provider "telegram | etc."
        varchar provider_user_id
        timestamptz created_at
        timestamptz updated_at
    }

    UserSession {
        uuid id PK
        uuid user_id FK
        varchar session_token_hash UK
        varchar user_agent
        varchar ip_address
        boolean is_revoked
        timestamptz expires_at
        timestamptz last_used_at
        timestamptz created_at
        timestamptz updated_at
    }

    WsTicket {
        uuid id PK
        uuid user_id FK
        varchar ticket_hash UK
        boolean is_consumed
        timestamptz consumed_at
        timestamptz expires_at
        timestamptz created_at
    }

    Profile {
        uuid id PK
        uuid user_id FK, UK
        varchar username UK "Case-insensitive"
        varchar display_name
        text avatar_url
        text bio
        varchar gender "Supports prefer_not_to_say"
        jsonb favorite_genres "Max 5 check"
        boolean is_public
        varchar currently_listening_visibility
        varchar favorites_visibility
        varchar playlists_visibility
        timestamptz created_at
        timestamptz updated_at
    }

    Track {
        uuid id PK
        varchar title
        int duration_ms
        varchar isrc
        text cover_url
        varchar recording_type "original | live | remix | cover | remastered"
        timestamptz created_at
        timestamptz updated_at
    }

    MediaAsset {
        uuid id PK
        varchar asset_type "flac | standard_audio | prepared_segment"
        varchar storage_backend "local_disk"
        varchar storage_key
        varchar codec "flac | aac"
        int duration_ms
        bigint file_size_bytes
        varchar sha256
        varchar verification_status "pending | verified | failed"
        timestamptz verified_at
        timestamptz created_at
        timestamptz updated_at
    }

    TrackSource {
        uuid id PK
        uuid track_id FK
        varchar source_type "external | local_flac"
        varchar provider "ytmusic | telegram_vault | soundcloud"
        varchar external_id
        uuid media_asset_id FK
        int priority
        varchar status "active | inactive | broken"
        timestamptz last_verified_at
        timestamptz created_at
        timestamptz updated_at
    }

    Room {
        uuid id PK
        uuid owner_id FK "Immutable creator"
        uuid host_id FK "Active driver"
        varchar title
        varchar invite_code UK
        boolean is_private
        int max_members
        varchar status "active | idle | closed"
        int empty_timeout_sec
        int host_grace_sec
        int version "Optimistic lock"
        timestamptz created_at
        timestamptz updated_at
    }

    RoomMember {
        uuid id PK
        uuid room_id FK
        uuid user_id FK
        varchar role "owner | host | moderator | dj | listener"
        boolean opt_in_handover
        timestamptz joined_at
        timestamptz last_seen_at
    }

    RoomPlayback {
        uuid room_id PK, FK
        uuid track_id FK
        boolean is_playing
        int base_position_ms
        timestamptz started_at
        real playback_rate
        int stream_generation
        int version "Optimistic lock"
        timestamptz updated_at
    }

    Playlist {
        uuid id PK
        uuid user_id FK
        varchar title
        text description
        boolean is_public
        timestamptz created_at
        timestamptz updated_at
    }

    PlaylistItem {
        uuid id PK
        uuid playlist_id FK
        uuid track_id FK "Nullable for unmatched placeholders"
        int position
        varchar title_override
        varchar artist_override
        boolean is_available
        timestamptz created_at
    }

    SystemSetting {
        uuid id PK
        varchar key UK
        jsonb value
        int version
        uuid updated_by FK
        timestamptz created_at
        timestamptz updated_at
    }

    SystemSettingRevision {
        uuid id PK
        varchar setting_key
        int version
        jsonb previous_value
        jsonb new_value
        uuid changed_by FK
        timestamptz created_at
    }

    BackgroundJob {
        uuid id PK
        varchar type
        varchar status "pending | processing | completed | failed | cancelled"
        jsonb payload
        jsonb progress
        int attempts
        int max_attempts
        timestamptz available_at
        timestamptz locked_at
        varchar locked_by
        text last_error
        varchar idempotency_key UK
        timestamptz created_at
        timestamptz updated_at
    }

    AuditLog {
        uuid id PK
        uuid actor_user_id FK
        varchar action
        varchar target_type
        varchar target_id
        jsonb metadata
        timestamptz created_at
    }
```

---

## 3. Detailed Entity & Table Specifications

### 3.1 Users & Identity (`users`, `auth_identities`, `profiles`)

#### Table: `users`
- Primary root account record.
- `id` (UUID, PK): System-generated internal identifier.
- `global_role` (`varchar(32)`): Application privilege level (`user` or `admin`).
- `status` (`varchar(32)`): Account state (`active`, `suspended`).
- `is_suspended` (`boolean`): Fast boolean guard for middleware checks.
- `created_at`, `updated_at` (`timestamptz`): Audit timestamps.

#### Table: `auth_identities`
- Decouples external authentication providers from internal users.
- Unique constraint: `(provider, provider_user_id)` prevents identity duplication.
- Foreign Key: `user_id -> users(id) ON DELETE CASCADE`.
- Index: `IDX_auth_identities_user_id` for rapid session validation.

#### Table: `profiles`
- Extended user metadata and public social preferences.
- Unique Foreign Key: `user_id -> users(id) ON DELETE CASCADE`.
- Index: Case-insensitive unique index `IDX_profiles_username_lower` on `LOWER(username)`.
- Constraint: `CHK_profiles_favorite_genres_max_5` validates that `favorite_genres` is a JSONB array with length $\le 5$.
- Privacy Defaults: `is_public = true`, `currently_listening_visibility = 'public'`, `favorites_visibility = 'public'`, `playlists_visibility = 'public'`.

#### Table: `user_sessions`
- Dual-transport session records supporting both Bearer tokens and HTTP-only cookies (`sat`).
- `id` (UUID, PK): Session UUID, embedded as the `sid` claim in issued JWTs.
- `user_id` (UUID, FK): Foreign key referencing `users(id) ON DELETE CASCADE`.
- `session_token_hash` (`varchar(64)`): SHA-256 hash of the issued JWT for fast lookup and revocation.
- `user_agent` (`text`, nullable): Client user agent string.
- `ip_address` (`varchar(45)`, nullable): Client IP address (supports IPv4 and IPv6).
- `is_revoked` (`boolean`): Active revocation flag, checked by `JwtAuthGuard`.
- `expires_at` (`timestamptz`): Absolute session expiration timestamp (default 7 days).
- `last_used_at` (`timestamptz`): Timestamp of last authenticated request.
- Indexes:
  - `IDX_user_sessions_user_id` on `user_id`
  - `IDX_user_sessions_session_token_hash` on `session_token_hash`

#### Table: `ws_tickets`
- Cryptographically random, single-use, short-lived (60s) tickets for authorizing WebSocket connections without transmitting JWT credentials over query strings.
- `id` (UUID, PK): Internal ticket record identifier.
- `user_id` (UUID, FK): Foreign key referencing `users(id) ON DELETE CASCADE`.
- `ticket_hash` (`varchar(64)`, unique): SHA-256 hash of the 64-character hex ticket provided to the client.
- `is_consumed` (`boolean`): Single-use flag.
- `consumed_at` (`timestamptz`, nullable): Exact time ticket was redeemed.
- `expires_at` (`timestamptz`): Expiration threshold (default 60 seconds).
- Indexes:
  - `IDX_ws_tickets_ticket_hash` on `ticket_hash`
  - `IDX_ws_tickets_user_id` on `user_id`
- **Atomic Single-Use Consumption SQL:**
  ```sql
  UPDATE ws_tickets
  SET is_consumed = true, consumed_at = CURRENT_TIMESTAMP
  WHERE ticket_hash = $1 AND is_consumed = false AND expires_at > CURRENT_TIMESTAMP
  RETURNING *;
  ```


---

### 3.2 Canonical Music Catalog (`tracks`, `track_sources`, `media_assets`)

#### Table: `tracks`
- Canonical recording entity representing a distinct piece of music.
- `recording_type` distinguishes `original`, `live`, `remix`, `cover`, and `remastered` recordings.
- `isrc`: Optional International Standard Recording Code.

#### Table: `media_assets`
- Physical storage descriptor for audio files.
- `storage_key`: Safe relative storage key (e.g. `flac/2026/11/track-uuid.flac`).
- `sha256`: Checksum to prevent redundant duplicate ingestion.
- `verification_status`: Lifecycle status (`pending`, `verified`, `failed`).

#### Table: `track_sources`
- Maps canonical tracks to multiple resolution options (e.g., primary YouTube Music stream vs local FLAC audio asset).
- Priority ordering: Lowest integer = highest priority for resolver selection.

---

### 3.3 Collaborative Listening Rooms (`rooms`, `room_members`, `room_playbacks`)

#### Table: `rooms`
- Core room synchronization metadata.
- Separation of Roles: `owner_id` (immutable creator) vs `host_id` (active playback driver).
- `empty_timeout_sec`: Default 300 seconds (5 minutes).
- `host_grace_sec`: Default 90 seconds.
- `version`: Monotonic integer for optimistic concurrency control.

#### Table: `room_members`
- Unique constraint: `(room_id, user_id)` ensures a user cannot join twice simultaneously.
- Roles: `owner`, `host`, `moderator`, `dj`, `listener`.
- `opt_in_handover`: Boolean flag indicating willingness to assume host duties if the active host drops.

#### Table: `room_playbacks`
- One-to-one relationship with `rooms`.
- Authoritative state: `is_playing`, `base_position_ms`, `started_at`, `playback_rate`, `stream_generation`.
- `version`: Version counter updated atomically on playback state changes.

---

### 3.4 Playlists & Items (`playlists`, `playlist_items`)

#### Table: `playlists`
- User-created music collections.
- `user_id`: Ownership foreign key with cascade deletion.

#### Table: `playlist_items`
- Sequence ordering: Indexed on `(playlist_id, position)`.
- **No duplicate prevention:** Tracks can be referenced multiple times within a playlist.
- Unmatched Placeholder Support: `track_id` is nullable; `title_override` and `artist_override` preserve metadata for tracks pending stream matching.

---

### 3.5 System Settings & Rollback (`system_settings`, `system_setting_revisions`)

#### Table: `system_settings`
- Key-value JSONB storage for runtime configuration and active VPS presets.
- Optimistic locking via `version`.

#### Table: `system_setting_revisions`
- Append-only audit table storing `previous_value` and `new_value` snapshots.
- Indexed on `(setting_key, version)` to power Admin revision rollbacks.

---

### 3.6 Resilient Background Queue (`background_jobs`)

#### Table: `background_jobs`
- Eliminates external broker dependencies while ensuring FLAC import and metadata tasks survive server restarts.
- Locking: `locked_at` and `locked_by` support safe concurrency across cluster workers.
- Idempotency: Optional `idempotency_key` prevents duplicate background task dispatch.
- Indexing: `(status, available_at)` powers high-performance polling of ready jobs.

---

### 3.7 Security & Governance (`audit_logs`)

#### Table: `audit_logs`
- Records administrative mutations (settings adjustments, track verification, moderation).
- Sensitive credentials, auth tokens, and secret parameters are strictly excluded.

---

## 4. Indexing & Performance Strategy

1. **Composite Indexes for Foreign Query Paths:**
   - `auth_identities(user_id)`
   - `track_sources(track_id, priority)`
   - `room_members(room_id, user_id)`
   - `playlist_items(playlist_id, position)`
   - `background_jobs(status, available_at)`
2. **Case-Insensitive Uniqueness:**
   - Functional index `LOWER(username)` prevents case-spoofing collisions.
3. **Partitioning & Archive Strategy (Deferred to Scale):**
   - `audit_logs` and `background_jobs` are structured with timestamp indexes to support future monthly range partitioning when table volume exceeds 1,000,000 records.

---

## 5. Deferred Schemas (Future Milestones)

The following schemas belong to subsequent milestones and are intentionally deferred from M1:
- **WebSocket Chat & Moderation:** In-room transient messaging buffers.
- **Vote Skip & Queue History:** Normalized voting transactions (`room_queue_votes`).
- **LRCLIB Synchronized Lyrics:** Provider cache and timestamp line indexing.
- **Listening History & Analytics:** High-volume user listening telemetry.
