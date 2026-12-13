import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CanonicalCatalogService } from '../catalog/canonical-catalog.service';
import {
  extractBaseSongIdentity,
  isSameUnderlyingSong,
  normalizeForRecommendationSeed,
  type BaseSongIdentity,
} from '../common/title-cleaner';
import {
  Artist,
  CanonicalTrack,
  ListeningHistory,
  RecordingType,
  RoomQueueItem,
  Track,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetSourceKind,
  TrackAssetVerificationState,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import {
  DeezerProvider,
  DeezerSimilarRecommendation,
} from '../providers/adapters/deezer.provider';
import { YouTubeProvider } from '../providers/adapters/youtube.provider';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { isPreviewOnlyTrack } from '../providers/search-relevance.util';
import {
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../providers/youtube/youtube-match.util';

export const SMART_QUEUE_STRATEGY_VERSION = 'smartqueue:v2';
const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const SEED_YT_CACHE_TTL_SEC = 3600;
const RAW_CANDIDATE_CACHE_TTL_SEC = 1800;

export interface SmartQueueCandidate {
  track: Track;
  reason: string;
  score: number;
  provider?: string;
  externalId?: string;
  youtubeVideoId?: string;
}

export interface QueuePrewarmHints {
  currentTrackId: string | null;
  nextManualTrackId: string | null;
  secondManualTrackId: string | null;
  smartTrackIds: string[];
  queueRevision: number | null;
}

interface RawDiscoveryCandidate {
  artistName: string;
  title: string;
  identity: BaseSongIdentity;
  source: 'ytm_radio' | 'deezer_radio' | 'deezer_seed_top' | 'deezer_related';
  score: number;
  reason: string;
  youtubeTrack?: NormalizedTrack;
  deezerTrackId?: string;
  durationMs?: number;
}

export function buildQueuePrewarmHints(
  currentTrackId: string | null | undefined,
  queueItems: Array<Pick<RoomQueueItem, 'trackId' | 'origin'>>,
  queueRevision?: number | null,
): QueuePrewarmHints {
  const manualIds = queueItems
    .filter((item) => item.origin !== 'smart' && Boolean(item.trackId))
    .map((item) => item.trackId);
  const smartIds = queueItems
    .filter((item) => item.origin === 'smart' && Boolean(item.trackId))
    .map((item) => item.trackId);

  return {
    currentTrackId: currentTrackId ?? null,
    nextManualTrackId: manualIds[0] ?? null,
    secondManualTrackId: manualIds[1] ?? null,
    smartTrackIds: smartIds,
    queueRevision: typeof queueRevision === 'number' ? queueRevision : null,
  };
}

@Injectable()
export class SmartQueueService {
  private readonly logger = new Logger(SmartQueueService.name);
  private readonly inFlightGenerations = new Map<string, Promise<SmartQueueCandidate[]>>();
  private readonly inFlightSeedLookups = new Map<string, Promise<string | null>>();

  constructor(
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    @Optional() private readonly providerManager?: ProviderManagerService,
    @Optional()
    @InjectRepository(CanonicalTrack)
    private readonly canonicalTrackRepo?: Repository<CanonicalTrack>,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional()
    @InjectRepository(Artist)
    private readonly artistRepo?: Repository<Artist>,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly canonicalCatalog?: CanonicalCatalogService,
    @Optional()
    @InjectRepository(TrackAsset)
    private readonly trackAssetRepo?: Repository<TrackAsset>,
    @Optional()
    @InjectRepository(ListeningHistory)
    private readonly listeningHistoryRepo?: Repository<ListeningHistory>,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  /**
   * Generates ranked, playable Smart Queue candidates using Option A (Smart Queue V2):
   * 1. Resolve seed identity (Track, CanonicalTrack, or artist/title) + seed YouTube videoId when policy permits
   * 2. Primary discovery: YouTube Music Radio (InnerTube WEB_REMIX)
   * 3. Fallback / top-up: Deezer Public Catalog (/radio, /top, /related)
   * 4. Shared base-song hard exclusion against seed, queue, and persistent listening_history
   * 5. Flexible diversity ranking (2-3 seed artist tracks + >=3 distinct artists in 8-track window; no invalid padding)
   * 6. Policy-aware playable-source resolution + CanonicalTrack / TrackAsset linking.
   *
   * youtubeMode policy semantics:
   * - 'on': YT Music Radio is primary; validated radio videoIds are reused directly for playback without redundant search.
   * - 'fallback_only': YT Music Radio metadata may be used for discovery, while playable resolution stays SoundCloud-first with YouTube fallback.
   * - 'off': Zero YouTube Music Radio or YouTube search requests; Deezer discovery + non-YouTube resolution only.
   */
  public async generateCandidates(params: {
    seedTrackId?: string | null;
    seedArtist?: string;
    seedTitle?: string;
    excludeTrackIds?: string[];
    recentlyPlayedTrackIds?: string[];
    userIds?: string[];
    roomId?: string;
    limit?: number;
  }): Promise<SmartQueueCandidate[]> {
    const limit = Math.min(Math.max(params.limit ?? 8, 1), 15);

    if (!this.providerManager) {
      return [];
    }

    if (!params.seedTrackId && !(params.seedArtist?.trim() && params.seedTitle?.trim())) {
      return [];
    }

    const flightScope = params.roomId
      ? `room:${params.roomId}`
      : params.userIds?.length
        ? `users:${[...params.userIds].sort().join(',')}`
        : 'anon';
    const seedScope =
      params.seedTrackId ||
      `${(params.seedArtist || '').toLowerCase()}|${(params.seedTitle || '').toLowerCase()}`;
    const singleFlightKey = `${SMART_QUEUE_STRATEGY_VERSION}:${flightScope}:${seedScope}:${limit}`;

    const existingFlight = this.inFlightGenerations.get(singleFlightKey);
    if (existingFlight) {
      return existingFlight;
    }

    const runPromise = this.generateCandidatesInternal(params, limit).finally(() => {
      if (this.inFlightGenerations.get(singleFlightKey) === runPromise) {
        this.inFlightGenerations.delete(singleFlightKey);
      }
    });
    this.inFlightGenerations.set(singleFlightKey, runPromise);
    return runPromise;
  }

  private async generateCandidatesInternal(
    params: {
      seedTrackId?: string | null;
      seedArtist?: string;
      seedTitle?: string;
      excludeTrackIds?: string[];
      recentlyPlayedTrackIds?: string[];
      userIds?: string[];
      roomId?: string;
      limit?: number;
    },
    limit: number,
  ): Promise<SmartQueueCandidate[]> {
    let rawArtist = '';
    let rawTitle = '';
    let resolvedDeezerArtistId: string | null = null;
    let seedCanonicalId: string | null = null;
    let seedTrackEntity: Track | null = null;

    if (params.seedTrackId) {
      seedTrackEntity = await this.trackRepo.findOne({
        where: { id: params.seedTrackId },
        relations: ['artist', 'album', 'sources'],
      });
      if (seedTrackEntity) {
        rawArtist = (seedTrackEntity.artistName || seedTrackEntity.artist?.name || '').trim();
        rawTitle = (seedTrackEntity.title || '').trim();
        seedCanonicalId = seedTrackEntity.canonicalTrackId ?? null;
        if (
          seedTrackEntity.artist?.provider === 'deezer' &&
          seedTrackEntity.artist?.providerArtistId &&
          /^\d+$/.test(seedTrackEntity.artist.providerArtistId)
        ) {
          resolvedDeezerArtistId = seedTrackEntity.artist.providerArtistId;
        }
      }

      if (this.canonicalTrackRepo && (!resolvedDeezerArtistId || !rawArtist || !rawTitle || !seedCanonicalId)) {
        const lookupCanonicalId = seedCanonicalId || params.seedTrackId;
        const canonicalSeed = await this.canonicalTrackRepo.findOne({
          where: { id: lookupCanonicalId },
          relations: ['artistCredits', 'artistCredits.artist'],
        });
        if (canonicalSeed) {
          seedCanonicalId = canonicalSeed.id;
          if (!rawArtist) rawArtist = (canonicalSeed.primaryArtist || '').trim();
          if (!rawTitle) rawTitle = (canonicalSeed.title || '').trim();
          const deezerCredit = canonicalSeed.artistCredits?.find(
            (ac) =>
              ac.artist?.provider === 'deezer' &&
              ac.artist?.providerArtistId &&
              /^\d+$/.test(ac.artist.providerArtistId),
          );
          if (deezerCredit?.artist?.providerArtistId) {
            resolvedDeezerArtistId = deezerCredit.artist.providerArtistId;
          }
        }
      }
    }

    if ((!rawArtist || !rawTitle) && params.seedArtist?.trim() && params.seedTitle?.trim()) {
      rawArtist = params.seedArtist.trim();
      rawTitle = params.seedTitle.trim();
    }

    if (!rawArtist || !rawTitle) {
      this.logger.debug(
        `[SmartQueue] Skipping: unable to resolve seed metadata (seedTrackId=${params.seedTrackId ?? 'none'})`,
      );
      return [];
    }

    const normalizedSeed = normalizeForRecommendationSeed(rawTitle, rawArtist);
    if (normalizedSeed.confidence === 'low') {
      return [];
    }

    const seedIdentity = extractBaseSongIdentity(rawTitle, rawArtist);
    if (!seedIdentity.normalizedBaseTitle || !seedIdentity.normalizedPrimaryArtist) {
      return [];
    }

    if (!resolvedDeezerArtistId && this.artistRepo) {
      const normName = normalizeForMatch(seedIdentity.primaryArtist);
      if (normName) {
        const mappedArtist = await this.artistRepo.findOne({
          where: { provider: 'deezer', nameNormalized: normName },
        });
        if (mappedArtist?.providerArtistId && /^\d+$/.test(mappedArtist.providerArtistId)) {
          resolvedDeezerArtistId = mappedArtist.providerArtistId;
        }
      }
    }

    const policy =
      typeof this.providerManager!.getSourcePolicy === 'function'
        ? await this.providerManager!.getSourcePolicy()
        : null;
    const youtubeMode = policy?.youtubeMode ?? 'on';
    const ytProvider = this.resolveYouTubeProvider();

    // 1. Resolve personalized exclusions (seed, queue IDs, and persistent listening_history)
    const exclusions = await this.buildExclusionContext({
      seedTrackId: params.seedTrackId,
      seedCanonicalId,
      seedIdentity,
      excludeTrackIds: params.excludeTrackIds,
      recentlyPlayedTrackIds: params.recentlyPlayedTrackIds,
      userIds: params.userIds,
    });

    // 2. Fetch raw discovery candidates without polluting shared raw caches with per-user exclusions
    const seedArtistCap = limit >= 6 ? 3 : limit >= 3 ? 2 : 1;
    const maxPerRelatedArtist = 2;
    const rawPool: RawDiscoveryCandidate[] = [];

    const ytCircuitOpen =
      typeof ytProvider?.isRadioCircuitOpen === 'function' && ytProvider.isRadioCircuitOpen();

    if (youtubeMode !== 'off' && ytProvider && ytProvider.isEnabled() && !ytCircuitOpen) {
      const seedVideoId = await this.resolveSeedYouTubeVideoId({
        seedTrackEntity,
        seedTrackId: params.seedTrackId ?? null,
        seedCanonicalId,
        seedIdentity,
        ytProvider,
      });

      if (seedVideoId) {
        exclusions.excludedAssetKeys.add(`youtube:${seedVideoId}`);
        const ytRelated = await ytProvider.getRelatedTracks(seedVideoId, 25).catch((err) => {
          this.logger.debug(
            `[SmartQueue] YT Music Radio unavailable for ${seedVideoId}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return [];
        });
        for (const ytTrack of ytRelated || []) {
          const cand = this.mapYouTubeCandidate(ytTrack);
          if (cand) rawPool.push(cand);
        }
      }
    }

    const filteredYtPool = this.filterAndDedupeRawPool(rawPool, exclusions);
    const needsDeezerFallbackOrTopUp =
      youtubeMode === 'off' ||
      filteredYtPool.length < Math.max(limit + 4, 12);

    if (needsDeezerFallbackOrTopUp && this.deezerProvider) {
      const fetchLimit = Math.max(limit * 3, 18);
      try {
        const deezerTracks = await this.deezerProvider.getSimilarTrackRecommendations(
          seedIdentity.primaryArtist,
          seedIdentity.baseTitle,
          fetchLimit,
          {
            artistId: resolvedDeezerArtistId,
            maxSeedArtistTracks: seedArtistCap,
            maxPerRelatedArtist,
            minDistinctArtists: 3,
          },
        );
        for (const dz of deezerTracks || []) {
          const cand = this.mapDeezerCandidate(dz);
          if (cand) rawPool.push(cand);
        }
      } catch (err: any) {
        this.logger.warn(
          `[SmartQueue] Deezer fallback unavailable for "${seedIdentity.primaryArtist}": ${err?.message || err}`,
        );
      }
    }

    // 3. Hard exclusion + base-song dedupe + flexible diversity interleaving
    const dedupedPool = this.filterAndDedupeRawPool(rawPool, exclusions);
    if (dedupedPool.length === 0) {
      return [];
    }

    const interleaved = this.rankAndInterleaveCandidates(
      dedupedPool,
      seedIdentity.normalizedPrimaryArtist,
      seedArtistCap,
      maxPerRelatedArtist,
    );

    // 4. Playable-source resolution & CanonicalTrack/TrackAsset linking
    const results: SmartQueueCandidate[] = [];
    const artistCounts = new Map<string, number>();

    for (const cand of interleaved) {
      if (results.length >= limit) break;

      const candArtistNorm = cand.identity.normalizedPrimaryArtist;
      const isSeedArtist = Boolean(
        seedIdentity.normalizedPrimaryArtist &&
          candArtistNorm === seedIdentity.normalizedPrimaryArtist,
      );
      const maxForArtist = isSeedArtist ? seedArtistCap : maxPerRelatedArtist;
      if ((artistCounts.get(candArtistNorm) ?? 0) >= maxForArtist) {
        continue;
      }

      try {
        const resolvedTrack = await this.resolvePlayableForCandidate(
          cand,
          youtubeMode,
          ytProvider,
        );
        if (!resolvedTrack) {
          this.logger.debug(
            `SmartQueue skipped weak/preview/unplayable match for "${cand.artistName} - ${cand.title}"`,
          );
          continue;
        }

        const actualProvider = (resolvedTrack.provider || '').toLowerCase();
        if (!actualProvider || actualProvider === 'deezer') {
          continue;
        }

        const assetKey = `${actualProvider}:${resolvedTrack.externalId}`;
        if (exclusions.excludedAssetKeys.has(assetKey)) {
          continue;
        }

        // Defense-in-depth: re-verify resolved track identity is not an alternate version of seed/history
        const resolvedIdentity = extractBaseSongIdentity(
          resolvedTrack.title,
          resolvedTrack.artistName || cand.artistName,
        );
        if (
          isSameUnderlyingSong(seedIdentity, resolvedIdentity) ||
          exclusions.excludedIdentities.some((ex) => isSameUnderlyingSong(ex, resolvedIdentity))
        ) {
          continue;
        }

        const persistedTrack = await this.ensureCanonicalTrackForCandidate(
          resolvedTrack,
          cand.artistName,
          cand.identity.displayTitle || cand.title,
          cand.durationMs,
        );

        if (exclusions.excludedTrackIds.has(persistedTrack.id)) {
          continue;
        }
        if (
          persistedTrack.canonicalTrackId &&
          exclusions.excludedCanonicalIds.has(persistedTrack.canonicalTrackId)
        ) {
          continue;
        }

        exclusions.excludedAssetKeys.add(assetKey);
        exclusions.excludedTrackIds.add(persistedTrack.id);
        if (persistedTrack.canonicalTrackId) {
          exclusions.excludedCanonicalIds.add(persistedTrack.canonicalTrackId);
        }
        exclusions.excludedIdentities.push(cand.identity);
        artistCounts.set(candArtistNorm, (artistCounts.get(candArtistNorm) ?? 0) + 1);

        results.push({
          track: persistedTrack,
          reason: cand.reason,
          score: cand.score,
          provider: actualProvider,
          externalId: resolvedTrack.externalId,
          ...(actualProvider === 'youtube'
            ? { youtubeVideoId: resolvedTrack.externalId }
            : {}),
        });
      } catch (err: any) {
        this.logger.debug(
          `SmartQueue resolution skipped for "${cand.artistName} - ${cand.title}": ${err?.message || err}`,
        );
      }
    }

    return results;
  }

  private resolveYouTubeProvider(): YouTubeProvider | undefined {
    if (this.youtubeProvider) return this.youtubeProvider;
    const fromManager = this.providerManager?.getProvider?.('youtube');
    return fromManager as YouTubeProvider | undefined;
  }

  private async resolveSeedYouTubeVideoId(params: {
    seedTrackEntity: Track | null;
    seedTrackId: string | null;
    seedCanonicalId: string | null;
    seedIdentity: BaseSongIdentity;
    ytProvider: YouTubeProvider;
  }): Promise<string | null> {
    const { seedTrackEntity, seedTrackId, seedCanonicalId, seedIdentity, ytProvider } = params;

    // 1. Existing YouTube TrackSource on seed Track
    const inlineYtSource = seedTrackEntity?.sources?.find(
      (s) =>
        (s.provider || '').toLowerCase() === 'youtube' &&
        s.status === TrackSourceStatus.Active &&
        YOUTUBE_VIDEO_ID_RE.test(s.externalId || ''),
    );
    if (inlineYtSource?.externalId) {
      return inlineYtSource.externalId;
    }

    if (seedTrackId && typeof this.trackSourceRepo.findOne === 'function') {
      const storedYtSource = await this.trackSourceRepo.findOne({
        where: {
          trackId: seedTrackId,
          provider: 'youtube',
          status: TrackSourceStatus.Active,
        },
      });
      if (storedYtSource?.externalId && YOUTUBE_VIDEO_ID_RE.test(storedYtSource.externalId)) {
        return storedYtSource.externalId;
      }
    }

    // 2. Existing CanonicalTrack-associated YouTube TrackAsset
    if (seedCanonicalId && typeof this.trackAssetRepo?.findOne === 'function') {
      const canonicalYtAsset = await this.trackAssetRepo.findOne({
        where: {
          canonicalTrackId: seedCanonicalId,
          provider: 'youtube',
        },
      });
      if (
        canonicalYtAsset?.providerTrackId &&
        YOUTUBE_VIDEO_ID_RE.test(canonicalYtAsset.providerTrackId) &&
        canonicalYtAsset.availabilityState !== TrackAssetAvailabilityState.Unavailable
      ) {
        return canonicalYtAsset.providerTrackId;
      }
    }

    // 3. One bounded exact-match search only when cache misses, cached by seed key
    const lookupKey =
      seedIdentity.dedupeKey || seedCanonicalId || seedTrackId || '';
    if (!lookupKey) return null;

    const cacheKey = `${SMART_QUEUE_STRATEGY_VERSION}:seed-yt:${lookupKey}`;
    if (this.cache) {
      const cached = await this.cache.get<{ videoId: string | null }>(cacheKey).catch(() => null);
      if (cached && 'videoId' in cached) {
        return cached.videoId;
      }
    }

    const inFlight = this.inFlightSeedLookups.get(lookupKey);
    if (inFlight) {
      return inFlight;
    }

    const runLookup = (async (): Promise<string | null> => {
      try {
        const query = `${seedIdentity.primaryArtist} ${seedIdentity.baseTitle}`.trim();
        const raw = await ytProvider.searchTracks(query, 5);
        const playable = (raw || []).filter(
          (c) =>
            this.isFullLengthPlayableCandidate(c) &&
            YOUTUBE_VIDEO_ID_RE.test(c.externalId || ''),
        );
        const match = selectBestYouTubeMatch(
          seedIdentity.primaryArtist,
          seedIdentity.displayTitle || seedIdentity.baseTitle,
          playable,
        );
        const resolvedId =
          match && match.confidence >= 0.75 ? match.candidate.externalId : null;
        if (this.cache) {
          void this.cache
            .set(cacheKey, { videoId: resolvedId }, SEED_YT_CACHE_TTL_SEC)
            .catch(() => {});
        }
        return resolvedId;
      } catch {
        return null;
      }
    })().finally(() => {
      if (this.inFlightSeedLookups.get(lookupKey) === runLookup) {
        this.inFlightSeedLookups.delete(lookupKey);
      }
    });

    this.inFlightSeedLookups.set(lookupKey, runLookup);
    return runLookup;
  }

  private async buildExclusionContext(params: {
    seedTrackId?: string | null;
    seedCanonicalId: string | null;
    seedIdentity: BaseSongIdentity;
    excludeTrackIds?: string[];
    recentlyPlayedTrackIds?: string[];
    userIds?: string[];
  }): Promise<{
    seedIdentity: BaseSongIdentity;
    excludedTrackIds: Set<string>;
    excludedCanonicalIds: Set<string>;
    excludedAssetKeys: Set<string>;
    excludedIdentities: BaseSongIdentity[];
  }> {
    const excludedTrackIds = new Set<string>(
      [
        params.seedTrackId,
        ...(params.excludeTrackIds ?? []),
        ...(params.recentlyPlayedTrackIds ?? []),
      ].filter((id): id is string => Boolean(id)),
    );
    const excludedCanonicalIds = new Set<string>(
      [params.seedCanonicalId].filter((id): id is string => Boolean(id)),
    );
    const excludedAssetKeys = new Set<string>();
    const excludedIdentities: BaseSongIdentity[] = [params.seedIdentity];

    if (excludedTrackIds.size > 0 && typeof this.trackRepo.find === 'function') {
      try {
        const excludedTracks = await this.trackRepo.find({
          where: { id: In(Array.from(excludedTrackIds)) },
        });
        for (const t of excludedTracks || []) {
          if (t?.canonicalTrackId) {
            excludedCanonicalIds.add(t.canonicalTrackId);
          }
          if (t?.title) {
            const id = extractBaseSongIdentity(t.title, t.artistName || '');
            if (id.normalizedBaseTitle) {
              excludedIdentities.push(id);
            }
          }
        }
      } catch {
        // Best-effort exclusion enrichment
      }
    }

    if (excludedTrackIds.size > 0 && typeof this.canonicalTrackRepo?.find === 'function') {
      try {
        const canonicals = await this.canonicalTrackRepo.find({
          where: { id: In(Array.from(excludedTrackIds)) },
        });
        for (const ct of canonicals || []) {
          excludedCanonicalIds.add(ct.id);
          if (ct.title) {
            const id = extractBaseSongIdentity(ct.title, ct.primaryArtist || '');
            if (id.normalizedBaseTitle) {
              excludedIdentities.push(id);
            }
          }
        }
      } catch {
        // Best-effort exclusion enrichment
      }
    }

    // Bounded persistent listening_history exclusions for authenticated user / room participants
    const uniqueUsers = Array.from(
      new Set((params.userIds ?? []).filter((id): id is string => Boolean(id && id.trim()))),
    );
    if (
      uniqueUsers.length > 0 &&
      this.listeningHistoryRepo &&
      typeof this.listeningHistoryRepo.find === 'function'
    ) {
      try {
        const recentHistoryRows = await this.listeningHistoryRepo.find({
          where: { userId: In(uniqueUsers) },
          order: { playedAt: 'DESC' },
          take: Math.min(uniqueUsers.length * 25, 60),
        });
        for (const row of recentHistoryRows || []) {
          if (row.trackId) excludedTrackIds.add(row.trackId);
          if (row.canonicalTrackId) excludedCanonicalIds.add(row.canonicalTrackId);
          if (row.provider && row.externalId) {
            excludedAssetKeys.add(`${row.provider.toLowerCase()}:${row.externalId}`);
          }
          if (row.title) {
            const histIdentity = extractBaseSongIdentity(row.title, row.artistName || '');
            if (histIdentity.normalizedBaseTitle) {
              excludedIdentities.push(histIdentity);
            }
          }
        }
      } catch {
        // Non-fatal: continue with non-history exclusions
      }
    }

    return {
      seedIdentity: params.seedIdentity,
      excludedTrackIds,
      excludedCanonicalIds,
      excludedAssetKeys,
      excludedIdentities,
    };
  }

  private mapYouTubeCandidate(ytTrack: NormalizedTrack): RawDiscoveryCandidate | null {
    if (!ytTrack || !ytTrack.externalId || isPreviewOnlyTrack(ytTrack)) {
      return null;
    }
    const identity = extractBaseSongIdentity(ytTrack.title || '', ytTrack.artistName || '');
    if (
      !identity.normalizedBaseTitle ||
      !identity.normalizedPrimaryArtist ||
      identity.primaryArtist === 'Unknown Artist'
    ) {
      return null;
    }

    let score = 0.90;
    if (ytTrack.isOfficialArtist || ytTrack.isVerified) score += 0.04;
    if (!identity.isAlternateVersion) score += 0.04;
    else score -= 0.08;

    return {
      artistName: identity.primaryArtist,
      title: identity.displayTitle || ytTrack.title,
      identity,
      source: 'ytm_radio',
      score,
      reason: 'Recommended · YouTube Music Radio',
      youtubeTrack: ytTrack,
      durationMs: ytTrack.durationMs,
    };
  }

  private mapDeezerCandidate(dz: DeezerSimilarRecommendation): RawDiscoveryCandidate | null {
    if (!dz?.artistName || !dz?.trackName) return null;
    const identity = extractBaseSongIdentity(dz.trackName, dz.artistName);
    if (!identity.normalizedBaseTitle || !identity.normalizedPrimaryArtist) {
      return null;
    }

    const baseScore =
      dz.source === 'deezer_radio'
        ? 0.84
        : dz.source === 'deezer_seed_top'
          ? 0.80
          : 0.78;
    const score = baseScore + (!identity.isAlternateVersion ? 0.04 : -0.08);
    const reason =
      dz.source === 'deezer_radio'
        ? 'Recommended · Artist radio'
        : dz.source === 'deezer_seed_top'
          ? 'Recommended · Artist essentials'
          : 'Recommended · Related artist';

    return {
      artistName: identity.primaryArtist || dz.artistName,
      title: identity.displayTitle || dz.trackName,
      identity,
      source: dz.source,
      score,
      reason,
      deezerTrackId: dz.deezerTrackId,
      durationMs: dz.durationMs,
    };
  }

  private filterAndDedupeRawPool(
    rawPool: RawDiscoveryCandidate[],
    exclusions: {
      seedIdentity: BaseSongIdentity;
      excludedAssetKeys: Set<string>;
      excludedIdentities: BaseSongIdentity[];
    },
  ): RawDiscoveryCandidate[] {
    const selected: RawDiscoveryCandidate[] = [];
    const seenAssetKeys = new Set<string>();

    // Prefer higher-scoring and studio (non-alternate) candidates when collapsing cross-source duplicates
    const sorted = [...rawPool].sort((a, b) => {
      if (a.identity.isAlternateVersion !== b.identity.isAlternateVersion) {
        return a.identity.isAlternateVersion ? 1 : -1;
      }
      return b.score - a.score;
    });

    for (const cand of sorted) {
      if (
        cand.youtubeTrack?.externalId &&
        exclusions.excludedAssetKeys.has(`youtube:${cand.youtubeTrack.externalId}`)
      ) {
        continue;
      }
      if (cand.youtubeTrack?.externalId) {
        const assetKey = `youtube:${cand.youtubeTrack.externalId}`;
        if (seenAssetKeys.has(assetKey)) continue;
        seenAssetKeys.add(assetKey);
      }

      if (
        isSameUnderlyingSong(exclusions.seedIdentity, cand.identity) ||
        exclusions.excludedIdentities.some((ex) => isSameUnderlyingSong(ex, cand.identity))
      ) {
        continue;
      }

      if (selected.some((existing) => isSameUnderlyingSong(existing.identity, cand.identity))) {
        continue;
      }

      selected.push(cand);
    }

    return selected;
  }

  private rankAndInterleaveCandidates(
    pool: RawDiscoveryCandidate[],
    seedArtistNorm: string,
    seedArtistCap: number,
    maxPerRelatedArtist: number,
  ): RawDiscoveryCandidate[] {
    const seedBucket: RawDiscoveryCandidate[] = [];
    const relatedBuckets = new Map<string, RawDiscoveryCandidate[]>();

    for (const cand of pool) {
      const aNorm = cand.identity.normalizedPrimaryArtist;
      if (seedArtistNorm && aNorm === seedArtistNorm) {
        seedBucket.push(cand);
      } else {
        if (!relatedBuckets.has(aNorm)) {
          relatedBuckets.set(aNorm, []);
        }
        relatedBuckets.get(aNorm)!.push(cand);
      }
    }

    const cappedSeed = seedBucket.slice(0, Math.max(seedArtistCap * 2, seedArtistCap));
    const relatedEntries = Array.from(relatedBuckets.values()).map((bucket) =>
      bucket.slice(0, maxPerRelatedArtist),
    );

    const interleaved: RawDiscoveryCandidate[] = [];
    let seedIdx = 0;

    // Open with a top distinct seed-artist track when available, then weave additional
    // seed-artist tracks roughly every two related-artist picks so discovery stays varied.
    if (seedIdx < cappedSeed.length) {
      interleaved.push(cappedSeed[seedIdx++]);
    }

    let relatedSinceLastSeed = 0;
    for (let round = 0; round < maxPerRelatedArtist; round++) {
      for (let i = 0; i < relatedEntries.length; i++) {
        const bucket = relatedEntries[i];
        if (round < bucket.length) {
          interleaved.push(bucket[round]);
          relatedSinceLastSeed += 1;
        }
        if (seedIdx < cappedSeed.length && relatedSinceLastSeed >= 2) {
          interleaved.push(cappedSeed[seedIdx++]);
          relatedSinceLastSeed = 0;
        }
      }
    }

    while (seedIdx < cappedSeed.length) {
      interleaved.push(cappedSeed[seedIdx++]);
    }

    return interleaved;
  }

  private isFullLengthPlayableCandidate(candidate: NormalizedTrack): boolean {
    if (!candidate || !candidate.externalId) {
      return false;
    }
    return !isPreviewOnlyTrack(candidate);
  }

  private async resolvePlayableForCandidate(
    cand: RawDiscoveryCandidate,
    youtubeMode: 'on' | 'fallback_only' | 'off',
    ytProvider: YouTubeProvider | undefined,
  ): Promise<NormalizedTrack | null> {
    const ytTrack = cand.youtubeTrack;
    const hasValidatedRadioYt = Boolean(
      ytTrack &&
        ytTrack.externalId &&
        YOUTUBE_VIDEO_ID_RE.test(ytTrack.externalId) &&
        this.isFullLengthPlayableCandidate(ytTrack) &&
        ytProvider?.isEnabled(),
    );

    if (youtubeMode === 'on' && hasValidatedRadioYt && ytTrack) {
      return ytTrack;
    }

    const queryTitle = cand.identity.displayTitle || cand.title;
    const query = `${cand.artistName} ${queryTitle}`.trim();

    if (youtubeMode === 'fallback_only') {
      const rawCandidates = await this.providerManager!.searchTracks(query, 8);
      const nonYouTube = (rawCandidates || []).filter(
        (c) =>
          this.isFullLengthPlayableCandidate(c) &&
          (c.provider || '').toLowerCase() !== 'youtube',
      );
      const nonYtMatch = selectBestYouTubeMatch(cand.artistName, queryTitle, nonYouTube);
      if (nonYtMatch) {
        return nonYtMatch.candidate;
      }
      if (hasValidatedRadioYt && ytTrack) {
        return ytTrack;
      }
      if (ytProvider && ytProvider.isEnabled()) {
        const ytRaw = await ytProvider.searchTracks(query, 5).catch(() => []);
        const ytPlayable = (ytRaw || []).filter((c) => this.isFullLengthPlayableCandidate(c));
        return selectBestYouTubeMatch(cand.artistName, queryTitle, ytPlayable)?.candidate ?? null;
      }
      return null;
    }

    const matched = await this.resolvePlayableCandidate(cand.artistName, queryTitle);
    return matched?.candidate ?? null;
  }

  private async resolvePlayableCandidate(
    targetArtist: string,
    targetTitle: string,
  ) {
    const query = `${targetArtist} ${targetTitle}`;
    const policy =
      typeof this.providerManager!.getSourcePolicy === 'function'
        ? await this.providerManager!.getSourcePolicy()
        : null;
    const youtubeMode = policy?.youtubeMode;

    const rawCandidates = await this.providerManager!.searchTracks(query, 8);
    const playableCandidates = (rawCandidates || []).filter((c) => {
      if (!this.isFullLengthPlayableCandidate(c)) return false;
      if (youtubeMode === 'off' && (c.provider || '').toLowerCase() === 'youtube') {
        return false;
      }
      return true;
    });

    const nonYouTube = playableCandidates.filter(
      (c) => (c.provider || '').toLowerCase() !== 'youtube',
    );
    const nonYtMatch = selectBestYouTubeMatch(targetArtist, targetTitle, nonYouTube);
    if (nonYtMatch) {
      return nonYtMatch;
    }

    if (youtubeMode === 'off') {
      return null;
    }

    if (youtubeMode !== 'fallback_only') {
      const anyMatch = selectBestYouTubeMatch(targetArtist, targetTitle, playableCandidates);
      if (anyMatch) {
        return anyMatch;
      }
    }

    // When YouTube is set to fallback_only, searchTracks skips YouTube; check fallback only when non-YouTube misses
    if (youtubeMode === 'fallback_only') {
      const ytProvider = this.providerManager!.getProvider('youtube');
      if (ytProvider && ytProvider.isEnabled()) {
        const ytRaw = await ytProvider.searchTracks(query, 5).catch(() => []);
        const ytPlayable = (ytRaw || []).filter((c) =>
          this.isFullLengthPlayableCandidate(c),
        );
        return selectBestYouTubeMatch(targetArtist, targetTitle, ytPlayable);
      }
    }

    return null;
  }

  /**
   * Reuses existing Track by exact (provider, externalId) or creates
   * a Track + TrackSource, and links CanonicalTrack + TrackAsset via CanonicalCatalogService.
   */
  private async ensureCanonicalTrackForCandidate(
    candidateTrack: NormalizedTrack,
    recArtist: string,
    recTitle: string,
    fallbackDurationMs?: number,
  ): Promise<Track> {
    const actualProvider = (candidateTrack.provider || '').toLowerCase();
    const cleanTitle = recTitle || candidateTrack.title;
    const cleanArtist = recArtist || candidateTrack.artistName || 'Unknown Artist';
    const resolvedDurationMs = candidateTrack.durationMs || fallbackDurationMs || 0;

    const existingSource = await this.trackSourceRepo.findOne({
      where: {
        provider: actualProvider,
        externalId: candidateTrack.externalId,
        status: TrackSourceStatus.Active,
      },
      relations: ['track', 'track.artist', 'track.album'],
    });

    let track: Track;
    if (existingSource?.track) {
      track = existingSource.track;
    } else {
      track = await this.trackRepo.save(
        this.trackRepo.create({
          title: cleanTitle,
          artistName: cleanArtist,
          albumTitle: candidateTrack.albumTitle || null,
          durationMs: resolvedDurationMs,
          coverUrl: candidateTrack.artworkUrl || null,
          recordingType: RecordingType.Original,
          metadataStatus: 'verified',
        }),
      );

      await this.trackSourceRepo.save(
        this.trackSourceRepo.create({
          trackId: track.id,
          sourceType: TrackSourceType.External,
          provider: actualProvider,
          externalId: candidateTrack.externalId,
          priority: 1,
          status: TrackSourceStatus.Active,
        }),
      );
    }

    if (
      this.canonicalCatalog &&
      typeof this.canonicalCatalog.upsertProviderTrackAsset === 'function'
    ) {
      try {
        const upserted = await this.canonicalCatalog.upsertProviderTrackAsset({
          provider: actualProvider,
          providerTrackId: candidateTrack.externalId,
          legacyTrackId: track.id,
          sourceKind: TrackAssetSourceKind.PlayableAsset,
          availabilityState: TrackAssetAvailabilityState.Available,
          playbackCapability: TrackAssetPlaybackCapability.Stream,
          title: cleanTitle,
          artistName: cleanArtist,
          albumTitle: candidateTrack.albumTitle || null,
          durationMs: resolvedDurationMs,
          artworkUrl: candidateTrack.artworkUrl || null,
          verificationState: TrackAssetVerificationState.Verified,
          metadataSource: actualProvider,
        });
        track.canonicalTrackId = upserted.canonicalTrack.id;
      } catch (err: any) {
        this.logger.debug(
          `CanonicalTrack link skipped for ${actualProvider}:${candidateTrack.externalId}: ${err?.message || err}`,
        );
      }
    }

    return track;
  }
}
