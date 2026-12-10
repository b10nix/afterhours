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
  RoomJoinRequest,
  RoomJoinRequestStatus,
  RoomMember,
  RoomPlayback,
  RoomRole,
  RoomStatus,
} from '../../database/entities';
import { CreateRoomDto } from '../dto/create-room.dto';
import { QueueService } from '../../queue/queue.service';
import { RedisCacheService } from '../../providers/cache/redis-cache.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { WsCloseCode, WsEvent } from '../gateway/ws-types';
import { HostWatchdogService } from './host-watchdog.service';
import { PersonalPlaybackService } from './personal-playback.service';
import { RoomsPlaybackService } from './rooms-playback.service';
import { tryBuildTelegramJamInviteUrl } from './telegram-invite-link.service';
import {
  normalizeTwinCode,
  normalizeTwinPhrase,
  TwinCodeGenerator,
  TwinCodeTheme,
  validateCustomTwinPhrase,
} from './twin-code.generator';

export const JAM_MAX_PARTICIPANTS = 2;
export const DEFAULT_INVITE_TTL_SEC = 86400; // 24 hours
// Legacy alphabet constant retained solely for backwards reference; active generation uses 48-bit wordlists.
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const INVITE_CODE_LENGTH = 15;
const INVITE_FAILURE_WINDOW_SEC = 60;
const INVITE_FAILURE_WINDOW_MS = INVITE_FAILURE_WINDOW_SEC * 1000;
const MAX_FAILED_INVITE_ATTEMPTS = 10;
const MAX_FAILED_INVITE_IP_ATTEMPTS = 20;
const JOIN_REQUEST_TTL_MS = 120_000;
const JOIN_REQUEST_REJECTION_COOLDOWN_MS = 60_000;
const MAX_PENDING_JOIN_REQUESTS_PER_ROOM = 10;
export const INVALID_TWIN_CODE_MESSAGE = 'Invalid or unavailable Twin code';

export interface PendingJoinTwinResponse {
  joinStatus: 'pending_approval';
  requestId: string;
  roomId: string;
  expiresAt: string;
}

export interface JoinRequestStatusSnapshot {
  requestId: string;
  roomId: string;
  status: RoomJoinRequestStatus;
  expiresAt: string;
  room?: Room;
}

