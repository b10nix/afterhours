import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { normalizeForRecommendationSeed } from '../common/title-cleaner';
import {
  Artist,
  CanonicalTrack,
  RecordingType,
  RoomQueueItem,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import {
  DeezerProvider,
  DeezerSimilarRecommendation,
} from '../providers/adapters/deezer.provider';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { isPreviewOnlyTrack } from '../providers/search-relevance.util';
import {
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../providers/youtube/youtube-match.util';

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
  ) {}

  /**
   * Generates ranked, playable Smart Queue candidates solely via Deezer Public Catalog:
   * Seed Track (legacy Track, CanonicalTrack, or artist/title fallback)
   * -> Best available Deezer artist identity (metadata / catalog / exact normalized name lookup)
   * -> Deezer artist radio + related-artist top tracks with diversity & interleaving
   * -> Full-length sibling resolution honoring current provider & youtubeMode policy (never Deezer 30s previews)
   * -> Canonical Track + actual-provider TrackSource persistence.
   *
   * Returns [] gracefully on upstream failure without corrupting manual queue entries.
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
    const limit = Math.min(Math.max(params.limit ?? 4, 1), 10);

    if (!this.providerManager || !this.deezerProvider) {
      return [];
    }

    if (!params.seedTrackId && !(params.seedArtist?.trim() && params.seedTitle?.trim())) {
      return [];
    }

    let rawArtist = '';
    let rawTitle = '';
    let resolvedDeezerArtistId: string | null = null;
    let seedCanonicalId: string | null = null;

    if (params.seedTrackId) {
      const seedTrack = await this.trackRepo.findOne({
        where: { id: params.seedTrackId },
        relations: ['artist', 'album'],
      });
      if (seedTrack) {
        rawArtist = (seedTrack.artistName || seedTrack.artist?.name || '').trim();
        rawTitle = (seedTrack.title || '').trim();
        seedCanonicalId = seedTrack.canonicalTrackId ?? null;
        if (
          seedTrack.artist?.provider === 'deezer' &&
          seedTrack.artist?.providerArtistId &&
          /^\d+$/.test(seedTrack.artist.providerArtistId)
        ) {
          resolvedDeezerArtistId = seedTrack.artist.providerArtistId;
        }
      }

      if (!resolvedDeezerArtistId && this.canonicalTrackRepo) {
        const lookupCanonicalId = seedCanonicalId || params.seedTrackId;
        const canonicalSeed = await this.canonicalTrackRepo.findOne({
          where: { id: lookupCanonicalId },
          relations: ['artistCredits', 'artistCredits.artist'],
        });
        if (canonicalSeed) {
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

    const normalized = normalizeForRecommendationSeed(rawTitle, rawArtist);
    if (normalized.confidence === 'low') {
      return [];
    }

    const seedArtist = normalized.artist;
    const seedTitle = normalized.track;

    if (!resolvedDeezerArtistId && this.artistRepo) {
      const normName = normalizeForMatch(seedArtist);
      if (normName) {
        const mappedArtist = await this.artistRepo.findOne({
          where: { provider: 'deezer', nameNormalized: normName },
        });
        if (
          mappedArtist?.providerArtistId &&
          /^\d+$/.test(mappedArtist.providerArtistId)
        ) {
          resolvedDeezerArtistId = mappedArtist.providerArtistId;
        }
      }
    }

    const excludedTrackIds = new Set<string>(
      [
        params.seedTrackId,
        ...(params.excludeTrackIds ?? []),
        ...(params.recentlyPlayedTrackIds ?? []),
      ].filter((id): id is string => Boolean(id)),
    );

    const excludedKeys = new Set<string>([
      `${normalizeForMatch(seedArtist)}|${normalizeForMatch(seedTitle)}`,
      `${normalizeForMatch(seedArtist)}|${normalizeForMatch(normalized.baseTrack)}`,
    ]);

    if (excludedTrackIds.size > 0 && typeof this.trackRepo.find === 'function') {
      try {
        const excludedTracks = await this.trackRepo.find({
          where: { id: In(Array.from(excludedTrackIds)) },
        });
        for (const t of excludedTracks || []) {
          const tA = normalizeForMatch(t?.artistName || '');
          const tT = normalizeForMatch(t?.title || '');
          if (tA && tT) {
            excludedKeys.add(`${tA}|${tT}`);
          }
        }
      } catch {
        // Best-effort signature exclusion only
      }
    }

    const fetchLimit = Math.max(limit * 3, 12);
    let deezerTracks: DeezerSimilarRecommendation[] = [];
    try {
      deezerTracks = await this.deezerProvider.getSimilarTrackRecommendations(
        seedArtist,
        seedTitle,
        fetchLimit,
        {
          artistId: resolvedDeezerArtistId,
          maxSeedArtistTracks: 1,
          maxPerRelatedArtist: 2,
          minDistinctArtists: 3,
        },
      );
    } catch (err: any) {
      this.logger.warn(
        `[SmartQueue] Deezer recommendations unavailable for "${seedArtist}": ${err?.message || err}`,
      );
      return [];
    }

    if (!deezerTracks || deezerTracks.length === 0) {
      this.logger.debug(
        `[SmartQueue] No Deezer recommendations available for "${seedArtist} - ${seedTitle}"`,
      );
      return [];
    }

    const recommendations = deezerTracks.map((dz, index) => ({
      artistName: dz.artistName,
      trackName: dz.trackName,
      matchScore: Math.max(0.5, 0.9 - index * 0.03),
      reason:
        dz.source === 'deezer_radio'
          ? 'Recommended · Artist radio'
          : 'Recommended · Related artist',
    }));

    const seedArtistNorm = normalizeForMatch(seedArtist);
    const results: SmartQueueCandidate[] = [];
    const overflow: SmartQueueCandidate[] = [];
    const seenAssetKeys = new Set<string>();
    const artistCounts = new Map<string, number>();

    for (const sim of recommendations) {
      if (results.length >= limit) break;

      const pairKey = `${normalizeForMatch(sim.artistName)}|${normalizeForMatch(sim.trackName)}`;
      if (!pairKey || excludedKeys.has(pairKey)) {
        continue;
      }
      excludedKeys.add(pairKey);

      try {
        const matched = await this.resolvePlayableCandidate(sim.artistName, sim.trackName);
        if (!matched) {
          this.logger.debug(
            `SmartQueue skipped weak/preview/unplayable match for "${sim.artistName} - ${sim.trackName}"`,
          );
          continue;
        }

        const actualProvider = (matched.candidate.provider || '').toLowerCase();
        if (!actualProvider || actualProvider === 'deezer') {
          continue;
        }

        const assetKey = `${actualProvider}:${matched.candidate.externalId}`;
        if (seenAssetKeys.has(assetKey)) {
          continue;
        }
        seenAssetKeys.add(assetKey);

        const canonicalTrack = await this.ensureCanonicalTrackForCandidate(
          matched.candidate,
          sim.artistName,
          sim.trackName,
        );

        if (excludedTrackIds.has(canonicalTrack.id)) {
          continue;
        }
        excludedTrackIds.add(canonicalTrack.id);

        const entry: SmartQueueCandidate = {
          track: canonicalTrack,
          reason: sim.reason,
          score: sim.matchScore,
          provider: actualProvider,
          externalId: matched.candidate.externalId,
          ...(actualProvider === 'youtube'
            ? { youtubeVideoId: matched.candidate.externalId }
            : {}),
        };

        const candArtistNorm = normalizeForMatch(sim.artistName);
        const curCount = artistCounts.get(candArtistNorm) ?? 0;
        const maxAllowedForArtist =
          seedArtistNorm && candArtistNorm === seedArtistNorm ? 1 : 2;

        if (curCount < maxAllowedForArtist) {
          artistCounts.set(candArtistNorm, curCount + 1);
          results.push(entry);
        } else {
          overflow.push(entry);
        }
      } catch (err: any) {
        this.logger.debug(
          `SmartQueue resolution skipped for "${sim.artistName} - ${sim.trackName}": ${err?.message || err}`,
        );
      }
    }

    if (results.length < limit && overflow.length > 0) {
      for (const extra of overflow) {
        if (results.length >= limit) break;
        results.push(extra);
      }
    }

    return results;
  }

  private isFullLengthPlayableCandidate(candidate: NormalizedTrack): boolean {
    if (!candidate || !candidate.externalId) {
      return false;
    }
    return !isPreviewOnlyTrack(candidate);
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
   * a canonical Track + TrackSource without ever merging by title alone.
   */
  private async ensureCanonicalTrackForCandidate(
    candidateTrack: NormalizedTrack,
    recArtist: string,
    recTitle: string,
  ): Promise<Track> {
    const actualProvider = (candidateTrack.provider || '').toLowerCase();
    const existingSource = await this.trackSourceRepo.findOne({
      where: {
        provider: actualProvider,
        externalId: candidateTrack.externalId,
        status: TrackSourceStatus.Active,
      },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (existingSource?.track) {
      return existingSource.track;
    }

    const createdTrack = await this.trackRepo.save(
      this.trackRepo.create({
        title: recTitle || candidateTrack.title,
        artistName: recArtist || candidateTrack.artistName,
        albumTitle: candidateTrack.albumTitle || null,
        durationMs: candidateTrack.durationMs || 0,
        coverUrl: candidateTrack.artworkUrl || null,
        recordingType: RecordingType.Original,
        metadataStatus: 'verified',
      }),
    );

    await this.trackSourceRepo.save(
      this.trackSourceRepo.create({
        trackId: createdTrack.id,
        sourceType: TrackSourceType.External,
        provider: actualProvider,
        externalId: candidateTrack.externalId,
        priority: 1,
        status: TrackSourceStatus.Active,
      }),
    );

    return createdTrack;
  }
}
