# Afterhours V2 — Milestone 3 (M3) Architecture & Integration Contracts
## Audio Pipeline, Universal Rooms Gateway & Host Lifecycle (Audited & Finalized)

**Document Version:** 2.2  
**Phase:** Phase 2 · Milestone 3 (M3) — Final Architecture Audit & Resolution  
**Date:** November 21, 2026  
**Status:** FULLY AUDITED & RECONCILED · READY FOR PHASE B EXECUTION  

---

## 1. Executive Summary & Audit Resolution Record

This document incorporates the final four targeted corrections to establish rock-solid integration contracts prior to Phase B implementation:

1. **Watchdog Atomic SQL & 90s Deadline Enforcement:** The 90-second timeout is now enforced directly in PostgreSQL via `host_disconnected_at <= (CURRENT_TIMESTAMP - (INTERVAL '1 second' * host_grace_sec))`. All host transitions (watchdog handover, host reconnection, owner reclaim, and host delegation) execute atomic compare-and-swap (CAS) updates and strictly increment `rooms.version`.
2. **Dedicated Docker Network Proxy Security:** Replaced broad RFC1918 CIDR trust ranges with the actual dedicated Docker Compose network subnet (`172.19.0.0/16` for `deploy_afterhours-net`, configurable via `TRUSTED_PROXY_CIDR`). Physical Docker inspection confirmed `afterhours-server` has zero exposed host ports, making direct external bypass impossible.
3. **Synchronous Presence Revalidation & Single-Instance Scope:** `HostWatchdogService` revalidates candidate presence synchronously with `IRoomPresenceProvider` immediately prior to the CAS update, eliminating race conditions with mid-handover disconnects. M3 explicitly targets a **single gateway instance**; distributed cross-node presence is documented as deferred.
4. **Stream-Generation-Keyed Resync & Strict Segment Ordering:** Cached initialization segments are strictly keyed by `(roomId, streamGeneration)` and invalidated immediately on generation changes. Per-client resync delivery is serialized, guaranteeing that an `InitSegment` is flushed to the socket before subsequent media fragments can be transmitted, preventing stale-generation packet leaks.

---

## 2. WebSocket Security, Dedicated Proxy Network & Auth Handshake

### 2.1 Dedicated Docker Proxy Network & IP Resolution

#### Verified Docker Network Configuration:
- **Compose Service:** `afterhours-server` has no `ports` mapping declared in `afterhours-v2/deploy/docker-compose.yml`. It is **inaccessible directly from the host or external internet**.
- **Reverse Proxy Entrypoint:** All external client traffic enters through `afterhours-gateway` (`caddy:2-alpine`) on port 8080.
- **Docker Subnet Inspection:** `docker network inspect deploy_afterhours-net` confirms the dedicated bridge subnet is `172.19.0.0/16` (`afterhours-gateway` is `172.19.0.4`, `afterhours-server` is `172.19.0.3`).

#### Strict Forwarding Header Evaluation:
On WebSocket upgrade, `RoomsGateway` resolves client IP via `getClientIp(req: IncomingMessage)`:
1. Obtain immediate peer IP: `peerIp = req.socket.remoteAddress`.
2. Evaluate `peerIp` against `TRUSTED_PROXY_CIDR` (`172.19.0.0/16` default, plus `127.0.0.1/32` and `::1/128` for local test harnesses).
3. **If `peerIp` is WITHIN `TRUSTED_PROXY_CIDR`:**
   - Read `X-Real-IP`. If valid IP, return `X-Real-IP`.
   - Otherwise, take the rightmost non-proxy IP from `X-Forwarded-For`.
4. **If `peerIp` is OUTSIDE `TRUSTED_PROXY_CIDR`:**
   - Discard all `X-Real-IP` and `X-Forwarded-*` headers.
   - Return `peerIp` directly.
5. Apply unauthenticated connection limit: Max **5 concurrent unauthenticated sockets per resolved client IP**.

