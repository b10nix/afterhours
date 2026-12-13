import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Room, RoomMember, RoomQueueItem, RoomStatus, Track, TrackSourceStatus, TrackSourceType } from '../database/entities';
import { extractBaseSongIdentity, isSameUnderlyingSong } from '../common/title-cleaner';
import { isPreviewOnlyTrack } from '../providers/search-relevance.util';
import { WsBroadcasterService } from '../rooms/gateway/ws-broadcaster.service';
import {
  defaultJamStateCoordinator,
  JamStateCoordinatorService,
} from '../rooms/services/jam-state-coordinator.service';
import { RoomsPlaybackService } from '../rooms/services/rooms-playback.service';
import {
  buildQueuePrewarmHints,
  SmartQueueService,
} from './smart-queue.service';

export interface AddToQueueInput {
  trackId?: string;
  provider?: string;
  externalId?: string;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  durationMs?: number;
  position?: 'end' | 'next';
  allowDuplicate?: boolean;
  isPreviewOnly?: boolean;
}

const SMART_QUEUE_TARGET_SIZE = 8;

@Injectable()
export class QueueService {
  private readonly inFlightSmartSync = new Map<string, Promise<RoomQueueItem[]>>();

  constructor(
    @InjectRepository(RoomQueueItem)
    private readonly queueRepo: Repository<RoomQueueItem>,
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @Optional() private readonly wsBroadcaster?: WsBroadcasterService,
    @Optional()
    @Inject(forwardRef(() => RoomsPlaybackService))
    private readonly roomsPlaybackService?: RoomsPlaybackService,
    @Optional()
    @InjectRepository(RoomMember)
    private readonly memberRepo?: Repository<RoomMember>,
    @Optional()
    private readonly jamCoordinator?: JamStateCoordinatorService,
    @Optional()
    private readonly smartQueueService?: SmartQueueService,
  ) {}

  private get coordinator(): JamStateCoordinatorService {
    return this.jamCoordinator ?? defaultJamStateCoordinator;
  }

  private async assertQueueParticipant(
    room: Room,
    userId: string,
    action: string,
    fallbackAllow = false,
  ): Promise<void> {
    if (room.ownerId === userId || room.hostId === userId) {
      return;
    }
    if (this.memberRepo) {
      const membership = await this.memberRepo.findOne({ where: { roomId: room.id, userId } });
      if (membership) {
        return;
      }
      throw new ForbiddenException(`Only participants in this Jam can ${action}`);
    }
    if (!room.isPrivate && fallbackAllow) {
      return;
    }
    if (fallbackAllow) {
      return;
    }
    throw new ForbiddenException(`Only participants in this Jam can ${action}`);
  }

  private async resolveQueueTrack(input: string | AddToQueueInput): Promise<Track> {
    const params: AddToQueueInput =
      typeof input === 'string' ? { trackId: input } : input;

    if (!params.trackId && !(params.provider && params.externalId)) {
      throw new BadRequestException('Either trackId or provider and externalId is required');
    }

    if (
      params.isPreviewOnly === true ||
      (params.provider &&
        isPreviewOnlyTrack({
          provider: params.provider,
          isPreviewOnly: params.isPreviewOnly,
          isPlayable: true,
        }))
    ) {
      throw new BadRequestException('Preview-only tracks cannot be added to the queue');
    }

    if (this.roomsPlaybackService) {
      const resolved = await this.roomsPlaybackService.ensureTrackEntity(params);
      if (this.isTrackOnlyDeezerPreview(resolved)) {
        throw new BadRequestException('Preview-only tracks cannot be added to the queue');
      }
      return resolved;
    }

    if (!params.trackId) {
      throw new BadRequestException('trackId is required');
    }

    const track = await this.trackRepo.findOne({
      where: { id: params.trackId },
      relations: ['artist', 'album', 'sources'],
    });
    if (!track) {
      throw new NotFoundException(`Track with ID ${params.trackId} not found`);
    }
    if (this.isTrackOnlyDeezerPreview(track)) {
      throw new BadRequestException('Preview-only tracks cannot be added to the queue');
    }
    return track;
  }