export type JoinTwinResult = Room | PendingJoinTwinResponse;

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
    @Optional()
    private readonly twinCodeGenerator: TwinCodeGenerator = new TwinCodeGenerator(),
    @Optional()
    @InjectRepository(RoomJoinRequest)
    private readonly joinRequestRepository?: Repository<RoomJoinRequest>,
    @Optional()
    private readonly redisCache?: RedisCacheService,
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
    const ttlSec = dto.inviteTtlSec ?? DEFAULT_INVITE_TTL_SEC;
    const inviteExpiresAt = new Date(Date.now() + ttlSec * 1000);
    const jamTitle = (dto.title || '').trim() || 'Twin Session';
    const hasCustomCode = Boolean(dto.customCode && dto.customCode.trim().length > 0);
    const theme: TwinCodeTheme = dto.codeTheme ?? 'mixed';

    const saveTransaction = async (inviteCode: string, isCustomInvite: boolean) =>
      this.dataSource.transaction(async (manager) => {
        const room = manager.create(Room, {
          ownerId: creatorId,
          hostId: creatorId,
          title: jamTitle,
          inviteCode,
          isCustomInvite,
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

    let savedRoom!: Room;
    if (hasCustomCode) {
      const validated = validateCustomTwinPhrase(dto.customCode!);
      const hyphenated = normalizeTwinPhrase(dto.customCode!);
      savedRoom = await this.runWithJoinLock(`custom_create:${validated.normalized}`, async () => {
        const candidateKeys = Array.from(new Set([validated.normalized, hyphenated].filter(Boolean)));
        for (const candidate of candidateKeys) {
          const existing = await this.roomRepository.findOne({
            where: { inviteCode: candidate },
            select: ['id'],
          });
          if (existing) {
            throw new ConflictException('This Twin phrase is already taken. Try another variation.');
          }
        }
        try {
          return await saveTransaction(validated.normalized, true);
        } catch (err: any) {
          if (err?.code === '23505') {
            throw new ConflictException('This Twin phrase is already taken. Try another variation.');
          }
          throw err;
        }
      });
    } else {
      let created: Room | null = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const inviteCode = await this.generateUniqueInviteCode(theme);
        try {
          created = await saveTransaction(inviteCode, false);
          break;
        } catch (err: any) {
          if (err?.code === '23505') {
            continue;
          }
          throw err;
        }
      }
      if (!created) {
        throw new ConflictException('Unable to allocate a unique Twin phrase. Please try again.');
      }
      savedRoom = created;
    }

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
            // Room stream is now live: stop Personal playback unless client deferred stop for seamless cutover
            if (this.personalPlaybackService && dto.handoff?.deferPersonalStop !== true) {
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
  private readonly probeLocks = new Map<string, Promise<unknown>>();
  private readonly failedUserInviteAttempts = new Map<string, number[]>();
  private readonly failedIpInviteAttempts = new Map<string, number[]>();

  private normalizeSourceIp(sourceIp?: string): string | undefined {
    const trimmed = (sourceIp ?? '').trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private async runWithProbeLockKey<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.probeLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.probeLocks.set(lockKey, next);
    try {
      await prev;
      return await task();
    } finally {
      release();
      if (this.probeLocks.get(lockKey) === next) {
        this.probeLocks.delete(lockKey);
      }
    }
  }

  private async runWithProbeLocks<T>(
    userId: string,
    sourceIp: string | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    const cleanIp = this.normalizeSourceIp(sourceIp);
    const keys = Array.from(
      new Set([`user:${userId}`, ...(cleanIp ? [`ip:${cleanIp}`] : [])]),
    ).sort();

    const runAt = (index: number): Promise<T> => {
      if (index >= keys.length) {
        return task();
      }
      return this.runWithProbeLockKey(keys[index], () => runAt(index + 1));
    };

    return runAt(0);
  }

  private getActiveRecentFailures(
    store: Map<string, number[]>,
    key: string,
    now: number,
  ): number[] {
    const recent = (store.get(key) ?? []).filter((ts) => now - ts < INVITE_FAILURE_WINDOW_MS);
    if (recent.length > 0) {
      store.set(key, recent);
    } else {
      store.delete(key);
    }
    return recent;
  }

  private async assertInviteAttemptAllowed(userId: string, sourceIp?: string): Promise<void> {
    const now = Date.now();
    const recentUser = this.getActiveRecentFailures(this.failedUserInviteAttempts, userId, now);
    if (recentUser.length >= MAX_FAILED_INVITE_ATTEMPTS) {
      throw new HttpException(
        'Too many invalid invite attempts. Please wait a minute and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const cleanIp = this.normalizeSourceIp(sourceIp);
    if (cleanIp) {
      const recentIp = this.getActiveRecentFailures(this.failedIpInviteAttempts, cleanIp, now);
      if (recentIp.length >= MAX_FAILED_INVITE_IP_ATTEMPTS) {
        throw new HttpException(
          'Too many invalid invite attempts from this network. Please wait a minute and try again.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    if (this.redisCache && typeof (this.redisCache as any).get === 'function') {
      const redisUserCount = Number(
        (await this.redisCache.get<number>(`twin_invite_fail:user:${userId}`).catch(() => 0)) ?? 0,
      );
      if (redisUserCount >= MAX_FAILED_INVITE_ATTEMPTS) {
        throw new HttpException(
          'Too many invalid invite attempts. Please wait a minute and try again.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (cleanIp) {
        const redisIpCount = Number(
          (await this.redisCache.get<number>(`twin_invite_fail:ip:${cleanIp}`).catch(() => 0)) ?? 0,
        );
        if (redisIpCount >= MAX_FAILED_INVITE_IP_ATTEMPTS) {
          throw new HttpException(
            'Too many invalid invite attempts from this network. Please wait a minute and try again.',
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      }
    }
  }

  private async recordFailedInviteAttempt(userId: string, sourceIp?: string): Promise<void> {
    const now = Date.now();
    const recentUser = this.getActiveRecentFailures(this.failedUserInviteAttempts, userId, now);
    recentUser.push(now);
    this.failedUserInviteAttempts.set(userId, recentUser);

    const cleanIp = this.normalizeSourceIp(sourceIp);
    if (cleanIp) {
      const recentIp = this.getActiveRecentFailures(this.failedIpInviteAttempts, cleanIp, now);
      recentIp.push(now);
      this.failedIpInviteAttempts.set(cleanIp, recentIp);
    }

    if (this.redisCache) {
      await this.redisCache
        .incrementWindow(`twin_invite_fail:user:${userId}`, INVITE_FAILURE_WINDOW_SEC)
        .catch(() => null);
      if (cleanIp) {
        await this.redisCache
          .incrementWindow(`twin_invite_fail:ip:${cleanIp}`, INVITE_FAILURE_WINDOW_SEC)
          .catch(() => null);
      }
    }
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

  private matchesInviteCandidate(provided: string, stored: string): boolean {
    const cleanInput = (provided || '').trim();
    if (!cleanInput || !stored) {
      return false;
    }
    if (cleanInput === stored) {
      return true;
    }
    const phraseInput = normalizeTwinPhrase(cleanInput);
    const phraseStored = normalizeTwinPhrase(stored);
    if (phraseInput && phraseStored && phraseInput === phraseStored) {
      return true;
    }
    const compactInput = normalizeTwinCode(cleanInput);
    const compactStored = normalizeTwinCode(stored);
    return Boolean(compactInput && compactStored && compactInput === compactStored);
  }

  private async handleCustomInviteJoinRequest(
    room: Room,
    userId: string,
  ): Promise<PendingJoinTwinResponse> {
    if (!this.joinRequestRepository) {
      throw new ForbiddenException('Host approval verification is required for custom Twin phrases.');
    }

    const now = Date.now();
    const existingPending = await this.joinRequestRepository.findOne({
      where: {
        roomId: room.id,
        requesterUserId: userId,
        status: RoomJoinRequestStatus.Pending,
      },
      order: { createdAt: 'DESC' },
    });

    if (existingPending) {
      if (new Date(existingPending.expiresAt).getTime() > now) {
        return {
          joinStatus: 'pending_approval',
          requestId: existingPending.id,
          roomId: room.id,
          expiresAt: new Date(existingPending.expiresAt).toISOString(),
        };
      }
      existingPending.status = RoomJoinRequestStatus.Expired;
      await this.joinRequestRepository.save(existingPending).catch(() => {});
    }

    const recentRejected = await this.joinRequestRepository.findOne({
      where: {
        roomId: room.id,
        requesterUserId: userId,
        status: RoomJoinRequestStatus.Rejected,
      },
      order: { createdAt: 'DESC' },
    });
    if (
      recentRejected?.cooldownUntil &&
      new Date(recentRejected.cooldownUntil).getTime() > now
    ) {
      throw new HttpException(
        'Your request to join this Twin was declined. Please wait before trying again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const pendingCount = await this.joinRequestRepository.count({
      where: {
        roomId: room.id,
        status: RoomJoinRequestStatus.Pending,
      },
    });
    if (pendingCount >= MAX_PENDING_JOIN_REQUESTS_PER_ROOM) {
      throw new HttpException(
        'Too many pending join requests for this Twin session.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const expiresAt = new Date(now + JOIN_REQUEST_TTL_MS);
    let savedRequest: RoomJoinRequest;
    try {
      const entity = this.joinRequestRepository.create({
        roomId: room.id,
        requesterUserId: userId,
        status: RoomJoinRequestStatus.Pending,
        expiresAt,
      });
      savedRequest = await this.joinRequestRepository.save(entity);
    } catch (err: any) {
      if (err?.code === '23505') {
        const concurrentPending = await this.joinRequestRepository.findOne({
          where: {
            roomId: room.id,
            requesterUserId: userId,
            status: RoomJoinRequestStatus.Pending,
          },
          order: { createdAt: 'DESC' },
        });
        if (concurrentPending) {
          return {
            joinStatus: 'pending_approval',
            requestId: concurrentPending.id,
            roomId: room.id,
            expiresAt: new Date(concurrentPending.expiresAt).toISOString(),
          };
        }
      }
      throw err;
    }

    const pendingTargetUserId = room.hostId || room.ownerId;
    if (pendingTargetUserId) {
      this.wsBroadcaster?.sendSystemToUser?.(
        room.id,
        pendingTargetUserId,
        WsEvent.JoinRequestPending,
        {
          roomId: room.id,
          request: {
            id: savedRequest.id,
            requesterUserId: savedRequest.requesterUserId,
            status: savedRequest.status,
            createdAt: savedRequest.createdAt,
            expiresAt: savedRequest.expiresAt,
          },
        },
      );
    }

    return {
      joinStatus: 'pending_approval',
      requestId: savedRequest.id,
      roomId: room.id,
      expiresAt: new Date(savedRequest.expiresAt).toISOString(),
    };
  }

  private async admitParticipant(
    room: Room,
    userId: string,
    preloadedExistingMember?: RoomMember | null,
  ): Promise<Room> {
    const existingMember =
      preloadedExistingMember !== undefined
        ? preloadedExistingMember
        : await this.memberRepository.findOne({
            where: { roomId: room.id, userId },
          });
    const isPrivileged = room.ownerId === userId || room.hostId === userId;

    if (!existingMember) {
      const capacity = Math.min(room.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
      const currentCount = await this.memberRepository.count({ where: { roomId: room.id } });
      if (currentCount >= capacity) {
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const role =
        room.ownerId === userId
          ? RoomRole.Owner
          : room.hostId === userId
            ? RoomRole.Host
            : RoomRole.Listener;

      const member = this.memberRepository.create({
        roomId: room.id,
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
      await this.watchdogService.onHostReconnected(room.id, userId);
    }

    const updated = await this.getRoomById(room.id);
    this.wsBroadcaster?.broadcastSystem(room.id, WsEvent.MembersUpdated, {
      roomId: room.id,
      members: updated.members,
    });
    return updated;
  }

  /**
   * Joins a private Twin using a meaningful Twin phrase or legacy invite code.
   * Auto-generated 48-bit phrases admit directly; custom phrases require host approval.
   */
  public async joinByInviteCode(
    inviteCode: string,
    userId: string,
    sourceIp?: string,
  ): Promise<JoinTwinResult> {
    const cleanCode = (inviteCode || '').trim();
    if (!cleanCode) {
      throw new BadRequestException('Twin code is required');
    }

    const validated = await this.runWithProbeLocks(userId, sourceIp, async () => {
      await this.assertInviteAttemptAllowed(userId, sourceIp);

      const candidates = Array.from(
        new Set([cleanCode, normalizeTwinPhrase(cleanCode), normalizeTwinCode(cleanCode)].filter(Boolean)),
      );

      let room: Room | null = null;
      for (const candidate of candidates) {
        room = await this.roomRepository.findOne({
          where: { inviteCode: candidate },
          select: ['id', 'ownerId', 'hostId', 'status', 'inviteExpiresAt', 'inviteCode', 'isCustomInvite', 'maxMembers'],
        });
        if (room) break;
      }

      if (!room || room.status === RoomStatus.Closed) {
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const existingMember = await this.memberRepository.findOne({
        where: { roomId: room.id, userId },
      });
      const isPrivileged = room.ownerId === userId || room.hostId === userId;

      if (!existingMember && !isPrivileged) {
        if (room.inviteExpiresAt && new Date(room.inviteExpiresAt).getTime() <= Date.now()) {
          await this.recordFailedInviteAttempt(userId, sourceIp);
          throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
        }
        const capacity = Math.min(room.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
        const currentCount = await this.memberRepository.count({ where: { roomId: room.id } });
        if (currentCount >= capacity) {
          await this.recordFailedInviteAttempt(userId, sourceIp);
          throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
        }
      }

      return { room, existingMember, isPrivileged };
    });

    return this.runWithJoinLock(validated.room.id, async () => {
      const freshRoom = await this.getRoomById(validated.room.id).catch(() => null);
      if (!freshRoom || freshRoom.status === RoomStatus.Closed) {
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const existingMember = await this.memberRepository.findOne({
        where: { roomId: freshRoom.id, userId },
      });
      const isPrivileged = freshRoom.ownerId === userId || freshRoom.hostId === userId;

      if (!existingMember && !isPrivileged) {
        const capacity = Math.min(freshRoom.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
        const currentCount = await this.memberRepository.count({ where: { roomId: freshRoom.id } });
        if (currentCount >= capacity) {
          throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
        }
        if (freshRoom.isCustomInvite) {
          return this.handleCustomInviteJoinRequest(freshRoom, userId);
        }
      }

      return this.admitParticipant(freshRoom, userId, existingMember);
    });
  }

  /**
   * Registers or refreshes a participant in a private Twin (max 2 participants, invite-gated for guests).
   * Handles reconnects idempotently without creating duplicate participant rows.
   */
  public async joinRoom(
    roomId: string,
    userId: string,
    inviteCode?: string,
    sourceIp?: string,
  ): Promise<JoinTwinResult> {
    const check = await this.runWithProbeLocks(userId, sourceIp, async () => {
      const room = await this.getRoomById(roomId).catch(() => null);
      if (!room) {
        await this.assertInviteAttemptAllowed(userId, sourceIp);
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const existingMember = await this.memberRepository.findOne({
        where: { roomId, userId },
      });
      const isPrivileged = room.ownerId === userId || room.hostId === userId;

      if (existingMember || isPrivileged) {
        if (room.status === RoomStatus.Closed) {
          throw new BadRequestException('Cannot join an ended Jam');
        }
        return { room, existingMember, isPrivileged };
      }

      await this.assertInviteAttemptAllowed(userId, sourceIp);

      if (room.status === RoomStatus.Closed) {
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      if (!this.matchesInviteCandidate(inviteCode || '', room.inviteCode)) {
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      if (room.inviteExpiresAt && new Date(room.inviteExpiresAt).getTime() <= Date.now()) {
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const capacity = Math.min(room.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
      const currentCount = await this.memberRepository.count({ where: { roomId } });
      if (currentCount >= capacity) {
        await this.recordFailedInviteAttempt(userId, sourceIp);
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      return { room, existingMember: null, isPrivileged: false };
    });

    return this.runWithJoinLock(roomId, async () => {
      const freshRoom = await this.getRoomById(roomId).catch(() => null);
      if (!freshRoom) {
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const existingMember =
        check.existingMember !== null && check.existingMember !== undefined
          ? check.existingMember
          : await this.memberRepository.findOne({
              where: { roomId, userId },
            });
      const isPrivileged = freshRoom.ownerId === userId || freshRoom.hostId === userId;

      if (existingMember || isPrivileged) {
        if (freshRoom.status === RoomStatus.Closed) {
          throw new BadRequestException('Cannot join an ended Jam');
        }
        return this.admitParticipant(freshRoom, userId, existingMember);
      }

      if (freshRoom.status === RoomStatus.Closed) {
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      const capacity = Math.min(freshRoom.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
      const currentCount = await this.memberRepository.count({ where: { roomId } });
      if (currentCount >= capacity) {
        throw new NotFoundException(INVALID_TWIN_CODE_MESSAGE);
      }

      if (freshRoom.isCustomInvite) {
        return this.handleCustomInviteJoinRequest(freshRoom, userId);
      }

      return this.admitParticipant(freshRoom, userId, null);
    });
  }

  public async getJoinRequests(roomId: string, actingUserId: string): Promise<RoomJoinRequest[]> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Twin host can view join requests');
    }
    if (!this.joinRequestRepository) {
      return [];
    }

    const pending = await this.joinRequestRepository.find({
      where: { roomId, status: RoomJoinRequestStatus.Pending },
      relations: ['requester', 'requester.profile'],
      order: { createdAt: 'ASC' },
    });

    const now = Date.now();
    const active: RoomJoinRequest[] = [];
    for (const req of pending) {
      if (new Date(req.expiresAt).getTime() <= now) {
        req.status = RoomJoinRequestStatus.Expired;
        await this.joinRequestRepository.save(req).catch(() => {});
      } else {
        active.push(req);
      }
    }
    return active;
  }

  public async approveJoinRequest(
    roomId: string,
    requestId: string,
    actingUserId: string,
  ): Promise<RoomJoinRequest> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Twin host can approve join requests');
    }
    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('Cannot approve join requests for an ended Twin');
    }
    if (room.inviteExpiresAt && new Date(room.inviteExpiresAt).getTime() <= Date.now()) {
      throw new BadRequestException('This Twin invite has expired');
    }
    if (!this.joinRequestRepository) {
      throw new ConflictException('Join request store is unavailable');
    }

    return this.runWithJoinLock(roomId, async () => {
      const joinReq = await this.joinRequestRepository!.findOne({
        where: { id: requestId, roomId },
      });
      if (!joinReq) {
        throw new NotFoundException('Join request not found');
      }
      if (joinReq.status !== RoomJoinRequestStatus.Pending) {
        throw new ConflictException('This join request is no longer pending');
      }
      if (new Date(joinReq.expiresAt).getTime() <= Date.now()) {
        joinReq.status = RoomJoinRequestStatus.Expired;
        await this.joinRequestRepository!.save(joinReq).catch(() => {});
        throw new BadRequestException('Join request has expired');
      }

      const savedRequest = await this.dataSource.transaction(async (manager) => {
        const freshRoom = await manager.findOne(Room, { where: { id: roomId } });
        if (!freshRoom || freshRoom.status === RoomStatus.Closed) {
          throw new BadRequestException('Cannot approve join requests for an ended Twin');
        }

        const existingMember = await manager.findOne(RoomMember, {
          where: { roomId, userId: joinReq.requesterUserId },
        });
        if (!existingMember) {
          const capacity = Math.min(freshRoom.maxMembers || JAM_MAX_PARTICIPANTS, JAM_MAX_PARTICIPANTS);
          const count = await manager.count(RoomMember, { where: { roomId } });
          if (count >= capacity) {
            throw new ConflictException('This Twin session is already full');
          }
          const member = manager.create(RoomMember, {
            roomId,
            userId: joinReq.requesterUserId,
            role: RoomRole.Listener,
            optInHandover: false,
            joinedAt: new Date(),
            lastSeenAt: new Date(),
          });
          await manager.save(RoomMember, member);
        }

        joinReq.status = RoomJoinRequestStatus.Approved;
        joinReq.decidedByUserId = actingUserId;
        joinReq.decidedAt = new Date();
        return manager.save(RoomJoinRequest, joinReq);
      });

      const updatedRoom = await this.getRoomById(roomId);
      this.wsBroadcaster?.broadcastSystem(roomId, WsEvent.MembersUpdated, {
        roomId,
        members: updatedRoom.members,
      });
      const resolvedTargetUserId = room.hostId || room.ownerId;
      if (resolvedTargetUserId) {
        this.wsBroadcaster?.sendSystemToUser?.(roomId, resolvedTargetUserId, WsEvent.JoinRequestResolved, {
          roomId,
          requestId: savedRequest.id,
          status: RoomJoinRequestStatus.Approved,
          requesterUserId: savedRequest.requesterUserId,
        });
      }

      return savedRequest;
    });
  }

  public async rejectJoinRequest(
    roomId: string,
    requestId: string,
    actingUserId: string,
  ): Promise<RoomJoinRequest> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Twin host can decline join requests');
    }
    if (!this.joinRequestRepository) {
      throw new ConflictException('Join request store is unavailable');
    }

    const joinReq = await this.joinRequestRepository.findOne({
      where: { id: requestId, roomId },
    });
    if (!joinReq) {
      throw new NotFoundException('Join request not found');
    }
    if (joinReq.status !== RoomJoinRequestStatus.Pending) {
      throw new ConflictException('This join request is no longer pending');
    }

    joinReq.status = RoomJoinRequestStatus.Rejected;
    joinReq.decidedByUserId = actingUserId;
    joinReq.decidedAt = new Date();
    joinReq.cooldownUntil = new Date(Date.now() + JOIN_REQUEST_REJECTION_COOLDOWN_MS);
    const saved = await this.joinRequestRepository.save(joinReq);

    const resolvedTargetUserId = room.hostId || room.ownerId;
    if (resolvedTargetUserId) {
      this.wsBroadcaster?.sendSystemToUser?.(roomId, resolvedTargetUserId, WsEvent.JoinRequestResolved, {
        roomId,
        requestId: saved.id,
        status: RoomJoinRequestStatus.Rejected,
        requesterUserId: saved.requesterUserId,
      });
    }

    return saved;
  }

  public async getMyJoinRequestStatus(
    requestId: string,
    actingUserId: string,
  ): Promise<JoinRequestStatusSnapshot> {
    if (!this.joinRequestRepository) {
      throw new NotFoundException('Join request not found');
    }
    const joinReq = await this.joinRequestRepository.findOne({
      where: { id: requestId },
    });
    if (!joinReq || joinReq.requesterUserId !== actingUserId) {
      throw new NotFoundException('Join request not found');
    }

    const roomRow = await this.roomRepository.findOne({
      where: { id: joinReq.roomId },
      select: ['id', 'status'],
    });
    if ((!roomRow || roomRow.status === RoomStatus.Closed) && joinReq.status === RoomJoinRequestStatus.Pending) {
      joinReq.status = RoomJoinRequestStatus.Cancelled;
      await this.joinRequestRepository.save(joinReq).catch(() => {});
    } else if (
      joinReq.status === RoomJoinRequestStatus.Pending &&
      new Date(joinReq.expiresAt).getTime() <= Date.now()
    ) {
      joinReq.status = RoomJoinRequestStatus.Expired;
      await this.joinRequestRepository.save(joinReq).catch(() => {});
    }

    const snapshot: JoinRequestStatusSnapshot = {
      requestId: joinReq.id,
      roomId: joinReq.roomId,
      status: joinReq.status,
      expiresAt: new Date(joinReq.expiresAt).toISOString(),
    };

    if (joinReq.status === RoomJoinRequestStatus.Approved && roomRow && roomRow.status !== RoomStatus.Closed) {
      snapshot.room = await this.getRoomById(joinReq.roomId).catch(() => undefined);
    }

    return snapshot;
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
   * Regenerates the Twin invite phrase/code and resets expiration (Host/Owner only).
   */
  public async regenerateInvite(
    roomId: string,
    actingUserId: string,
    ttlSec: number = DEFAULT_INVITE_TTL_SEC,
    options?: { codeTheme?: TwinCodeTheme; customCode?: string },
  ): Promise<Room> {
    const room = await this.getRoomById(roomId);
    if (room.ownerId !== actingUserId && room.hostId !== actingUserId) {
      throw new ForbiddenException('Only the Twin host can manage invites');
    }
    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('Cannot regenerate invite for an ended Twin');
    }

    if (options?.customCode?.trim()) {
      const validated = validateCustomTwinPhrase(options.customCode);
      const hyphenated = normalizeTwinPhrase(options.customCode);
      const candidateKeys = Array.from(new Set([validated.normalized, hyphenated].filter(Boolean)));
      for (const candidate of candidateKeys) {
        const existing = await this.roomRepository.findOne({
          where: { inviteCode: candidate },
          select: ['id'],
        });
        if (existing && existing.id !== room.id) {
          throw new ConflictException('This Twin phrase is already taken. Try another variation.');
        }
      }
      room.inviteCode = validated.normalized;
      room.isCustomInvite = true;
    } else {
      room.inviteCode = await this.generateUniqueInviteCode(options?.codeTheme ?? 'mixed');
      room.isCustomInvite = false;
    }

    room.inviteExpiresAt = new Date(Date.now() + ttlSec * 1000);
    room.version += 1;
    try {
      await this.roomRepository.save(room);
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new ConflictException('This Twin phrase is already taken. Try another variation.');
      }
      throw err;
    }

    if (this.joinRequestRepository) {
      await this.joinRequestRepository
        .update(
          { roomId, status: RoomJoinRequestStatus.Pending },
          { status: RoomJoinRequestStatus.Cancelled, decidedAt: new Date() },
        )
        .catch(() => {});
    }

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

    // Cancel pending join requests cleanly when ending the Twin
    if (this.joinRequestRepository) {
      await this.joinRequestRepository
        .update(
          { roomId, status: RoomJoinRequestStatus.Pending },
          { status: RoomJoinRequestStatus.Cancelled, decidedAt: new Date() },
        )
        .catch(() => {});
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
   * Generates a collision-free, 48-bit CSPRNG 6-word Twin phrase checked against rooms.invite_code.
   * Never returns an unchecked fallback phrase.
   */
  private async generateUniqueInviteCode(theme: TwinCodeTheme = 'mixed'): Promise<string> {
    for (let attempts = 0; attempts < 20; attempts++) {
      const code = this.twinCodeGenerator.generatePhrase(theme);
      const existing = await this.roomRepository.findOne({
        where: { inviteCode: code },
        select: ['id'],
      });
      if (!existing) {
        return code;
      }
    }
    throw new ConflictException('Unable to allocate a unique Twin phrase. Please try again.');
  }
}