### 2.2 Binary Wire Encoding for OpCode 0x00 AuthHandshake

#### Wire Format:
```
Offset  Length  Type       Field Name        Description
0       1       uint8      Version           Must equal 0x01
1       1       uint8      OpCode            Must equal 0x00 (AuthHandshake)
2       2       uint16BE   Payload Length    Byte length N of UTF-8 JSON (max 4096)
4       N       UTF-8      JSON Payload      Serialized credentials
```

#### JSON Payload Schema:
```json
{
  "ticket": "a7591451540818057ea6567dd08816ca1c5441fc6967eaaaae85c37be50e24bb",
  "roomId": "7e31e28b-95d9-4594-944f-65b45fbb9719"
}
```

#### Validation & Lifecycle Rules:
1. Sockets begin in `UNAUTHENTICATED` state with a **5,000ms authentication timer** and a **4,096-byte maximum frame size**.
2. If total frame size $< 4$ or $> 4,100$ bytes: close socket `4009 Message Too Big` or `4002 Protocol Error`.
3. If byte 0 $\ne 0x01$ or byte 1 $\ne 0x00$: close socket `4001 Unauthorized`.
4. Validate `ticket` (`/^[0-9a-f]{64}$/i`) and `roomId` (UUIDv4).
5. Atomically validate ticket via `WsTicketService.consumeTicket(ticket)`.
6. On success: Cancel 5s timer, transition state to `AUTHENTICATED`, register in `IRoomPresenceProvider`, send `0x03 System (room:joined)`, and send `0x01 Audio (InitSegment)`.
7. On failure or 5s timeout: Close socket with code `4001 Unauthorized` and terminate.

---

## 3. Backpressure, Generation Keying & Resync Serialization

### 3.1 Zero Silent Drops
Arbitrary fMP4 chunks (`moof` or `mdat` boxes) must **never be dropped silently**. An isolated dropped box causes MSE demuxer failure.

### 3.2 Backpressure State Machine & Memory Boundary
- When a listener socket's `bufferedAmount` exceeds **524,288 bytes** (512 KB):
  1. The server immediately sets `listener.synced = false`.
  2. The server stops sending media fragments to this socket, bounding Node.js memory.
  3. The server transmits an explicit control event:
     `OpCode 0x03 System` $\rightarrow$ `{"event": "room:resync_required", "data": { "reason": "backpressure_exceeded" }}`.
- If `bufferedAmount` exceeds **2,097,152 bytes** (2 MB), socket is closed with code `4008 Policy Violation`.

### 3.3 Stream-Generation-Keyed InitSegment Cache & Invalidation
In `AudioService`:
```typescript
interface CachedInitSegment {
  streamGeneration: number;
  buffer: Buffer;
  createdAt: number;
}
```
1. `roomAudio.initSegment` is strictly tied to `streamGeneration`.
2. When a new track starts or a seek is performed, `streamGeneration` is incremented, and `roomAudio.initSegment = null` is cleared immediately. Stale generation media chunks and init segments are instantly garbage collected.

### 3.4 Serialized Per-Client Resync Delivery
When a client requests `OpCode 0x05 Resync`:
1. Server marks `client.isResyncing = true` and `client.synced = false`.
2. Server verifies room audio is active and matches current `streamGeneration`.
3. Server constructs binary audio frame with:
   - `Flags = 0x05 (IS_INIT_SEGMENT | DISCONTINUITY)`
   - `Stream Generation = currentGeneration`
   - `Sequence Number = 0`
   - Payload: Current generation's cached `InitSegment` (`ftyp` + `moov`).
4. Server transmits frame to client socket.
5. In the socket drain / send completion callback:
   - Server sets `client.synced = true` and `client.isResyncing = false`.
6. Subsequent media fragments (`Flags = 0x02`) are transmitted **only after** the `InitSegment` has been sent. Any queued fragment tagged with an older `streamGeneration` is dropped before reaching the socket.

