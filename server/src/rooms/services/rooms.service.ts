import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { AudioService } from '../../audio/audio.service';
import {
  Room,
  RoomMember,
  RoomPlayback,
  RoomRole,
  RoomStatus,
} from '../../database/entities';
import { CreateRoomDto } from '../dto/create-room.dto';
import { QueueService } from '../../queue/queue.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { WsCloseCode, WsEvent } from '../gateway/ws-types';
import { HostWatchdogService } from './host-watchdog.service';
import { PersonalPlaybackService } from './personal-playback.service';
import { RoomsPlaybackService } from './rooms-playback.service';
import { tryBuildTelegramJamInviteUrl } from './telegram-invite-link.service';

export const JAM_MAX_PARTICIPANTS = 2;
export const DEFAULT_INVITE_TTL_SEC = 86400; // 24 hours
// Unambiguous uppercase alphabet (excludes 0, O, 1, I, l) — 30 symbols.
// 15 chars = 30^15 (~73.6 bits entropy), preserving >=12 char length and <=32 varchar column.
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const INVITE_CODE_LENGTH = 15;
const INVITE_FAILURE_WINDOW_MS = 60_000;
const MAX_FAILED_INVITE_ATTEMPTS = 10;

@Injectable()
export class RoomsService {
  private readonly logger = new Logger(RoomsService.name);

