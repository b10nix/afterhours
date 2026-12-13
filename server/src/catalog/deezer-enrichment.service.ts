import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { CanonicalTrack } from '../database/entities';
import { DeezerProvider } from '../providers/adapters/deezer.provider';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { ProviderHealthService } from '../providers/provider-health.service';
import { MusicSourceConfigService } from '../storage/music-source-config.service';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { TrackMatcherService } from './track-matcher.service';

export interface EnrichedCanonicalSnapshot {
  canonicalTrackId: string;
  title: string;
  artistName: string;
  artists: string[];
  albumTitle: string | null;
  artworkUrl: string | null;
  releaseDate: string | null;
  isrc: string | null;
  explicit: boolean | null;
  durationMs: number;
  metadataSource: string | null;
  metadataConfidence: number;
}

interface CachedDeezerEnrichment {
  miss?: boolean;
  confidence?: number;
  track?: NormalizedTrack;
}

const ENRICHMENT_HIT_TTL_SEC = 24 * 60 * 60;
const ENRICHMENT_MISS_TTL_SEC = 15 * 60;
const MAX_CONCURRENCY = 3;
const MAX_QUEUE_SIZE = 60;
const MAX_BATCH_ENQUEUE = 8;
const SEARCH_TIMEOUT_MS = 3500;
const DETAILS_TIMEOUT_MS = 2500;
const MAX_TRACK_DURATION_MS = 20 * 60 * 1000;
const MIN_MATCH_CONFIDENCE = 0.85;

@Injectable()
export class DeezerEnrichmentService implements OnModuleDestroy {
  private readonly logger = new Logger(DeezerEnrichmentService.name);
  private readonly inFlight = new Map<string, Promise<boolean>>();
  private readonly pendingQueue: CanonicalTrack[] = [];
  private readonly queuedIds = new Set<string>();
  private activeWorkers = 0;
  private destroyed = false;

  constructor(
    private readonly canonicalCatalog: CanonicalCatalogService,
    private readonly trackMatcher: TrackMatcherService,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional() private readonly musicSourceConfig?: MusicSourceConfigService,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly providerHealth?: ProviderHealthService,
  ) {}

  public onModuleDestroy(): void {
    this.destroyed = true;
    this.pendingQueue.length = 0;
    this.queuedIds.clear();
  }

  public getQueueMetrics(): { activeWorkers: number; queued: number; inFlight: number } {
    return {
      activeWorkers: this.activeWorkers,
      queued: this.pendingQueue.length,
      inFlight: this.inFlight.size,
    };
  }

  public needsEnrichment(canonical: CanonicalTrack): boolean {
    if (!canonical || !canonical.id) return false;
    const source = String(canonical.metadataSource || '').toLowerCase();
    if (source === 'vault' || source === 'manual' || source === 'admin') {
      return false;
    }
    if (source === 'deezer' && canonical.artworkUrl && canonical.albumTitle) {
      return false;
    }
    if (canonical.durationMs > MAX_TRACK_DURATION_MS) {
      return false;
    }
    const cleanTitle = String(canonical.title || '').trim();
    const cleanArtist = String(canonical.primaryArtist || '').trim();
    if (!cleanTitle || !cleanArtist || cleanArtist.toLowerCase() === 'unknown artist') {
      return false;
    }
    return true;
  }

  /**
   * Synchronously schedules non-blocking background enrichment for eligible search tracks.
   * Never blocks or awaits Deezer responses on the request critical path.
   */
  public enqueueTracks(tracks: CanonicalTrack[]): number {
    if (this.destroyed || !this.deezerProvider || !this.deezerProvider.isEnabled()) {
      return 0;
    }
    if (this.providerHealth?.isCircuitOpen('deezer')) {
      return 0;
    }

    let queuedCount = 0;
    for (const track of tracks) {
      if (queuedCount >= MAX_BATCH_ENQUEUE) break;
      if (this.pendingQueue.length >= MAX_QUEUE_SIZE) break;
      if (!this.needsEnrichment(track)) continue;
      if (this.inFlight.has(track.id) || this.queuedIds.has(track.id)) continue;

      this.pendingQueue.push(track);
      this.queuedIds.add(track.id);
      queuedCount += 1;
    }

    if (queuedCount > 0) {
      this.pumpQueue();
    }
    return queuedCount;
  }