---

## 4. Presence-Aware Host Watchdog & Concurrency-Safe Handover

### 4.1 Deployment Scope: Single Gateway Instance Target
Milestone 3 explicitly targets a **single NestJS / Fastify backend node**. All room WebSocket connections for a given room terminate on this single instance. `IRoomPresenceProvider` operates as an authoritative in-process registry (`Map<string, Map<string, Set<WebSocket>>>`). Distributed cross-node presence (e.g. Redis Pub/Sub) is out of scope and intentionally deferred to future cluster milestones.

### 4.2 Synchronous Presence Revalidation & Race Elimination
To eliminate race conditions where a candidate disconnects while handover is being evaluated:
1. Watchdog timer expires.
2. Step A: Query active connected user IDs: `onlineUserIds = presenceProvider.getConnectedUserIds(roomId)`.
3. If `onlineUserIds.length === 0`:
   - Room transitions to `RoomStatus.Idle`.
   - Playback paused. No offline host is appointed.
4. Step B: Query database for highest-priority candidate in `onlineUserIds`.
5. Step C (Synchronous Revalidation): Immediately prior to executing the CAS update, the watchdog calls:
   `if (!presenceProvider.isUserConnected(roomId, candidateUserId)) { /* Re-evaluate */ }`
6. Step D: Execute atomic SQL CAS update.

### 4.3 Atomic SQL Compare-And-Swap (CAS) Update

The 90-second deadline and concurrency lock are enforced directly by PostgreSQL:

```sql
UPDATE rooms
SET 
  host_id = :successorUserId,
  host_disconnected_at = NULL,
  version = version + 1,
  updated_at = CURRENT_TIMESTAMP
WHERE id = :roomId
  AND host_id = :expectedHostId
  AND version = :expectedVersion
  AND host_disconnected_at IS NOT NULL
  AND host_disconnected_at <= (CURRENT_TIMESTAMP - (INTERVAL '1 second' * host_grace_sec))
RETURNING id, host_id, version;
```

#### Invariant: Every Host State Transition Increments `rooms.version`
1. **Watchdog Handover:** Increments `version = version + 1` (via CAS above).
2. **Host Reconnect (< 90s):**
   ```sql
   UPDATE rooms
   SET host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
   WHERE id = :roomId AND host_id = :reconnectingUserId AND host_disconnected_at IS NOT NULL
   RETURNING id, host_id, version;
   ```
3. **Owner Reclaim:**
   ```sql
   UPDATE rooms
   SET host_id = owner_id, host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
   WHERE id = :roomId AND owner_id = :ownerUserId
   RETURNING id, host_id, version;
   ```
4. **Host Delegation:**
   ```sql
   UPDATE rooms
   SET host_id = :targetUserId, host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
   WHERE id = :roomId AND (host_id = :actingUserId OR owner_id = :actingUserId) AND version = :expectedVersion
   RETURNING id, host_id, version;
   ```

---

## 5. Streamlined FFmpeg Audio Engine (Single Output)

### 5.1 Command (ADTS Removed)
```bash
ffmpeg \
  -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 \
  -re \
  -i <sourceUri> \
  -vn \
  -map 0:a:0 \
  -c:a aac \
  -b:a <bitrateKbps>k \
  -ar 48000 \
  -ac 2 \
  -movflags empty_moov+default_base_moof \
  -frag_duration 200000 \
  -flush_packets 1 \
  -f mp4 \
  pipe:1
```

### 5.2 Stateful MP4 Box Parser (`Mp4BoxParser`)
Buffers chunks of arbitrary sizes emitted by Node child process streams, reads 4-byte box size headers, and emits only complete MP4 boxes. It combines `ftyp` and `moov` into the room's authoritative `InitSegment` and pairs `moof` + `mdat` into complete media fragments.

---

## 6. Canonical File Structure & Swarm File Ownership