  constructor(
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
    @InjectRepository(RoomMember)
    private readonly memberRepository: Repository<RoomMember>,
    @InjectRepository(RoomPlayback)
    private readonly playbackRepository: Repository<RoomPlayback>,
    private readonly dataSource: DataSource,
    @Inject(forwardRef(() => HostWatchdogService))
    @Optional()
    private readonly watchdogService?: HostWatchdogService,
    @Inject(forwardRef(() => RoomsPlaybackService))
    @Optional()
    private readonly roomsPlaybackService?: RoomsPlaybackService,
    @Inject(forwardRef(() => PersonalPlaybackService))
    @Optional()
    private readonly personalPlaybackService?: PersonalPlaybackService,
    @Inject(forwardRef(() => QueueService))
    @Optional()
    private readonly queueService?: QueueService,
    @Optional()
    private readonly wsBroadcaster?: WsBroadcasterService,
    @Inject(forwardRef(() => AudioService))
    @Optional()
    private readonly audioService?: AudioService,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  private attachInviteUrl(room: Room): Room {
    if (!room) return room;
    const botUsername = this.configService?.get<string>('auth.telegramBotUsername');
    const { inviteUrl, inviteUrlError } = tryBuildTelegramJamInviteUrl(botUsername, room.inviteCode);
    const enriched = room as Room & { inviteUrl?: string | null; inviteUrlError?: string };
    enriched.inviteUrl = inviteUrl;
    if (inviteUrlError) {
      enriched.inviteUrlError = inviteUrlError;
    } else {
      delete enriched.inviteUrlError;
    }
    return room;
  }

  /**
   * Creates a private, invite-only 2-person Jam session and optionally hands off active
   * Personal playback + upcoming queue.
   */
  public async createRoom(creatorId: string, dto: CreateRoomDto): Promise<Room> {
    const inviteCode = await this.generateUniqueInviteCode();
    const ttlSec = dto.inviteTtlSec ?? DEFAULT_INVITE_TTL_SEC;
    const inviteExpiresAt = new Date(Date.now() + ttlSec * 1000);
    const jamTitle = (dto.title || '').trim() || 'Jam Session';

    const savedRoom = await this.dataSource.transaction(async (manager) => {
      const room = manager.create(Room, {
        ownerId: creatorId,
        hostId: creatorId,
        title: jamTitle,
        inviteCode,
        inviteExpiresAt,
        isPrivate: true,
        maxMembers: JAM_MAX_PARTICIPANTS,
        emptyTimeoutSec: dto.emptyTimeoutSec ?? 300,
        hostGraceSec: dto.hostGraceSec ?? 90,
        status: RoomStatus.Active,
        version: 1,
      });

      const created = await manager.save(Room, room);

      // Register creator as owner in room_members
      const creatorMember = manager.create(RoomMember, {
        roomId: created.id,
        userId: creatorId,
        role: RoomRole.Owner,
        optInHandover: true,
        joinedAt: new Date(),
        lastSeenAt: new Date(),
      });
      await manager.save(RoomMember, creatorMember);

      // Initialize default RoomPlayback
      const playback = manager.create(RoomPlayback, {
        roomId: created.id,
        trackId: null,
        isPlaying: false,
        basePositionMs: 0,
        playbackRate: 1.0,
        streamGeneration: 1,
        version: 1,
      });
      await manager.save(RoomPlayback, playback);

      return created;
    });

    // Safe Personal-to-Room Handoff State Machine
    let handoffResult: { status: 'playing' | 'paused' | 'idle' | 'failed'; basePositionMs?: number; error?: string } = {
      status: 'idle',
    };

    const wantsTransfer = dto.handoff?.transferPersonalPlayback !== false;
    if (wantsTransfer && this.roomsPlaybackService) {
      const personal = await this.personalPlaybackService?.getPlayback(creatorId).catch(() => null);
      const hasHandoffTrack = Boolean(
        dto.handoff?.trackId ||
        (dto.handoff?.provider && dto.handoff?.externalId) ||
        personal?.trackId,
      );

      if (hasHandoffTrack) {
        const targetTrackId = dto.handoff?.trackId || personal?.trackId || undefined;
        const provider = dto.handoff?.provider;
        const externalId = dto.handoff?.externalId;

        let computedPersonalPosMs = 0;
        if (personal) {
          computedPersonalPosMs =
            personal.isPlaying && personal.startedAt
              ? Math.max(0, (personal.basePositionMs || 0) + (Date.now() - personal.startedAt.getTime()))
              : Math.max(0, personal.basePositionMs || 0);
        }

        const positionMs =
          typeof dto.handoff?.positionMs === 'number' && dto.handoff.positionMs >= 0
            ? Math.round(dto.handoff.positionMs)
            : computedPersonalPosMs;

        const shouldPlay =
          typeof dto.handoff?.isPlaying === 'boolean'
            ? dto.handoff.isPlaying
            : Boolean(personal?.isPlaying);

        // Step A: Transfer upcoming Personal queue once cleanly
        if (dto.handoff?.queue && dto.handoff.queue.length > 0 && this.queueService) {
          await this.queueService
            .seedQueueFromHandoff(savedRoom.id, creatorId, dto.handoff.queue)
            .catch((qErr) => {
              this.logger.warn(`Queue handoff skipped for room ${savedRoom.id}: ${qErr}`);
            });
        }

        // Step B: Initialize Room Playback BEFORE stopping Personal playback
        if (!shouldPlay) {
          try {
            await this.roomsPlaybackService.handoffPausedPlayback(savedRoom.id, creatorId, {
              trackId: targetTrackId,
              provider,
              externalId,
              seekPositionMs: positionMs,
              title: dto.handoff?.title,
              artistName: dto.handoff?.artistName,
              albumTitle: dto.handoff?.albumTitle,
              coverUrl: dto.handoff?.coverUrl,
              durationMs: dto.handoff?.durationMs,
            });
            if (this.personalPlaybackService && personal?.isPlaying) {
              await this.personalPlaybackService.stopPlayback(creatorId).catch(() => {});
            }
            handoffResult = { status: 'paused', basePositionMs: positionMs };
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(`Paused handoff failed for room ${savedRoom.id}: ${msg}`);
            handoffResult = { status: 'failed', error: msg };
          }
        } else {
          try {
            await this.roomsPlaybackService.startPlayback(savedRoom.id, creatorId, {
              trackId: targetTrackId,
              provider,
              externalId,
              seekPositionMs: positionMs,
              title: dto.handoff?.title,
              artistName: dto.handoff?.artistName,
              albumTitle: dto.handoff?.albumTitle,
              coverUrl: dto.handoff?.coverUrl,
              durationMs: dto.handoff?.durationMs,
            });
            // Room stream is now live: cleanly stop Personal FFmpeg without duplicate streams
            if (this.personalPlaybackService) {
              await this.personalPlaybackService.stopPlayback(creatorId).catch(() => {});
            }
            handoffResult = { status: 'playing', basePositionMs: positionMs };
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(
              `Playing handoff failed for room ${savedRoom.id}: ${msg}. Preserving personal playback.`,
            );
            handoffResult = { status: 'failed', error: msg };
          }
        }
      }
    }

    const hydrated = await this.roomRepository.findOne({
      where: { id: savedRoom.id },
      relations: [
        'owner',
        'owner.profile',
        'host',
        'host.profile',
        'playback',
        'playback.track',
        'playback.track.artist',
        'playback.track.album',
        'members',
        'members.user',
        'members.user.profile',
      ],
    });

    const resultRoom = hydrated || savedRoom;
    (resultRoom as any).handoffResult = handoffResult;
    return this.attachInviteUrl(resultRoom);
  }

  /**
   * Retrieves a room by its unique UUID, optionally including relations.
   */
  public async getRoomById(id: string): Promise<Room> {
    const room = await this.roomRepository.findOne({
      where: { id },
      relations: [
        'owner',
        'owner.profile',
        'host',
        'host.profile',
        'playback',
        'playback.track',
        'playback.track.artist',
        'playback.track.album',
        'members',
        'members.user',
        'members.user.profile',
      ],
    });

    if (!room) {
      throw new NotFoundException(`Room with ID ${id} not found`);
    }

    return this.attachInviteUrl(room);
  }

  /**
   * Retrieves a Jam by ID only if the requesting user is owner, host, or an active member.
   */
  public async getRoomForMember(id: string, userId: string): Promise<Room> {
    const room = await this.getRoomById(id);
    const isParticipant =
      room.ownerId === userId ||
      room.hostId === userId ||
      Boolean(room.members?.some((m) => m.userId === userId));

    if (!isParticipant) {
      throw new ForbiddenException('This Jam is private. Join using an invite link or code.');
    }

    return room;
  }

  /**
   * Checks whether a user is authorized to connect to a Jam's WebSocket session.
   */
  public async isUserParticipant(roomId: string, userId: string): Promise<boolean> {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      select: ['id', 'ownerId', 'hostId', 'status'],
    });
    if (!room || room.status === RoomStatus.Closed) {
      return false;
    }
    if (room.ownerId === userId || room.hostId === userId) {
      return true;
    }
    const member = await this.memberRepository.findOne({
      where: { roomId, userId },
      select: ['id'],
    });
    return Boolean(member);
  }

  /**
   * Retrieves the user's current active or idle Jam based on active membership.
   * Respects explicit Leave Jam (removal from room_members) without re-attaching owner/host.
   */
  public async getUserActiveRoom(userId: string): Promise<Room | null> {
    const membership = await this.memberRepository.findOne({
      where: { userId },
      relations: ['room'],
      order: { lastSeenAt: 'DESC' },
    });

    if (membership?.room && membership.room.status !== RoomStatus.Closed) {
      return this.getRoomById(membership.room.id);
    }

    return null;
  }

  /**
   * Public room directory is disabled; returns only the authenticated caller's active Jam (if any).
   */
  public async getActiveRooms(_options?: {
    isPrivate?: boolean;
    limit?: number;
    offset?: number;
  }, userId?: string): Promise<Room[]> {
    if (!userId) {
      return [];
    }
    const active = await this.getUserActiveRoom(userId);
    return active ? [active] : [];
  }

  private readonly joinLocks = new Map<string, Promise<unknown>>();
  private readonly failedInviteAttempts = new Map<string, number[]>();

  private assertInviteAttemptAllowed(userId: string): void {
    const now = Date.now();
    const recent = (this.failedInviteAttempts.get(userId) ?? []).filter(
      (ts) => now - ts < INVITE_FAILURE_WINDOW_MS,
    );
    if (recent.length >= MAX_FAILED_INVITE_ATTEMPTS) {
      throw new HttpException(
        'Too many invalid invite attempts. Please wait a minute and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.failedInviteAttempts.set(userId, recent);
  }

  private recordFailedInviteAttempt(userId: string): void {
    const now = Date.now();
    const recent = (this.failedInviteAttempts.get(userId) ?? []).filter(
      (ts) => now - ts < INVITE_FAILURE_WINDOW_MS,
    );
    recent.push(now);
    this.failedInviteAttempts.set(userId, recent);
  }

  private clearFailedInviteAttempts(userId: string): void {
    this.failedInviteAttempts.delete(userId);
  }

  private async runWithJoinLock<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.joinLocks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.joinLocks.set(roomId, next);
    try {
      await prev;
      return await task();
    } finally {
      release();
      if (this.joinLocks.get(roomId) === next) {
        this.joinLocks.delete(roomId);
      }
    }
  }

  /**
   * Joins a private Jam using a non-guessable invite code.
   */
  public async joinByInviteCode(inviteCode: string, userId: string): Promise<Room> {
    this.assertInviteAttemptAllowed(userId);
    const cleanCode = (inviteCode || '').trim();
    if (!cleanCode) {
      throw new BadRequestException('Invite code is required');
    }

    const room = await this.roomRepository.findOne({
      where: { inviteCode: cleanCode },
      select: ['id', 'status', 'inviteExpiresAt', 'inviteCode'],
    });

    if (!room) {
      this.recordFailedInviteAttempt(userId);
      throw new NotFoundException('Invalid Jam invite code');
    }

    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('This Jam has ended');
    }

    this.clearFailedInviteAttempts(userId);
    return this.joinRoom(room.id, userId, cleanCode);
  }

  /**
   * Registers or refreshes a participant in a private Jam (max 2 participants, invite-gated for guests).
   * Handles reconnects idempotently without creating duplicate participant rows.
   */
  public async joinRoom(roomId: string, userId: string, inviteCode?: string): Promise<Room> {
    return this.runWithJoinLock(roomId, async () => {
      const room = await this.getRoomById(roomId);
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot join an ended Jam');
      }

      const existingMember = await this.memberRepository.findOne({
        where: { roomId, userId },
      });

      const isPrivileged = room.ownerId === userId || room.hostId === userId;

      if (!existingMember && !isPrivileged) {
        const cleanInvite = (inviteCode || '').trim();
        if (!cleanInvite || cleanInvite !== room.inviteCode) {
          throw new ForbiddenException('This Jam is private. A valid invite code is required.');
        }

        if (room.inviteExpiresAt && new Date(room.inviteExpiresAt).getTime() <= Date.now()) {
          throw new BadRequestException('This Jam invite has expired.');
        }
      }

      if (!existingMember) {
        const capacity = Math.min(room.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
        const currentCount = await this.memberRepository.count({ where: { roomId } });
        if (currentCount >= capacity) {
          throw new ConflictException('This Jam is full (maximum 2 participants)');
        }

        const role =
          room.ownerId === userId
            ? RoomRole.Owner
            : room.hostId === userId
              ? RoomRole.Host
              : RoomRole.Listener;

        const member = this.memberRepository.create({
          roomId,
          userId,
          role,
          optInHandover: isPrivileged,
          lastSeenAt: new Date(),
        });
        await this.memberRepository.save(member);
      } else {
        existingMember.lastSeenAt = new Date();
        await this.memberRepository.save(existingMember);
      }

      if (room.hostId === userId && this.watchdogService) {
        await this.watchdogService.onHostReconnected(roomId, userId);
      }

      const updated = await this.getRoomById(roomId);
      this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.MembersUpdated, {
        roomId,
        members: updated.members,
      });
      return updated;
    });
  }

  /**
   * Removes only the acting user from a Jam without closing it or affecting personal data.
   */
  public async leaveRoom(
    roomId: string,
    userId: string,
  ): Promise<{ left: boolean; roomId: string }> {
    const room = await this.roomRepository.findOne({ where: { id: roomId } });
    if (!room) {
      throw new NotFoundException(`Room with ID ${roomId} not found`);
    }

    const existing = await this.memberRepository.findOne({
      where: { roomId, userId },
    });
    if (existing) {
      await this.memberRepository.remove(existing);
    }

    if (room.hostId === userId && room.status === RoomStatus.Active && this.watchdogService) {
      void this.watchdogService.onHostDisconnected(roomId, userId);
    }

    this.wsBroadcaster?.disconnectUserFromRoom(roomId, userId, WsCloseCode.Normal, 'Left Jam');
    this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.UserLeft, { roomId, userId });
    const updated = await this.getRoomById(roomId).catch(() => null);
    if (updated) {
      this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.MembersUpdated, {
        roomId,
        members: updated.members,
      });
    }

    this.logger.log(`User ${userId} left Jam ${roomId} (status remains ${room.status})`);
    return { left: true, roomId };
  }

  /**
   * Regenerates the invite code and resets expiration (Host/Owner only).
   */
  public async regenerateInvite(
    roomId: string,
    actingUserId: string,
    ttlSec: number = DEFAULT_INVITE_TTL_SEC,
  ): Promise<Room> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Jam host can manage invites');
    }
    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('Cannot regenerate invite for an ended Jam');
    }

    room.inviteCode = await this.generateUniqueInviteCode();
    room.inviteExpiresAt = new Date(Date.now() + ttlSec * 1000);
    room.version += 1;
    await this.roomRepository.save(room);
    return this.getRoomById(roomId);
  }

  /**
   * Removes a Guest participant from the Jam (Host/Owner only).
   */
  public async removeMember(
    roomId: string,
    actingUserId: string,
    targetUserId: string,
  ): Promise<Room> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Jam host can remove participants');
    }
    if (targetUserId === actingUserId || targetUserId === room.ownerId) {
      throw new BadRequestException('Use End Jam to close your own Jam session');
    }

    const member = await this.memberRepository.findOne({
      where: { roomId, userId: targetUserId },
    });
    if (!member) {
      throw new NotFoundException('Participant is not in this Jam');
    }

    await this.memberRepository.remove(member);

    this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.MemberRemoved, {
      roomId,
      userId: targetUserId,
      removedBy: actingUserId,
    });
    this.wsBroadcaster?.disconnectUserFromRoom(
      roomId,
      targetUserId,
      WsCloseCode.Banned,
      'Removed from Jam by host',
    );

    const updated = await this.getRoomById(roomId);
    this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.MembersUpdated, {
      roomId,
      members: updated.members,
    });
    return updated;
  }

  /**
   * Checks whether a room is currently active.
   */
  public async isRoomActive(id: string): Promise<boolean> {
    const room = await this.roomRepository.findOne({
      where: { id },
      select: ['id', 'status'],
    });
    return !!room && room.status === RoomStatus.Active;
  }

  /**
   * Ends a Jam session. Only the immutable Jam owner is permitted to end it.
   * Stops active stream and notifies connected participants without touching personal data.
   */
  public async closeRoom(roomId: string, actingUserId: string): Promise<Room> {
    const room = await this.getRoomById(roomId);

    if (room.ownerId !== actingUserId) {
      throw new ForbiddenException('Only the Jam host can end the Jam');
    }

    if (room.status === RoomStatus.Closed) {
      return room;
    }

    room.status = RoomStatus.Closed;
    room.version += 1;
    const updated = await this.roomRepository.save(room);

    // Stop any active audio stream cleanly
    this.audioService?.stopStream(roomId);

    // Cancel any active watchdog timers for this Jam
    if (this.watchdogService) {
      this.watchdogService.cancelWatchdogTimer(roomId);
    }

    // Remove memberships so neither Host nor Guest stays attached to an ended Jam
    if (typeof this.memberRepository.delete === 'function') {
      await this.memberRepository.delete({ roomId }).catch(() => {});
    }

    this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.RoomEnded, {
      roomId,
      endedBy: actingUserId,
    });
    this.wsBroadcaster?.closeRoomSockets(roomId, WsCloseCode.Normal, 'Jam ended by host');

    return updated;
  }

  /**
   * Delegates host role to a target member.
   * Concurrency-safe CAS query verifying caller is host or owner and version matches.
   */
  public async transferHostTo(
    roomId: string,
    actingUserId: string,
    targetUserId: string,
  ): Promise<Room> {
    const room = await this.getRoomById(roomId);

    if (room.status !== RoomStatus.Active) {
      throw new BadRequestException('Cannot transfer host in an inactive room');
    }

    // Permission check: only current host or room owner can delegate host
    if (room.hostId !== actingUserId && room.ownerId !== actingUserId) {
      throw new ForbiddenException('Only the current host or room owner can transfer host duties');
    }

    if (room.hostId === targetUserId) {
      return room;
    }

    // Target must be a member of the room
    const targetMember = await this.memberRepository.findOne({
      where: { roomId, userId: targetUserId },
    });
    if (!targetMember) {
      throw new BadRequestException('Target user is not a member of this room');
    }

    // Atomic SQL CAS update as specified in M3_ARCHITECTURE_CONTRACTS.md § 4.3
    const updateResult = await this.dataSource.query(
      `UPDATE rooms
       SET host_id = $1, host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND (host_id = $3 OR owner_id = $3) AND version = $4
       RETURNING id, host_id, version, status`,
      [targetUserId, roomId, actingUserId, room.version],
    );

    const affected = Array.isArray(updateResult) && updateResult.length > 0 ? updateResult[0] : null;
    if (!affected) {
      throw new ConflictException('Host transfer failed due to concurrent modification');
    }

    // Cancel watchdog timer since host is now actively assigned
    if (this.watchdogService) {
      this.watchdogService.cancelWatchdogTimer(roomId);
    }

    this.logger.log(
      `Room ${roomId} host transferred from ${room.hostId} to ${targetUserId} by ${actingUserId} (version ${affected.version})`,
    );

    return this.getRoomById(roomId);
  }

  /**
   * Atomically reclaims host privileges for the immutable room owner.
   * Always succeeds regardless of who current host is, resetting disconnect status and incrementing version.
   */
  public async reclaimHost(roomId: string, ownerId: string): Promise<Room> {
    const room = await this.getRoomById(roomId);

    if (room.ownerId !== ownerId) {
      throw new ForbiddenException('Only the room owner can reclaim host privileges');
    }

    if (room.status !== RoomStatus.Active) {
      throw new BadRequestException('Cannot reclaim host in an inactive room');
    }

    // Atomic SQL update as specified in M3_ARCHITECTURE_CONTRACTS.md § 4.3
    const updateResult = await this.dataSource.query(
      `UPDATE rooms
       SET host_id = owner_id, host_disconnected_at = NULL, version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND owner_id = $2
       RETURNING id, host_id, version, status`,
      [roomId, ownerId],
    );

    const affected = Array.isArray(updateResult) && updateResult.length > 0 ? updateResult[0] : null;
    if (!affected) {
      throw new BadRequestException('Failed to reclaim host role');
    }

    // Cancel watchdog timer
    if (this.watchdogService) {
      this.watchdogService.cancelWatchdogTimer(roomId);
    }

    this.logger.log(
      `Room ${roomId} host reclaimed by owner ${ownerId} (new version ${affected.version})`,
    );

    return this.getRoomById(roomId);
  }

  /**
   * Helper to generate a collision-free, non-guessable Jam invite code (~73.6 bits entropy)
   * using unambiguous characters (excluding 0, O, 1, I, l).
   */
  private generateCandidateInviteCode(length = INVITE_CODE_LENGTH): string {
    let out = '';
    for (let i = 0; i < length; i++) {
      out += INVITE_CODE_ALPHABET[crypto.randomInt(INVITE_CODE_ALPHABET.length)];
    }
    return out;
  }

  private async generateUniqueInviteCode(): Promise<string> {
    for (let attempts = 0; attempts < 10; attempts++) {
      const code = this.generateCandidateInviteCode(INVITE_CODE_LENGTH);
      const existing = await this.roomRepository.findOne({
        where: { inviteCode: code },
        select: ['id'],
      });
      if (!existing) {
        return code;
      }
    }
    return this.generateCandidateInviteCode(20);
  }
}