  private isTrackOnlyDeezerPreview(track: Track | null | undefined): boolean {
    if (!track?.sources || track.sources.length === 0) {
      return false;
    }
    const activeSources = track.sources.filter(
      (s) => s.status === TrackSourceStatus.Active,
    );
    if (activeSources.length === 0) return false;
    const hasFullPlayable = activeSources.some(
      (s) =>
        s.sourceType === TrackSourceType.LocalFlac ||
        (s.sourceType === TrackSourceType.External &&
          (s.provider || '').toLowerCase() !== 'deezer' &&
          Boolean(s.externalId)),
    );
    return !hasFullPlayable;
  }

  /**
   * Normalizes queue ordering so manual items ALWAYS precede smart items,
   * and positions are contiguous 0..N-1.
   */
  private normalizeManualFirst(items: RoomQueueItem[]): RoomQueueItem[] {
    const manual = items.filter((i) => i.origin !== 'smart');
    const smart = items.filter((i) => i.origin === 'smart');
    const ordered = [...manual, ...smart];
    for (let i = 0; i < ordered.length; i++) {
      ordered[i].position = i;
    }
    return ordered;
  }

  /**
   * Ensures a small buffer of Smart Queue tracks exists after manual entries
   * when `room.smartQueueEnabled` is true. Never overwrites or displaces manual entries.
   */
  public async syncSmartQueueBuffer(
    roomId: string,
    options?: {
      currentTrackId?: string | null;
      recentlyPlayedTrackIds?: string[];
      forceRefresh?: boolean;
    },
  ): Promise<RoomQueueItem[]> {
    const flightKey = `${roomId}:${options?.forceRefresh ? 'force' : 'fill'}`;
    const existing = this.inFlightSmartSync.get(flightKey);
    if (existing) {
      return existing;
    }

    const promise = this.syncSmartQueueBufferInternal(roomId, options).finally(() => {
      if (this.inFlightSmartSync.get(flightKey) === promise) {
        this.inFlightSmartSync.delete(flightKey);
      }
    });
    this.inFlightSmartSync.set(flightKey, promise);
    return promise;
  }