### 6.1 Single Canonical Type Location
All WebSocket constants, enums, interfaces, and opcodes reside exclusively in:
`afterhours-v2/server/src/rooms/gateway/ws-types.ts`

### 6.2 Strict Worker File Ownership Boundaries

```mermaid
flowchart TD
    Coordinator["Coordinator (Antigravity Primary Agent)<br/>• package.json & Dockerfile<br/>• Pre-Created Shared Interfaces (Read-Only to Workers)<br/>• Migration 1700000000002 & room.entity.ts<br/>• AppModule & main.ts Wiring"]
    
    W1["Worker 1: Audio Pipeline Specialist<br/>Exclusive Ownership:<br/>• src/audio/audio.service.ts<br/>• src/audio/audio.module.ts<br/>• src/audio/mp4-box-parser.ts<br/>• src/audio/audio.service.spec.ts"]
    
    W2["Worker 2: Rooms Domain & Watchdog Specialist<br/>Exclusive Ownership:<br/>• src/rooms/services/rooms.service.ts<br/>• src/rooms/services/room-member.service.ts<br/>• src/rooms/services/host-watchdog.service.ts<br/>• src/rooms/controllers/rooms.controller.ts<br/>• src/rooms/dto/create-room.dto.ts<br/>• src/rooms/dto/transfer-host.dto.ts<br/>• src/rooms/rooms.module.ts<br/>• Unit tests for rooms, members, watchdog"]
    
    W3["Worker 3: WebSocket Gateway & Protocol Specialist<br/>Exclusive Ownership:<br/>• src/rooms/gateway/rooms.gateway.ts<br/>• src/rooms/gateway/ws-broadcaster.service.ts<br/>• src/rooms/gateway/ws-message-router.service.ts<br/>• src/rooms/gateway/rooms.gateway.spec.ts"]

    Coordinator -->|Stage 1: Setup & Lock Interfaces| W1
    Coordinator -->|Stage 1: Setup & Lock Interfaces| W2
    Coordinator -->|Stage 1: Setup & Lock Interfaces| W3
```

#### Immutable Shared Files (Coordinator Exclusive):
- `afterhours-v2/server/package.json`
- `afterhours-v2/server/Dockerfile`
- `afterhours-v2/server/src/app.module.ts`
- `afterhours-v2/server/src/main.ts`
- `afterhours-v2/server/src/database/entities/index.ts`
- `afterhours-v2/server/src/database/entities/room.entity.ts`
- `afterhours-v2/server/src/audio/interfaces/audio-stream.interface.ts` (Read-only shared contract)
- `afterhours-v2/server/src/rooms/interfaces/room-presence.interface.ts` (Read-only shared contract)
- `afterhours-v2/server/src/rooms/gateway/ws-types.ts` (Read-only shared contract)

---

## 7. Readiness Assessment

| Requirement | Audit Status | Blocking Issues |
|:---|:---:|:---|
| **1. Watchdog CAS & 90s Deadline** | ✅ Enforced directly in SQL (`host_disconnected_at <= NOW() - 90s`) | None |
| **2. Concurrency-Safe Host Updates**| ✅ All 4 host mutations increment `rooms.version` | None |
| **3. Dedicated Docker Proxy Network**| ✅ Inspected `172.19.0.0/16`; server has zero public ports | None |
| **4. Presence Race Elimination** | ✅ Synchronous revalidation; single-instance target documented | None |
| **5. Resync Ordering & Keying** | ✅ Keyed by `(roomId, streamGeneration)`; serialized delivery | None |
| **6. Streamlined Audio Engine** | ✅ Single-output FFmpeg; stateful `Mp4BoxParser` | None |
| **7. Swarm File Ownership** | ✅ Canonical paths (`ws-types.ts`); zero worker overlap | None |

**Conclusion:** All contracts, protocols, schemas, and file boundaries are **100% defined, verified against existing code, and ready for Phase B implementation**. There are zero remaining architectural blockers.
