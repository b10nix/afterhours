import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import {
  Room,
  RoomJoinRequest,
  RoomJoinRequestStatus,
  RoomMember,
  RoomPlayback,
  RoomRole,
  RoomStatus,
} from '../../database/entities';
import { IRoomPresenceProvider } from '../interfaces/room-presence.interface';

export const ROOM_PRESENCE_PROVIDER = 'IRoomPresenceProvider';

/**
 * Default In-Memory Room Presence Provider
 * Implements IRoomPresenceProvider contract for standalone mode, testing, and gateway fallback.
 */
@Injectable()
export class InMemoryRoomPresenceProvider implements IRoomPresenceProvider {
  private readonly connections = new Map<string, Map<string, Set<string>>>();
  private readonly roomLocks = new Map<string, Promise<unknown>>();

  public getConnectedUserIds(roomId: string): string[] {
    const roomUsers = this.connections.get(roomId);
    if (!roomUsers) return [];
    return Array.from(roomUsers.keys()).filter((userId) => {
      const conns = roomUsers.get(userId);
      return conns && conns.size > 0;
    });
  }

  public isUserConnected(roomId: string, userId: string): boolean {
    const conns = this.connections.get(roomId)?.get(userId);
    return !!conns && conns.size > 0;
  }

  public getConnectedUserCount(roomId: string): number {
    return this.getConnectedUserIds(roomId).length;
  }

  public registerConnection(roomId: string, userId: string, connectionId: string): void {
    let roomUsers = this.connections.get(roomId);
    if (!roomUsers) {
      roomUsers = new Map();
      this.connections.set(roomId, roomUsers);
    }
    let userConns = roomUsers.get(userId);
    if (!userConns) {
      userConns = new Set();
      roomUsers.set(userId, userConns);
    }
    userConns.add(connectionId);
  }

  public removeConnection(roomId: string, userId: string, connectionId: string): boolean {
    const roomUsers = this.connections.get(roomId);
    if (!roomUsers) return true;
    const userConns = roomUsers.get(userId);
    if (!userConns) return true;
    userConns.delete(connectionId);
    if (userConns.size === 0) {
      roomUsers.delete(userId);
      return true;
    }
    return false;
  }

  public async runWithRoomLock<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const currentLock = this.roomLocks.get(roomId) ?? Promise.resolve();
    let releaseLock: () => void;
    const nextLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    this.roomLocks.set(roomId, nextLock);

    try {
      await currentLock;
      return await task();
    } finally {
      releaseLock!();
      if (this.roomLocks.get(roomId) === nextLock) {
        this.roomLocks.delete(roomId);
      }
    }
  }
}

