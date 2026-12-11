import {
  BadRequestException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AudioService } from '../../audio/audio.service';
import { PersonalPlayback, Track } from '../../database/entities';
import { ActiveStreamRegistry } from '../../storage/active-stream.registry';
import { StorageProvider } from '../../storage/storage-provider.interface';
import { StorageService } from '../../storage/storage.service';
import {
  ResolvedPersonalDirectAsset,
  RoomsPlaybackService,
} from './rooms-playback.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { WsEvent } from '../gateway/ws-types';
import {
  classifyUpstreamPlaybackError,
  createPlaybackHttpException,
} from '../playback-error.util';

export interface PersonalDirectPlaybackResponse extends PersonalPlayback {
  transportMode?: 'direct' | 'mse';
  streamUrl?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  storageBackend?: string;
}

export interface OpenedPersonalDirectStream {
  asset: ResolvedPersonalDirectAsset;
  storageProvider: StorageProvider;
  sizeBytes: number;
  releaseRef: () => void;
}

const ACTIVE_PLAYING_LEASE_TTL_MS = 15 * 60_000;
const MAX_PLAYING_LEASE_TTL_MS = 4 * 60 * 60_000;
const PAUSED_LEASE_TTL_MS = 5 * 60_000;

@Injectable()
export class PersonalPlaybackService implements OnModuleDestroy {
  private readonly logger = new Logger(PersonalPlaybackService.name);
  private readonly activeRequests = new Map<string, number>();
  private readonly activeDirectAssets = new Map<string, ResolvedPersonalDirectAsset>();
  private readonly sessionLeases = new Map<
    string,
    { entryId: string; timer: NodeJS.Timeout }
  >();

  constructor(
    @InjectRepository(PersonalPlayback)
    private readonly personalPlaybackRepository: Repository<PersonalPlayback>,
    @InjectRepository(Track)
    private readonly trackRepository: Repository<Track>,
    private readonly audioService: AudioService,
    private readonly wsBroadcaster: WsBroadcasterService,
    @Inject(forwardRef(() => RoomsPlaybackService))
    private readonly roomsPlaybackService: RoomsPlaybackService,
    @Optional() private readonly storageService?: StorageService,
    @Optional() private readonly activeStreamRegistry?: ActiveStreamRegistry,
  ) {}

  public onModuleDestroy(): void {
    for (const userId of Array.from(this.sessionLeases.keys())) {
      this.releasePersonalLease(userId);
    }
    this.activeDirectAssets.clear();
  }

  private computePlayingLeaseTtlMs(durationMs?: number | null): number {
    const paddedDurationMs =
      typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
        ? durationMs + 5 * 60_000
        : 0;
    return Math.max(
      ACTIVE_PLAYING_LEASE_TTL_MS,
      Math.min(MAX_PLAYING_LEASE_TTL_MS, paddedDurationMs),
    );
  }

  private acquirePersonalLease(
    userId: string,
    entryId: string | null | undefined,
    ttlMs = ACTIVE_PLAYING_LEASE_TTL_MS,
  ): void {
    if (!entryId) {
      this.releasePersonalLease(userId);
      return;
    }

    const existing = this.sessionLeases.get(userId);
    if (existing && existing.entryId === entryId) {
      clearTimeout(existing.timer);
      const timer = setTimeout(() => this.releasePersonalLease(userId), ttlMs);
      timer.unref?.();
      this.sessionLeases.set(userId, { entryId, timer });
      return;
    }

    if (existing) {
      clearTimeout(existing.timer);
      this.activeStreamRegistry?.release(existing.entryId);
      this.sessionLeases.delete(userId);
    }

    this.activeStreamRegistry?.acquire(entryId);
    const timer = setTimeout(() => this.releasePersonalLease(userId), ttlMs);
    timer.unref?.();
    this.sessionLeases.set(userId, { entryId, timer });
  }

  private releasePersonalLease(userId: string): void {
    const existing = this.sessionLeases.get(userId);
    if (!existing) return;
    clearTimeout(existing.timer);
    this.sessionLeases.delete(userId);
    this.activeStreamRegistry?.release(existing.entryId);
  }

