import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  normalizeForLastFmSimilarity,
} from '../common/title-cleaner';
import {
  RecordingType,
  RoomQueueItem,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import { LastFmProvider } from '../providers/adapters/lastfm.provider';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { ProviderManagerService } from '../providers/provider-manager.service';
import {
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../providers/youtube/youtube-match.util';

export interface SmartQueueCandidate {
  track: Track;
  reason: string;
  score: number;
  lastfmUrl?: string;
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
    @Optional() private readonly lastFmProvider?: LastFmProvider,
    @Optional() private readonly providerManager?: ProviderManagerService,
  ) {}

  /**
   * Generates ranked, playable Smart Queue candidates via:
   * Seed Track (exact artist + title) -> Last.fm track.getSimilar
   * -> YouTube Resolution & Strict Match Scoring -> Canonical Track & TrackSource.
   *
   * Never restricts to user library/history, never uses title-only matching,
   * and returns [] gracefully on provider failure without corrupting manual queue entries.
   */
  public async generateCandidates(params: {
    seedTrackId?: string | null;
    excludeTrackIds?: string[];
    recentlyPlayedTrackIds?: string[];
    userIds?: string[];
    roomId?: string;
    limit?: number;
  }): Promise<SmartQueueCandidate[]> {
    const limit = Math.min(Math.max(params.limit ?? 4, 1), 10);

    if (!params.seedTrackId || !this.lastFmProvider || !this.providerManager) {
      return [];
    }

    if (!this.lastFmProvider.isConfigured()) {
      this.logger.debug('SmartQueue skipped: LASTFM_API_KEY is not configured');
      return [];
    }

    const seedTrack = await this.trackRepo.findOne({
      where: { id: params.seedTrackId },
      relations: ['artist', 'album'],
    });
    if (!seedTrack) {
      return [];
    }

    const rawArtist = (seedTrack.artistName || seedTrack.artist?.name || '').trim();
    const rawTitle = (seedTrack.title || '').trim();
    const normalized = normalizeForLastFmSimilarity(rawTitle, rawArtist);

    if (normalized.confidence === 'low') {
      return [];
    }

    const seedArtist = normalized.artist;
    const seedTitle = normalized.track;

    const excludedTrackIds = new Set<string>(
      [
        params.seedTrackId,
        ...(params.excludeTrackIds ?? []),
        ...(params.recentlyPlayedTrackIds ?? []),
      ].filter((id): id is string => Boolean(id)),
    );

    // Build normalized (artist|title) exclusion set from seed + excluded tracks
    const excludedKeys = new Set<string>([
      `${normalizeForMatch(seedArtist)}|${normalizeForMatch(seedTitle)}`,
      `${normalizeForMatch(seedArtist)}|${normalizeForMatch(normalized.baseTrack)}`,
    ]);

    let similarTracks;
    try {
      const fetchLimit = Math.max(limit * 3, 12);
      similarTracks = await this.lastFmProvider.getSimilarTracks(
        seedArtist,
        seedTitle,
        fetchLimit,
      );
      if (
        (!similarTracks || similarTracks.length === 0) &&
        normalized.baseTrack !== seedTitle
      ) {
        similarTracks = await this.lastFmProvider.getSimilarTracks(
          seedArtist,
          normalized.baseTrack,
          fetchLimit,
        );
      }
    } catch (err: any) {
      this.logger.warn(
        `Last.fm track.getSimilar failed for "${seedArtist} - ${seedTitle}": ${err?.message || err}`,
      );
      return [];
    }

    if (!similarTracks || similarTracks.length === 0) {
      return [];
    }

    const results: SmartQueueCandidate[] = [];

    for (const sim of similarTracks) {
      if (results.length >= limit) break;

      const pairKey = `${normalizeForMatch(sim.artistName)}|${normalizeForMatch(sim.trackName)}`;
      if (!pairKey || excludedKeys.has(pairKey)) {
        continue;
      }
      excludedKeys.add(pairKey);

      try {
        const ytCandidates = await this.providerManager.searchTracks(
          `${sim.artistName} ${sim.trackName}`,
          5,
        );
        const matched = selectBestYouTubeMatch(sim.artistName, sim.trackName, ytCandidates);
        if (!matched) {
          this.logger.debug(
            `SmartQueue skipped weak/ambiguous YouTube match for "${sim.artistName} - ${sim.trackName}"`,
          );
          continue;
        }

        const canonicalTrack = await this.ensureCanonicalYouTubeTrack(
          matched.candidate,
          sim.artistName,
          sim.trackName,
        );

        if (excludedTrackIds.has(canonicalTrack.id)) {
          continue;
        }
        excludedTrackIds.add(canonicalTrack.id);

        const pct = Math.round(sim.matchScore * 100);
        results.push({
          track: canonicalTrack,
          reason: pct > 0 ? `Last.fm · ${pct}% match` : 'Last.fm similar',
          score: sim.matchScore,
          lastfmUrl: sim.url,
          youtubeVideoId: matched.candidate.externalId,
        });
      } catch (err: any) {
        this.logger.debug(
          `SmartQueue YouTube resolution skipped for "${sim.artistName} - ${sim.trackName}": ${err?.message || err}`,
        );
      }
    }

    return results;
  }

  /**
   * Reuses existing Track by exact (provider='youtube', externalId=videoId) or creates
   * a canonical Track + TrackSource without ever merging by title alone.
   */
  private async ensureCanonicalYouTubeTrack(
    ytTrack: NormalizedTrack,
    lastfmArtist: string,
    lastfmTitle: string,
  ): Promise<Track> {
    const existingSource = await this.trackSourceRepo.findOne({
      where: {
        provider: 'youtube',
        externalId: ytTrack.externalId,
        status: TrackSourceStatus.Active,
      },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (existingSource?.track) {
      return existingSource.track;
    }

    const createdTrack = await this.trackRepo.save(
      this.trackRepo.create({
        title: lastfmTitle || ytTrack.title,
        artistName: lastfmArtist || ytTrack.artistName,
        albumTitle: ytTrack.albumTitle || null,
        durationMs: ytTrack.durationMs || 0,
        coverUrl: ytTrack.artworkUrl || null,
        recordingType: RecordingType.Original,
        metadataStatus: 'verified',
      }),
    );

    await this.trackSourceRepo.save(
      this.trackSourceRepo.create({
        trackId: createdTrack.id,
        sourceType: TrackSourceType.External,
        provider: 'youtube',
        externalId: ytTrack.externalId,
        priority: 1,
        status: TrackSourceStatus.Active,
      }),
    );

    return createdTrack;
  }
}