  private async syncSmartQueueBufferInternal(
    roomId: string,
    options?: {
      currentTrackId?: string | null;
      recentlyPlayedTrackIds?: string[];
      forceRefresh?: boolean;
    },
  ): Promise<RoomQueueItem[]> {
    const items = await this.getQueue(roomId);
    if (!this.smartQueueService) {
      return items;
    }

    const room = await this.roomRepo.findOne({
      where: { id: roomId },
      relations: ['playback'],
    });
    if (!room || room.status === RoomStatus.Closed) {
      return items;
    }

    if (room.smartQueueEnabled === false) {
      const smartOnly = items.filter((i) => i.origin === 'smart');
      if (smartOnly.length > 0) {
        return this.coordinator.runExclusive(roomId, async () => {
          const latest = await this.getQueue(roomId);
          const toRemove = latest.filter((i) => i.origin === 'smart');
          if (toRemove.length > 0) {
            await this.queueRepo.remove(toRemove);
            await this.compactPositions(roomId);
            return this.getQueue(roomId);
          }
          return latest;
        });
      }
      return items;
    }

    const manualItems = items.filter((i) => i.origin !== 'smart');
    const smartItems = items.filter((i) => i.origin === 'smart');

    if (options?.forceRefresh && smartItems.length > 0) {
      await this.coordinator.runExclusive(roomId, async () => {
        const latest = await this.getQueue(roomId);
        const existingSmart = latest.filter((i) => i.origin === 'smart');
        if (existingSmart.length > 0) {
          await this.queueRepo.remove(existingSmart);
          await this.compactPositions(roomId);
        }
      });
    }

    const currentSmartCount = options?.forceRefresh ? 0 : smartItems.length;
    const needed = Math.max(0, SMART_QUEUE_TARGET_SIZE - currentSmartCount);
    if (needed === 0) {
      return items;
    }

    const currentTrackId = options?.currentTrackId ?? room.playback?.trackId ?? null;
    const recentlyPlayed =
      options?.recentlyPlayedTrackIds ??
      (Array.isArray(room.playback?.previousTrackIds) ? room.playback.previousTrackIds : []);

    const seedTrackId =
      manualItems.length > 0
        ? manualItems[manualItems.length - 1].trackId
        : currentTrackId;

    const excludeTrackIds = [
      ...manualItems.map((i) => i.trackId),
      ...(options?.forceRefresh ? [] : smartItems.map((i) => i.trackId)),
    ];

    const participantUserIds = new Set<string>(
      [room.ownerId, room.hostId].filter((id): id is string => Boolean(id)),
    );
    if (this.memberRepo && typeof this.memberRepo.find === 'function') {
      try {
        const members = await this.memberRepo.find({ where: { roomId } });
        for (const m of members || []) {
          if (m.userId) participantUserIds.add(m.userId);
        }
      } catch {
        // Non-fatal: keep owner/host exclusions
      }
    }

    // Execute external recommendation lookups outside the room coordinator lock
    // so Stage B playback start and manual queue mutations are never blocked.
    const candidates = await this.smartQueueService.generateCandidates({
      seedTrackId,
      excludeTrackIds,
      recentlyPlayedTrackIds: recentlyPlayed,
      userIds: Array.from(participantUserIds),
      roomId,
      limit: needed,
    });

    if (candidates.length === 0) {
      return items;
    }

    return this.coordinator.runExclusive(roomId, async () => {
      const latestItems = await this.getQueue(roomId);
      const latestRoom = await this.roomRepo.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });
      if (!latestRoom || latestRoom.status === RoomStatus.Closed || latestRoom.smartQueueEnabled === false) {
        return latestItems;
      }

      if (
        options?.currentTrackId &&
        latestRoom.playback?.trackId &&
        latestRoom.playback.trackId !== options.currentTrackId
      ) {
        return latestItems;
      }

      const latestManual = latestItems.filter((i) => i.origin !== 'smart');
      const latestSmart = latestItems.filter((i) => i.origin === 'smart');
      const stillNeeded = Math.max(0, SMART_QUEUE_TARGET_SIZE - latestSmart.length);
      if (stillNeeded === 0) {
        return latestItems;
      }

      const existingIds = new Set(latestItems.map((i) => i.trackId).filter(Boolean));
      const existingCanonicalIds = new Set(
        latestItems.map((i) => i.track?.canonicalTrackId).filter((id): id is string => Boolean(id)),
      );
      const existingIdentities = latestItems
        .filter((i) => Boolean(i.track?.title))
        .map((i) => extractBaseSongIdentity(i.track!.title, i.track!.artistName || ''));

      const uniqueCandidates = candidates
        .filter((c) => {
          if (!c.track?.id || existingIds.has(c.track.id)) return false;
          if (c.track.canonicalTrackId && existingCanonicalIds.has(c.track.canonicalTrackId)) {
            return false;
          }
          const candIdentity = extractBaseSongIdentity(c.track.title, c.track.artistName || '');
          if (existingIdentities.some((ex) => isSameUnderlyingSong(ex, candIdentity))) {
            return false;
          }
          existingIds.add(c.track.id);
          if (c.track.canonicalTrackId) existingCanonicalIds.add(c.track.canonicalTrackId);
          existingIdentities.push(candIdentity);
          return true;
        })
        .slice(0, stillNeeded);

      if (uniqueCandidates.length === 0) {
        return latestItems;
      }

      const startPos = latestManual.length + latestSmart.length;
      const newSmartRows = uniqueCandidates.map((candidate, idx) =>
        this.queueRepo.create({
          roomId,
          trackId: candidate.track.id,
          position: startPos + idx,
          origin: 'smart',
          smartReason: candidate.reason,
          addedById: null,
        }),
      );

      await this.queueRepo.save(newSmartRows);
      return this.getQueue(roomId);
    });
  }

  /**
   * Retrieves the current room queue ordered by position ASC.
   * When userId is provided, enforces Jam participant authorization on private sessions.
   */
  public async getQueue(roomId: string, userId?: string): Promise<RoomQueueItem[]> {
    if (userId) {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }
      await this.assertQueueParticipant(room, userId, 'view the queue', !room.isPrivate);
    }
    return this.queueRepo.find({
      where: { roomId },
      relations: ['track', 'track.artist', 'track.album', 'addedBy', 'addedBy.profile'],
      order: { position: 'ASC' },
    });
  }

  /**
   * Adds a track to the room queue (at end of manual items or immediately next)
   * with authoritative server-side user attribution.
   */
  public async addToQueue(
    roomId: string,
    userId: string,
    trackInput: string | AddToQueueInput,
    expectedRevision?: number,
  ): Promise<RoomQueueItem> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(room, userId, 'queue tracks', !room.isPrivate);

      const inputObj: AddToQueueInput =
        typeof trackInput === 'string' ? { trackId: trackInput } : trackInput;
      const track = await this.resolveQueueTrack(trackInput);

      const existingItems = await this.getQueue(roomId);
      if (inputObj.allowDuplicate === false) {
        const duplicate = existingItems.find((item) => item.trackId === track.id);
        if (duplicate) {
          throw new ConflictException({
            code: 'DUPLICATE_IN_QUEUE',
            message: `"${track.title}" is already in the queue`,
            existingItemId: duplicate.id,
          });
        }
      }

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      const manualItems = existingItems.filter((i) => i.origin !== 'smart');
      const smartItems = existingItems.filter((i) => i.origin === 'smart');

      const queueItem = this.queueRepo.create({
        roomId,
        trackId: track.id,
        position: 0,
        origin: 'manual',
        smartReason: null,
        addedById: userId,
      });

      const saved = await this.queueRepo.save(queueItem);

      const updatedOrder =
        inputObj.position === 'next'
          ? [saved, ...manualItems, ...smartItems]
          : [...manualItems, saved, ...smartItems];

      for (let i = 0; i < updatedOrder.length; i++) {
        updatedOrder[i].position = i;
      }
      await this.queueRepo.save(updatedOrder);

      // Remove any smart item that matches the newly added manual track
      const duplicateSmart = smartItems.filter((s) => s.trackId === track.id);
      if (duplicateSmart.length > 0) {
        await this.queueRepo.remove(duplicateSmart);
        await this.compactPositions(roomId);
      }

      await this.syncSmartQueueBuffer(roomId);

      const hydrated = saved.id
        ? await this.queueRepo.findOne({
            where: { id: saved.id },
            relations: ['track', 'track.artist', 'track.album', 'addedBy', 'addedBy.profile'],
          })
        : null;

      const result = hydrated || Object.assign(saved, { track });
      await this.broadcastQueueUpdated(roomId, revision);
      return result;
    });
  }

  /**
   * Seeds an initial room queue once during Personal-to-Room handoff in exact order.
   */
  public async seedQueueFromHandoff(
    roomId: string,
    userId: string,
    items: AddToQueueInput[],
  ): Promise<RoomQueueItem[]> {
    if (!items || items.length === 0) {
      return [];
    }

    const existing = await this.queueRepo.find({
      where: { roomId },
      order: { position: 'ASC' },
    });
    if (existing.length > 0) {
      return existing;
    }

    const created: RoomQueueItem[] = [];
    for (let i = 0; i < items.length; i++) {
      try {
        const track = await this.resolveQueueTrack(items[i]);
        const row = this.queueRepo.create({
          roomId,
          trackId: track.id,
          position: i,
          origin: 'manual',
          smartReason: null,
          addedById: userId,
        });
        created.push(row);
      } catch {
        // Skip invalid/unresolvable items rather than aborting valid tracks
      }
    }

    const finalQueue =
      created.length > 0
        ? (await this.queueRepo.save(created), await this.getQueue(roomId))
        : await this.getQueue(roomId);
    if (created.length > 0) {
      await this.broadcastQueueUpdated(roomId, undefined, finalQueue);
    }

    return finalQueue;
  }

  /**
   * Removes an item from the queue and compacts positions.
   */
  public async removeFromQueue(
    roomId: string,
    userId: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<void> {
    return this.coordinator.runExclusive(roomId, async () => {
      const item = await this.queueRepo.findOne({ where: { id: itemId, roomId } });
      if (!item) {
        throw new NotFoundException(`Queue item with ID ${itemId} not found`);
      }

      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(
        room,
        userId,
        'remove queue items',
        item.addedById === userId,
      );

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      await this.queueRepo.remove(item);
      await this.compactPositions(roomId);
      const updated = await this.syncSmartQueueBuffer(roomId);
      await this.broadcastQueueUpdated(roomId, revision, updated);
    });
  }

  /**
   * Reorders an item to a new position. Moving a smart item promotes it to manual.
   */
  public async reorderQueue(
    roomId: string,
    userId: string,
    itemId: string,
    targetPosition: number,
    expectedRevision?: number,
  ): Promise<RoomQueueItem[]> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(room, userId, 'reorder the queue');

      const items = await this.getQueue(roomId);
      const currentIndex = items.findIndex((i) => i.id === itemId);
      if (currentIndex === -1) {
        throw new NotFoundException(`Queue item ${itemId} not found in room queue`);
      }

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      const [moved] = items.splice(currentIndex, 1);
      if (moved.origin === 'smart') {
        moved.origin = 'manual';
        moved.smartReason = null;
        moved.addedById = userId;
      }

      const clampedTarget = Math.max(0, Math.min(targetPosition, items.length));
      items.splice(clampedTarget, 0, moved);

      const normalized = this.normalizeManualFirst(items);
      await this.queueRepo.save(normalized);
      await this.broadcastQueueUpdated(roomId, revision, normalized);
      return normalized;
    });
  }

  /**
   * Moves an upcoming queue item to the very top (position 0 / Play Next).
   */
  public async moveToTop(
    roomId: string,
    userId: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<RoomQueueItem[]> {
    return this.reorderQueue(roomId, userId, itemId, 0, expectedRevision);
  }

  /**
   * Clears all upcoming tracks in the room queue.
   */
  public async clearQueue(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<{ cleared: number; queue: RoomQueueItem[] }> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(room, userId, 'clear the queue');

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      const items = await this.queueRepo.find({ where: { roomId } });
      if (items.length > 0) {
        await this.queueRepo.remove(items);
      }

      await this.broadcastQueueUpdated(roomId, revision, []);
      return { cleared: items.length, queue: [] };
    });
  }

  /**
   * Toggles Smart Queue for the room. When disabled, removes smart items while preserving manual items.
   */
  public async setSmartQueueEnabled(
    roomId: string,
    userId: string,
    enabled: boolean,
    expectedRevision?: number,
  ): Promise<{ smartQueueEnabled: boolean; queue: RoomQueueItem[] }> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(room, userId, 'update Smart Queue settings');

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      room.smartQueueEnabled = Boolean(enabled);
      await this.roomRepo.save(room);

      const updatedQueue = await this.syncSmartQueueBuffer(roomId, {
        forceRefresh: Boolean(enabled),
      });
      await this.broadcastQueueUpdated(roomId, revision, updatedQueue);
      return { smartQueueEnabled: room.smartQueueEnabled, queue: updatedQueue };
    });
  }

  /**
   * Refreshes Smart Queue suggestions without altering manual items.
   */
  public async refreshSmartQueue(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomQueueItem[]> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepo.findOne({ where: { id: roomId } });
      if (!room) {
        throw new NotFoundException(`Room ${roomId} not found`);
      }
      if (room.status === RoomStatus.Closed) {
        throw new BadRequestException('Cannot modify queue in a closed room');
      }

      await this.assertQueueParticipant(room, userId, 'refresh Smart Queue');

      const revision =
        typeof this.roomsPlaybackService?.bumpRevision === 'function'
          ? await this.roomsPlaybackService.bumpRevision(roomId, userId, expectedRevision)
          : undefined;

      const updated = await this.syncSmartQueueBuffer(roomId, { forceRefresh: true });
      await this.broadcastQueueUpdated(roomId, revision, updated);
      return updated;
    });
  }

  /**
   * Dequeues the next track in line (used for Skip or Next track).
   */
  public async dequeueNext(
    roomId: string,
    options?: { broadcast?: boolean; revision?: number },
  ): Promise<Track | null> {
    const firstItem = await this.queueRepo.findOne({
      where: { roomId },
      relations: ['track', 'track.artist', 'track.album'],
      order: { position: 'ASC' },
    });

    if (!firstItem) {
      return null;
    }

    const nextTrack = firstItem.track;
    await this.queueRepo.remove(firstItem);
    await this.compactPositions(roomId);
    const updated = await this.syncSmartQueueBuffer(roomId, {
      currentTrackId: nextTrack.id,
    });
    if (options?.broadcast !== false) {
      await this.broadcastQueueUpdated(roomId, options?.revision, updated);
    }
    return nextTrack;
  }

  /**
   * Atomically removes and returns a specific queued item's Track.
   */
  public async dequeueItem(
    roomId: string,
    itemId: string,
    options?: { broadcast?: boolean; revision?: number },
  ): Promise<Track> {
    const item = await this.queueRepo.findOne({
      where: { id: itemId, roomId },
      relations: ['track', 'track.artist', 'track.album'],
    });
    if (!item || !item.track) {
      throw new NotFoundException(`Queue item ${itemId} not found in room queue`);
    }

    const track = item.track;
    await this.queueRepo.remove(item);
    await this.compactPositions(roomId);
    const updated = await this.syncSmartQueueBuffer(roomId, {
      currentTrackId: track.id,
    });
    if (options?.broadcast !== false) {
      await this.broadcastQueueUpdated(roomId, options?.revision, updated);
    }
    return track;
  }

  /**
   * Compacts position numbers to 0, 1, 2, ...
   */
  private async compactPositions(roomId: string): Promise<void> {
    const items = await this.queueRepo.find({
      where: { roomId },
      order: { position: 'ASC' },
    });

    const normalized = this.normalizeManualFirst(items);
    if (normalized.length > 0) {
      await this.queueRepo.save(normalized);
    }
  }

  /**
   * Broadcasts the updated queue with authoritative revision metadata via WebSocket.
   */
  public async broadcastQueueUpdated(
    roomId: string,
    revision?: number,
    preloadedQueue?: RoomQueueItem[],
  ): Promise<void> {
    if (!this.wsBroadcaster) return;
    try {
      const queue = preloadedQueue ?? (await this.getQueue(roomId));
      const room = await this.roomRepo.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });
      this.wsBroadcaster.broadcastSystem(roomId, 'room:queue_updated', {
        roomId,
        jamId: roomId,
        revision,
        smartQueueEnabled: room?.smartQueueEnabled ?? true,
        prewarmHints: buildQueuePrewarmHints(room?.playback?.trackId, queue, revision),
        serverTimestampMs: Date.now(),
        queue,
      });
    } catch {
      // Ignore broadcast errors when room is closing
    }
  }
}