@Injectable()
export class HostWatchdogService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(HostWatchdogService.name);

  private readonly watchdogTimers = new Map<string, NodeJS.Timeout>();
  private readonly emptyRoomTimers = new Map<string, NodeJS.Timeout>();

  private presenceProvider: IRoomPresenceProvider;

  constructor(
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
    @InjectRepository(RoomMember)
    private readonly memberRepository: Repository<RoomMember>,
    @InjectRepository(RoomPlayback)
    private readonly playbackRepository: Repository<RoomPlayback>,
    private readonly dataSource: DataSource,
    @Inject(ROOM_PRESENCE_PROVIDER)
    @Optional()
    injectedPresenceProvider?: IRoomPresenceProvider,
    @Optional()
    @InjectRepository(RoomJoinRequest)
    private readonly joinRequestRepository?: Repository<RoomJoinRequest>,
  ) {
    this.presenceProvider = injectedPresenceProvider || new InMemoryRoomPresenceProvider();
  }

  /**
   * Allows setting or swapping the active presence provider.
   */
  public setPresenceProvider(provider: IRoomPresenceProvider): void {
    this.presenceProvider = provider;
  }

  /**
   * Returns current presence provider.
   */
  public getPresenceProvider(): IRoomPresenceProvider {
    return this.presenceProvider;
  }

  /**
   * Called when a host drops WebSocket connection.
   * If host has 0 active sockets, stamps host_disconnected_at and arms the 90s grace timer.
   */
  public async onHostDisconnected(roomId: string, userId: string): Promise<void> {
    // Check presence: if user still has at least 1 active socket in the room, do not disconnect
    if (this.presenceProvider.isUserConnected(roomId, userId)) {
      this.logger.debug(
        `User ${userId} still has active connections in room ${roomId}. Skipping host disconnect.`,
      );
      return;
    }

    const room = await this.roomRepository.findOne({ where: { id: roomId } });
    if (!room || room.status !== RoomStatus.Active || room.hostId !== userId) {
      return;
    }

    // Set host_disconnected_at = CURRENT_TIMESTAMP if not already stamped
    await this.dataSource.query(
      `UPDATE rooms
       SET host_disconnected_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND host_id = $2 AND host_disconnected_at IS NULL`,
      [roomId, userId],
    );

    // Cancel any existing watchdog timer for this room
    this.cancelWatchdogTimer(roomId);

    const graceSec = room.hostGraceSec || 90;
    this.logger.warn(
      `Host ${userId} disconnected from room ${roomId}. Armed watchdog timer (${graceSec}s grace period).`,
    );

    const timer = setTimeout(() => {
      this.watchdogTimers.delete(roomId);
      void this.executeHandover(roomId, userId);
    }, graceSec * 1000);

    this.watchdogTimers.set(roomId, timer);
  }

  /**
   * Called when a host reconnects before the grace period expires.
   * Atomically clears host_disconnected_at, increments version, and cancels watchdog timer.
   */
  public async onHostReconnected(roomId: string, userId: string): Promise<boolean> {
    this.cancelWatchdogTimer(roomId);

    // Atomic CAS update as specified in M3_ARCHITECTURE_CONTRACTS.md § 4.3 (Host Reconnect)
    const result = await this.dataSource.query(
      `UPDATE rooms
       SET host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND host_id = $2 AND host_disconnected_at IS NOT NULL
       RETURNING id, host_id, version`,
      [roomId, userId],
    );

    const reconnected = Array.isArray(result) && result.length > 0;
    if (reconnected) {
      this.logger.log(
        `Host ${userId} successfully reconnected to room ${roomId} (version ${result[0].version}). Grace period cancelled.`,
      );
    }

    return reconnected;
  }

  /**
   * Executes handover of room host duties to the highest-priority eligible online member.
   * Serialized per-room via IRoomPresenceProvider.runWithRoomLock.
   */
  public async executeHandover(roomId: string, formerHostId: string): Promise<boolean> {
    return this.presenceProvider.runWithRoomLock(roomId, async () => {
      return this.performHandover(roomId, formerHostId);
    });
  }

  /**
   * Internal handover execution routine.
   */
  private async performHandover(roomId: string, formerHostId: string): Promise<boolean> {
    this.cancelWatchdogTimer(roomId);

    const room = await this.roomRepository.findOne({ where: { id: roomId } });
    if (!room || room.status !== RoomStatus.Active) {
      return false;
    }

    // Abort if host is no longer marked disconnected or was already reassigned
    if (room.hostId !== formerHostId || !room.hostDisconnectedAt) {
      this.logger.debug(
        `Room ${roomId} handover aborted: host status changed or host is not disconnected.`,
      );
      return false;
    }

    // Step A: Query active connected user IDs from presence registry
    const onlineUserIds = this.presenceProvider.getConnectedUserIds(roomId);
    const eligibleOnlineIds = onlineUserIds.filter((id) => id !== formerHostId);

    if (eligibleOnlineIds.length === 0) {
      // 0 online members: transition room to Idle, pause playback, start empty timeout
      this.logger.warn(
        `Room ${roomId} has 0 online eligible members. Transitioning to Idle and pausing playback.`,
      );

      await this.roomRepository.update(
        { id: roomId, status: RoomStatus.Active },
        { status: RoomStatus.Idle, hostDisconnectedAt: null },
      );

      await this.playbackRepository.update({ roomId }, { isPlaying: false });

      this.scheduleEmptyRoomTimeout(roomId, room.emptyTimeoutSec || 300);
      return false;
    }

    // In a 2-person private Jam, Host retains administrative identity across reconnects
    if (room.isPrivate && room.maxMembers <= 2) {
      this.logger.debug(
        `Jam ${roomId} is private 2-person session; preserving host ${formerHostId} without handover.`,
      );
      return false;
    }

    // Step B: Query database for highest-priority candidate in eligibleOnlineIds
    // Successor priority: Owner (1) > Moderator (2) > DJ (3) > Opt-in Handover (4) > Oldest Member (5)
    const placeholders = eligibleOnlineIds.map((_, i) => `$${i + 3}`).join(', ');
    const candidateQuery = `
      SELECT user_id, role, opt_in_handover, joined_at
      FROM room_members
      WHERE room_id = $1
        AND user_id != $2
        AND user_id IN (${placeholders})
      ORDER BY
        CASE
          WHEN role = 'owner' THEN 1
          WHEN role = 'moderator' THEN 2
          WHEN role = 'dj' THEN 3
          WHEN opt_in_handover = true THEN 4
          ELSE 5
        END ASC,
        joined_at ASC
    `;

    const candidates = await this.dataSource.query(
      candidateQuery,
      [roomId, formerHostId, ...eligibleOnlineIds],
    );

    if (!Array.isArray(candidates) || candidates.length === 0) {
      this.logger.warn(
        `No eligible candidate found in room_members for room ${roomId}. Transitioning to Idle.`,
      );
      await this.roomRepository.update(
        { id: roomId, status: RoomStatus.Active },
        { status: RoomStatus.Idle, hostDisconnectedAt: null },
      );
      await this.playbackRepository.update({ roomId }, { isPlaying: false });
      this.scheduleEmptyRoomTimeout(roomId, room.emptyTimeoutSec || 300);
      return false;
    }

    // Step C: Synchronously revalidate candidate presence immediately prior to CAS query
    let selectedSuccessorId: string | null = null;
    for (const candidate of candidates) {
      if (this.presenceProvider.isUserConnected(roomId, candidate.user_id)) {
        selectedSuccessorId = candidate.user_id;
        break;
      }
    }

    if (!selectedSuccessorId) {
      this.logger.warn(
        `All candidates disconnected during evaluation for room ${roomId}. Transitioning to Idle.`,
      );
      await this.roomRepository.update(
        { id: roomId, status: RoomStatus.Active },
        { status: RoomStatus.Idle, hostDisconnectedAt: null },
      );
      await this.playbackRepository.update({ roomId }, { isPlaying: false });
      this.scheduleEmptyRoomTimeout(roomId, room.emptyTimeoutSec || 300);
      return false;
    }

    // Step D: Execute atomic SQL CAS update with 90s deadline enforcement
    // M3_ARCHITECTURE_CONTRACTS.md § 4.3: host_disconnected_at <= (CURRENT_TIMESTAMP - (INTERVAL '1 second' * host_grace_sec))
    const casQuery = `
      UPDATE rooms
      SET 
        host_id = $1,
        host_disconnected_at = NULL,
        version = version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
        AND host_id = $3
        AND version = $4
        AND host_disconnected_at IS NOT NULL
        AND host_disconnected_at <= (CURRENT_TIMESTAMP - (INTERVAL '1 second' * host_grace_sec))
      RETURNING id, host_id, version;
    `;

    const casResult = await this.dataSource.query(
      casQuery,
      [selectedSuccessorId, roomId, formerHostId, room.version],
    );

    const success = Array.isArray(casResult) && casResult.length > 0;
    if (success) {
      this.logger.log(
        `[HANDOVER SUCCESS] Room ${roomId} host handed over to ${selectedSuccessorId} (version ${casResult[0].version}).`,
      );
      return true;
    }

    this.logger.warn(
      `[HANDOVER ABORTED] Room ${roomId} CAS update condition failed (concurrent reconnect or deadline not met).`,
    );
    return false;
  }

  /**
   * Starts a countdown to close an empty room after emptyTimeoutSec seconds.
   */
  public scheduleEmptyRoomTimeout(roomId: string, timeoutSec: number): void {
    this.cancelEmptyRoomTimeout(roomId);

    this.logger.log(
      `Scheduling empty room shutdown for ${roomId} in ${timeoutSec}s`,
    );

    const timer = setTimeout(async () => {
      this.emptyRoomTimers.delete(roomId);
      const userCount = this.presenceProvider.getConnectedUserCount(roomId);
      if (userCount === 0) {
        this.logger.log(
          `Empty room timeout reached for ${roomId}. Closing room.`,
        );
        await this.roomRepository.update(
          { id: roomId, status: RoomStatus.Idle },
          { status: RoomStatus.Closed },
        );
        if (this.joinRequestRepository) {
          await this.joinRequestRepository
            .update(
              { roomId, status: RoomJoinRequestStatus.Pending },
              { status: RoomJoinRequestStatus.Cancelled, decidedAt: new Date() },
            )
            .catch(() => {});
        }
      }
    }, timeoutSec * 1000);

    this.emptyRoomTimers.set(roomId, timer);
  }

  /**
   * Cancels any pending empty room timeout.
   */
  public cancelEmptyRoomTimeout(roomId: string): void {
    const timer = this.emptyRoomTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      this.emptyRoomTimers.delete(roomId);
    }
  }

  /**
   * Cancels active watchdog timer for a room.
   */
  public cancelWatchdogTimer(roomId: string): void {
    const timer = this.watchdogTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      this.watchdogTimers.delete(roomId);
    }
  }

  /**
   * Returns whether a watchdog timer is currently active for the room.
   */
  public hasActiveWatchdog(roomId: string): boolean {
    return this.watchdogTimers.has(roomId);
  }

  /**
   * Crash recovery on bootstrap: checks active rooms with non-null host_disconnected_at.
   */
  public async onApplicationBootstrap(): Promise<void> {
    try {
      const pendingRooms = await this.roomRepository.find({
        where: {
          status: RoomStatus.Active,
          hostDisconnectedAt: Not(IsNull()),
        },
      });

      if (pendingRooms.length === 0) {
        return;
      }

      this.logger.log(
        `[CRASH RECOVERY] Found ${pendingRooms.length} room(s) with disconnected host. Resuming watchdogs...`,
      );

      const now = Date.now();
      for (const room of pendingRooms) {
        if (!room.hostDisconnectedAt || !room.hostId) {
          continue;
        }

        const disconnectedAt = new Date(room.hostDisconnectedAt).getTime();
        const elapsedSec = (now - disconnectedAt) / 1000;
        const graceSec = room.hostGraceSec || 90;

        if (elapsedSec >= graceSec) {
          this.logger.warn(
            `[CRASH RECOVERY] Room ${room.id} grace period expired during restart (${elapsedSec.toFixed(1)}s elapsed). Executing handover immediately.`,
          );
          await this.executeHandover(room.id, room.hostId);
        } else {
          const remainingMs = Math.max(0, (graceSec - elapsedSec) * 1000);
          this.logger.log(
            `[CRASH RECOVERY] Room ${room.id} has ${(remainingMs / 1000).toFixed(1)}s grace remaining. Rescheduling timer.`,
          );
          const timer = setTimeout(() => {
            this.watchdogTimers.delete(room.id);
            void this.executeHandover(room.id, room.hostId!);
          }, remainingMs);
          this.watchdogTimers.set(room.id, timer);
        }
      }
    } catch (err) {
      this.logger.error(`Error during HostWatchdog crash recovery: ${err}`);
    }
  }

  /**
   * Cleans up all timers on shutdown to prevent hanging processes.
   */
  public onModuleDestroy(): void {
    for (const timer of this.watchdogTimers.values()) {
      clearTimeout(timer);
    }
    this.watchdogTimers.clear();

    for (const timer of this.emptyRoomTimers.values()) {
      clearTimeout(timer);
    }
    this.emptyRoomTimers.clear();
  }
}
