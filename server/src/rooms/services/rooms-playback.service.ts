import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import {
  AudioService,
} from '../../audio/audio.service';
import { AudioSourceDescriptor } from '../../audio/interfaces/audio-stream.interface';
import { CanonicalCatalogService } from '../../catalog/canonical-catalog.service';
import { CatalogFullTrackResolverService } from '../../catalog/catalog-full-track-resolver.service';
import { resolveConservativeArtistTitle } from '../../common/title-cleaner';
import {
  JamPlaybackStatus,
  RecordingType,
  Room,
  RoomMember,
  RoomPlayback,
  RoomQueueItem,
  RoomStatus,
  Track,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../../database/entities';
import { DeezerProvider } from '../../providers/adapters/deezer.provider';
import { SoundCloudProvider } from '../../providers/adapters/soundcloud.provider';
import {
  NormalizedTrack,
  ResolvedPlaybackSource,
} from '../../providers/interfaces/music-provider.interface';
import { ProviderHealthService } from '../../providers/provider-health.service';
import { ProviderManagerService } from '../../providers/provider-manager.service';
import {
  extractVersionModifiers,
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../../providers/youtube/youtube-match.util';
import { YtdlpRunnerService } from '../../providers/youtube/ytdlp-runner.service';
import {
  classifyUpstreamPlaybackError,
  createPlaybackHttpException,
} from '../playback-error.util';
import { QueueService } from '../../queue/queue.service';
import {
  detectAudioContainerFromFile,
  inspectAudioHeaderStream,
  isBrowserDirectPlayCompatible,
  resolveDirectPlayMimeType,
} from '../../storage/http-range.util';
import { HotCacheService } from '../../storage/hot-cache.service';
import { MusicSourceConfigService } from '../../storage/music-source-config.service';
import { OperationalSwitchesService } from '../../storage/operational-switches.service';
import { PlaybackPerformanceMetricsService } from '../../storage/playback-performance-metrics.service';
import { StorageService } from '../../storage/storage.service';
import { UrlValidator } from '../../providers/security/url-validator';
import { PlaybackPlayDto } from '../dto/playback-play.dto';
import { RoomPresenceService } from '../gateway/room-presence.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { WsEvent } from '../gateway/ws-types';
import {
  defaultJamStateCoordinator,
  JamStateCoordinatorService,
  JamTransitionDiagnostics,
  JamTransitionPhase,
} from './jam-state-coordinator.service';
import { ListeningHistoryService } from './listening-history.service';

export interface JamTrackSummary {
  id?: string;
  title: string;
  artist: string;
  artistName: string;
  album?: string | null;
  albumTitle?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  externalProvider?: string | null;
  externalId?: string | null;
}

export interface JamStateSnapshot {
  jamId: string;
  roomId: string;
  sessionId: string;
  revision: number;
  streamGeneration: number;
  status: JamPlaybackStatus;
  state: JamPlaybackStatus;
  isPlaying: boolean;
  trackId: string | null;
  track: JamTrackSummary | null;
  title?: string;
  artist?: string;
  album?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  basePositionMs: number;
  positionMs: number;
  startedAt: string | null;
  playbackRate: number;
  updatedByUserId: string | null;
  previousTrackCount: number;
  serverTimestampMs: number;
  transitionId?: string | null;
  transitionPhase?: JamTransitionPhase | null;
  startAtServerMs?: number | null;
  requiredUserIds?: string[];
  readyUserIds?: string[];
  timedOutUserIds?: string[];
  diagnostics?: JamTransitionDiagnostics | null;
  queue?: RoomQueueItem[];
  smartQueueEnabled?: boolean;
  reason?: string;
  sourceId?: string;
  error?: string;
}

export interface PlaybackSourceDefinition {
  id: string;
  title: string;
  artist: string;
  path: string;
  environment: 'development' | 'test';
}

export interface DirectPlayTimingTelemetry {
  cacheHit: boolean;
  resolveMs: number;
  downloadMs: number;
  verifyMs: number;
  promoteMs: number;
  totalMs: number;
  storageBackend: string;
  provider: string;
  sizeBytes: number;
  throughputKBps?: number;
}

export interface ResolvedPersonalDirectAsset {
  track: Track;
  storageBackend: 'local_disk' | 'cloudflare_r2';
  storagePurpose: 'vault' | 'hot_cache';
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  etag: string;
  hotCacheEntryId: string | null;
  codec?: string | null;
  timing?: DirectPlayTimingTelemetry;
}

function resolveTestSinePath(): string {
  if (process.env.TEST_AUDIO_PATH && fs.existsSync(process.env.TEST_AUDIO_PATH)) {
    return process.env.TEST_AUDIO_PATH;
  }
  const containerPath = '/app/test-data/sine.wav';
  if (fs.existsSync(containerPath)) {
    return containerPath;
  }
  const hostPath = path.resolve(__dirname, '../../../../test-data/sine.wav');
  if (fs.existsSync(hostPath)) {
    return hostPath;
  }
  const serverPath = path.resolve(process.cwd(), 'test-data/sine.wav');
  if (fs.existsSync(serverPath)) {
    return serverPath;
  }
  return containerPath;
}

export const ALLOWED_PLAYBACK_SOURCES: Record<string, PlaybackSourceDefinition> = {
  'development-sine': {
    id: 'development-sine',
    title: 'Deterministic Test Sine Tone (440Hz)',
    artist: 'Afterhours Test Rig',
    path: resolveTestSinePath(),
    environment: 'development',
  },
};

@Injectable()
export class RoomsPlaybackService {
  private readonly logger = new Logger(RoomsPlaybackService.name);
  private readonly activePreparations = new Map<string, Promise<void>>();
  private readonly prewarmControllers = new Map<string, AbortController>();
  private readonly smartQueueSyncGen = new Map<string, number>();
  private readonly smartQueueSyncQueues = new Map<string, Promise<void>>();

  constructor(
    @InjectRepository(Room)
    private readonly roomRepository: Repository<Room>,
    @InjectRepository(RoomPlayback)
    private readonly playbackRepository: Repository<RoomPlayback>,
    @InjectRepository(Track)
    private readonly trackRepository: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepository: Repository<TrackSource>,
    @Inject(forwardRef(() => AudioService))
    private readonly audioService: AudioService,
    private readonly wsBroadcaster: WsBroadcasterService,
    private readonly providerManager: ProviderManagerService,
    @Optional()
    @Inject(forwardRef(() => QueueService))
    private readonly queueService?: QueueService,
    @Optional()
    @InjectRepository(RoomMember)
    private readonly memberRepository?: Repository<RoomMember>,
    @Optional()
    private readonly jamCoordinator?: JamStateCoordinatorService,
    @Optional()
    @Inject(forwardRef(() => RoomPresenceService))
    private readonly presenceService?: RoomPresenceService,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly storageService?: StorageService,
    @Optional()
    private readonly hotCacheService?: HotCacheService,
    @Optional()
    private readonly soundcloudProvider?: SoundCloudProvider,
    @Optional()
    private readonly ytdlpRunner?: YtdlpRunnerService,
    @Optional()
    private readonly operationalSwitches?: OperationalSwitchesService,
    @Optional()
    private readonly musicSourceConfig?: MusicSourceConfigService,
    @Optional()
    private readonly deezerProvider?: DeezerProvider,
    @Optional()
    private readonly canonicalCatalog?: CanonicalCatalogService,
    @Optional()
    private readonly perfMetrics?: PlaybackPerformanceMetricsService,
    @Optional()
    private readonly fullTrackResolver?: CatalogFullTrackResolverService,
    @Optional()
    private readonly listeningHistoryService?: ListeningHistoryService,
    @Optional()
    private readonly providerHealth?: ProviderHealthService,
  ) {}

  private getSourceResolutionTimeoutMs(): number {
    const val = Number(
      this.configService?.get('JAM_SOURCE_RESOLUTION_TIMEOUT_MS') ??
        process.env.JAM_SOURCE_RESOLUTION_TIMEOUT_MS ??
        20000,
    );
    return Number.isFinite(val) && val > 0 ? val : 20000;
  }

  private getReadyTimeoutMs(): number {
    const val = Number(
      this.configService?.get('JAM_READY_TIMEOUT_MS') ??
        process.env.JAM_READY_TIMEOUT_MS ??
        4500,
    );
    return Number.isFinite(val) && val > 0 ? val : 4500;
  }

  private getScheduledStartLeadMs(): number {
    const val = Number(
      this.configService?.get('JAM_SCHEDULED_START_LEAD_MS') ??
        process.env.JAM_SCHEDULED_START_LEAD_MS ??
        450,
    );
    return Number.isFinite(val) && val > 0 ? val : 450;
  }

  private getConnectedParticipantIds(roomId: string): string[] {
    if (!this.presenceService) {
      return [];
    }
    return this.presenceService.getConnectedUserIds(roomId);
  }

  private scheduleTwinSmartQueueSync(
    roomId: string,
    trackId: string | null | undefined,
    revision: number,
  ): void {
    if (
      !this.queueService ||
      typeof this.queueService.syncSmartQueueBuffer !== 'function'
    ) {
      return;
    }

    const nextGen = (this.smartQueueSyncGen.get(roomId) ?? 0) + 1;
    this.smartQueueSyncGen.set(roomId, nextGen);

    const prevChain = this.smartQueueSyncQueues.get(roomId) ?? Promise.resolve();
    const runTask = async () => {
      if (this.smartQueueSyncGen.get(roomId) !== nextGen) {
        return;
      }
      try {
        const updated = await this.queueService!.syncSmartQueueBuffer(roomId, {
          currentTrackId: trackId,
        });
        if (this.smartQueueSyncGen.get(roomId) !== nextGen) {
          return;
        }
        await this.queueService!.broadcastQueueUpdated(roomId, revision, updated);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `[TwinSmartQueue] Async queue sync failed for room ${roomId}: ${msg}`,
        );
      }
    };

    const nextChain = prevChain.then(runTask, runTask).finally(() => {
      if (this.smartQueueSyncQueues.get(roomId) === nextChain) {
        this.smartQueueSyncQueues.delete(roomId);
      }
    });
    this.smartQueueSyncQueues.set(roomId, nextChain);
  }

  public async waitForPreparation(roomId: string): Promise<void> {
    const pending = this.activePreparations.get(roomId);
    if (pending) {
      await pending.catch(() => undefined);
    }
  }

  private get coordinator(): JamStateCoordinatorService {
    return this.jamCoordinator ?? defaultJamStateCoordinator;
  }

  private async assertJamParticipant(
    room: Room,
    userId: string,
    action = 'control playback',
  ): Promise<void> {
    const isHost = Boolean(room.hostId && room.hostId === userId);
    const isOwner = room.ownerId === userId;
    if (isHost || isOwner) {
      return;
    }
    if (this.memberRepository) {
      const membership = await this.memberRepository.findOne({
        where: { roomId: room.id, userId },
      });
      if (membership) {
        return;
      }
    }
    throw new ForbiddenException(`Only participants in this Jam can ${action}`);
  }

  private ensureRevisionConstraint(
    playback: Pick<RoomPlayback, 'revision'> | null | undefined,
    expectedRevision?: number,
  ): void {
    if (expectedRevision === undefined || expectedRevision === null) {
      return;
    }
    const currentRevision = playback?.revision ?? 1;
    if (currentRevision !== expectedRevision) {
      throw new ConflictException({
        message: 'Jam state has changed; retry with latest revision',
        expectedRevision,
        currentRevision,
      });
    }
  }

  private createDefaultPlayback(roomId: string): RoomPlayback {
    return this.playbackRepository.create({
      roomId,
      trackId: null,
      isPlaying: false,
      status: 'idle',
      basePositionMs: 0,
      startedAt: null,
      playbackRate: 1.0,
      streamGeneration: 1,
      revision: 1,
      previousTrackIds: [],
      updatedByUserId: null,
      version: 1,
    });
  }

  private computePositionMs(
    playback: Pick<RoomPlayback, 'basePositionMs' | 'isPlaying' | 'startedAt' | 'playbackRate'> | null | undefined,
    durationMs?: number | null,
    nowMs = Date.now(),
  ): number {
    if (!playback) return 0;
    let pos = playback.basePositionMs || 0;
    if (playback.isPlaying && playback.startedAt) {
      const startedMs =
        playback.startedAt instanceof Date
          ? playback.startedAt.getTime()
          : new Date(playback.startedAt as unknown as string).getTime();
      if (Number.isFinite(startedMs)) {
        pos += Math.max(0, (nowMs - startedMs) * (playback.playbackRate || 1.0));
      }
    }
    pos = Math.max(0, Math.round(pos));
    if (durationMs && durationMs > 0) {
      return Math.min(pos, durationMs);
    }
    return pos;
  }

  private toTrackSummary(
    track?: Partial<Track> | null,
    fallback?: Partial<JamTrackSummary>,
  ): JamTrackSummary | null {
    if (!track && !fallback?.title) {
      return null;
    }
    const title = track?.title || fallback?.title || 'Unknown Track';
    const artist =
      track?.artistName ||
      track?.artist?.name ||
      fallback?.artistName ||
      fallback?.artist ||
      'Unknown Artist';
    const album = track?.albumTitle ?? track?.album?.title ?? fallback?.albumTitle ?? fallback?.album ?? null;
    return {
      id: track?.id ?? fallback?.id,
      title,
      artist,
      artistName: artist,
      album,
      albumTitle: album,
      coverUrl: track?.coverUrl ?? fallback?.coverUrl ?? null,
      durationMs: track?.durationMs ?? fallback?.durationMs ?? null,
      externalProvider:
        (track as any)?.externalProvider ??
        track?.sources?.[0]?.provider ??
        fallback?.externalProvider ??
        null,
      externalId:
        (track as any)?.externalId ??
        track?.sources?.[0]?.externalId ??
        fallback?.externalId ??
        null,
    };
  }

  public buildPlaybackStatePayload(
    roomId: string,
    playback: Partial<RoomPlayback> | null | undefined,
    opts?: {
      status?: JamPlaybackStatus;
      reason?: string;
      sourceId?: string;
      error?: string;
      trackSummary?: JamTrackSummary | null;
      queue?: RoomQueueItem[];
      nowMs?: number;
      transitionId?: string | null;
      transitionPhase?: JamTransitionPhase | null;
      startAtServerMs?: number | null;
      requiredUserIds?: string[];
      readyUserIds?: string[];
      timedOutUserIds?: string[];
      diagnostics?: JamTransitionDiagnostics | null;
      smartQueueEnabled?: boolean;
    },
  ): JamStateSnapshot {
    const nowMs = opts?.nowMs ?? Date.now();
    const activeTransition = this.coordinator.getTransition(roomId);
    const matchesTransition =
      activeTransition &&
      playback?.streamGeneration !== undefined &&
      activeTransition.generation === playback.streamGeneration;
    const effectiveTransition =
      opts?.transitionId !== undefined
        ? activeTransition && activeTransition.transitionId === opts.transitionId
          ? activeTransition
          : null
        : matchesTransition
          ? activeTransition
          : null;

    const summary =
      opts?.trackSummary ??
      this.toTrackSummary(playback?.track ?? null, effectiveTransition?.trackMetadata);
    const isPlaying = Boolean(playback?.isPlaying);
    const derivedStatus: JamPlaybackStatus =
      opts?.status ??
      playback?.status ??
      (isPlaying ? 'playing' : playback?.trackId ? 'paused' : 'idle');
    const basePositionMs = Math.max(0, Math.round(playback?.basePositionMs || 0));
    const positionMs = this.computePositionMs(
      playback as RoomPlayback | undefined,
      summary?.durationMs ?? null,
      nowMs,
    );
    const startedAtIso =
      playback?.startedAt instanceof Date
        ? playback.startedAt.toISOString()
        : (playback?.startedAt as unknown as string | null) ?? null;
    const derivedStartAtMs =
      opts?.startAtServerMs !== undefined
        ? opts.startAtServerMs
        : effectiveTransition?.startAtServerMs ??
          (isPlaying && playback?.startedAt
            ? new Date(playback.startedAt as unknown as string).getTime()
            : null);

    return {
      jamId: roomId,
      roomId,
      sessionId: roomId,
      revision: playback?.revision ?? 1,
      streamGeneration: playback?.streamGeneration ?? 1,
      status: derivedStatus,
      state: derivedStatus,
      isPlaying,
      trackId: playback?.trackId ?? summary?.id ?? null,
      track: summary,
      title: summary?.title,
      artist: summary?.artist,
      album: summary?.album,
      coverUrl: summary?.coverUrl,
      durationMs: summary?.durationMs,
      basePositionMs,
      positionMs,
      startedAt: startedAtIso,
      playbackRate: playback?.playbackRate ?? 1.0,
      updatedByUserId: playback?.updatedByUserId ?? null,
      previousTrackCount: Array.isArray(playback?.previousTrackIds)
        ? playback.previousTrackIds.length
        : 0,
      serverTimestampMs: nowMs,
      ...(opts?.transitionId !== undefined
        ? { transitionId: opts.transitionId }
        : effectiveTransition
          ? { transitionId: effectiveTransition.transitionId }
          : {}),
      ...(opts?.transitionPhase !== undefined
        ? { transitionPhase: opts.transitionPhase }
        : effectiveTransition
          ? { transitionPhase: effectiveTransition.phase }
          : {}),
      ...(derivedStartAtMs !== null && derivedStartAtMs !== undefined
        ? { startAtServerMs: derivedStartAtMs }
        : {}),
      ...(opts?.requiredUserIds !== undefined
        ? { requiredUserIds: opts.requiredUserIds }
        : effectiveTransition
          ? { requiredUserIds: Array.from(effectiveTransition.requiredUserIds) }
          : {}),
      ...(opts?.readyUserIds !== undefined
        ? { readyUserIds: opts.readyUserIds }
        : effectiveTransition
          ? { readyUserIds: Array.from(effectiveTransition.readyUserIds) }
          : {}),
      ...(opts?.timedOutUserIds ? { timedOutUserIds: opts.timedOutUserIds } : {}),
      ...(opts?.diagnostics !== undefined
        ? { diagnostics: opts.diagnostics }
        : effectiveTransition
          ? { diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId) }
          : {}),
      ...(opts?.reason ? { reason: opts.reason } : {}),
      ...(opts?.sourceId ? { sourceId: opts.sourceId } : {}),
      ...(opts?.error ? { error: opts.error } : {}),
      ...(opts?.queue ? { queue: opts.queue } : {}),
      ...(opts?.smartQueueEnabled !== undefined
        ? { smartQueueEnabled: opts.smartQueueEnabled }
        : {}),
    };
  }

  /**
   * Atomically increments the Jam revision for queue mutations inside a serialized critical section.
   */
  public async bumpRevision(
    roomId: string,
    userId?: string,
    expectedRevision?: number,
  ): Promise<number> {
    let playback = await this.playbackRepository.findOne({ where: { roomId } });
    if (!playback) {
      playback = this.createDefaultPlayback(roomId);
    }
    this.ensureRevisionConstraint(playback, expectedRevision);
    playback.revision = (playback.revision || 1) + 1;
    if (userId) {
      playback.updatedByUserId = userId;
    }
    await this.playbackRepository.save(playback);
    return playback.revision;
  }

  /**
   * Returns the complete authoritative state snapshot for a Jam.
   */
  public async getAuthoritativeState(
    roomId: string,
    userId?: string,
  ): Promise<JamStateSnapshot> {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['playback', 'playback.track', 'playback.track.artist', 'playback.track.album'],
    });
    if (!room) {
      throw new NotFoundException(`Room with ID ${roomId} not found`);
    }
    if (userId) {
      await this.assertJamParticipant(room, userId, 'access Jam state');
    }
    const queue = this.queueService ? await this.queueService.getQueue(roomId) : undefined;
    return this.buildPlaybackStatePayload(roomId, room.playback, {
      queue,
      smartQueueEnabled: room.smartQueueEnabled ?? true,
    });
  }

  /**
   * Resolves or persists a Track entity for queue/handoff without starting FFmpeg playback.
   */
  public async ensureTrackEntity(params: {
    trackId?: string;
    provider?: string;
    externalId?: string;
    title?: string;
    artistName?: string;
    albumTitle?: string;
    coverUrl?: string;
    durationMs?: number;
  }): Promise<Track> {
    let { trackId, provider, externalId, title, artistName, albumTitle, coverUrl, durationMs } = params;

    if (trackId && trackId.includes(':') && !(provider && externalId)) {
      const colonIdx = trackId.indexOf(':');
      const p = trackId.substring(0, colonIdx);
      const extId = trackId.substring(colonIdx + 1);
      if (p && extId) {
        provider = p;
        externalId = extId;
        trackId = undefined;
      }
    }

    if (trackId) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trackId);
      if (isUuid) {
        const existing = await this.trackRepository.findOne({
          where: { id: trackId },
          relations: ['artist', 'album'],
        });
        if (existing) return existing;
      } else {
        const ts = await this.trackSourceRepository.findOne({
          where: { externalId: trackId, status: TrackSourceStatus.Active },
          relations: ['track', 'track.artist', 'track.album'],
        });
        if (ts?.track) return ts.track;
      }
    }

    if (provider && externalId) {
      const normalizedProvider = provider.toLowerCase();
      const existingSource = await this.trackSourceRepository.findOne({
        where: {
          provider: normalizedProvider,
          externalId,
          status: TrackSourceStatus.Active,
        },
        relations: ['track', 'track.artist', 'track.album'],
      });
      if (existingSource?.track) {
        return existingSource.track;
      }

      const providerInstance = this.providerManager.getProvider(normalizedProvider);
      if (!providerInstance) {
        throw new BadRequestException(`Unknown music provider: "${provider}"`);
      }

      const metadata =
        title && artistName
          ? {
              id: externalId,
              provider: normalizedProvider,
              externalId,
              title,
              artistName,
              albumTitle,
              artworkUrl: coverUrl,
              durationMs: durationMs || 0,
              isPlayable: true,
            }
          : await this.providerManager.getTrackDetails(normalizedProvider, externalId);

      if (!metadata) {
        throw new NotFoundException(`Track "${externalId}" not found on provider "${provider}"`);
      }

      const isExternalUserUpload =
        normalizedProvider === 'youtube' || normalizedProvider === 'soundcloud';
      const cleanedMeta = isExternalUserUpload
        ? resolveConservativeArtistTitle({
            title: metadata.title,
            artistName: metadata.artistName,
            uploaderName: (metadata as any).uploaderName ?? metadata.artistName,
            artists: (metadata as any).artists,
            isOfficialArtist: Boolean((metadata as any).isOfficialArtist),
            provider: normalizedProvider,
          })
        : null;

      const canonicalTitle = cleanedMeta ? cleanedMeta.title : metadata.title;
      const canonicalArtist = cleanedMeta ? cleanedMeta.artistName : metadata.artistName;

      const createdTrack = await this.trackRepository.save(
        this.trackRepository.create({
          title: canonicalTitle,
          artistName: canonicalArtist,
          albumTitle: metadata.albumTitle || null,
          durationMs: metadata.durationMs || 0,
          coverUrl: metadata.artworkUrl || null,
          recordingType: RecordingType.Original,
          metadataStatus: 'verified',
        }),
      );

      if (normalizedProvider !== 'deezer') {
        await this.trackSourceRepository.save(
          this.trackSourceRepository.create({
            trackId: createdTrack.id,
            sourceType: TrackSourceType.External,
            provider: normalizedProvider,
            externalId,
            priority: 1,
            status: TrackSourceStatus.Active,
          }),
        );
      }

      if (this.canonicalCatalog) {
        const mapped = await this.canonicalCatalog
          .upsertProviderTrackAsset({
            provider: normalizedProvider,
            providerTrackId: externalId,
            legacyTrackId: createdTrack.id,
            title: createdTrack.title,
            artistName: createdTrack.artistName || 'Unknown Artist',
            artists: cleanedMeta?.artists,
            uploaderName: cleanedMeta?.uploaderName ?? null,
            isOfficialArtist: Boolean((metadata as any).isOfficialArtist),
            albumTitle: createdTrack.albumTitle,
            durationMs: createdTrack.durationMs,
            artworkUrl: createdTrack.coverUrl,
          })
          .catch(() => null);
        if (mapped) {
          createdTrack.canonicalTrackId = mapped.canonicalTrack.id;
        }
      }

      return createdTrack;
    }

    throw new BadRequestException('Either trackId or provider and externalId must be provided');
  }

  /**
   * Transfers a paused Personal track and position into a newly created Room without starting audio.
   */
  public async handoffPausedPlayback(
    roomId: string,
    userId: string,
    params: {
      trackId?: string;
      provider?: string;
      externalId?: string;
      seekPositionMs?: number;
      title?: string;
      artistName?: string;
      albumTitle?: string;
      coverUrl?: string;
      durationMs?: number;
    },
  ): Promise<RoomPlayback> {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['playback'],
    });
    if (!room) {
      throw new NotFoundException(`Room with ID ${roomId} not found`);
    }
    if (room.hostId !== userId && room.ownerId !== userId) {
      throw new ForbiddenException('Only room owner or host can initialize paused room playback');
    }

    const track = await this.ensureTrackEntity(params);
    const posMs = Math.max(0, Math.round(params.seekPositionMs || 0));

    let playback = room.playback;
    if (!playback) {
      playback = this.createDefaultPlayback(room.id);
    }
    playback.trackId = track.id;
    if (playback.track && playback.track.id !== track.id) {
      playback.track = null;
    }
    playback.isPlaying = false;
    playback.status = 'paused';
    playback.startedAt = null;
    playback.basePositionMs = posMs;
    playback.streamGeneration = (playback.streamGeneration || 1) + 1;
    playback.revision = (playback.revision || 1) + 1;
    playback.updatedByUserId = userId;

    await this.playbackRepository.save(playback);

    const summary = this.toTrackSummary(track);
    this.wsBroadcaster.broadcastSystem(
      roomId,
      WsEvent.PlaybackState,
      this.buildPlaybackStatePayload(roomId, playback, {
        status: 'paused',
        reason: 'paused',
        trackSummary: summary,
      }),
    );

    (playback as any).track = track;
    return playback;
  }

  private throwUnplayableCanonicalError(
    resolved: { playable: boolean; status?: string; reason: string },
    context?: { trackId?: string; provider?: string },
  ): never {
    const isTemp =
      resolved.status === 'provider_disabled' ||
      resolved.status === 'temporarily_unavailable';
    const isPreviewOrMeta =
      resolved.status === 'preview_only' ||
      resolved.status === 'metadata_only';
    throw createPlaybackHttpException(
      isTemp
        ? HttpStatus.SERVICE_UNAVAILABLE
        : isPreviewOrMeta
          ? HttpStatus.UNPROCESSABLE_ENTITY
          : HttpStatus.BAD_GATEWAY,
      {
        code: isTemp
          ? 'PROVIDER_UNAVAILABLE'
          : isPreviewOrMeta
            ? 'NO_PLAYABLE_SOURCE'
            : 'SOURCE_UNAVAILABLE',
        message: resolved.reason,
        retryable: isTemp,
        ...(context?.trackId ? { trackId: context.trackId } : {}),
        ...(context?.provider ? { provider: context.provider } : {}),
      },
    );
  }

  /**
   * Resolves audio source (local file or external direct URL) for a track.
   * Supports:
   * - Catalog track UUID (resolves either local vault file or active external source)
   * - On-demand external track provisioning via { provider, externalId }
   */
  public async resolveTrackAudioSource(params: {
    trackId?: string;
    provider?: string;
    externalId?: string;
    seekPositionMs?: number;
    title?: string;
    artistName?: string;
    albumTitle?: string;
    coverUrl?: string;
    durationMs?: number;
  }): Promise<{ track: Track; source: AudioSourceDescriptor }> {
    const { trackId, provider, externalId, seekPositionMs, title, artistName, albumTitle, coverUrl, durationMs } = params;

    // Case 1: External provider track specified directly
    if (provider && externalId) {
      const providerInstance = this.providerManager.getProvider(provider);
      if (!providerInstance) {
        throw new BadRequestException(`Unknown music provider: "${provider}"`);
      }
      if (!providerInstance.getCapabilities().canStream) {
        // Metadata-only providers (e.g. Deezer) must resolve a full-track canonical sibling; never treat preview audio as full playback
        const cleanProvider = provider.toLowerCase();
        if (this.fullTrackResolver && this.canonicalCatalog) {
          const existingAsset = await this.canonicalCatalog
            .findAssetByProvider(cleanProvider, externalId)
            .catch(() => null);
          let canonicalTrackId = existingAsset?.canonicalTrackId ?? null;

          if (!canonicalTrackId) {
            let trackTitle = title;
            let trackArtist = artistName;
            let trackAlbum = albumTitle;
            let trackDuration = durationMs;
            let trackArtwork = coverUrl;
            let trackIsrc: string | undefined;

            if (!trackTitle || !trackArtist) {
              const details = await this.providerManager
                .getTrackDetails(cleanProvider, externalId)
                .catch(() => null);
              if (details) {
                trackTitle = trackTitle || details.title;
                trackArtist = trackArtist || details.artistName;
                trackAlbum = trackAlbum || details.albumTitle || undefined;
                trackDuration = trackDuration || details.durationMs;
                trackArtwork = trackArtwork || details.artworkUrl || undefined;
                trackIsrc = details.isrc || undefined;
              }
            }

            if (trackTitle) {
              const upserted = await this.canonicalCatalog
                .upsertProviderTrackAsset({
                  provider: cleanProvider,
                  providerTrackId: externalId,
                  playbackCapability: TrackAssetPlaybackCapability.Preview,
                  availabilityState: TrackAssetAvailabilityState.PreviewOnly,
                  title: trackTitle,
                  artistName: trackArtist || 'Unknown Artist',
                  albumTitle: trackAlbum ?? null,
                  durationMs: trackDuration ?? 0,
                  artworkUrl: trackArtwork ?? null,
                  isrc: trackIsrc ?? null,
                })
                .catch(() => null);
              canonicalTrackId = upserted?.canonicalTrack.id ?? null;
            }
          }

          if (canonicalTrackId) {
            const resolved = await this.fullTrackResolver.resolveCanonicalTrack(canonicalTrackId);
            if (resolved.playable) {
              if (resolved.preferredTrackId) {
                return this.resolveTrackAudioSource({
                  ...params,
                  trackId: resolved.preferredTrackId,
                  provider: undefined,
                  externalId: undefined,
                });
              }
              if (
                resolved.preferredProvider &&
                resolved.preferredExternalId &&
                resolved.preferredProvider.toLowerCase() !== cleanProvider
              ) {
                return this.resolveTrackAudioSource({
                  ...params,
                  trackId: undefined,
                  provider: resolved.preferredProvider,
                  externalId: resolved.preferredExternalId,
                });
              }
            }
            this.throwUnplayableCanonicalError(resolved, { trackId, provider: cleanProvider });
          }
        }
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'NO_PLAYABLE_SOURCE',
          message: `Provider "${provider}" is preview-only and no full-length playable source is available`,
          retryable: false,
          ...(trackId ? { trackId } : {}),
          provider: cleanProvider,
        });
      }

      let trackSource = await this.trackSourceRepository.findOne({
        where: {
          provider: provider.toLowerCase(),
          externalId: externalId,
          status: TrackSourceStatus.Active,
        },
        relations: ['track', 'track.artist', 'track.album'],
      });

      let track = trackSource?.track;

      // Vault-First Check: If track already exists and Vault is enabled, check local Vault media asset
      const vaultEnabled = (await this.musicSourceConfig?.isVaultEnabled()) ?? true;
      if (track && vaultEnabled) {
        try {
          const { filePath } = await this.resolveTrackFilePath(track.id);
          if (filePath && fs.existsSync(filePath)) {
            this.logger.log(
              `Vault-First Priority: using local Vault media asset for "${track.title}" (${track.id}) instead of remote provider`,
            );
            return {
              track,
              source: {
                sourceType: 'file',
                uri: filePath,
                seekPositionMs: seekPositionMs || 0,
              },
            };
          }
        } catch {
          // No local vault asset exists; proceed with remote stream resolution
        }
      }

      if (!track) {
        // Fetch metadata from provider adapter or use client-provided metadata from search
        const metadata = (title && artistName)
          ? {
              id: externalId,
              provider,
              externalId,
              title,
              artistName,
              albumTitle,
              artworkUrl: coverUrl,
              durationMs: durationMs || 0,
              isPlayable: true,
            }
          : await this.providerManager.getTrackDetails(provider, externalId);

        if (!metadata) {
          throw new NotFoundException(
            `Track "${externalId}" not found on provider "${provider}"`,
          );
        }

        if (!metadata.isPlayable) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `Track "${metadata.title}" is metadata-only and cannot be streamed`,
            retryable: false,
            ...(trackId ? { trackId } : {}),
            provider: provider.toLowerCase(),
          });
        }

        // Persist distinct external track identity (never substitute another track by title/artist)
        track = this.trackRepository.create({
          title: metadata.title,
          artistName: metadata.artistName,
          albumTitle: metadata.albumTitle || null,
          durationMs: metadata.durationMs,
          coverUrl: metadata.artworkUrl || null,
          recordingType: RecordingType.Original,
          metadataStatus: 'verified',
        });
        track = await this.trackRepository.save(track);

        trackSource = this.trackSourceRepository.create({
          trackId: track.id,
          sourceType: TrackSourceType.External,
          provider: provider.toLowerCase(),
          externalId: externalId,
          priority: 1,
          status: TrackSourceStatus.Active,
        });
        await this.trackSourceRepository.save(trackSource);
      }

      const source = await this.resolveExternalSourceWithHotCache(
        provider,
        externalId,
        track,
        seekPositionMs,
      );
      return { track, source };
    }

    // Case 2: Resolved by trackId
    if (!trackId) {
      throw new BadRequestException('Either trackId or provider and externalId must be provided');
    }

    // Support prefixed external ID (e.g. "youtube:dQw4w9WgXcQ" or "audius:D740R")
    if (trackId.includes(':')) {
      const colonIdx = trackId.indexOf(':');
      const p = trackId.substring(0, colonIdx);
      const extId = trackId.substring(colonIdx + 1);
      if (p && extId) {
        return this.resolveTrackAudioSource({
          ...params,
          trackId: undefined,
          provider: p,
          externalId: extId,
        });
      }
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trackId);
    let track: Track | null = null;

    if (isUuid) {
      track = await this.trackRepository.findOne({
        where: { id: trackId },
        relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
      });
    } else {
      // Check if trackId is an externalId in track_sources
      const trackSource = await this.trackSourceRepository.findOne({
        where: { externalId: trackId, status: TrackSourceStatus.Active },
        relations: ['track', 'track.artist', 'track.album', 'track.sources', 'track.sources.mediaAsset'],
      });
      if (trackSource?.track) {
        track = trackSource.track;
      }
    }

    if (!track) {
      if (isUuid && this.fullTrackResolver) {
        const resolved = await this.fullTrackResolver
          .resolveCanonicalTrack(trackId)
          .catch(() => null);
        if (resolved) {
          if (!resolved.playable) {
            this.throwUnplayableCanonicalError(resolved, { trackId });
          }
          if (resolved.preferredTrackId) {
            return this.resolveTrackAudioSource({
              ...params,
              trackId: resolved.preferredTrackId,
              provider: undefined,
              externalId: undefined,
            });
          }
          if (resolved.preferredProvider && resolved.preferredExternalId) {
            return this.resolveTrackAudioSource({
              ...params,
              trackId: undefined,
              provider: resolved.preferredProvider,
              externalId: resolved.preferredExternalId,
            });
          }
        }
      }
      throw new NotFoundException(`Track with ID ${trackId} not found`);
    }

    const vaultEnabled = (await this.musicSourceConfig?.isVaultEnabled()) ?? true;

    // Priority 1: Check for managed MediaAsset via StorageProvider first (when Vault is enabled)
    if (vaultEnabled && this.storageService && track.sources && track.sources.length > 0) {
      for (const source of track.sources) {
        if (source.status !== TrackSourceStatus.Active || !source.mediaAsset?.storageKey) {
          continue;
        }
        const backend = source.mediaAsset.storageBackend || 'local_disk';
        try {
          const provider = this.storageService.getProvider(backend, 'vault');
          const readable = await provider.getReadableInput(source.mediaAsset.storageKey);
          return {
            track,
            source: {
              sourceType: readable.type === 'path' ? 'file' : 'url',
              uri: readable.target,
              seekPositionMs: seekPositionMs || 0,
              storageBackend: backend,
              storageKey: readable.storageKey || source.mediaAsset.storageKey,
              ...(readable.expiresAtMs !== undefined ? { expiresAtMs: readable.expiresAtMs } : {}),
              ...(readable.headers ? { headers: readable.headers } : {}),
            },
          };
        } catch (err) {
          // Never silently redirect a non-local backend (e.g. cloudflare_r2) to local_disk
          if (backend !== 'local_disk') {
            throw err;
          }
          // For local_disk missing files, try next source or legacy fallback
        }
      }
    }

    // Priority 1b: Legacy local vault file or media asset fallback (when Vault is enabled)
    if (vaultEnabled) {
      try {
        const { filePath } = await this.resolveTrackFilePath(trackId);
        if (filePath && fs.existsSync(filePath)) {
          return {
            track,
            source: {
              sourceType: 'file',
              uri: filePath,
              seekPositionMs: seekPositionMs || 0,
            },
          };
        }
      } catch {
        // Fall through to external provider resolution
      }
    }

    // Priority 2: Check if track has an active external streaming provider source
    const externalSource = track.sources?.find(
      (s) =>
        s.sourceType === TrackSourceType.External &&
        s.status === TrackSourceStatus.Active &&
        s.externalId &&
        this.providerManager.getProvider(s.provider)?.getCapabilities().canStream,
    );

    if (externalSource && externalSource.provider && externalSource.externalId) {
      const source = await this.resolveExternalSourceWithHotCache(
        externalSource.provider,
        externalSource.externalId,
        track,
        seekPositionMs,
      );
      return { track, source };
    }

    // M8.2.5: If a catalog/canonical track has only metadata/preview assets (e.g. Deezer) or non-streaming sources,
    // attempt canonical full-track resolution across enabled providers before failing.
    if (track.canonicalTrackId && this.fullTrackResolver) {
      const resolved = await this.fullTrackResolver
        .resolveCanonicalTrack(track.canonicalTrackId)
        .catch(() => null);
      if (resolved?.playable) {
        if (resolved.preferredTrackId && resolved.preferredTrackId !== track.id) {
          return this.resolveTrackAudioSource({
            ...params,
            trackId: resolved.preferredTrackId,
            provider: undefined,
            externalId: undefined,
          });
        }
        if (resolved.preferredProvider && resolved.preferredExternalId) {
          return this.resolveTrackAudioSource({
            ...params,
            trackId: undefined,
            provider: resolved.preferredProvider,
            externalId: resolved.preferredExternalId,
            title: params.title ?? track.title,
            artistName: params.artistName ?? track.artistName ?? undefined,
            albumTitle: params.albumTitle ?? track.albumTitle ?? undefined,
            coverUrl: params.coverUrl ?? track.coverUrl ?? undefined,
            durationMs: params.durationMs ?? track.durationMs ?? undefined,
          });
        }
      }
      if (resolved && !resolved.playable) {
        this.throwUnplayableCanonicalError(resolved, { trackId: track.id });
      }
    }

    if (!vaultEnabled) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Telegram Vault is currently disabled by administrator policy.',
        retryable: false,
        trackId: track.id,
      });
    }

    throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
      code: 'NO_PLAYABLE_SOURCE',
      message: `No audio file or playable stream found for track "${track.title}" on server`,
      retryable: false,
      trackId: track.id,
    });
  }

  /**
   * Resolves a track to a verified, browser-compatible stored asset in Hot Cache or Vault
   * for zero-FFmpeg Personal Direct Play via authenticated HTTP Range streaming.
   * On a Hot Cache miss, downloads the complete source into a temporary .part file, verifies it,
   * promotes it atomically via single-flight caching, and returns the stored asset descriptor.
   */
  public async resolveTrackForPersonalDirectPlay(params: {
    trackId?: string;
    provider?: string;
    externalId?: string;
    title?: string;
    artistName?: string;
    albumTitle?: string;
    coverUrl?: string;
    durationMs?: number;
    preResolvedSource?: ResolvedPlaybackSource;
    _startedAtMs?: number;
  }): Promise<ResolvedPersonalDirectAsset> {
    if (!this.storageService) {
      throw new InternalServerErrorException('StorageService is unavailable for Direct Play');
    }

    const opStartedAtMs = params._startedAtMs ?? Date.now();
    let verifyMsAcc = 0;

    const toLocalRelativeKey = (filePath: string): string => {
      const rootDir = path.resolve(this.storageService!.getLocalDiskProvider().getRootDir());
      const resolved = path.resolve(filePath);
      const rel = path.relative(rootDir, resolved);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        return rel.replace(/\\/g, '/');
      }
      return filePath;
    };

    const buildDirectAsset = async (opts: {
      track: Track;
      storageBackend: 'local_disk' | 'cloudflare_r2';
      storagePurpose: 'vault' | 'hot_cache';
      storageKey: string;
      hotCacheEntryId: string | null;
      codec?: string | null;
      container?: string | null;
      expectedSizeBytes?: number;
    }): Promise<ResolvedPersonalDirectAsset | null> => {
      const storageProvider = this.storageService!.getProvider(
        opts.storageBackend,
        opts.storagePurpose,
      );
      const stat = await storageProvider.headObject(opts.storageKey).catch(() => null);
      if (!stat || stat.sizeBytes <= 0) {
        return null;
      }

      const extOrContainer =
        path.extname(opts.storageKey) ||
        (opts.container ? `.${opts.container.replace(/^\./, '')}` : '') ||
        '';
      let effectiveExtOrContainer = extOrContainer;
      let effectiveCodec = opts.codec ?? null;

      if (opts.storageBackend === 'local_disk') {
        const readable = await storageProvider.getReadableInput(opts.storageKey).catch(() => null);
        if (readable?.type === 'path' && readable.target) {
          const verifyStart = Date.now();
          const detected = await detectAudioContainerFromFile(readable.target);
          verifyMsAcc += Date.now() - verifyStart;
          if (!detected) {
            throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
              code: 'UNSUPPORTED_AUDIO_FORMAT',
              message: `Asset "${opts.storageKey}" does not contain a recognized browser-compatible audio container.`,
              retryable: false,
              trackId: opts.track.id,
            });
          }
          effectiveExtOrContainer = detected.ext;
          if (detected.codec) {
            effectiveCodec = detected.codec;
          }
        }
      } else if (!effectiveCodec || !opts.container || opts.storagePurpose === 'vault') {
        const probeEnd = Math.min(stat.sizeBytes - 1, 65535);
        const headStream = await storageProvider
          .readStream(opts.storageKey, { start: 0, end: probeEnd })
          .catch(() => null);
        if (headStream) {
          const verifyStart = Date.now();
          const detected = await inspectAudioHeaderStream(headStream, 65536);
          verifyMsAcc += Date.now() - verifyStart;
          if (!detected) {
            throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
              code: 'UNSUPPORTED_AUDIO_FORMAT',
              message: `Asset "${opts.storageKey}" does not contain a recognized browser-compatible audio container.`,
              retryable: false,
              trackId: opts.track.id,
            });
          }
          effectiveExtOrContainer = detected.ext;
          if (detected.codec) {
            effectiveCodec = detected.codec;
          }
        }
      }

      const mimeType = resolveDirectPlayMimeType(effectiveExtOrContainer);
      if (!mimeType || !isBrowserDirectPlayCompatible(effectiveExtOrContainer, effectiveCodec)) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message: `Asset format "${effectiveExtOrContainer || effectiveCodec || 'unknown'}" is not browser-compatible for Personal Direct Play without transcoding.`,
          retryable: false,
          trackId: opts.track.id,
        });
      }

      const cleanEtag = stat.etag
        ? `"${stat.etag.replace(/^"+|"+$/g, '')}"`
        : `"${opts.storagePurpose}-${opts.track.id}-${stat.sizeBytes}"`;

      return {
        track: opts.track,
        storageBackend: opts.storageBackend,
        storagePurpose: opts.storagePurpose,
        storageKey: opts.storageKey,
        mimeType,
        sizeBytes: stat.sizeBytes,
        etag: cleanEtag,
        hotCacheEntryId: opts.hotCacheEntryId,
        codec: effectiveCodec,
      };
    };

    const resolveFromVaultForTrack = async (
      track: Track,
    ): Promise<ResolvedPersonalDirectAsset | null> => {
      if (track.sources && track.sources.length > 0) {
        for (const src of track.sources) {
          if (src.status !== TrackSourceStatus.Active || !src.mediaAsset?.storageKey) {
            continue;
          }
          const backend = (src.mediaAsset.storageBackend || 'local_disk') as
            | 'local_disk'
            | 'cloudflare_r2';
          const built = await buildDirectAsset({
            track,
            storageBackend: backend,
            storagePurpose: 'vault',
            storageKey: src.mediaAsset.storageKey,
            hotCacheEntryId: null,
            codec: src.mediaAsset.codec ?? null,
          });
          if (built) return built;
          if (backend !== 'local_disk') {
            throw new NotFoundException(`Stored asset missing from ${backend}`);
          }
        }
      }

      try {
        const { filePath } = await this.resolveTrackFilePath(track.id);
        if (filePath && fs.existsSync(filePath)) {
          const key = toLocalRelativeKey(filePath);
          const built = await buildDirectAsset({
            track,
            storageBackend: 'local_disk',
            storagePurpose: 'vault',
            storageKey: key,
            hotCacheEntryId: null,
          });
          if (built) return built;
        }
      } catch {
        // Fall through to Hot Cache / external download
      }
      return null;
    };

    let {
      trackId,
      provider,
      externalId,
      title,
      artistName,
      albumTitle,
      coverUrl,
      durationMs,
      preResolvedSource,
    } = params;

    const finalizeWithTiming = (
      asset: ResolvedPersonalDirectAsset,
      timing: {
        cacheHit: boolean;
        provider: string;
        resolveMs: number;
        downloadMs: number;
        verifyMs: number;
        promoteMs: number;
      },
    ): ResolvedPersonalDirectAsset => {
      const totalMs = Math.max(0, Date.now() - opStartedAtMs);
      const throughputKBps =
        timing.downloadMs > 0 && asset.sizeBytes > 0
          ? Math.round((asset.sizeBytes / 1024) / (timing.downloadMs / 1000))
          : undefined;
      const fullTiming: DirectPlayTimingTelemetry = {
        cacheHit: timing.cacheHit,
        resolveMs: Math.max(0, timing.resolveMs),
        downloadMs: Math.max(0, timing.downloadMs),
        verifyMs: Math.max(0, timing.verifyMs),
        promoteMs: Math.max(0, timing.promoteMs),
        totalMs,
        storageBackend: asset.storageBackend,
        provider: timing.provider,
        sizeBytes: asset.sizeBytes,
        ...(throughputKBps !== undefined ? { throughputKBps } : {}),
      };
      asset.timing = fullTiming;
      this.logger.log(
        `[DirectPlayTiming] cacheHit=${fullTiming.cacheHit} provider=${fullTiming.provider} backend=${fullTiming.storageBackend} sizeBytes=${fullTiming.sizeBytes} resolveMs=${fullTiming.resolveMs} downloadMs=${fullTiming.downloadMs} verifyMs=${fullTiming.verifyMs} promoteMs=${fullTiming.promoteMs} totalMs=${fullTiming.totalMs}${fullTiming.throughputKBps !== undefined ? ` throughputKBps=${fullTiming.throughputKBps}` : ''}`,
      );
      return asset;
    };

    if (trackId && trackId.includes(':') && !(provider && externalId)) {
      const colonIdx = trackId.indexOf(':');
      const p = trackId.substring(0, colonIdx);
      const extId = trackId.substring(colonIdx + 1);
      if (p && extId) {
        provider = p;
        externalId = extId;
        trackId = undefined;
      }
    }

    let resolvedTrack: Track | null = null;
    if (trackId) {
      const isUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trackId);
      if (isUuid) {
        resolvedTrack = await this.trackRepository.findOne({
          where: { id: trackId },
          relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
        });
      } else {
        const ts = await this.trackSourceRepository.findOne({
          where: { externalId: trackId, status: TrackSourceStatus.Active },
          relations: ['track', 'track.artist', 'track.album', 'track.sources', 'track.sources.mediaAsset'],
        });
        resolvedTrack = ts?.track ?? null;
      }
      if (!resolvedTrack) {
        if (isUuid && this.fullTrackResolver) {
          const canonicalResolved = await this.fullTrackResolver
            .resolveCanonicalTrack(trackId)
            .catch(() => null);
          if (canonicalResolved?.playable) {
            if (canonicalResolved.preferredTrackId) {
              return this.resolveTrackForPersonalDirectPlay({
                ...params,
                trackId: canonicalResolved.preferredTrackId,
                provider: undefined,
                externalId: undefined,
                preResolvedSource: canonicalResolved.resolvedSource,
                _startedAtMs: opStartedAtMs,
              });
            }
            if (canonicalResolved.preferredProvider && canonicalResolved.preferredExternalId) {
              return this.resolveTrackForPersonalDirectPlay({
                ...params,
                trackId: undefined,
                provider: canonicalResolved.preferredProvider,
                externalId: canonicalResolved.preferredExternalId,
                preResolvedSource: canonicalResolved.resolvedSource,
                _startedAtMs: opStartedAtMs,
              });
            }
          }
          if (canonicalResolved && !canonicalResolved.playable) {
            this.throwUnplayableCanonicalError(canonicalResolved, { trackId });
          }
        }
        throw createPlaybackHttpException(HttpStatus.NOT_FOUND, {
          code: 'TRACK_NOT_FOUND',
          message: `Track with ID ${trackId} not found`,
          retryable: false,
          trackId,
        });
      }
    } else if (provider && externalId) {
      resolvedTrack = await this.ensureTrackEntity({
        provider,
        externalId,
        title,
        artistName,
        albumTitle,
        coverUrl,
        durationMs,
      });
    } else {
      throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
        code: 'PLAYBACK_REQUEST_INVALID',
        message: 'Either trackId or provider and externalId must be provided',
        retryable: false,
      });
    }

    const policy = this.musicSourceConfig
      ? await this.musicSourceConfig.getPolicy()
      : {
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on' as const,
        };

    // 1. Vault-First Check
    if (policy.vaultEnabled) {
      const vaultDirect = await resolveFromVaultForTrack(resolvedTrack);
      if (vaultDirect) {
        return finalizeWithTiming(vaultDirect, {
          cacheHit: true,
          provider: 'vault',
          resolveMs: Date.now() - opStartedAtMs - verifyMsAcc,
          downloadMs: 0,
          verifyMs: verifyMsAcc,
          promoteMs: 0,
        });
      }
    }

    // 2. Determine target external provider & externalId (prefer streamable enabled sources over metadata-only)
    let targetProvider = provider?.toLowerCase();
    let targetExternalId = externalId;
    if (!targetProvider || !targetExternalId) {
      const externalSources = (resolvedTrack.sources ?? []).filter(
        (s) =>
          s.sourceType === TrackSourceType.External &&
          s.status === TrackSourceStatus.Active &&
          Boolean(s.provider && s.externalId),
      );
      const extSrc =
        (policy.soundcloudEnabled
          ? externalSources.find((s) => s.provider?.toLowerCase() === 'soundcloud')
          : undefined) ||
        (policy.youtubeMode !== 'off'
          ? externalSources.find((s) => s.provider?.toLowerCase() === 'youtube')
          : undefined) ||
        externalSources.find((s) => s.provider?.toLowerCase() !== 'deezer') ||
        externalSources[0];
      targetProvider = extSrc?.provider?.toLowerCase();
      targetExternalId = extSrc?.externalId ?? undefined;
    }

    if (!targetProvider || !targetExternalId) {
      if (resolvedTrack.canonicalTrackId && this.fullTrackResolver) {
        const canonicalResolved = await this.fullTrackResolver
          .resolveCanonicalTrack(resolvedTrack.canonicalTrackId)
          .catch(() => null);
        if (canonicalResolved?.playable) {
          if (
            canonicalResolved.preferredTrackId &&
            canonicalResolved.preferredTrackId !== resolvedTrack.id
          ) {
            return this.resolveTrackForPersonalDirectPlay({
              ...params,
              trackId: canonicalResolved.preferredTrackId,
              provider: undefined,
              externalId: undefined,
              preResolvedSource: canonicalResolved.resolvedSource,
              _startedAtMs: opStartedAtMs,
            });
          }
          if (canonicalResolved.preferredProvider && canonicalResolved.preferredExternalId) {
            targetProvider = canonicalResolved.preferredProvider.toLowerCase();
            targetExternalId = canonicalResolved.preferredExternalId;
            if (canonicalResolved.resolvedSource) {
              preResolvedSource = canonicalResolved.resolvedSource;
            }
          }
        }
      }
    }

    if (!targetProvider || !targetExternalId) {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: `No playable Vault or external asset found for "${resolvedTrack.title}"`,
        retryable: false,
        trackId: resolvedTrack.id,
      });
    }

    if (
      (targetProvider === 'soundcloud' && !policy.soundcloudEnabled) ||
      (targetProvider === 'youtube' && policy.youtubeMode === 'off')
    ) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'PROVIDER_UNAVAILABLE',
        message: `Music source "${targetProvider}" is currently disabled by administrator policy.`,
        retryable: false,
        trackId: resolvedTrack.id,
        provider: targetProvider,
      });
    }

    let canonicalTrackId: string | null = resolvedTrack.canonicalTrackId ?? null;
    let trackAssetId: string | null = null;
    if (this.canonicalCatalog) {
      const mapped = await this.canonicalCatalog
        .upsertProviderTrackAsset({
          provider: targetProvider,
          providerTrackId: targetExternalId,
          legacyTrackId: resolvedTrack.id,
          title: resolvedTrack.title,
          artistName: resolvedTrack.artistName || 'Unknown Artist',
          albumTitle: resolvedTrack.albumTitle,
          durationMs: resolvedTrack.durationMs,
          artworkUrl: resolvedTrack.coverUrl,
        })
        .catch(() => null);
      if (mapped) {
        canonicalTrackId = mapped.canonicalTrack.id;
        trackAssetId = mapped.asset.id;
      }
    }

    // 3. Hot Cache exact hit (zero FFmpeg) — never skip genuine short non-Deezer full tracks
    if (this.hotCacheService && targetProvider !== 'deezer') {
      const hit = await this.hotCacheService
        .getReadyEntry(targetProvider, targetExternalId)
        .catch(() => null);
      if (hit) {
        const directHit = await buildDirectAsset({
          track: resolvedTrack,
          storageBackend: hit.entry.storageBackend as 'local_disk' | 'cloudflare_r2',
          storagePurpose: 'hot_cache',
          storageKey: hit.entry.storageKey,
          hotCacheEntryId: hit.entry.id,
          codec: hit.entry.codec,
          container: hit.entry.container,
        });
        if (directHit) {
          return finalizeWithTiming(directHit, {
            cacheHit: true,
            provider: targetProvider,
            resolveMs: Date.now() - opStartedAtMs - verifyMsAcc,
            downloadMs: 0,
            verifyMs: verifyMsAcc,
            promoteMs: 0,
          });
        }
      }
    }

    // 4. Canonical sibling Hot Cache hit across enabled providers
    if (this.hotCacheService && canonicalTrackId) {
      const eligibleProviders: string[] = [];
      if (policy.soundcloudEnabled) eligibleProviders.push('soundcloud');
      if (policy.youtubeMode !== 'off') eligibleProviders.push('youtube');
      const canonicalHit = await this.hotCacheService
        .findReadyCanonicalEntry(canonicalTrackId, eligibleProviders)
        .catch(() => null);
      if (canonicalHit) {
        const directHit = await buildDirectAsset({
          track: resolvedTrack,
          storageBackend: canonicalHit.entry.storageBackend as 'local_disk' | 'cloudflare_r2',
          storagePurpose: 'hot_cache',
          storageKey: canonicalHit.entry.storageKey,
          hotCacheEntryId: canonicalHit.entry.id,
          codec: canonicalHit.entry.codec,
          container: canonicalHit.entry.container,
        });
        if (directHit) {
          return finalizeWithTiming(directHit, {
            cacheHit: true,
            provider: canonicalHit.entry.provider || targetProvider,
            resolveMs: Date.now() - opStartedAtMs - verifyMsAcc,
            downloadMs: 0,
            verifyMs: verifyMsAcc,
            promoteMs: 0,
          });
        }
      }
    }

    // 5. Cross-provider fallback if targetProvider is metadata-only / Deezer preview
    const targetAdapter = this.providerManager.getProvider(targetProvider);
    if (targetProvider === 'deezer' || !targetAdapter?.getCapabilities().canStream) {
      if (canonicalTrackId && this.fullTrackResolver) {
        const fallbackRes = await this.fullTrackResolver
          .resolveCanonicalTrack(canonicalTrackId)
          .catch(() => null);
        if (fallbackRes?.playable) {
          if (fallbackRes.preferredTrackId && fallbackRes.preferredTrackId !== resolvedTrack.id) {
            return this.resolveTrackForPersonalDirectPlay({
              ...params,
              trackId: fallbackRes.preferredTrackId,
              provider: undefined,
              externalId: undefined,
              preResolvedSource: fallbackRes.resolvedSource,
              _startedAtMs: opStartedAtMs,
            });
          }
          if (
            fallbackRes.preferredProvider &&
            fallbackRes.preferredExternalId &&
            fallbackRes.preferredProvider !== 'deezer'
          ) {
            targetProvider = fallbackRes.preferredProvider.toLowerCase();
            targetExternalId = fallbackRes.preferredExternalId;
            if (fallbackRes.resolvedSource) {
              preResolvedSource = fallbackRes.resolvedSource;
            }
          }
        }
      }
    }

    if (targetProvider === 'deezer') {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: `Track "${resolvedTrack.title}" on Deezer only provides a preview and has no full-track alternative.`,
        retryable: false,
        trackId: resolvedTrack.id,
        provider: 'deezer',
      });
    }

    // Re-check Hot Cache after cross-provider promotion
    if (this.hotCacheService) {
      const hitAfterResolve = await this.hotCacheService
        .getReadyEntry(targetProvider, targetExternalId)
        .catch(() => null);
      if (hitAfterResolve) {
        const directHit = await buildDirectAsset({
          track: resolvedTrack,
          storageBackend: hitAfterResolve.entry.storageBackend as 'local_disk' | 'cloudflare_r2',
          storagePurpose: 'hot_cache',
          storageKey: hitAfterResolve.entry.storageKey,
          hotCacheEntryId: hitAfterResolve.entry.id,
          codec: hitAfterResolve.entry.codec,
          container: hitAfterResolve.entry.container,
        });
        if (directHit) {
          return finalizeWithTiming(directHit, {
            cacheHit: true,
            provider: targetProvider,
            resolveMs: Date.now() - opStartedAtMs - verifyMsAcc,
            downloadMs: 0,
            verifyMs: verifyMsAcc,
            promoteMs: 0,
          });
        }
      }
    }

    if (await this.operationalSwitches?.isVaultOnlyMode()) {
      throw new ServiceUnavailableException(
        'Playback of uncached external tracks is disabled in Vault-Only Mode.',
      );
    }

    if (!this.hotCacheService || !this.hotCacheService.isEnabled()) {
      throw new ServiceUnavailableException(
        'Hot Cache must be enabled for Personal Direct Play when no Vault copy exists.',
      );
    }

    // 6. Cache-miss: blocking single-flight full download -> .part -> verify -> atomic Hot Cache promotion
    const resolveMs = Math.max(0, Date.now() - opStartedAtMs);
    let downloadMs = 0;
    let downloadVerifyMs = 0;
    const singleFlightStartMs = Date.now();

    const executeDownloadAndPromote = async (
      dlProvider: string,
      dlExternalId: string,
      preResolved?: ResolvedPlaybackSource,
    ) => {
      return this.hotCacheService!.cacheTrackSingleFlight(
        {
          provider: dlProvider,
          externalId: dlExternalId,
          canonicalTrackId,
          trackAssetId,
          title: resolvedTrack.title,
          artistName: resolvedTrack.artistName,
          durationMs: resolvedTrack.durationMs,
        },
        async (partPath) => {
          const dlStart = Date.now();
          const result = await this.downloadProviderToPartFile(
            dlProvider,
            dlExternalId,
            partPath,
            preResolved,
          );
          downloadVerifyMs += result.verifyMs ?? 0;
          downloadMs += Math.max(0, Date.now() - dlStart - (result.verifyMs ?? 0));
          return result;
        },
      );
    };

    let activeDownloadProvider = targetProvider;
    let downloadedEntry;
    try {
      downloadedEntry = await executeDownloadAndPromote(
        targetProvider,
        targetExternalId,
        preResolvedSource,
      );
    } catch (downloadErr: unknown) {
      // Controlled bidirectional fallback (soundcloud <-> youtube); never falls back to deezer
      if (
        targetProvider === 'soundcloud' &&
        policy.youtubeMode !== 'off' &&
        this.providerManager.getProvider('youtube')?.isEnabled() &&
        !this.providerHealth?.isCircuitOpen('youtube')
      ) {
        const fallbackYt = await this.resolveYouTubeFallbackForTrack(resolvedTrack).catch(() => null);
        if (fallbackYt) {
          this.logger.warn(
            `[DirectPlayFallback] SoundCloud download failed for "${resolvedTrack.title}"; falling back to YouTube (${fallbackYt.externalId})`,
          );
          activeDownloadProvider = 'youtube';
          try {
            downloadedEntry = await executeDownloadAndPromote(
              'youtube',
              fallbackYt.externalId,
              fallbackYt.resolvedSource,
            );
          } catch (ytErr: unknown) {
            throw classifyUpstreamPlaybackError(ytErr, {
              trackId: resolvedTrack.id,
              provider: 'youtube',
            });
          }
        } else {
          throw classifyUpstreamPlaybackError(downloadErr, {
            trackId: resolvedTrack.id,
            provider: activeDownloadProvider,
          });
        }
      } else if (
        targetProvider === 'youtube' &&
        policy.soundcloudEnabled &&
        this.providerManager.getProvider('soundcloud')?.isEnabled() &&
        !this.soundcloudProvider?.isCircuitOpen?.() &&
        !this.providerHealth?.isCircuitOpen('soundcloud')
      ) {
        const fallbackSc = await this.resolveSoundCloudFallbackForTrack(resolvedTrack).catch(() => null);
        if (fallbackSc) {
          this.logger.warn(
            `[DirectPlayFallback] YouTube download failed for "${resolvedTrack.title}"; falling back to SoundCloud (${fallbackSc.externalId})`,
          );
          activeDownloadProvider = 'soundcloud';
          try {
            downloadedEntry = await executeDownloadAndPromote(
              'soundcloud',
              fallbackSc.externalId,
              fallbackSc.resolvedSource,
            );
          } catch (scErr: unknown) {
            throw classifyUpstreamPlaybackError(scErr, {
              trackId: resolvedTrack.id,
              provider: 'soundcloud',
            });
          }
        } else {
          throw classifyUpstreamPlaybackError(downloadErr, {
            trackId: resolvedTrack.id,
            provider: activeDownloadProvider,
          });
        }
      } else {
        throw classifyUpstreamPlaybackError(downloadErr, {
          trackId: resolvedTrack.id,
          provider: activeDownloadProvider,
        });
      }
    }

    const totalCacheFlightMs = Math.max(0, Date.now() - singleFlightStartMs);
    const promoteMs = Math.max(0, totalCacheFlightMs - downloadMs - downloadVerifyMs);

    if (!downloadedEntry) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'SOURCE_UNAVAILABLE',
        message: `Unable to cache complete audio for "${resolvedTrack.title}" (${activeDownloadProvider})`,
        retryable: true,
        trackId: resolvedTrack.id,
        provider: activeDownloadProvider,
      });
    }

    const promoted = await buildDirectAsset({
      track: resolvedTrack,
      storageBackend: downloadedEntry.storageBackend as 'local_disk' | 'cloudflare_r2',
      storagePurpose: 'hot_cache',
      storageKey: downloadedEntry.storageKey,
      hotCacheEntryId: downloadedEntry.id,
      codec: downloadedEntry.codec,
      container: downloadedEntry.container,
    });
    if (!promoted) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'SOURCE_UNAVAILABLE',
        message: `Promoted Hot Cache asset missing for "${resolvedTrack.title}"`,
        retryable: true,
        trackId: resolvedTrack.id,
        provider: activeDownloadProvider,
      });
    }
    return finalizeWithTiming(promoted, {
      cacheHit: false,
      provider: activeDownloadProvider,
      resolveMs,
      downloadMs,
      verifyMs: downloadVerifyMs + verifyMsAcc,
      promoteMs,
    });
  }

  private async resolveYouTubeFallbackForTrack(track: Track): Promise<{
    externalId: string;
    resolvedSource?: ResolvedPlaybackSource;
  } | null> {
    const existingYt = track.sources?.find(
      (s) =>
        s.provider === 'youtube' &&
        s.status === TrackSourceStatus.Active &&
        Boolean(s.externalId),
    );
    if (existingYt?.externalId) {
      const resolved = await this.providerManager
        .resolvePlayback('youtube', existingYt.externalId, { isFallback: true })
        .catch(() => null);
      if (resolved?.uri && !resolved.isPreviewOnly) {
        return { externalId: existingYt.externalId, resolvedSource: resolved };
      }
    }

    const ytProvider = this.providerManager.getProvider('youtube');
    if (!ytProvider || !ytProvider.isEnabled()) return null;

    const query = `${track.artistName || ''} ${track.title}`.trim();
    if (!query) return null;
    const candidates = await ytProvider.searchTracks(query, 6).catch(() => []);
    const matched = selectBestYouTubeMatch(
      track.artistName || '',
      track.title || '',
      candidates,
    );
    if (!matched) return null;

    const playback = await this.providerManager
      .resolvePlayback('youtube', matched.candidate.externalId, { isFallback: true })
      .catch(() => null);
    if (!playback?.uri || playback.isPreviewOnly) return null;

    return {
      externalId: matched.candidate.externalId,
      resolvedSource: playback,
    };
  }

  private async resolveSoundCloudFallbackForTrack(track: Track): Promise<{
    externalId: string;
    resolvedSource?: ResolvedPlaybackSource;
  } | null> {
    if (
      this.soundcloudProvider?.isCircuitOpen?.() ||
      this.providerHealth?.isCircuitOpen('soundcloud')
    ) {
      return null;
    }

    const existingSc = track.sources?.find(
      (s) =>
        s.provider === 'soundcloud' &&
        s.status === TrackSourceStatus.Active &&
        Boolean(s.externalId),
    );
    if (existingSc?.externalId) {
      const resolved = await this.providerManager
        .resolvePlayback('soundcloud', existingSc.externalId, { isFallback: true })
        .catch(() => null);
      if (resolved?.uri && !resolved.isPreviewOnly) {
        return { externalId: existingSc.externalId, resolvedSource: resolved };
      }
    }

    const scProvider = this.providerManager.getProvider('soundcloud');
    if (!scProvider || !scProvider.isEnabled()) return null;

    const artist = (track.artistName || '').trim();
    const title = (track.title || '').trim();
    const query = `${artist} ${title}`.trim();
    if (!query || !artist || !title) return null;

    const candidates: NormalizedTrack[] = await scProvider
      .searchTracks(query, 6)
      .catch((): NormalizedTrack[] => []);
    const targetDurationMs = track.durationMs || 0;
    const normTargetTitle = normalizeForMatch(title);
    const normTargetArtist = normalizeForMatch(artist);
    const targetMods = extractVersionModifiers(title);

    const matched = candidates.find((c: NormalizedTrack) => {
      if (!c || !c.externalId || !c.isPlayable || c.isPreviewOnly || c.hasPreviewOnlyPlayback) {
        return false;
      }
      if (c.durationMs > 0 && c.durationMs < 32_000) return false;
      if (
        targetDurationMs > 31_000 &&
        c.durationMs > 0 &&
        Math.abs(c.durationMs - targetDurationMs) > 15_000
      ) {
        return false;
      }
      const candMods = extractVersionModifiers(c.title || '');
      for (const m of candMods) {
        if (m !== 'remastered' && !targetMods.has(m)) return false;
      }
      for (const m of targetMods) {
        if (!candMods.has(m)) return false;
      }
      const combined = normalizeForMatch(`${c.artistName || ''} ${c.title || ''}`);
      if (!combined.includes(normTargetArtist)) return false;
      const candTitleNorm = normalizeForMatch(c.title || '');
      return candTitleNorm.includes(normTargetTitle) || normTargetTitle.includes(candTitleNorm);
    });

    if (!matched) return null;

    const playback = await this.providerManager
      .resolvePlayback('soundcloud', matched.externalId, { isFallback: true })
      .catch(() => null);
    if (!playback?.uri || playback.isPreviewOnly) return null;

    return {
      externalId: matched.externalId,
      resolvedSource: playback,
    };
  }

  /**
   * Resolves audio source file path for a track.
   */
  public async resolveTrackFilePath(trackId: string): Promise<{ track: Track; filePath: string }> {
    const track = await this.trackRepository.findOne({
      where: { id: trackId },
      relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
    });

    if (!track) {
      throw new NotFoundException(`Track with ID ${trackId} not found`);
    }

    // Try finding active source with existing media asset file
    let filePath: string | null = null;
    if (track.sources && track.sources.length > 0) {
      for (const source of track.sources) {
        if (
          source.mediaAsset?.storageKey &&
          (!source.mediaAsset.storageBackend || source.mediaAsset.storageBackend === 'local_disk')
        ) {
          const rawKey = source.mediaAsset.storageKey;
          const resolvedKey = this.storageService
            ? this.storageService.getLocalDiskProvider().resolveLegacyOrKeyPath(rawKey)
            : path.isAbsolute(rawKey)
              ? rawKey
              : path.resolve(
                  this.configService?.get<string>('storage.dataDir') ||
                    process.env.DATA_DIR ||
                    path.resolve(process.cwd(), 'data'),
                  rawKey,
                );
          if (fs.existsSync(resolvedKey)) {
            filePath = resolvedKey;
            break;
          }
        }
        if (source.externalId) {
          // Check vault directory
          const candidatePaths = [
            path.resolve('/app/data/vault', source.externalId),
            path.resolve(process.cwd(), 'data/vault', source.externalId),
            path.resolve(process.cwd(), '../afterhours/cache/audio', source.externalId),
          ];
          for (const cand of candidatePaths) {
            if (fs.existsSync(cand)) {
              filePath = cand;
              break;
            }
          }
          if (filePath) break;
        }
      }
    }

    // Fallback: check vault directory for any file matching track.id
    if (!filePath) {
      const vaultDirs = ['/app/data/vault', path.resolve(process.cwd(), 'data/vault'), path.resolve(process.cwd(), '../afterhours/cache/audio')];
      for (const vdir of vaultDirs) {
        if (fs.existsSync(vdir)) {
          try {
            const files = fs.readdirSync(vdir);
            const match = files.find((f) => f.includes(trackId));
            if (match) {
              filePath = path.join(vdir, match);
              break;
            }
          } catch {}
        }
      }
    }

    if (!filePath || !fs.existsSync(filePath)) {
      throw createPlaybackHttpException(HttpStatus.NOT_FOUND, {
        code: 'SOURCE_UNAVAILABLE',
        message: `No audio file found for track "${track.title}" on server`,
        retryable: false,
        trackId: track.id,
        provider: 'vault',
      });
    }

    return { track, filePath };
  }

  /**
   * Resolves a local Vault-hosted audio file for experimental Jam-only HTTP Range streaming.
   * Rejects non-participants, closed rooms, and non-Vault/external sources.
   */
  public async resolveVaultAudioFileForRoom(
    roomId: string,
    userId: string,
    requestedTrackId?: string,
  ): Promise<{ track: Track; filePath: string; mimeType: string; sizeBytes: number }> {
    const enabled =
      String(
        this.configService?.get('JAM_EXPERIMENTAL_NATIVE_AUDIO') ??
          process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO ??
          'false',
      ).toLowerCase() === 'true';
    if (!enabled) {
      throw new NotFoundException('Experimental native HTTP audio streaming is disabled');
    }

    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['playback'],
    });
    if (!room) {
      throw new NotFoundException(`Room with ID ${roomId} not found`);
    }
    if (room.status === RoomStatus.Closed) {
      throw new BadRequestException('Cannot stream audio from a closed Jam');
    }

    await this.assertJamParticipant(room, userId, 'stream Jam audio');

    const targetTrackId = requestedTrackId || room.playback?.trackId || null;
    if (!targetTrackId) {
      throw new NotFoundException('No active Vault track in this Jam');
    }

    let filePath: string;
    let track: Track;
    try {
      const resolved = await this.resolveTrackFilePath(targetTrackId);
      track = resolved.track;
      filePath = resolved.filePath;
    } catch (err) {
      const errResp =
        err instanceof NotFoundException ? (err.getResponse() as Record<string, any>) : null;
      if (err instanceof NotFoundException && errResp?.code !== 'SOURCE_UNAVAILABLE') {
        throw err;
      }
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'UNSUPPORTED_AUDIO_FORMAT',
        message: 'Native HTTP Range streaming supports Vault-hosted files only; external or YouTube tracks must use FFmpeg/MSE.',
        retryable: false,
        trackId: targetTrackId,
      });
    }

    const stats = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.flac': 'audio/flac',
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.mp4': 'audio/mp4',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.opus': 'audio/ogg',
      '.aac': 'audio/aac',
    };

    return {
      track,
      filePath,
      mimeType: mimeMap[ext] || 'application/octet-stream',
      sizeBytes: stats.size,
    };
  }

  private async resolveAudioSourceForDto(dto: PlaybackPlayDto): Promise<{
    audioSource: AudioSourceDescriptor;
    targetTrackId: string | null;
    trackEntity: Track | null;
    trackMetadata: JamTrackSummary;
  }> {
    if (dto.trackId || (dto.provider && dto.externalId)) {
      const { track, source } = await this.resolveTrackAudioSource({
        trackId: dto.trackId,
        provider: dto.provider,
        externalId: dto.externalId,
        seekPositionMs: dto.seekPositionMs,
        title: dto.title,
        artistName: dto.artistName,
        albumTitle: dto.albumTitle,
        coverUrl: dto.coverUrl,
        durationMs: dto.durationMs,
      });
      return {
        audioSource: source,
        targetTrackId: track.id,
        trackEntity: track,
        trackMetadata: this.toTrackSummary(track)!,
      };
    }

    if (dto.sourceId) {
      const sourceDef = ALLOWED_PLAYBACK_SOURCES[dto.sourceId];
      if (!sourceDef) {
        throw new BadRequestException(
          `Invalid or unallowlisted audio source identifier: "${dto.sourceId}"`,
        );
      }

      const nodeEnv = process.env.NODE_ENV || 'development';
      if (nodeEnv !== 'development' && nodeEnv !== 'test') {
        throw new ForbiddenException(
          'Development playback sources are disabled in non-development environments',
        );
      }

      const sinePath = resolveTestSinePath();
      if (!fs.existsSync(sinePath)) {
        throw new InternalServerErrorException(
          'Configured test audio fixture not found on server',
        );
      }

      return {
        audioSource: { uri: sinePath, sourceType: 'file' },
        targetTrackId: null,
        trackEntity: null,
        trackMetadata: {
          title: sourceDef.title,
          artist: sourceDef.artist,
          artistName: sourceDef.artist,
        },
      };
    }

    throw new BadRequestException(
      'Either trackId, provider + externalId, or sourceId must be provided',
    );
  }

  private validatePlayDtoSync(dto: PlaybackPlayDto): void {
    if (!dto.trackId && !(dto.provider && dto.externalId) && !dto.sourceId) {
      throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
        code: 'PLAYBACK_REQUEST_INVALID',
        message: 'Either trackId, provider + externalId, or sourceId must be provided',
        retryable: false,
      });
    }

    if (dto.provider && dto.externalId) {
      const providerInstance = this.providerManager.getProvider(dto.provider);
      if (!providerInstance) {
        throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
          code: 'PLAYBACK_REQUEST_INVALID',
          message: `Unknown music provider: "${dto.provider}"`,
          retryable: false,
          provider: dto.provider,
        });
      }
      // Allow metadata-only providers (e.g. deezer) to proceed into resolveTrackAudioSource
      // where cross-provider canonical full-track sibling resolution (Vault/SoundCloud/YouTube) runs.
    }

    if (dto.sourceId && !dto.trackId && !(dto.provider && dto.externalId)) {
      const sourceDef = ALLOWED_PLAYBACK_SOURCES[dto.sourceId];
      if (!sourceDef) {
        throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
          code: 'PLAYBACK_REQUEST_INVALID',
          message: `Invalid or unallowlisted audio source identifier: "${dto.sourceId}"`,
          retryable: false,
        });
      }
      const nodeEnv = process.env.NODE_ENV || 'development';
      if (nodeEnv !== 'development' && nodeEnv !== 'test') {
        throw new ForbiddenException(
          'Development playback sources are disabled in non-development environments',
        );
      }
      const sinePath = resolveTestSinePath();
      if (!fs.existsSync(sinePath)) {
        throw new InternalServerErrorException(
          'Configured test audio fixture not found on server',
        );
      }
    }
  }

  private async resolveImmediateSummaryForDto(dto: PlaybackPlayDto): Promise<{
    targetTrackId: string | null;
    trackSummary: JamTrackSummary;
  }> {
    if (dto.sourceId && !dto.trackId && !(dto.provider && dto.externalId)) {
      const sourceDef = ALLOWED_PLAYBACK_SOURCES[dto.sourceId];
      return {
        targetTrackId: null,
        trackSummary: {
          title: sourceDef.title,
          artist: sourceDef.artist,
          artistName: sourceDef.artist,
        },
      };
    }

    if (dto.provider && dto.externalId) {
      return {
        targetTrackId: null,
        trackSummary: {
          id: `${dto.provider}:${dto.externalId}`,
          title: dto.title || 'Loading track...',
          artist: dto.artistName || 'Afterhours',
          artistName: dto.artistName || 'Afterhours',
          album: dto.albumTitle ?? null,
          albumTitle: dto.albumTitle ?? null,
          coverUrl: dto.coverUrl ?? null,
          durationMs: dto.durationMs ?? null,
          externalProvider: dto.provider.toLowerCase(),
          externalId: dto.externalId,
        },
      };
    }

    if (dto.trackId && dto.trackId.includes(':')) {
      const colonIdx = dto.trackId.indexOf(':');
      const p = dto.trackId.substring(0, colonIdx);
      const extId = dto.trackId.substring(colonIdx + 1);
      return {
        targetTrackId: null,
        trackSummary: {
          id: dto.trackId,
          title: dto.title || 'Loading track...',
          artist: dto.artistName || 'Afterhours',
          artistName: dto.artistName || 'Afterhours',
          album: dto.albumTitle ?? null,
          albumTitle: dto.albumTitle ?? null,
          coverUrl: dto.coverUrl ?? null,
          durationMs: dto.durationMs ?? null,
          externalProvider: p.toLowerCase(),
          externalId: extId,
        },
      };
    }

    const fallbackSummary: JamTrackSummary = {
      id: dto.trackId,
      title: dto.title || 'Loading track...',
      artist: dto.artistName || 'Afterhours',
      artistName: dto.artistName || 'Afterhours',
      album: dto.albumTitle ?? null,
      albumTitle: dto.albumTitle ?? null,
      coverUrl: dto.coverUrl ?? null,
      durationMs: dto.durationMs ?? null,
    };

    if (dto.trackId) {
      const isUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          dto.trackId,
        );
      try {
        const quickLookup = isUuid
          ? this.trackRepository.findOne({
              where: { id: dto.trackId },
              relations: ['artist', 'album'],
            })
          : Promise.resolve(null);
        const track = await Promise.race([
          quickLookup,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
        ]);
        if (track) {
          return {
            targetTrackId: track.id,
            trackSummary: this.toTrackSummary(track) ?? fallbackSummary,
          };
        }
      } catch {
        // Fallback cleanly to Stage B metadata resolution
      }
      return {
        targetTrackId: isUuid ? dto.trackId : null,
        trackSummary: fallbackSummary,
      };
    }

    return { targetTrackId: null, trackSummary: fallbackSummary };
  }

  private async resolveQuickTrackSummary(trackId: string): Promise<JamTrackSummary> {
    const fallback: JamTrackSummary = {
      id: trackId,
      title: 'Loading track...',
      artist: 'Afterhours',
      artistName: 'Afterhours',
    };
    try {
      const track = await Promise.race([
        this.trackRepository.findOne({
          where: { id: trackId },
          relations: ['artist', 'album'],
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
      ]);
      return (track && this.toTrackSummary(track)) || fallback;
    } catch {
      return fallback;
    }
  }

  private async initiateTwoStageTransition(params: {
    room: Room;
    existingPlayback: RoomPlayback | null | undefined;
    userId: string;
    targetTrackId: string | null;
    trackSummary: JamTrackSummary;
    initialPosMs: number;
    reason: string;
    sourceId?: string;
    pushHistory?: boolean;
    overrideHistory?: string[];
    resolveSource: () => Promise<{
      audioSource: AudioSourceDescriptor;
      targetTrackId: string | null;
      trackMetadata: JamTrackSummary;
    }>;
    afterStageABroadcast?: (playback: RoomPlayback) => Promise<void> | void;
    afterStageBCommit?: (playback: RoomPlayback) => void;
  }): Promise<RoomPlayback> {
    const {
      room,
      existingPlayback,
      userId,
      targetTrackId,
      trackSummary,
      initialPosMs,
      reason,
      sourceId,
      pushHistory = false,
      overrideHistory,
      resolveSource,
      afterStageABroadcast,
      afterStageBCommit,
    } = params;
    const roomId = room.id;
    const cmdStartMs = Date.now();

    let playback =
      (await this.playbackRepository.findOne({ where: { roomId } })) ??
      existingPlayback ??
      null;
    if (!playback) {
      playback = this.createDefaultPlayback(roomId);
    }

    let nextHistory = Array.isArray(playback.previousTrackIds)
      ? [...playback.previousTrackIds]
      : [];
    if (overrideHistory !== undefined) {
      nextHistory = overrideHistory;
    } else if (
      pushHistory &&
      playback.trackId &&
      targetTrackId &&
      playback.trackId !== targetTrackId &&
      nextHistory[nextHistory.length - 1] !== playback.trackId
    ) {
      nextHistory.push(playback.trackId);
      if (nextHistory.length > 50) {
        nextHistory = nextHistory.slice(nextHistory.length - 50);
      }
    }

    const cmdToken = this.coordinator.issueCommandToken(roomId);
    const transitionId = crypto.randomUUID();
    const nextGeneration = (playback.streamGeneration || 1) + 1;
    const nextRevision = (playback.revision || 1) + 1;
    const normalizedPosMs = Math.max(0, Math.round(initialPosMs));

    playback.trackId = targetTrackId;
    if (playback.track && playback.track.id !== targetTrackId) {
      playback.track = null;
    }
    playback.isPlaying = false;
    playback.status = 'loading';
    playback.streamGeneration = nextGeneration;
    playback.revision = nextRevision;
    playback.startedAt = null;
    playback.basePositionMs = normalizedPosMs;
    playback.previousTrackIds = nextHistory;
    playback.updatedByUserId = userId;

    await this.playbackRepository.save(playback);
    this.audioService.stopStream(roomId);

    const requiredUserIds = this.getConnectedParticipantIds(roomId);
    const transition = this.coordinator.beginTransition({
      roomId,
      transitionId,
      generation: nextGeneration,
      revision: nextRevision,
      cmdToken,
      reason,
      trackId: targetTrackId,
      basePositionMs: normalizedPosMs,
      requiredUserIds,
      updatedByUserId: userId,
      trackMetadata: trackSummary,
      createdAtServerMs: cmdStartMs,
    });
    transition.phase = 'resolving';
    transition.diagnostics.phase = 'resolving';
    transition.diagnostics.sourceResolutionStartedAtMs = Date.now();

    const announceMs = Date.now();
    transition.diagnostics.announcementBroadcastAtMs = announceMs;
    transition.diagnostics.announcementLatencyMs = announceMs - cmdStartMs;

    this.wsBroadcaster.broadcastSystem(
      roomId,
      WsEvent.PlaybackState,
      this.buildPlaybackStatePayload(roomId, playback, {
        status: 'loading',
        reason,
        sourceId,
        trackSummary,
        nowMs: announceMs,
        transitionId,
        transitionPhase: 'resolving',
        requiredUserIds,
        readyUserIds: [],
        diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId),
      }),
    );

    await afterStageABroadcast?.(playback);

    const resTimeoutMs = this.getSourceResolutionTimeoutMs();
    this.coordinator.setTransitionTimeout(roomId, transitionId, resTimeoutMs, () => {
      void this.handlePreparationTimeout(
        roomId,
        transitionId,
        nextGeneration,
        'Source preparation timed out before audio stream started. Tap Retry to resync.',
      );
    });

    const prepPromise = this.runStageBPreparation({
      roomId,
      userId,
      cmdToken,
      transitionId,
      expectedGeneration: nextGeneration,
      initialTrackSummary: trackSummary,
      sourceId,
      reason,
      resolveSource,
      afterStageBCommit,
    });
    this.activePreparations.set(roomId, prepPromise);

    (playback as any).track = trackSummary;
    (playback as any).transitionId = transitionId;
    (playback as any).transitionPhase = 'resolving';
    return playback;
  }

  private async runStageBPreparation(params: {
    roomId: string;
    userId: string;
    cmdToken: number;
    transitionId: string;
    expectedGeneration: number;
    initialTrackSummary: JamTrackSummary;
    reason: string;
    sourceId?: string;
    resolveSource: () => Promise<{
      audioSource: AudioSourceDescriptor;
      targetTrackId: string | null;
      trackMetadata: JamTrackSummary;
    }>;
    afterStageBCommit?: (playback: RoomPlayback) => void;
  }): Promise<void> {
    const {
      roomId,
      userId,
      cmdToken,
      transitionId,
      expectedGeneration,
      initialTrackSummary,
      reason,
      sourceId,
      resolveSource,
      afterStageBCommit,
    } = params;

    let resolved: {
      audioSource: AudioSourceDescriptor;
      targetTrackId: string | null;
      trackMetadata: JamTrackSummary;
    };

    try {
      const resTimeoutMs = this.getSourceResolutionTimeoutMs();
      resolved = await Promise.race([
        resolveSource(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Source resolution timed out after ${resTimeoutMs}ms`)),
            resTimeoutMs,
          ).unref?.(),
        ),
      ]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.coordinator.runExclusive(roomId, async () => {
        if (!this.coordinator.isTransitionCurrent(roomId, transitionId, expectedGeneration)) {
          return;
        }
        await this.failTransition(roomId, transitionId, expectedGeneration, userId, initialTrackSummary, msg);
      });
      return;
    }

    const resolvedAtMs = Date.now();

    await this.coordinator.runExclusive(roomId, async () => {
      if (!this.coordinator.isTransitionCurrent(roomId, transitionId, expectedGeneration)) {
        this.logger.debug(
          `Discarding superseded Stage B resolution for room ${roomId} transition=${transitionId} cmd=${cmdToken}`,
        );
        return;
      }

      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });
      if (!room || room.status === RoomStatus.Closed) {
        this.coordinator.cancelTransition(roomId, 'cancelled', 'Room closed');
        return;
      }

      const transition = this.coordinator.getTransition(roomId);
      if (!transition || transition.transitionId !== transitionId) {
        return;
      }

      const playback =
        (await this.playbackRepository.findOne({ where: { roomId } })) ??
        room.playback ??
        this.createDefaultPlayback(roomId);

      const startedResAt = transition.diagnostics.sourceResolutionStartedAtMs ?? transition.createdAtServerMs;
      transition.diagnostics.sourceResolutionCompletedAtMs = resolvedAtMs;
      transition.diagnostics.sourceResolutionMs = Math.max(0, resolvedAtMs - startedResAt);
      transition.trackId = resolved.targetTrackId;
      transition.trackMetadata = resolved.trackMetadata;
      transition.phase = 'preparing';
      transition.diagnostics.phase = 'preparing';
      transition.diagnostics.ffmpegSpawnedAtMs = Date.now();

      if (resolved.targetTrackId && playback.trackId !== resolved.targetTrackId) {
        playback.trackId = resolved.targetTrackId;
        if (playback.track && playback.track.id !== resolved.targetTrackId) {
          playback.track = null;
        }
      }

      // Refresh required WS participants right as stream starts preparing
      const connectedIds = this.getConnectedParticipantIds(roomId);
      this.coordinator.setRequiredParticipants(roomId, connectedIds);

      const isRemoteAudioSource =
        resolved.audioSource.sourceType === 'url' ||
        /^https?:\/\//i.test(resolved.audioSource.uri || '');
      const readyTimeoutMs = this.getReadyTimeoutMs();
      const ffmpegFirstFrameBudgetMs =
        isRemoteAudioSource && readyTimeoutMs >= 1000
          ? Math.max(readyTimeoutMs, 12000)
          : readyTimeoutMs;

      if (connectedIds.length > 0) {
        this.coordinator.setTransitionTimeout(roomId, transitionId, ffmpegFirstFrameBudgetMs, () => {
          void this.handlePreparationTimeout(
            roomId,
            transitionId,
            expectedGeneration,
            'Timed out waiting for audio stream startup. Tap Retry to resync.',
          );
        });
      }

      try {
        await this.audioService.startStream(
          roomId,
          resolved.audioSource,
          () => {
            this.handleTrackEnd(roomId, expectedGeneration).catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              this.logger.error(`Error handling track end for room ${roomId}: ${msg}`);
            });
          },
          () => {
            const active = this.coordinator.getTransition(roomId);
            const audioDiag = this.audioService.getStreamDiagnostics?.(roomId);
            if (active && active.transitionId === transitionId) {
              if (audioDiag) {
                active.diagnostics.ffmpegStartupMs = audioDiag.ffmpegStartupMs ?? undefined;
              }
              if (active.requiredUserIds.size > 0 && active.phase === 'preparing') {
                this.coordinator.setTransitionTimeout(roomId, transitionId, readyTimeoutMs, () => {
                  void this.handlePreparationTimeout(
                    roomId,
                    transitionId,
                    expectedGeneration,
                    'Synchronized preparation timed out waiting for participant audio buffer. Tap Retry to resync.',
                  );
                });
              }
            }
            this.logger.log(
              `Audio stream generation ${expectedGeneration} started for room ${roomId} ("${resolved.trackMetadata.title}")`,
            );
          },
          (streamErr: Error) => {
            if (this.canRecoverExpiredR2Url(streamErr, resolved.audioSource, 0)) {
              void this.attemptR2RoomStreamRecovery(
                roomId,
                expectedGeneration,
                resolved.trackMetadata,
                1,
              );
              return;
            }
            this.logger.error(`Room ${roomId} audio stream error: ${streamErr.message}`);
            void this.handleStreamError(
              roomId,
              expectedGeneration,
              resolved.trackMetadata,
              streamErr.message,
            );
          },
          expectedGeneration,
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.failTransition(
          roomId,
          transitionId,
          expectedGeneration,
          userId,
          resolved.trackMetadata,
          `Failed to start audio stream: ${msg}`,
        );
        return;
      }

      // If no WS participants are currently connected (e.g. unit tests / REST-only calls),
      // finalize immediately to playing without waiting for client readiness ACKs.
      if (transition.requiredUserIds.size === 0) {
        const saved = await this.finalizeTransitionToPlayingLocked({
          roomId,
          playback,
          transition,
          reason,
          sourceId,
          leadTimeMsOverride: 0,
        });
        afterStageBCommit?.(saved);
        return;
      }

      // Multiple or connected WS participants: broadcast preparing metadata while readiness timer runs
      playback.revision = (playback.revision || 1) + 1;
      await this.playbackRepository.save(playback);
      transition.diagnostics.revision = playback.revision;

      this.wsBroadcaster.broadcastSystem(
        roomId,
        WsEvent.PlaybackState,
        this.buildPlaybackStatePayload(roomId, playback, {
          status: 'loading',
          reason,
          sourceId,
          trackSummary: resolved.trackMetadata,
          transitionId,
          transitionPhase: 'preparing',
          requiredUserIds: Array.from(transition.requiredUserIds),
          readyUserIds: Array.from(transition.readyUserIds),
          diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId),
        }),
      );

      // In case all required clients already reported ready during startStream
      if (this.coordinator.areAllRequiredParticipantsReady(transition)) {
        const saved = await this.finalizeTransitionToPlayingLocked({
          roomId,
          playback,
          transition,
          reason,
          sourceId,
        });
        afterStageBCommit?.(saved);
      }
    });
  }

  private async finalizeTransitionToPlayingLocked(params: {
    roomId: string;
    playback: RoomPlayback;
    transition: NonNullable<ReturnType<JamStateCoordinatorService['getTransition']>>;
    reason: string;
    sourceId?: string;
    leadTimeMsOverride?: number;
  }): Promise<RoomPlayback> {
    const { roomId, playback, transition, reason, sourceId, leadTimeMsOverride } = params;

    this.coordinator.clearTransitionTimeout(roomId, transition.transitionId);

    const audioDiag = this.audioService.getStreamDiagnostics?.(roomId);
    if (audioDiag) {
      if (audioDiag.ffmpegStartupMs !== null) {
        transition.diagnostics.ffmpegStartupMs = audioDiag.ffmpegStartupMs;
      }
      if (audioDiag.firstMediaFragmentAtMs !== null) {
        transition.diagnostics.firstFrameAtMs = audioDiag.firstMediaFragmentAtMs;
        transition.diagnostics.firstFrameMs =
          audioDiag.firstMediaFragmentAtMs - transition.createdAtServerMs;
      }
    }

    const nowMs = Date.now();
    const { startAtServerMs, leadTimeMs } =
      leadTimeMsOverride !== undefined
        ? { startAtServerMs: nowMs + leadTimeMsOverride, leadTimeMs: leadTimeMsOverride }
        : this.coordinator.computeScheduledStartServerMs(nowMs, this.getScheduledStartLeadMs());

    transition.phase = 'playing';
    transition.startAtServerMs = startAtServerMs;
    transition.diagnostics.phase = 'scheduled';
    transition.diagnostics.scheduledStartAtServerMs = startAtServerMs;
    transition.diagnostics.leadTimeMs = leadTimeMs;

    playback.isPlaying = true;
    playback.status = 'playing';
    playback.startedAt = new Date(startAtServerMs);
    playback.revision = (playback.revision || 1) + 1;
    await this.playbackRepository.save(playback);
    transition.diagnostics.revision = playback.revision;

    const snapshot = this.buildPlaybackStatePayload(roomId, playback, {
      status: 'playing',
      reason,
      sourceId,
      trackSummary: transition.trackMetadata,
      nowMs,
      transitionId: transition.transitionId,
      transitionPhase: leadTimeMs > 0 ? 'scheduled' : 'playing',
      startAtServerMs,
      requiredUserIds: Array.from(transition.requiredUserIds),
      readyUserIds: Array.from(transition.readyUserIds),
      diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId),
    });

    this.wsBroadcaster.broadcastSystem(roomId, WsEvent.PlaybackState, snapshot);

    const participantUserIds = Array.from(
      new Set([...transition.readyUserIds, ...transition.requiredUserIds]),
    );
    if (this.listeningHistoryService && playback.trackId && participantUserIds.length > 0) {
      void this.listeningHistoryService
        .recordTwinTransitionParticipants({
          roomId,
          streamGeneration: playback.streamGeneration,
          trackId: playback.trackId,
          participantUserIds,
          trackSummary: transition.trackMetadata,
          playedAt: playback.startedAt ?? new Date(),
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `[JamHistory room=${roomId} gen=${playback.streamGeneration}] Failed to record Twin history: ${msg}`,
          );
        });
    }

    const d = transition.diagnostics;
    this.logger.log(
      `[JamTransition room=${roomId} transitionId=${transition.transitionId} gen=${transition.generation} rev=${playback.revision}] ` +
        `announce=${d.announcementLatencyMs ?? 0}ms resolve=${d.sourceResolutionMs ?? 0}ms ffmpeg=${d.ffmpegStartupMs ?? 0}ms ` +
        `lead=${leadTimeMs}ms ready=${d.readyUserIds.length}/${d.requiredUserIds.length} ` +
        `frags=${audioDiag?.fragmentCount ?? 0} fragGapMax=${audioDiag?.maxFragmentGapMs ?? 0}ms`,
    );

    return playback;
  }

  private async failTransition(
    roomId: string,
    transitionId: string,
    expectedGeneration: number,
    userId: string,
    trackMetadata: JamTrackSummary | null,
    errorMessage: string,
    timedOutUserIds?: string[],
  ): Promise<void> {
    this.coordinator.clearTransitionTimeout(roomId, transitionId);
    this.audioService.stopStream(roomId);
    this.coordinator.cancelTransition(roomId, 'failed', errorMessage);

    const transition = this.coordinator.getTransition(roomId);
    if (transition && timedOutUserIds) {
      transition.diagnostics.timedOutUserIds = timedOutUserIds;
    }

    const latest =
      (await this.playbackRepository.findOne({ where: { roomId } })) ??
      this.createDefaultPlayback(roomId);
    if (latest.streamGeneration === expectedGeneration) {
      latest.isPlaying = false;
      latest.status = 'error';
      latest.startedAt = null;
      latest.revision = (latest.revision || 1) + 1;
      latest.updatedByUserId = userId;
      await this.playbackRepository.save(latest);
    }

    this.wsBroadcaster.broadcastSystem(
      roomId,
      WsEvent.PlaybackState,
      this.buildPlaybackStatePayload(roomId, latest, {
        status: 'error',
        reason: 'error',
        error: errorMessage,
        trackSummary: trackMetadata,
        transitionId,
        transitionPhase: 'failed',
        timedOutUserIds,
        diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId),
      }),
    );
  }

  public async handlePreparationTimeout(
    roomId: string,
    transitionId: string,
    expectedGeneration: number,
    message: string,
  ): Promise<void> {
    await this.coordinator.runExclusive(roomId, async () => {
      if (!this.coordinator.isTransitionCurrent(roomId, transitionId, expectedGeneration)) {
        return;
      }
      const transition = this.coordinator.getTransition(roomId);
      if (!transition || transition.phase === 'playing' || transition.phase === 'failed') {
        return;
      }
      const timedOutUserIds = Array.from(transition.requiredUserIds).filter(
        (id) => !transition.readyUserIds.has(id),
      );
      this.logger.warn(
        `[JamTransitionTimeout room=${roomId} transitionId=${transitionId} gen=${expectedGeneration}] timedOutUsers=[${timedOutUserIds.join(',')}]`,
      );
      await this.failTransition(
        roomId,
        transitionId,
        expectedGeneration,
        transition.updatedByUserId,
        transition.trackMetadata ?? null,
        message,
        timedOutUserIds,
      );
    });
  }

  /**
   * Records a client's audio buffer readiness for a coordinated transition
   * and triggers synchronized scheduled start once all required participants are ready.
   */
  public async reportClientReady(
    roomId: string,
    userId: string,
    payload: { transitionId?: string; generation?: number },
  ): Promise<{ accepted: boolean; scheduled: boolean; startAtServerMs?: number | null }> {
    const transitionId = payload?.transitionId;
    const generation = payload?.generation;
    if (!transitionId || typeof generation !== 'number') {
      return { accepted: false, scheduled: false };
    }

    return this.coordinator.runExclusive(roomId, async () => {
      const transition = this.coordinator.getTransition(roomId);
      if (!transition) {
        return { accepted: false, scheduled: false };
      }

      const result = this.coordinator.markStreamReady(
        roomId,
        userId,
        transitionId,
        generation,
      );
      if (!result.accepted || !result.state) {
        this.logger.debug(
          `Rejected StreamReady from user=${userId} room=${roomId} (${result.reason})`,
        );
        return { accepted: false, scheduled: false };
      }

      if (!result.allReady) {
        return { accepted: true, scheduled: false, startAtServerMs: null };
      }

      const playback = await this.playbackRepository.findOne({ where: { roomId } });
      if (!playback || playback.streamGeneration !== generation) {
        return { accepted: false, scheduled: false };
      }

      await this.finalizeTransitionToPlayingLocked({
        roomId,
        playback,
        transition: result.state,
        reason: result.state.reason,
      });
      return {
        accepted: true,
        scheduled: true,
        startAtServerMs: result.state.startAtServerMs,
      };
    });
  }

  /**
   * Handles participant WS disconnect during Jam transition preparation so the Jam
   * never stalls waiting on a disconnected user.
   */
  public async handleParticipantDisconnected(
    roomId: string,
    userId: string,
  ): Promise<void> {
    await this.coordinator.runExclusive(roomId, async () => {
      const transition = this.coordinator.getTransition(roomId);
      if (
        !transition ||
        transition.phase === 'playing' ||
        transition.phase === 'failed' ||
        transition.phase === 'cancelled' ||
        transition.phase === 'superseded'
      ) {
        return;
      }

      transition.requiredUserIds.delete(userId);
      transition.readyUserIds.delete(userId);
      delete transition.diagnostics.clientReadyAtMs[userId];
      transition.diagnostics.requiredUserIds = Array.from(transition.requiredUserIds);
      transition.diagnostics.readyUserIds = Array.from(transition.readyUserIds);

      const remaining = this.getConnectedParticipantIds(roomId);
      if (remaining.length === 0) {
        this.coordinator.issueCommandToken(roomId);
        this.coordinator.cancelTransition(roomId, 'cancelled', 'All participants disconnected');
        this.audioService.stopStream(roomId);
        const playback = await this.playbackRepository.findOne({ where: { roomId } });
        if (playback) {
          playback.isPlaying = false;
          playback.status = 'paused';
          playback.startedAt = null;
          playback.revision = (playback.revision || 1) + 1;
          await this.playbackRepository.save(playback);
        }
        return;
      }

      if (
        transition.phase === 'preparing' &&
        this.coordinator.areAllRequiredParticipantsReady(transition)
      ) {
        const playback = await this.playbackRepository.findOne({ where: { roomId } });
        if (playback && playback.streamGeneration === transition.generation) {
          await this.finalizeTransitionToPlayingLocked({
            roomId,
            playback,
            transition,
            reason: transition.reason,
          });
        }
      }
    });
  }

  /**
   * Tracks participant reconnect during active preparation so they participate in readiness
   * if preparation hasn't completed yet.
   */
  public async handleParticipantConnected(
    roomId: string,
    userId: string,
  ): Promise<void> {
    await this.coordinator.runExclusive(roomId, async () => {
      const transition = this.coordinator.getTransition(roomId);
      if (
        transition &&
        (transition.phase === 'announcing' ||
          transition.phase === 'resolving' ||
          transition.phase === 'preparing')
      ) {
        transition.requiredUserIds.add(userId);
        transition.diagnostics.requiredUserIds = Array.from(transition.requiredUserIds);
      }
    });
  }

  private async handleStreamError(
    roomId: string,
    expectedGeneration: number,
    trackMetadata: JamTrackSummary,
    errorMessage: string,
  ): Promise<void> {
    await this.coordinator.runExclusive(roomId, async () => {
      const latest = await this.playbackRepository.findOne({ where: { roomId } });
      if (latest && latest.streamGeneration !== expectedGeneration) {
        return;
      }
      this.coordinator.clearTransitionTimeout(roomId);
      this.coordinator.cancelTransition(roomId, 'failed', errorMessage);

      if (latest) {
        latest.isPlaying = false;
        latest.status = 'error';
        latest.startedAt = null;
        latest.revision = (latest.revision || 1) + 1;
        await this.playbackRepository.save(latest);
      }

      this.wsBroadcaster.broadcastSystem(
        roomId,
        WsEvent.PlaybackState,
        this.buildPlaybackStatePayload(roomId, latest, {
          status: 'error',
          reason: 'error',
          error: errorMessage,
          trackSummary: trackMetadata,
          transitionPhase: 'failed',
          diagnostics: this.coordinator.getDiagnosticsSnapshot(roomId),
        }),
      );
    });
  }

  /**
   * Starts playback in a room using two-stage immediate announcement + background preparation.
   */
  public async startPlayback(
    roomId: string,
    userId: string,
    dto: PlaybackPlayDto,
  ): Promise<RoomPlayback> {
    const { entryToken, initialPlayback } = await this.coordinator.runExclusive(
      roomId,
      async () => {
        const room = await this.roomRepository.findOne({
          where: { id: roomId },
          relations: ['playback'],
        });

        if (!room) {
          throw new NotFoundException(`Room with ID ${roomId} not found`);
        }

        if (room.status === RoomStatus.Closed) {
          throw new BadRequestException('Cannot start playback in a closed room');
        }

        await this.assertJamParticipant(room, userId, 'control playback');
        this.validatePlayDtoSync(dto);
        this.ensureRevisionConstraint(room.playback, dto.expectedRevision);

        if (room.status === RoomStatus.Idle) {
          room.status = RoomStatus.Active;
          await this.roomRepository.save(room);
        }

        const token = this.coordinator.issueCommandToken(roomId);
        this.audioService.stopStream(roomId);
        return { entryToken: token, initialPlayback: room.playback };
      },
    );

    const { targetTrackId, trackSummary } =
      await this.resolveImmediateSummaryForDto(dto);

    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });
      if (!room || room.status === RoomStatus.Closed) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      const fallbackPlayback = room.playback ?? initialPlayback;
      if (!this.coordinator.isCommandCurrent(roomId, entryToken)) {
        this.logger.debug(
          `Discarding superseded startPlayback command entryToken=${entryToken} for room ${roomId}`,
        );
        return fallbackPlayback ?? this.createDefaultPlayback(roomId);
      }

      return this.initiateTwoStageTransition({
        room,
        existingPlayback: fallbackPlayback,
        userId,
        targetTrackId,
        trackSummary,
        initialPosMs: Math.max(0, Math.round(dto.seekPositionMs || 0)),
        reason: 'user_play',
        sourceId: dto.sourceId,
        pushHistory: true,
        afterStageABroadcast: (saved) => {
          this.scheduleTwinSmartQueueSync(roomId, saved.trackId, saved.revision);
        },
        resolveSource: () => this.resolveAudioSourceForDto(dto),
      });
    });
  }

  /**
   * Pauses stream playback authoritatively (also cancels pending preparation if loading).
   */
  public async pausePlayback(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback', 'playback.track', 'playback.track.artist'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'pause playback');
      this.ensureRevisionConstraint(room.playback, expectedRevision);
      this.coordinator.issueCommandToken(roomId);
      this.coordinator.cancelTransition(roomId, 'cancelled');

      const playback = room.playback;
      if (!playback || (!playback.isPlaying && playback.status !== 'loading')) {
        return playback || this.playbackRepository.create({ roomId, isPlaying: false });
      }

      const now = Date.now();
      const elapsed =
        playback.isPlaying && playback.startedAt
          ? (playback.basePositionMs || 0) + Math.max(0, now - playback.startedAt.getTime())
          : playback.basePositionMs || 0;
      playback.basePositionMs = Math.max(0, Math.round(elapsed));
      playback.isPlaying = false;
      playback.status = 'paused';
      playback.startedAt = null;
      playback.revision = (playback.revision || 1) + 1;
      playback.updatedByUserId = userId;

      await this.playbackRepository.save(playback);
      this.audioService.stopStream(roomId);

      this.wsBroadcaster.broadcastSystem(
        roomId,
        WsEvent.PlaybackState,
        this.buildPlaybackStatePayload(roomId, playback, {
          status: 'paused',
          reason: 'paused',
          nowMs: now,
          transitionId: null,
          transitionPhase: null,
          startAtServerMs: null,
        }),
      );

      this.logger.log(`Playback paused for room ${roomId} at position ${playback.basePositionMs}ms`);
      return playback;
    });
  }

  /**
   * Resumes playback from the paused position using two-stage coordinated start.
   */
  public async resumePlayback(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback', 'playback.track', 'playback.track.artist', 'playback.track.album'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'resume playback');
      this.ensureRevisionConstraint(room.playback, expectedRevision);

      const playback = room.playback;
      if (!playback) {
        throw createPlaybackHttpException(HttpStatus.CONFLICT, {
          code: 'PLAYBACK_SESSION_INVALID',
          message: 'No playback session to resume',
          retryable: false,
        });
      }
      if (playback.isPlaying) {
        return playback;
      }

      const targetTrackId = playback.trackId ?? null;
      const basePosMs = playback.basePositionMs || 0;
      const trackSummary: JamTrackSummary = targetTrackId
        ? this.toTrackSummary(playback.track) ?? (await this.resolveQuickTrackSummary(targetTrackId))
        : {
            title: 'Deterministic Test Sine Tone (440Hz)',
            artist: 'Afterhours Test Rig',
            artistName: 'Afterhours Test Rig',
          };

      return this.initiateTwoStageTransition({
        room,
        existingPlayback: playback,
        userId,
        targetTrackId,
        trackSummary,
        initialPosMs: basePosMs,
        reason: 'resumed',
        pushHistory: false,
        resolveSource: async () => {
          if (targetTrackId) {
            const { track, source } = await this.resolveTrackAudioSource({
              trackId: targetTrackId,
              seekPositionMs: basePosMs,
            });
            return {
              audioSource: source,
              targetTrackId: track.id,
              trackMetadata: this.toTrackSummary(track)!,
            };
          }
          return {
            audioSource: {
              uri: resolveTestSinePath(),
              sourceType: 'file',
              seekPositionMs: basePosMs,
            },
            targetTrackId: null,
            trackMetadata: trackSummary,
          };
        },
      });
    });
  }

  /**
   * Seeks playback in room to target offset in milliseconds via two-stage transition.
   */
  public async seekPlayback(
    roomId: string,
    userId: string,
    positionMs: number,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback', 'playback.track', 'playback.track.artist', 'playback.track.album'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'seek playback');
      this.ensureRevisionConstraint(room.playback, expectedRevision);

      const playback = room.playback;
      if (!playback || !playback.trackId) {
        throw createPlaybackHttpException(HttpStatus.CONFLICT, {
          code: 'PLAYBACK_SESSION_INVALID',
          message: 'No active playback session to seek',
          retryable: false,
        });
      }

      const clampedPositionMs = Math.max(0, Math.round(positionMs || 0));
      const targetPositionMs = playback.track?.durationMs
        ? Math.min(clampedPositionMs, playback.track.durationMs)
        : clampedPositionMs;
      const targetTrackId = playback.trackId;
      const trackSummary =
        this.toTrackSummary(playback.track) ?? (await this.resolveQuickTrackSummary(targetTrackId));

      const seekStart = Date.now();
      const seekRes = await this.initiateTwoStageTransition({
        room,
        existingPlayback: playback,
        userId,
        targetTrackId,
        trackSummary,
        initialPosMs: targetPositionMs,
        reason: 'seek',
        pushHistory: false,
        resolveSource: async () => {
          const { track, source } = await this.resolveTrackAudioSource({
            trackId: targetTrackId,
            seekPositionMs: targetPositionMs,
          });
          return {
            audioSource: source,
            targetTrackId: track.id,
            trackMetadata: this.toTrackSummary(track)!,
          };
        },
      });
      this.perfMetrics?.recordTiming('seekLatencyMs', Date.now() - seekStart);
      return seekRes;
    });
  }

  /**
   * Atomically skips the current track and immediately announces the next track
   * before resolving audio or spawning FFmpeg.
   */
  public async skipPlayback(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'skip tracks');
      this.ensureRevisionConstraint(room.playback, expectedRevision);

      const nextTrack = this.queueService
        ? await this.queueService.dequeueNext(roomId, { broadcast: false })
        : null;

      if (!nextTrack) {
        this.coordinator.issueCommandToken(roomId);
        this.coordinator.cancelTransition(roomId, 'cancelled');
        this.audioService.stopStream(roomId);

        const playback =
          (await this.playbackRepository.findOne({ where: { roomId } })) ??
          room.playback ??
          this.createDefaultPlayback(roomId);
        playback.isPlaying = false;
        playback.status = 'stopped';
        playback.startedAt = null;
        playback.basePositionMs = 0;
        playback.revision = (playback.revision || 1) + 1;
        playback.updatedByUserId = userId;
        await this.playbackRepository.save(playback);

        this.wsBroadcaster.broadcastSystem(
          roomId,
          WsEvent.PlaybackState,
          this.buildPlaybackStatePayload(roomId, playback, {
            status: 'stopped',
            reason: 'stopped',
            transitionId: null,
            transitionPhase: null,
            startAtServerMs: null,
          }),
        );
        return playback;
      }

      const trackSummary = this.toTrackSummary(nextTrack)!;
      return this.initiateTwoStageTransition({
        room,
        existingPlayback: room.playback,
        userId,
        targetTrackId: nextTrack.id,
        trackSummary,
        initialPosMs: 0,
        reason: 'next',
        pushHistory: true,
        afterStageABroadcast: (saved) => {
          return this.queueService?.broadcastQueueUpdated(roomId, saved.revision);
        },
        resolveSource: async () => {
          const { track, source } = await this.resolveTrackAudioSource({
            trackId: nextTrack.id,
            seekPositionMs: 0,
          });
          return {
            audioSource: source,
            targetTrackId: track.id,
            trackMetadata: this.toTrackSummary(track)!,
          };
        },
      });
    });
  }

  /**
   * Atomically returns to the previously played track and immediately announces it
   * before resolving audio or spawning FFmpeg.
   */
  public async previousPlayback(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'go to previous track');
      this.ensureRevisionConstraint(room.playback, expectedRevision);

      const playback =
        (await this.playbackRepository.findOne({ where: { roomId } })) ?? room.playback;
      const history = Array.isArray(playback?.previousTrackIds)
        ? [...playback.previousTrackIds]
        : [];
      const prevTrackId = history.pop() ?? playback?.trackId ?? null;

      if (!prevTrackId) {
        throw createPlaybackHttpException(HttpStatus.CONFLICT, {
          code: 'PLAYBACK_SESSION_INVALID',
          message: 'No previous track available',
          retryable: false,
        });
      }

      const trackSummary = await this.resolveQuickTrackSummary(prevTrackId);
      return this.initiateTwoStageTransition({
        room,
        existingPlayback: playback,
        userId,
        targetTrackId: prevTrackId,
        trackSummary,
        initialPosMs: 0,
        reason: 'previous',
        pushHistory: false,
        overrideHistory: history,
        resolveSource: async () => {
          const { track, source } = await this.resolveTrackAudioSource({
            trackId: prevTrackId,
            seekPositionMs: 0,
          });
          return {
            audioSource: source,
            targetTrackId: track.id,
            trackMetadata: this.toTrackSummary(track)!,
          };
        },
      });
    });
  }

  /**
   * Atomically removes a specific queue item and immediately announces transition
   * before resolving audio or spawning FFmpeg.
   */
  public async playQueueItem(
    roomId: string,
    userId: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    if (!this.queueService) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Queue service is unavailable',
        retryable: true,
      });
    }

    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'play queued tracks');
      this.ensureRevisionConstraint(room.playback, expectedRevision);

      const dequeuedTrack = await this.queueService!.dequeueItem(roomId, itemId, {
        broadcast: false,
      });

      if (room.status === RoomStatus.Idle) {
        room.status = RoomStatus.Active;
        await this.roomRepository.save(room);
      }

      const trackSummary = this.toTrackSummary(dequeuedTrack)!;
      return this.initiateTwoStageTransition({
        room,
        existingPlayback: room.playback,
        userId,
        targetTrackId: dequeuedTrack.id,
        trackSummary,
        initialPosMs: 0,
        reason: 'queue_play',
        pushHistory: true,
        afterStageABroadcast: (saved) => {
          return this.queueService?.broadcastQueueUpdated(roomId, saved.revision);
        },
        resolveSource: async () => {
          const { track, source } = await this.resolveTrackAudioSource({
            trackId: dequeuedTrack.id,
            seekPositionMs: 0,
          });
          return {
            audioSource: source,
            targetTrackId: track.id,
            trackMetadata: this.toTrackSummary(track)!,
          };
        },
      });
    });
  }

  /**
   * Stops playback and terminates FFmpeg immediately.
   */
  public async stopPlayback(
    roomId: string,
    userId: string,
    expectedRevision?: number,
  ): Promise<RoomPlayback> {
    return this.coordinator.runExclusive(roomId, async () => {
      const room = await this.roomRepository.findOne({
        where: { id: roomId },
        relations: ['playback'],
      });

      if (!room) {
        throw new NotFoundException(`Room with ID ${roomId} not found`);
      }

      await this.assertJamParticipant(room, userId, 'control playback');
      this.ensureRevisionConstraint(room.playback, expectedRevision);
      this.coordinator.issueCommandToken(roomId);
      this.coordinator.cancelTransition(roomId, 'cancelled');

      const playback = room.playback;
      if (playback) {
        playback.isPlaying = false;
        playback.status = 'stopped';
        playback.startedAt = null;
        playback.basePositionMs = 0;
        playback.revision = (playback.revision || 1) + 1;
        playback.updatedByUserId = userId;
        await this.playbackRepository.save(playback);
      }

      this.audioService.stopStream(roomId);

      this.wsBroadcaster.broadcastSystem(
        roomId,
        WsEvent.PlaybackState,
        this.buildPlaybackStatePayload(roomId, playback, {
          status: 'stopped',
          reason: 'stopped',
          transitionId: null,
          transitionPhase: null,
          startAtServerMs: null,
        }),
      );

      return playback!;
    });
  }

  /**
   * Handles track completion callback from AudioService using two-stage transition when auto-playing.
   */
  private async handleTrackEnd(
    roomId: string,
    expectedGeneration: number,
  ): Promise<void> {
    await this.coordinator.runExclusive(roomId, async () => {
      const playback = await this.playbackRepository.findOne({ where: { roomId } });
      if (
        !playback ||
        playback.streamGeneration !== expectedGeneration ||
        !playback.isPlaying
      ) {
        return;
      }

      if (this.queueService) {
        const nextTrack = await this.queueService.dequeueNext(roomId, { broadcast: false });
        if (nextTrack) {
          const room = await this.roomRepository.findOne({
            where: { id: roomId },
            relations: ['playback'],
          });
          const actorId = playback.updatedByUserId || room?.hostId || room?.ownerId;
          if (room && actorId) {
            const trackSummary = this.toTrackSummary(nextTrack)!;
            await this.initiateTwoStageTransition({
              room,
              existingPlayback: playback,
              userId: actorId,
              targetTrackId: nextTrack.id,
              trackSummary,
              initialPosMs: 0,
              reason: 'autoplay_next',
              pushHistory: true,
              afterStageABroadcast: (saved) => {
                this.queueService?.broadcastQueueUpdated(roomId, saved.revision);
              },
              resolveSource: async () => {
                const { track, source } = await this.resolveTrackAudioSource({
                  trackId: nextTrack.id,
                  seekPositionMs: 0,
                });
                return {
                  audioSource: source,
                  targetTrackId: track.id,
                  trackMetadata: this.toTrackSummary(track)!,
                };
              },
            });
            return;
          }
        }
      }

      this.coordinator.cancelTransition(roomId, 'cancelled');
      playback.isPlaying = false;
      playback.status = 'ended';
      playback.startedAt = null;
      playback.basePositionMs = 0;
      playback.revision = (playback.revision || 1) + 1;
      await this.playbackRepository.save(playback);

      this.wsBroadcaster.broadcastSystem(
        roomId,
        WsEvent.PlaybackState,
        this.buildPlaybackStatePayload(roomId, playback, {
          status: 'ended',
          reason: 'ended',
          transitionId: null,
          transitionPhase: null,
          startAtServerMs: null,
        }),
      );

      this.logger.log(
        `Track completed naturally for room ${roomId} (generation ${expectedGeneration})`,
      );
    });
  }

  /**
   * Returns true only when an R2 presigned URL is near/past its expiry and FFmpeg failed with HTTP 403.
   * Non-expired 403s (access denied) and non-R2 sources never trigger refresh retries.
   */
  public canRecoverExpiredR2Url(
    err: Error,
    source: AudioSourceDescriptor | undefined,
    retryCount: number,
  ): boolean {
    if (retryCount >= 1 || !source || source.storageBackend !== 'cloudflare_r2') {
      return false;
    }
    if (!source.storageKey || source.expiresAtMs === undefined) {
      return false;
    }
    if (Date.now() < source.expiresAtMs - 15_000) {
      return false;
    }
    const httpStatus = (err as any)?.httpStatus;
    return httpStatus === 403 || /\bHTTP\s*(?:error\s*)?403\b/i.test(err.message);
  }

  private async attemptR2RoomStreamRecovery(
    roomId: string,
    expectedGeneration: number,
    trackMetadata: any,
    nextRetryCount: number,
  ): Promise<void> {
    try {
      const playback = await this.playbackRepository.findOne({ where: { roomId } });
      if (
        !playback ||
        !playback.isPlaying ||
        playback.streamGeneration !== expectedGeneration ||
        !playback.trackId
      ) {
        return;
      }

      const resumePositionMs = this.computePositionMs(playback);
      const resolved = await this.resolveTrackAudioSource({
        trackId: playback.trackId,
        seekPositionMs: resumePositionMs,
      });

      this.logger.warn(
        `Recovering expired R2 presigned URL for room ${roomId} track=${playback.trackId} at ${resumePositionMs}ms (retry=${nextRetryCount})`,
      );

      await this.audioService.startStream(
        roomId,
        resolved.source,
        () => {
          this.handleTrackEnd(roomId, expectedGeneration).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.error(`Error handling track end for room ${roomId}: ${msg}`);
          });
        },
        undefined,
        (retryErr: Error) => {
          this.logger.error(`Room ${roomId} audio stream error after R2 URL refresh: ${retryErr.message}`);
          void this.handleStreamError(roomId, expectedGeneration, trackMetadata, retryErr.message);
        },
        expectedGeneration,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`R2 URL recovery failed for room ${roomId}: ${msg}`);
      await this.handleStreamError(roomId, expectedGeneration, trackMetadata, msg);
    }
  }

  private async resolveExternalSourceWithHotCache(
    provider: string,
    externalId: string,
    track: Track,
    seekPositionMs?: number,
  ): Promise<AudioSourceDescriptor> {
    const cleanProvider = provider.toLowerCase();

    // Respect MusicSourceConfigService policy upfront (never silently fall back to a disabled provider)
    const policy = this.musicSourceConfig
      ? await this.musicSourceConfig.getPolicy()
      : {
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on' as const,
        };

    if (
      (cleanProvider === 'soundcloud' && !policy.soundcloudEnabled) ||
      (cleanProvider === 'youtube' && policy.youtubeMode === 'off')
    ) {
      throw new ServiceUnavailableException(
        `Music source "${cleanProvider}" is currently disabled by administrator policy.`,
      );
    }

    // Ensure CanonicalTrack + TrackAsset link exists (non-fatal)
    let canonicalTrackId: string | null = track.canonicalTrackId ?? null;
    let trackAssetId: string | null = null;
    if (this.canonicalCatalog) {
      const mapped = await this.canonicalCatalog
        .upsertProviderTrackAsset({
          provider: cleanProvider,
          providerTrackId: externalId,
          legacyTrackId: track.id,
          title: track.title,
          artistName: track.artistName || 'Unknown Artist',
          albumTitle: track.albumTitle,
          durationMs: track.durationMs,
          artworkUrl: track.coverUrl,
        })
        .catch(() => null);
      if (mapped) {
        canonicalTrackId = mapped.canonicalTrack.id;
        trackAssetId = mapped.asset.id;
      }
    }

    // Defer blocking disabled Deezer until after canonical sibling & full-track fallback checks below
    const deezerDisabledByPolicy = cleanProvider === 'deezer' && !policy.deezerEnabled;

    // 1. Check exact Hot Cache hit first (Local Disk or Cloudflare R2)
    // Never treat a Deezer preview-only entry as a valid full-track Hot Cache hit
    if (this.hotCacheService && cleanProvider !== 'deezer') {
      const cached = await this.hotCacheService
        .getReadyEntry(cleanProvider, externalId)
        .catch(() => null);
      if (cached) {
        return {
          sourceType: cached.readableInput.type === 'path' ? 'file' : 'url',
          uri: cached.readableInput.target,
          bitrateKbps: cached.entry.bitrateKbps || 128,
          seekPositionMs: seekPositionMs || 0,
          storageBackend: cached.entry.storageBackend,
          storageKey: cached.entry.storageKey,
          hotCacheEntryId: cached.entry.id,
          ...(cached.readableInput.expiresAtMs !== undefined
            ? { expiresAtMs: cached.readableInput.expiresAtMs }
            : {}),
          ...(cached.readableInput.headers ? { headers: cached.readableInput.headers } : {}),
        };
      }
    }

    if (this.hotCacheService && canonicalTrackId) {
      // 1b. Canonical sibling Hot Cache hit across enabled providers (respects source policy)
      const eligibleProviders: string[] = [];
      if (policy.soundcloudEnabled) eligibleProviders.push('soundcloud');
      if (policy.youtubeMode !== 'off') eligibleProviders.push('youtube');
      const canonicalHit = await this.hotCacheService
        .findReadyCanonicalEntry(canonicalTrackId, eligibleProviders)
        .catch(() => null);
      if (canonicalHit) {
        return {
          sourceType: canonicalHit.readableInput.type === 'path' ? 'file' : 'url',
          uri: canonicalHit.readableInput.target,
          bitrateKbps: canonicalHit.entry.bitrateKbps || 128,
          seekPositionMs: seekPositionMs || 0,
          storageBackend: canonicalHit.entry.storageBackend,
          storageKey: canonicalHit.entry.storageKey,
          hotCacheEntryId: canonicalHit.entry.id,
          ...(canonicalHit.readableInput.expiresAtMs !== undefined
            ? { expiresAtMs: canonicalHit.readableInput.expiresAtMs }
            : {}),
          ...(canonicalHit.readableInput.headers
            ? { headers: canonicalHit.readableInput.headers }
            : {}),
        };
      }
    }

    // 1c. Canonical sibling full-track asset resolution (when primary asset is Deezer catalog/preview-only)
    let targetProvider = cleanProvider;
    let targetExternalId = externalId;
    if (cleanProvider === 'deezer' && canonicalTrackId && this.canonicalCatalog) {
      const siblingAssets = await this.canonicalCatalog
        .getAssetsForCanonical(canonicalTrackId)
        .catch((): TrackAsset[] => []);
      if (policy.vaultEnabled) {
        const vaultSibling = siblingAssets.find(
          (a) =>
            a.provider === 'telegram_vault' &&
            a.availabilityState === TrackAssetAvailabilityState.Available &&
            Boolean(a.legacyTrackId),
        );
        if (vaultSibling?.legacyTrackId) {
          try {
            const { filePath } = await this.resolveTrackFilePath(vaultSibling.legacyTrackId);
            if (filePath && fs.existsSync(filePath)) {
              return {
                sourceType: 'file',
                uri: filePath,
                seekPositionMs: seekPositionMs || 0,
              };
            }
          } catch {
            // Fall through to other enabled sibling assets
          }
        }
      }
      if (policy.soundcloudEnabled) {
        const scSibling = siblingAssets.find(
          (a) =>
            a.provider === 'soundcloud' &&
            a.availabilityState === TrackAssetAvailabilityState.Available,
        );
        if (scSibling) {
          targetProvider = 'soundcloud';
          targetExternalId = scSibling.providerTrackId;
        }
      }
      if (targetProvider === 'deezer' && policy.youtubeMode === 'on') {
        const ytSibling = siblingAssets.find(
          (a) =>
            a.provider === 'youtube' &&
            a.availabilityState === TrackAssetAvailabilityState.Available,
        );
        if (ytSibling) {
          targetProvider = 'youtube';
          targetExternalId = ytSibling.providerTrackId;
        }
      }
    }

    // M8.2.5: If Deezer is disabled by Admin policy and no pre-linked sibling was selected above,
    // attempt full-track resolution across enabled providers (Vault / SoundCloud / YouTube) before throwing 503.
    const resolveDeezerCanonicalFallback = async (): Promise<AudioSourceDescriptor | null> => {
      if (!canonicalTrackId || !this.fullTrackResolver) {
        return null;
      }
      const fallbackRes = await this.fullTrackResolver
        .resolveCanonicalTrack(canonicalTrackId)
        .catch(() => null);
      if (!fallbackRes?.playable) {
        return null;
      }
      if (fallbackRes.preferredTrackId) {
        this.logger.log(
          `Deezer "${track.title}" resolved to Vault/local track ${fallbackRes.preferredTrackId}`,
        );
        const fallbackResolved = await this.resolveTrackAudioSource({
          trackId: fallbackRes.preferredTrackId,
          seekPositionMs,
        });
        return fallbackResolved.source;
      }
      if (
        fallbackRes.preferredProvider &&
        fallbackRes.preferredExternalId &&
        fallbackRes.preferredProvider !== 'deezer'
      ) {
        this.logger.log(
          `Deezer "${track.title}" resolved to full-track ${fallbackRes.preferredProvider}:${fallbackRes.preferredExternalId}`,
        );
        return this.resolveExternalSourceWithHotCache(
          fallbackRes.preferredProvider,
          fallbackRes.preferredExternalId,
          track,
          seekPositionMs,
        );
      }
      return null;
    };

    if (targetProvider === 'deezer' && deezerDisabledByPolicy) {
      const fallbackSource = await resolveDeezerCanonicalFallback();
      if (fallbackSource) {
        return fallbackSource;
      }
      throw new ServiceUnavailableException(
        `Music source "deezer" is currently disabled by administrator policy.`,
      );
    }

    // 2. Resolve via ProviderManager (with policy-enforced fallback)
    const resolveStartedAt = Date.now();
    let actualProvider = targetProvider;
    let actualExternalId = targetExternalId;
    let resolved: any;
    let fellBack = false;

    try {
      if (typeof this.providerManager.resolvePlaybackWithFallback === 'function') {
        const result = await this.providerManager.resolvePlaybackWithFallback(
          targetProvider,
          targetExternalId,
          {
            title: track.title,
            artistName: track.artistName,
            durationMs: track.durationMs,
          },
        );
        actualProvider = result.actualProvider;
        actualExternalId = result.actualExternalId;
        resolved = result.resolved;
        fellBack = result.fellBack;
      } else {
        resolved = await this.providerManager.resolvePlayback(targetProvider, targetExternalId);
      }
    } catch (resolveErr: unknown) {
      if (targetProvider === 'deezer') {
        const fallbackSource = await resolveDeezerCanonicalFallback();
        if (fallbackSource) {
          return fallbackSource;
        }
      }
      throw resolveErr;
    }
    this.perfMetrics?.recordTiming('providerResolveMs', Date.now() - resolveStartedAt);

    if (!resolved || !resolved.uri) {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: `Unable to resolve playable audio stream for "${track.title}"`,
        retryable: true,
        trackId: track.id,
        provider: actualProvider,
      });
    }

    if (resolved.isPreviewOnly === true) {
      // M8.2.3/M8.2.5: Automatically attempt cross-provider full-track fallback before failing on preview-only
      const fallbackSource = await resolveDeezerCanonicalFallback();
      if (fallbackSource) {
        return fallbackSource;
      }
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: `Track "${track.title}" on ${actualProvider} only provides a 30-second preview and no full-track alternative was found on enabled providers.`,
        retryable: false,
        trackId: track.id,
        provider: actualProvider,
      });
    }

    // 3. If fallback switched providers (and fallback provider is enabled), check Hot Cache
    if (fellBack && this.hotCacheService) {
      const fallbackCached = await this.hotCacheService
        .getReadyEntry(actualProvider, actualExternalId)
        .catch(() => null);
      if (fallbackCached) {
        return {
          sourceType: fallbackCached.readableInput.type === 'path' ? 'file' : 'url',
          uri: fallbackCached.readableInput.target,
          bitrateKbps: fallbackCached.entry.bitrateKbps || 128,
          seekPositionMs: seekPositionMs || 0,
          storageBackend: fallbackCached.entry.storageBackend,
          storageKey: fallbackCached.entry.storageKey,
          hotCacheEntryId: fallbackCached.entry.id,
          ...(fallbackCached.readableInput.expiresAtMs !== undefined
            ? { expiresAtMs: fallbackCached.readableInput.expiresAtMs }
            : {}),
        };
      }
    }

    // 4. Enqueue background Hot Cache download (non-blocking) for full-track streams only
    if (!resolved.isPreviewOnly && actualProvider !== 'deezer') {
      this.enqueueHotCacheDownload(
        actualProvider,
        actualExternalId,
        track,
        canonicalTrackId,
        actualProvider === cleanProvider ? trackAssetId : null,
        resolved.isPreviewOnly,
      );
    }

    return {
      sourceType: resolved.sourceType,
      uri: resolved.uri,
      bitrateKbps: resolved.bitrateKbps || 128,
      seekPositionMs: seekPositionMs || 0,
      headers: resolved.headers,
    };
  }

  public cancelPrewarm(contextKey: string): void {
    const existing = this.prewarmControllers.get(contextKey);
    if (existing) {
      existing.abort();
      this.prewarmControllers.delete(contextKey);
    }
  }

  /**
   * Bounded queue pre-warm (max 2 concurrent items, next 2 queued tracks max).
   * Skips disabled providers, VaultOnlyMode, and cancels stale pre-warm jobs on track change/close.
   */
  public async scheduleQueuePrewarm(
    contextKey: string,
    items: Array<{ provider: string; externalId: string; title?: string; artistName?: string; durationMs?: number }>,
  ): Promise<{ warmed: number; skipped: number }> {
    if (!this.hotCacheService || !this.hotCacheService.isEnabled() || items.length === 0) {
      return { warmed: 0, skipped: items.length };
    }

    this.cancelPrewarm(contextKey);
    const controller = new AbortController();
    this.prewarmControllers.set(contextKey, controller);

    const bounded = items.slice(0, 2);
    let warmed = 0;
    let skipped = 0;

    try {
      if (await this.operationalSwitches?.isVaultOnlyMode()) {
        return { warmed: 0, skipped: bounded.length };
      }
      const policy = this.musicSourceConfig
        ? await this.musicSourceConfig.getPolicy()
        : { vaultEnabled: true, deezerEnabled: true, soundcloudEnabled: true, youtubeMode: 'on' as const };

      // Process bounded queue items with concurrency <= 2
      await Promise.allSettled(
        bounded.map(async (item) => {
          if (controller.signal.aborted) {
            skipped += 1;
            return;
          }
          const prov = item.provider.toLowerCase();
          if (
            (prov !== 'youtube' && prov !== 'soundcloud') ||
            (prov === 'soundcloud' && !policy.soundcloudEnabled) ||
            (prov === 'youtube' && policy.youtubeMode === 'off')
          ) {
            skipped += 1;
            return;
          }

          const already = await this.hotCacheService!.getReadyEntry(prov, item.externalId).catch(() => null);
          if (already) {
            skipped += 1;
            return;
          }

          try {
            await this.hotCacheService!.cacheTrackSingleFlight(
              {
                provider: prov,
                externalId: item.externalId,
                title: item.title ?? null,
                artistName: item.artistName ?? null,
                durationMs: item.durationMs ?? 0,
              },
              async (partPath) => this.downloadProviderToPartFile(prov, item.externalId, partPath),
            );
            warmed += 1;
            this.perfMetrics?.recordPrewarmResult(true);
          } catch {
            skipped += 1;
            this.perfMetrics?.recordPrewarmResult(false);
          }
        }),
      );
    } finally {
      if (this.prewarmControllers.get(contextKey) === controller) {
        this.prewarmControllers.delete(contextKey);
      }
    }

    return { warmed, skipped };
  }

  private async downloadProviderToPartFile(
    provider: string,
    externalId: string,
    partPath: string,
    preResolvedSource?: ResolvedPlaybackSource,
  ): Promise<{
    ext: string;
    codec?: string | null;
    container?: string | null;
    bitrateKbps?: number | null;
    durationMs?: number;
    verifyMs?: number;
  }> {
    const maxBytes = this.hotCacheService?.getMaxTrackSizeBytes?.();
    if (provider === 'soundcloud' && this.soundcloudProvider) {
      const sc = await this.soundcloudProvider.downloadAudioToFile(externalId, partPath, {
        ...(preResolvedSource ? { preResolved: preResolvedSource } : {}),
        ...(typeof maxBytes === 'number' && maxBytes > 0 ? { maxBytes } : {}),
      });
      const verifyStart = Date.now();
      const detected = await detectAudioContainerFromFile(partPath);
      const verifyMs = Date.now() - verifyStart;
      if (!detected) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message:
            'SoundCloud download did not contain a recognized browser-compatible audio container.',
          retryable: false,
          provider: 'soundcloud',
        });
      }
      const finalExt = detected.ext;
      const finalCodec = detected.codec ?? sc.codec ?? null;
      const finalContainer = detected.container;
      if (!isBrowserDirectPlayCompatible(finalExt, finalCodec)) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message: `SoundCloud downloaded format "${finalExt}" (${finalCodec || 'unknown'}) is not browser-compatible without transcoding.`,
          retryable: false,
          provider: 'soundcloud',
        });
      }
      return {
        ...sc,
        ext: finalExt,
        codec: finalCodec,
        container: finalContainer,
        verifyMs,
      };
    }
    if (provider === 'deezer') {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: 'Deezer 30-second previews cannot be cached as full-length playback assets.',
        retryable: false,
        provider: 'deezer',
      });
    }
    if (provider === 'youtube' && this.ytdlpRunner) {
      await this.ytdlpRunner.execute(
        [
          '-f',
          'bestaudio[ext=m4a][acodec^=mp4a]/bestaudio[ext=m4a]/bestaudio[ext=webm][acodec^=opus]/bestaudio[ext=webm]/bestaudio[ext=mp3]',
          '--no-playlist',
          '-o',
          partPath,
          `https://www.youtube.com/watch?v=${externalId}`,
        ],
        { timeoutMs: 60_000 },
      );
      const verifyStart = Date.now();
      const detected = await detectAudioContainerFromFile(partPath);
      const verifyMs = Date.now() - verifyStart;
      if (!detected) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message:
            'YouTube download did not contain a recognized browser-compatible audio container.',
          retryable: false,
          provider: 'youtube',
        });
      }
      const finalExt = detected.ext;
      const finalCodec = detected.codec ?? null;
      if (!isBrowserDirectPlayCompatible(finalExt, finalCodec)) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message: `YouTube downloaded format "${finalExt}" (${finalCodec || 'unknown'}) is not browser-compatible without transcoding.`,
          retryable: false,
          provider: 'youtube',
        });
      }
      return {
        ext: finalExt,
        codec: finalCodec,
        container: detected.container,
        verifyMs,
      };
    }

    const adapter = this.providerManager.getProvider(provider);
    if (adapter && adapter.getCapabilities().canStream) {
      const resolved = await this.providerManager.resolvePlayback(provider, externalId);
      if (resolved?.uri && resolved.sourceType === 'url') {
        const finalUrl = /^https?:\/\//i.test(resolved.uri) ? resolved.uri : null;
        if (!finalUrl) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `Unsupported URI for Hot Cache download (${provider})`,
            retryable: false,
            provider,
          });
        }
        await UrlValidator.validateUrl(finalUrl, [new URL(finalUrl).hostname]);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 90_000);
        try {
          const response = await fetch(finalUrl, {
            method: 'GET',
            headers: resolved.headers,
            signal: controller.signal,
          });
          if (!response.ok || !response.body) {
            throw createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
              code: 'SOURCE_UNAVAILABLE',
              message: `Provider "${provider}" returned HTTP ${response.status} during download`,
              retryable: true,
              provider,
            });
          }
          const writeStream = fs.createWriteStream(partPath);
          const reader = response.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                if (!writeStream.write(Buffer.from(value))) {
                  await new Promise<void>((res, rej) => {
                    writeStream.once('drain', res);
                    writeStream.once('error', rej);
                  });
                }
              }
            }
          } finally {
            writeStream.end();
            await new Promise<void>((res) => writeStream.once('close', () => res()));
          }
        } finally {
          clearTimeout(timeout);
        }

        const detected = await detectAudioContainerFromFile(partPath);
        if (!detected) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'UNSUPPORTED_AUDIO_FORMAT',
            message: `Provider "${provider}" did not return a recognized browser-compatible audio container.`,
            retryable: false,
            provider,
          });
        }
        if (!isBrowserDirectPlayCompatible(detected.ext, detected.codec)) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'UNSUPPORTED_AUDIO_FORMAT',
            message: `Provider "${provider}" format "${detected.ext}" (${detected.codec || 'unknown'}) is not browser-compatible without transcoding.`,
            retryable: false,
            provider,
          });
        }
        return {
          ext: detected.ext,
          codec: detected.codec ?? null,
          container: detected.container,
          bitrateKbps: resolved.bitrateKbps ?? null,
          durationMs: resolved.durationMs,
        };
      }
    }

    throw new Error(`No Hot Cache downloader available for provider "${provider}"`);
  }

  private enqueueHotCacheDownload(
    provider: string,
    externalId: string,
    track: Track,
    canonicalTrackId?: string | null,
    trackAssetId?: string | null,
    isPreviewOnly?: boolean,
  ): void {
    if (!this.hotCacheService || !this.hotCacheService.isEnabled()) return;
    if (isPreviewOnly || provider === 'deezer') return;
    if (provider !== 'youtube' && provider !== 'soundcloud') return;

    void (async () => {
      if (await this.operationalSwitches?.isVaultOnlyMode()) {
        this.logger.debug(
          `[VaultOnlyMode] Skipping Hot Cache background download for ${provider}:${externalId}`,
        );
        return;
      }

      if (this.musicSourceConfig) {
        const srcPolicy = await this.musicSourceConfig.getPolicy();
        if (
          (provider === 'soundcloud' && !srcPolicy.soundcloudEnabled) ||
          (provider === 'youtube' && srcPolicy.youtubeMode === 'off')
        ) {
          this.logger.debug(
            `[MusicSourcePolicy] Skipping Hot Cache background download for disabled ${provider}:${externalId}`,
          );
          return;
        }
      }

      await this.hotCacheService!
      .cacheTrackSingleFlight(
        {
          provider,
          externalId,
          canonicalTrackId: canonicalTrackId ?? track.canonicalTrackId ?? null,
          trackAssetId: trackAssetId ?? null,
          title: track.title,
          artistName: track.artistName,
          durationMs: track.durationMs,
        },
        async (partPath) => this.downloadProviderToPartFile(provider, externalId, partPath),
      )
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Background Hot Cache skipped for ${provider}:${externalId}: ${msg}`);
      });
    })();
  }
}