  private toDirectPlaybackResponse(
    playback: PersonalPlayback,
    track: Track | null | undefined,
    asset: ResolvedPersonalDirectAsset,
  ): PersonalDirectPlaybackResponse {
    if (track) {
      playback.track = track;
    }
    const targetTrackId = playback.trackId || track?.id || asset.track.id;
    const response = playback as PersonalDirectPlaybackResponse;
    response.transportMode = 'direct';
    response.streamUrl = `/api/me/playback/stream?trackId=${encodeURIComponent(targetTrackId)}&gen=${playback.streamGeneration}`;
    response.mimeType = asset.mimeType;
    response.fileSizeBytes = asset.sizeBytes;
    response.storageBackend = asset.storageBackend;
    return response;
  }

  public async startPlayback(
    userId: string,
    trackId?: string,
    provider?: string,
    externalId?: string,
    seekPositionMs?: number,
    title?: string,
    artistName?: string,
    albumTitle?: string,
    coverUrl?: string,
    durationMs?: number,
  ): Promise<PersonalDirectPlaybackResponse> {
    const t0 = Date.now();
    const trackTarget = trackId ? `trackId=${trackId}` : `${provider}:${externalId}`;
    this.logger.log(`[PersonalPlayback] Received startPlayback for user ${userId} (${trackTarget})`);

    if (!userId) {
      throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
        code: 'PLAYBACK_REQUEST_INVALID',
        message: 'User ID is required',
        retryable: false,
      });
    }
    if (!trackId && (!provider || !externalId)) {
      throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
        code: 'PLAYBACK_REQUEST_INVALID',
        message: 'Either trackId or provider and externalId is required',
        retryable: false,
      });
    }

    const requestSeq = (this.activeRequests.get(userId) || 0) + 1;
    this.activeRequests.set(userId, requestSeq);

    // Ensure no legacy FFmpeg stream remains running for this user's Personal session
    this.audioService.stopStream(userId);

    // Direct Play path: resolve or download->promote asset into Hot Cache/Vault with zero real-time FFmpeg
    let directAsset: ResolvedPersonalDirectAsset;
    try {
      directAsset = await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
        trackId,
        provider,
        externalId,
        title,
        artistName,
        albumTitle,
        coverUrl,
        durationMs,
      });
    } catch (err: unknown) {
      if (this.activeRequests.get(userId) === requestSeq) {
        this.releasePersonalLease(userId);
        this.activeDirectAssets.delete(userId);
        await this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
      }
      if (err instanceof HttpException) {
        throw err;
      }
      throw classifyUpstreamPlaybackError(err, { trackId, provider });
    }

    if (this.activeRequests.get(userId) !== requestSeq) {
      this.logger.log(
        `[PersonalPlayback] Discarding stale resolution for user ${userId} (reqSeq=${requestSeq} vs active=${this.activeRequests.get(userId)})`,
      );
      throw createPlaybackHttpException(HttpStatus.CONFLICT, {
        code: 'PLAYBACK_REQUEST_SUPERSEDED',
        message: 'Playback request was replaced by a newer track selection.',
        retryable: false,
        trackId,
        provider,
      });
    }

    const track = directAsset.track;
    const timingSummary = directAsset.timing
      ? ` cacheHit=${directAsset.timing.cacheHit} provider=${directAsset.timing.provider} resolveMs=${directAsset.timing.resolveMs} downloadMs=${directAsset.timing.downloadMs} verifyMs=${directAsset.timing.verifyMs} promoteMs=${directAsset.timing.promoteMs}`
      : '';
    this.logger.log(
      `[PersonalPlayback] Direct Play ready at +${Date.now() - t0}ms for "${track.title}" (backend=${directAsset.storageBackend}, purpose=${directAsset.storagePurpose}, sizeBytes=${directAsset.sizeBytes}${timingSummary})`,
    );

    let playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback) {
      playback = this.personalPlaybackRepository.create({
        userId,
        trackId: track.id,
        isPlaying: false,
        basePositionMs: seekPositionMs || 0,
        playbackRate: 1.0,
        streamGeneration: 1,
        version: 1,
      });
    }

    const nextGeneration = (playback.streamGeneration || 1) + 1;
    playback.trackId = track.id;
    playback.track = track;
    playback.isPlaying = true;
    playback.streamGeneration = nextGeneration;
    playback.startedAt = new Date();
    playback.basePositionMs = seekPositionMs || 0;

    await this.personalPlaybackRepository.save(playback);

    this.activeDirectAssets.set(userId, directAsset);
    this.acquirePersonalLease(
      userId,
      directAsset.hotCacheEntryId,
      this.computePlayingLeaseTtlMs(track.durationMs),
    );

    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: nextGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
      album: track.albumTitle || (track.album as any)?.title || null,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'user_play',
      startedAt: playback.startedAt.toISOString(),
      basePositionMs: playback.basePositionMs || 0,
      transportMode: 'direct',
      isPersonal: true,
    });

    return this.toDirectPlaybackResponse(playback, track, directAsset);
  }

  public async pausePlayback(
    userId: string,
    positionMs?: number,
  ): Promise<PersonalPlayback> {
    this.activeRequests.set(userId, (this.activeRequests.get(userId) || 0) + 1);

    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback) {
      return this.personalPlaybackRepository.create({ userId, isPlaying: false });
    }

    if (typeof positionMs === 'number' && Number.isFinite(positionMs) && positionMs >= 0) {
      const clamped = playback.track?.durationMs
        ? Math.min(Math.round(positionMs), playback.track.durationMs)
        : Math.round(positionMs);
      playback.basePositionMs = clamped;
    } else if (playback.isPlaying) {
      const now = Date.now();
      const elapsed =
        (playback.basePositionMs || 0) +
        (playback.startedAt ? now - playback.startedAt.getTime() : 0);
      playback.basePositionMs = Math.max(0, elapsed);
    }

    playback.isPlaying = false;
    playback.startedAt = null;
    await this.personalPlaybackRepository.save(playback);

    // Defensive no-op if using Direct Play
    this.audioService.stopStream(userId);

    const existingAsset = this.activeDirectAssets.get(userId);
    if (existingAsset?.hotCacheEntryId) {
      this.acquirePersonalLease(userId, existingAsset.hotCacheEntryId, PAUSED_LEASE_TTL_MS);
    }

    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: playback.streamGeneration,
      trackId: playback.trackId,
      title: playback.track?.title,
      artist: playback.track?.artistName || (playback.track?.artist as any)?.name,
      isPlaying: false,
      state: 'paused',
      reason: 'paused',
      basePositionMs: playback.basePositionMs,
      startedAt: null,
      isPersonal: true,
    });

    this.logger.log(`Personal playback paused for user ${userId} at ${playback.basePositionMs}ms`);
    return playback;
  }

  public async resumePlayback(userId: string): Promise<PersonalDirectPlaybackResponse> {
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback) {
      throw createPlaybackHttpException(HttpStatus.NOT_FOUND, {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'No active personal playback session to resume',
        retryable: false,
      });
    }

    if (!playback.trackId) {
      throw createPlaybackHttpException(HttpStatus.CONFLICT, {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'No track loaded in personal playback',
        retryable: false,
      });
    }

    const requestSeq = (this.activeRequests.get(userId) || 0) + 1;
    this.activeRequests.set(userId, requestSeq);
    this.audioService.stopStream(userId);

    const cachedAsset = this.activeDirectAssets.get(userId);
    let directAsset: ResolvedPersonalDirectAsset;
    if (cachedAsset && cachedAsset.track.id === playback.trackId) {
      directAsset = cachedAsset;
    } else {
      try {
        directAsset = await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
          trackId: playback.trackId,
        });
      } catch (err: unknown) {
        throw classifyUpstreamPlaybackError(err, { trackId: playback.trackId });
      }
    }

    if (this.activeRequests.get(userId) !== requestSeq) {
      throw createPlaybackHttpException(HttpStatus.CONFLICT, {
        code: 'PLAYBACK_REQUEST_SUPERSEDED',
        message: 'Resume was replaced by a newer track selection.',
        retryable: false,
        trackId: playback.trackId,
      });
    }

    this.activeDirectAssets.set(userId, directAsset);
    this.acquirePersonalLease(
      userId,
      directAsset.hotCacheEntryId,
      this.computePlayingLeaseTtlMs(directAsset.track.durationMs),
    );

    if (!playback.isPlaying) {
      playback.isPlaying = true;
      playback.streamGeneration = (playback.streamGeneration || 1) + 1;
      playback.startedAt = new Date();
      await this.personalPlaybackRepository.save(playback);
    }

    const track = directAsset.track;
    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: playback.streamGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name,
      album: track.albumTitle || (track.album as any)?.title,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'resumed',
      startedAt: playback.startedAt?.toISOString() ?? new Date().toISOString(),
      basePositionMs: playback.basePositionMs,
      transportMode: 'direct',
      isPersonal: true,
    });

    return this.toDirectPlaybackResponse(playback, track, directAsset);
  }

  public async seekPlayback(
    userId: string,
    positionMs: number,
  ): Promise<PersonalDirectPlaybackResponse> {
    if (!userId) {
      throw new BadRequestException('User ID is required');
    }

    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback || !playback.trackId) {
      throw createPlaybackHttpException(HttpStatus.NOT_FOUND, {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'No active personal playback session to seek',
        retryable: false,
      });
    }

    const clampedPositionMs = Math.max(0, Math.round(positionMs || 0));
    const targetPositionMs = playback.track?.durationMs
      ? Math.min(clampedPositionMs, playback.track.durationMs)
      : clampedPositionMs;

    const existingAsset = this.activeDirectAssets.get(userId);
    const directAsset =
      existingAsset && existingAsset.track.id === playback.trackId
        ? existingAsset
        : await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
            trackId: playback.trackId,
          });

    this.activeDirectAssets.set(userId, directAsset);
    this.acquirePersonalLease(
      userId,
      directAsset.hotCacheEntryId,
      this.computePlayingLeaseTtlMs(directAsset.track.durationMs),
    );

    playback.isPlaying = true;
    playback.startedAt = new Date();
    playback.basePositionMs = targetPositionMs;
    await this.personalPlaybackRepository.save(playback);

    const track = directAsset.track;
    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: playback.streamGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
      album: track.albumTitle || (track.album as any)?.title || null,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'seek',
      startedAt: playback.startedAt.toISOString(),
      basePositionMs: targetPositionMs,
      transportMode: 'direct',
      isPersonal: true,
    });

    return this.toDirectPlaybackResponse(playback, track, directAsset);
  }

  public async stopPlayback(userId: string): Promise<PersonalPlayback> {
    this.activeRequests.set(userId, (this.activeRequests.get(userId) || 0) + 1);
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    this.releasePersonalLease(userId);
    this.activeDirectAssets.delete(userId);
    this.audioService.stopStream(userId);

    if (playback) {
      playback.isPlaying = false;
      playback.startedAt = null;
      playback.basePositionMs = 0;
      await this.personalPlaybackRepository.save(playback);

      this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
        roomId: userId,
        sessionId: userId,
        streamGeneration: playback.streamGeneration,
        trackId: playback.trackId,
        isPlaying: false,
        state: 'stopped',
        reason: 'stopped',
        basePositionMs: 0,
        startedAt: null,
        isPersonal: true,
      });

      return playback;
    }

    return this.personalPlaybackRepository.create({ userId, isPlaying: false, basePositionMs: 0 });
  }

  public async getPlayback(userId: string): Promise<PersonalDirectPlaybackResponse | null> {
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });
    if (!playback) {
      return null;
    }

    const cachedAsset = this.activeDirectAssets.get(userId);
    if (cachedAsset && playback.trackId && cachedAsset.track.id === playback.trackId) {
      return this.toDirectPlaybackResponse(playback, cachedAsset.track, cachedAsset);
    }

    if (playback.trackId) {
      try {
        const asset = await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
          trackId: playback.trackId,
        });
        this.activeDirectAssets.set(userId, asset);
        return this.toDirectPlaybackResponse(playback, asset.track, asset);
      } catch {
        return playback;
      }
    }

    return playback;
  }

  public async isOwner(targetId: string, userId: string): Promise<boolean> {
    return targetId === userId;
  }

  /**
   * Opens an authorized, eviction-protected storage stream descriptor for GET/HEAD Range delivery.
   * Acquires ActiveStreamRegistry protection BEFORE checking/reading the storage backend.
   */
  public async openPersonalDirectStream(
    userId: string,
    requestedTrackId?: string,
  ): Promise<OpenedPersonalDirectStream> {
    if (!userId) {
      throw new BadRequestException('User ID is required');
    }
    if (!this.storageService) {
      throw new InternalServerErrorException('StorageService is not available');
    }

    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
    });

    const targetTrackId = requestedTrackId?.trim() || playback?.trackId || undefined;
    if (!targetTrackId) {
      throw createPlaybackHttpException(HttpStatus.NOT_FOUND, {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'No active personal playback track found',
        retryable: false,
      });
    }

    if (
      requestedTrackId &&
      playback?.trackId &&
      requestedTrackId !== playback.trackId &&
      this.activeDirectAssets.get(userId)?.track.id !== requestedTrackId
    ) {
      throw createPlaybackHttpException(HttpStatus.CONFLICT, {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'Requested track does not match active personal playback session',
        retryable: true,
        trackId: requestedTrackId,
      });
    }

    const cached = this.activeDirectAssets.get(userId);
    let asset =
      cached && (cached.track.id === targetTrackId || !requestedTrackId)
        ? cached
        : await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
            trackId: targetTrackId,
          });

    this.activeDirectAssets.set(userId, asset);
    this.acquirePersonalLease(
      userId,
      asset.hotCacheEntryId,
      playback?.isPlaying === false
        ? PAUSED_LEASE_TTL_MS
        : this.computePlayingLeaseTtlMs(asset.track.durationMs),
    );

    const acquireForStat = async (candidate: ResolvedPersonalDirectAsset) => {
      const hotId = candidate.hotCacheEntryId;
      if (hotId) {
        this.activeStreamRegistry?.acquire(hotId);
      }
      try {
        const storageProvider = this.storageService!.getProvider(
          candidate.storageBackend,
          candidate.storagePurpose,
        );
        const stat = await storageProvider.headObject(candidate.storageKey);
        return { storageProvider, stat, hotId };
      } catch (err) {
        if (hotId) {
          this.activeStreamRegistry?.release(hotId);
        }
        throw err;
      }
    };

    let acquired = await acquireForStat(asset);
    if (!acquired.stat) {
      if (acquired.hotId) {
        this.activeStreamRegistry?.release(acquired.hotId);
      }
      // Cache entry may have been invalidated before first lease: re-resolve once cleanly
      this.activeDirectAssets.delete(userId);
      asset = await this.roomsPlaybackService.resolveTrackForPersonalDirectPlay({
        trackId: targetTrackId,
      });
      this.activeDirectAssets.set(userId, asset);
      this.acquirePersonalLease(
        userId,
        asset.hotCacheEntryId,
        playback?.isPlaying === false
          ? PAUSED_LEASE_TTL_MS
          : this.computePlayingLeaseTtlMs(asset.track.durationMs),
      );
      acquired = await acquireForStat(asset);
    }

    if (!acquired.stat) {
      if (acquired.hotId) {
        this.activeStreamRegistry?.release(acquired.hotId);
      }
      throw new NotFoundException('Audio asset is unavailable in storage');
    }

    let released = false;
    const releaseRef = () => {
      if (released) return;
      released = true;
      if (acquired.hotId) {
        this.activeStreamRegistry?.release(acquired.hotId);
      }
    };

    return {
      asset,
      storageProvider: acquired.storageProvider,
      sizeBytes: acquired.stat.sizeBytes,
      releaseRef,
    };
  }
}