  private pumpQueue(): void {
    if (this.destroyed) return;
    while (this.activeWorkers < MAX_CONCURRENCY && this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift();
      if (!next) continue;
      this.queuedIds.delete(next.id);
      this.activeWorkers += 1;
      void this.enrichCanonicalNow(next)
        .catch(() => false)
        .finally(() => {
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
          if (!this.destroyed) {
            this.pumpQueue();
          }
        });
    }
  }

  public async getEnrichedSnapshots(
    canonicalTrackIds: string[],
  ): Promise<EnrichedCanonicalSnapshot[]> {
    const cleanIds = Array.from(
      new Set((canonicalTrackIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
    ).slice(0, 30);
    if (cleanIds.length === 0) return [];

    const rows = await this.canonicalCatalog.findByIds(cleanIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const snapshots: EnrichedCanonicalSnapshot[] = [];

    for (const id of cleanIds) {
      const track = byId.get(id);
      if (!track) continue;
      snapshots.push({
        canonicalTrackId: track.id,
        title: track.title,
        artistName: track.primaryArtist,
        artists:
          Array.isArray(track.artists) && track.artists.length > 0
            ? track.artists
            : [track.primaryArtist],
        albumTitle: track.albumTitle ?? null,
        artworkUrl: track.artworkUrl ?? null,
        releaseDate: track.releaseDate ?? null,
        isrc: track.isrc ?? null,
        explicit: track.explicit ?? null,
        durationMs: track.durationMs,
        metadataSource: track.metadataSource ?? null,
        metadataConfidence: track.metadataConfidence,
      });
    }

    return snapshots;
  }

  public async enrichCanonicalNow(canonical: CanonicalTrack): Promise<boolean> {
    if (this.destroyed || !this.needsEnrichment(canonical)) {
      return false;
    }
    const existing = this.inFlight.get(canonical.id);
    if (existing) {
      return existing;
    }

    const promise = this.executeEnrichment(canonical).finally(() => {
      if (this.inFlight.get(canonical.id) === promise) {
        this.inFlight.delete(canonical.id);
      }
    });
    this.inFlight.set(canonical.id, promise);
    return promise;
  }

  private buildCacheKey(canonical: CanonicalTrack): string {
    const normTitle =
      canonical.normalizedTitle || this.trackMatcher.normalizeText(canonical.title);
    const normArtist =
      canonical.normalizedArtist ||
      this.trackMatcher.normalizeArtistToken(canonical.primaryArtist);
    const durationBucket = Math.round(Math.max(0, canonical.durationMs || 0) / 3000);
    return `deezer:enrich:v1:${normArtist}|${normTitle}|${durationBucket}`;
  }

  private async runWithTimeout<T>(fn: () => Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async executeEnrichment(canonical: CanonicalTrack): Promise<boolean> {
    if (this.destroyed || !this.deezerProvider || !this.deezerProvider.isEnabled()) {
      return false;
    }
    if (this.providerHealth?.isCircuitOpen('deezer')) {
      return false;
    }

    const policy = await this.musicSourceConfig?.getPolicy().catch(() => null);
    if (policy && policy.deezerEnabled === false) {
      return false;
    }

    const cacheKey = this.buildCacheKey(canonical);
    if (this.cache) {
      const cached = await this.cache
        .get<CachedDeezerEnrichment>(cacheKey)
        .catch(() => null);
      if (cached) {
        if (cached.miss) {
          return false;
        }
        if (cached.track && typeof cached.confidence === 'number' && cached.confidence >= MIN_MATCH_CONFIDENCE) {
          const updated = await this.canonicalCatalog.applyVerifiedDeezerEnrichment(
            canonical.id,
            cached.track,
            cached.confidence,
          );
          return Boolean(updated);
        }
      }
    }

    const cleanedIdentity = this.trackMatcher.parseIdentity({
      title: canonical.title,
      artistName: canonical.primaryArtist,
      artists: canonical.artists ?? undefined,
      provider: canonical.metadataSource || 'youtube',
    });
    const queryTitle = cleanedIdentity.baseTitle || canonical.title;
    const queryArtist = cleanedIdentity.primaryArtist || canonical.primaryArtist;
    const query = `${queryTitle} ${queryArtist}`.trim();
    if (!query || query.length < 3) {
      return false;
    }

    const startedAt = Date.now();
    let candidates: NormalizedTrack[] = [];
    try {
      candidates = await this.runWithTimeout(
        () => this.deezerProvider!.searchTracks(query, 5),
        SEARCH_TIMEOUT_MS,
      );
      this.providerHealth?.recordSearchSuccess('deezer', Date.now() - startedAt);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const category = /429|rate.?limit/i.test(msg)
        ? 'rate_limited'
        : /timeout/i.test(msg)
          ? 'timeout'
          : 'error';
      this.providerHealth?.recordSearchFailure('deezer', Date.now() - startedAt, category);
      this.logger.debug(`Background Deezer enrichment skipped (${category}) for canonical=${canonical.id}`);
      return false;
    }

    if (this.destroyed) return false;

    let bestCandidate: NormalizedTrack | null = null;
    let bestConfidence = 0;

    for (const cand of candidates) {
      if (!cand || !cand.externalId || !cand.title || !cand.artistName) continue;
      if (
        canonical.durationMs > 0 &&
        cand.durationMs > 0 &&
        Math.abs(canonical.durationMs - cand.durationMs) > 5000
      ) {
        continue;
      }
      const evalRes = this.trackMatcher.evaluateMatch(
        {
          title: cand.title,
          artistName: cand.artistName,
          artists: cand.artists,
          albumTitle: cand.albumTitle ?? null,
          durationMs: cand.durationMs,
          isrc: cand.isrc ?? null,
          explicit: cand.explicit ?? null,
          isOfficialArtist: true,
          provider: 'deezer',
        },
        canonical,
      );
      if (evalRes.shouldMerge && !evalRes.ambiguous && evalRes.confidence >= MIN_MATCH_CONFIDENCE) {
        if (evalRes.confidence > bestConfidence) {
          bestConfidence = evalRes.confidence;
          bestCandidate = cand;
        }
      }
    }

    if (!bestCandidate || bestConfidence < MIN_MATCH_CONFIDENCE) {
      await this.cache
        ?.set(cacheKey, { miss: true } satisfies CachedDeezerEnrichment, ENRICHMENT_MISS_TTL_SEC)
        .catch(() => {});
      return false;
    }

    let finalCandidate: NormalizedTrack = bestCandidate;
    if (
      (!finalCandidate.isrc || !finalCandidate.releaseDate) &&
      typeof this.deezerProvider.getTrackDetails === 'function' &&
      !this.destroyed
    ) {
      try {
        const detailed = await this.runWithTimeout(
          () => this.deezerProvider!.getTrackDetails(bestCandidate!.externalId),
          DETAILS_TIMEOUT_MS,
        );
        if (detailed) {
          const detailEval = this.trackMatcher.evaluateMatch(
            {
              title: detailed.title,
              artistName: detailed.artistName,
              artists: detailed.artists,
              albumTitle: detailed.albumTitle ?? null,
              durationMs: detailed.durationMs,
              isrc: detailed.isrc ?? null,
              explicit: detailed.explicit ?? null,
              isOfficialArtist: true,
              provider: 'deezer',
            },
            canonical,
          );
          if (detailEval.shouldMerge && detailEval.confidence >= MIN_MATCH_CONFIDENCE) {
            finalCandidate = {
              ...bestCandidate,
              ...detailed,
              artworkUrl: detailed.artworkUrl || bestCandidate.artworkUrl,
              albumTitle: detailed.albumTitle || bestCandidate.albumTitle,
              isrc: detailed.isrc || bestCandidate.isrc,
              releaseDate: detailed.releaseDate || bestCandidate.releaseDate,
              explicit:
                typeof detailed.explicit === 'boolean'
                  ? detailed.explicit
                  : bestCandidate.explicit,
              // Enforce strict metadata-only status
              isPlayable: false,
              isPreviewOnly: true,
              hasFullTrackPlayback: false,
              playbackVerified: false,
            };
            bestConfidence = Math.max(bestConfidence, detailEval.confidence);
          }
        }
      } catch {
        // Proceed cleanly with search metadata if details lookup times out
      }
    }

    if (this.destroyed) return false;

    const sanitizedCacheTrack: NormalizedTrack = {
      ...finalCandidate,
      isPlayable: false,
      isPreviewOnly: true,
      hasFullTrackPlayback: false,
      playbackVerified: false,
    };

    await this.cache
      ?.set(
        cacheKey,
        {
          miss: false,
          confidence: bestConfidence,
          track: sanitizedCacheTrack,
        } satisfies CachedDeezerEnrichment,
        ENRICHMENT_HIT_TTL_SEC,
      )
      .catch(() => {});

    const updated = await this.canonicalCatalog.applyVerifiedDeezerEnrichment(
      canonical.id,
      sanitizedCacheTrack,
      bestConfidence,
    );
    return Boolean(updated);
  }
}
