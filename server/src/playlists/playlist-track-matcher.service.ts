import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
} from '../database/entities';
import { CanonicalCatalogService } from '../catalog/canonical-catalog.service';
import { CatalogFullTrackResolverService } from '../catalog/catalog-full-track-resolver.service';
import { DeezerProvider } from '../providers/adapters/deezer.provider';
import {
  SoundCloudPreviewOnlyError,
  SoundCloudProvider,
} from '../providers/adapters/soundcloud.provider';
import { YouTubeProvider } from '../providers/adapters/youtube.provider';
import {
  NormalizedTrack,
  ResolvedPlaybackSource,
} from '../providers/interfaces/music-provider.interface';
import {
  MusicSourcesPolicy,
  ProviderManagerService,
} from '../providers/provider-manager.service';
import {
  evaluateSearchTrackMatch,
  extractDetailedVersionModifiers,
  isPreviewOnlyTrack,
  normalizeSearchText,
} from '../providers/search-relevance.util';
import { ExtractedPlaylistTrack } from './playlist-url-extractor.service';

export type PlaylistTrackMatchStatus =
  | 'youtube_matched'
  | 'fallback_matched'
  | 'unmatched'
  | 'failed';

export type MatchConfidenceTier = 'verified_exact' | 'exact' | 'high_confidence';

export interface PlaylistTrackMatchResult {
  position: number;
  originalTitle: string;
  originalArtist: string;
  originalDurationMs: number;
  status: PlaylistTrackMatchStatus;
  provider: 'youtube' | 'soundcloud' | 'deezer' | 'telegram_vault' | null;
  externalId: string | null;
  matchedTitle: string | null;
  matchedArtist: string | null;
  durationMs: number;
  artworkUrl: string | null;
  matchTier: MatchConfidenceTier | null;
  matchMethod: string;
  confidence: number;
  reason: string;
  canonicalTrackId?: string | null;
  legacyTrackId?: string | null;
  resolvedSource?: ResolvedPlaybackSource;
}

interface ScoredCandidate {
  candidate: NormalizedTrack;
  tier: MatchConfidenceTier;
  confidence: number;
}

const PROVIDER_SEARCH_TIMEOUT_MS = 8_000;
const SOUNDCLOUD_VALIDATE_TIMEOUT_MS = 10_000;
const DEEZER_CANONICAL_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /(timeout|timed\s*out|econnreset|etimedout|429|rate\s*limit|temporarily|503|502|network)/i.test(
    msg,
  );
}

function normalizePrimaryArtist(raw: string): string {
  return String(raw || '')
    .split(/[,;&]|\b(?:feat\.?|ft\.?|featuring|with|x)\b/i)[0]
    .trim();
}

function tokenOverlapRatio(expected: string, actual: string): number {
  const expTokens = normalizeSearchText(expected).split(' ').filter(Boolean);
  const actTokens = new Set(normalizeSearchText(actual).split(' ').filter(Boolean));
  if (expTokens.length === 0 || actTokens.size === 0) return 0;
  let hits = 0;
  for (const tok of expTokens) {
    if (actTokens.has(tok)) hits += 1;
  }
  return hits / expTokens.length;
}

export function hasStrictVersionParity(
  expectedTitle: string,
  candidateTitle: string,
): boolean {
  const expMods = extractDetailedVersionModifiers(expectedTitle);
  const candMods = extractDetailedVersionModifiers(candidateTitle);

  for (const mod of candMods) {
    if (mod === 'remastered' || mod.startsWith('remaster:')) {
      continue;
    }
    if (!expMods.has(mod)) {
      return false;
    }
  }

  for (const mod of expMods) {
    if (mod.startsWith('remaster:')) {
      if (!candMods.has('remastered') && !candMods.has(mod)) {
        return false;
      }
      continue;
    }
    if (!candMods.has(mod)) {
      return false;
    }
  }

  return true;
}

export function isDurationCompatible(expectedMs: number, candidateMs: number): boolean {
  if (!expectedMs || expectedMs <= 0 || !candidateMs || candidateMs <= 0) {
    return true;
  }
  const delta = Math.abs(expectedMs - candidateMs);
  const allowedDelta = Math.max(15_000, Math.round(expectedMs * 0.18));
  return delta <= allowedDelta;
}

export function evaluatePlaylistCandidate(
  expectedArtist: string,
  expectedTitle: string,
  expectedDurationMs: number,
  candidate: NormalizedTrack,
  options?: { allowPreviewMetadataOnly?: boolean },
): ScoredCandidate | null {
  if (!candidate || !candidate.externalId || !candidate.title) {
    return null;
  }
  if (!options?.allowPreviewMetadataOnly && isPreviewOnlyTrack(candidate)) {
    return null;
  }

  const candTitle = String(candidate.title || '');
  const candArtist = String(candidate.artistName || '');
  if (!hasStrictVersionParity(expectedTitle, candTitle)) {
    return null;
  }

  if (!isDurationCompatible(expectedDurationMs, candidate.durationMs || 0)) {
    return null;
  }

  const primaryArtist = normalizePrimaryArtist(expectedArtist);
  const searchQuery = `${primaryArtist} - ${expectedTitle}`;
  const evalRes = evaluateSearchTrackMatch(candidate, searchQuery);

  if (evalRes.hasVersionMismatch) {
    return null;
  }

  const combined = `${candArtist} ${candTitle}`;
  const titleOverlap = Math.max(
    tokenOverlapRatio(expectedTitle, candTitle),
    tokenOverlapRatio(expectedTitle, combined),
  );
  const artistOverlap = Math.max(
    tokenOverlapRatio(primaryArtist, candArtist),
    tokenOverlapRatio(primaryArtist, combined),
  );

  // Require meaningful overlap on both title and primary artist
  if (titleOverlap < 0.75 || artistOverlap < 0.65) {
    return null;
  }

  if (evalRes.priority === 1 && evalRes.isVerifiedExactYouTube) {
    return { candidate, tier: 'verified_exact', confidence: 0.98 };
  }

  if (evalRes.priority <= 2 && evalRes.isExactArtistTitle) {
    return { candidate, tier: 'exact', confidence: 0.92 };
  }

  // Only allow Priority 3 when both title and primary artist match strongly
  if (evalRes.priority === 3 && titleOverlap >= 0.85 && artistOverlap >= 0.8) {
    const score = Math.min(0.89, 0.78 + titleOverlap * 0.06 + artistOverlap * 0.05);
    return { candidate, tier: 'high_confidence', confidence: Number(score.toFixed(3)) };
  }

  return null;
}

function tierWeight(tier: MatchConfidenceTier): number {
  switch (tier) {
    case 'verified_exact':
      return 3;
    case 'exact':
      return 2;
    case 'high_confidence':
    default:
      return 1;
  }
}

@Injectable()
export class PlaylistTrackMatcherService {
  private readonly logger = new Logger(PlaylistTrackMatcherService.name);

  constructor(
    @Optional() private readonly providerManager?: ProviderManagerService,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional() private readonly soundcloudProvider?: SoundCloudProvider,
    @Optional() private readonly canonicalCatalog?: CanonicalCatalogService,
    @Optional() private readonly fullTrackResolver?: CatalogFullTrackResolverService,
  ) {}

  private async getPolicy(): Promise<MusicSourcesPolicy> {
    if (this.providerManager?.getSourcePolicy) {
      return this.providerManager.getSourcePolicy();
    }
    return {
      vaultEnabled: true,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'on',
    };
  }

  private async runWithTransientRetry<T>(
    label: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!isTransientError(err)) throw err;
      this.logger.warn(`[PlaylistMatchRetry] Retrying transient error for ${label}`);
      return fn();
    }
  }

  public async matchTrack(
    extracted: ExtractedPlaylistTrack,
    platform: 'youtube' | 'spotify' | 'apple_music',
  ): Promise<PlaylistTrackMatchResult> {
    const baseResult = {
      position: extracted.position,
      originalTitle: extracted.title,
      originalArtist: extracted.artist,
      originalDurationMs: extracted.durationMs || 0,
    };

    if (extracted.isUnavailable) {
      return {
        ...baseResult,
        status: 'unmatched',
        provider: null,
        externalId: null,
        matchedTitle: null,
        matchedArtist: null,
        durationMs: 0,
        artworkUrl: null,
        matchTier: null,
        matchMethod: 'source_unavailable',
        confidence: 0,
        reason: 'Track is private or unavailable on source playlist',
      };
    }

    const policy = await this.getPolicy();

    // Respect Admin policy: youtubeMode === 'on' allows primary YouTube matching;
    // 'fallback_only' defers YouTube until after SoundCloud + Deezer fail; 'off' never calls YouTube.
    if (policy.youtubeMode === 'on') {
      if (platform === 'youtube' && extracted.sourceTrackId) {
        return {
          ...baseResult,
          status: 'youtube_matched',
          provider: 'youtube',
          externalId: extracted.sourceTrackId,
          matchedTitle: extracted.title,
          matchedArtist: extracted.artist,
          durationMs: extracted.durationMs || 0,
          artworkUrl: `https://i.ytimg.com/vi/${extracted.sourceTrackId}/hqdefault.jpg`,
          matchTier: 'verified_exact',
          matchMethod: 'direct_youtube_playlist',
          confidence: 1.0,
          reason: 'Direct YouTube playlist track preserved',
        };
      }

      if (this.youtubeProvider?.isEnabled()) {
        const ytMatch = await this.tryYouTubeFirstMatch(extracted);
        if (ytMatch) {
          return ytMatch;
        }
      }
    }

    // Stage 2: Concurrent Deezer + SoundCloud Fallback (or Primary when youtubeMode !== 'on')
    const scDzMatch = await this.tryFallbackMatch(extracted, policy);
    if (scDzMatch.status !== 'unmatched') {
      return scDzMatch;
    }

    // If Admin policy is 'fallback_only', permit YouTube ONLY as last-resort fallback when SC & Deezer yielded nothing
    if (policy.youtubeMode === 'fallback_only') {
      if (platform === 'youtube' && extracted.sourceTrackId) {
        return {
          ...baseResult,
          status: 'fallback_matched',
          provider: 'youtube',
          externalId: extracted.sourceTrackId,
          matchedTitle: extracted.title,
          matchedArtist: extracted.artist,
          durationMs: extracted.durationMs || 0,
          artworkUrl: `https://i.ytimg.com/vi/${extracted.sourceTrackId}/hqdefault.jpg`,
          matchTier: 'verified_exact',
          matchMethod: 'youtube_fallback_direct',
          confidence: 1.0,
          reason: 'Fallback matched on YouTube playlist source',
        };
      }
      if (this.youtubeProvider?.isEnabled()) {
        const ytFallback = await this.tryYouTubeFirstMatch(extracted);
        if (ytFallback) {
          return {
            ...ytFallback,
            status: 'fallback_matched',
            matchMethod: ytFallback.matchMethod.replace(/^youtube_/, 'youtube_fallback_'),
            reason: ytFallback.reason.replace(/^Matched on YouTube/, 'Fallback matched on YouTube'),
          };
        }
      }
    }

    return scDzMatch;
  }

  private async tryYouTubeFirstMatch(
    extracted: ExtractedPlaylistTrack,
  ): Promise<PlaylistTrackMatchResult | null> {
    if (!this.youtubeProvider) return null;

    const primaryArtist = normalizePrimaryArtist(extracted.artist);
    const query =
      primaryArtist && primaryArtist.toLowerCase() !== 'unknown artist'
        ? `${primaryArtist} - ${extracted.title}`
        : extracted.title;

    let candidates: NormalizedTrack[] = [];
    try {
      candidates = await this.runWithTransientRetry(`youtube:${query}`, () =>
        withTimeout(
          this.youtubeProvider!.searchTracks(query, 8),
          PROVIDER_SEARCH_TIMEOUT_MS,
          'YouTube playlist search',
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Stage 1 YouTube search failed for "${extracted.title}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    let best: ScoredCandidate | null = null;
    for (const cand of candidates) {
      const scored = evaluatePlaylistCandidate(
        extracted.artist,
        extracted.title,
        extracted.durationMs,
        cand,
      );
      if (!scored) continue;
      if (
        !best ||
        tierWeight(scored.tier) > tierWeight(best.tier) ||
        (tierWeight(scored.tier) === tierWeight(best.tier) &&
          scored.confidence > best.confidence)
      ) {
        best = scored;
      }
    }

    if (!best) return null;

    const matchMethod =
      best.tier === 'verified_exact'
        ? 'youtube_verified_exact'
        : best.tier === 'exact'
          ? 'youtube_exact'
          : 'youtube_high_confidence';

    return {
      position: extracted.position,
      originalTitle: extracted.title,
      originalArtist: extracted.artist,
      originalDurationMs: extracted.durationMs || 0,
      status: 'youtube_matched',
      provider: 'youtube',
      externalId: best.candidate.externalId,
      matchedTitle: best.candidate.title,
      matchedArtist: best.candidate.artistName,
      durationMs: best.candidate.durationMs || extracted.durationMs || 0,
      artworkUrl: best.candidate.artworkUrl ?? null,
      matchTier: best.tier,
      matchMethod,
      confidence: best.confidence,
      reason: `Matched on YouTube (${best.tier.replace('_', ' ')})`,
    };
  }

  private async tryFallbackMatch(
    extracted: ExtractedPlaylistTrack,
    policy: MusicSourcesPolicy,
  ): Promise<PlaylistTrackMatchResult> {
    const baseUnmatched: PlaylistTrackMatchResult = {
      position: extracted.position,
      originalTitle: extracted.title,
      originalArtist: extracted.artist,
      originalDurationMs: extracted.durationMs || 0,
      status: 'unmatched',
      provider: null,
      externalId: null,
      matchedTitle: null,
      matchedArtist: null,
      durationMs: 0,
      artworkUrl: null,
      matchTier: null,
      matchMethod: 'unmatched',
      confidence: 0,
      reason: 'No high-confidence playable match on YouTube, SoundCloud, or Deezer',
    };

    const primaryArtist = normalizePrimaryArtist(extracted.artist);
    const query =
      primaryArtist && primaryArtist.toLowerCase() !== 'unknown artist'
        ? `${primaryArtist} ${extracted.title}`
        : extracted.title;

    const scPromise: Promise<(PlaylistTrackMatchResult & { progressiveScore?: number }) | null> =
      policy.soundcloudEnabled && this.soundcloudProvider?.isEnabled()
        ? this.trySoundCloudFallback(extracted, query)
        : Promise.resolve(null);

    const dzPromise: Promise<(PlaylistTrackMatchResult & { progressiveScore?: number }) | null> =
      policy.deezerEnabled && this.deezerProvider?.isEnabled()
        ? this.tryDeezerFallback(extracted, query)
        : Promise.resolve(null);

    const [scSettled, dzSettled] = await Promise.allSettled([scPromise, dzPromise]);
    const validCandidates: Array<PlaylistTrackMatchResult & { progressiveScore?: number }> = [];

    if (scSettled.status === 'fulfilled' && scSettled.value) {
      validCandidates.push(scSettled.value);
    }
    if (dzSettled.status === 'fulfilled' && dzSettled.value) {
      validCandidates.push(dzSettled.value);
    }

    if (validCandidates.length === 0) {
      return baseUnmatched;
    }

    validCandidates.sort((a, b) => {
      const tierDiff =
        tierWeight(b.matchTier || 'high_confidence') -
        tierWeight(a.matchTier || 'high_confidence');
      if (tierDiff !== 0) return tierDiff;
      const progDiff = (b.progressiveScore ?? 0) - (a.progressiveScore ?? 0);
      if (progDiff !== 0 && Math.abs(b.confidence - a.confidence) < 0.08) {
        return progDiff;
      }
      return b.confidence - a.confidence;
    });

    const winner = validCandidates[0];
    delete winner.progressiveScore;
    return winner;
  }

  private async trySoundCloudFallback(
    extracted: ExtractedPlaylistTrack,
    query: string,
  ): Promise<(PlaylistTrackMatchResult & { progressiveScore?: number }) | null> {
    if (!this.soundcloudProvider) return null;

    let candidates: NormalizedTrack[] = [];
    try {
      candidates = await this.runWithTransientRetry(`soundcloud:${query}`, () =>
        withTimeout(
          this.soundcloudProvider!.searchTracks(query, 8),
          PROVIDER_SEARCH_TIMEOUT_MS,
          'SoundCloud fallback search',
        ),
      );
    } catch (err) {
      this.logger.warn(
        `SoundCloud fallback search failed for "${extracted.title}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    const scoredList: ScoredCandidate[] = [];
    for (const cand of candidates) {
      const scored = evaluatePlaylistCandidate(
        extracted.artist,
        extracted.title,
        extracted.durationMs,
        cand,
      );
      if (scored) scoredList.push(scored);
    }

    scoredList.sort(
      (a, b) => tierWeight(b.tier) - tierWeight(a.tier) || b.confidence - a.confidence,
    );

    // Validate top qualifying candidates against real stream availability
    for (const scored of scoredList.slice(0, 2)) {
      try {
        const resolved = await withTimeout(
          this.soundcloudProvider.resolvePlayback(scored.candidate.externalId),
          SOUNDCLOUD_VALIDATE_TIMEOUT_MS,
          'SoundCloud stream validation',
        );
        if (!resolved || !resolved.uri || resolved.isPreviewOnly) {
          continue;
        }
        const isProgressive = !resolved.isHls;
        return {
          position: extracted.position,
          originalTitle: extracted.title,
          originalArtist: extracted.artist,
          originalDurationMs: extracted.durationMs || 0,
          status: 'fallback_matched',
          provider: 'soundcloud',
          externalId: scored.candidate.externalId,
          matchedTitle: scored.candidate.title,
          matchedArtist: scored.candidate.artistName,
          durationMs: resolved.durationMs || scored.candidate.durationMs || extracted.durationMs || 0,
          artworkUrl: scored.candidate.artworkUrl ?? null,
          matchTier: scored.tier,
          matchMethod: isProgressive
            ? 'soundcloud_fallback_progressive'
            : 'soundcloud_fallback_hls',
          confidence: scored.confidence,
          reason: isProgressive
            ? 'Fallback matched on SoundCloud (progressive stream verified)'
            : 'Fallback matched on SoundCloud (HLS stream verified)',
          resolvedSource: resolved,
          progressiveScore: isProgressive ? 2 : 1,
        };
      } catch (err) {
        if (err instanceof SoundCloudPreviewOnlyError) {
          continue;
        }
        continue;
      }
    }

    return null;
  }

  private async tryDeezerFallback(
    extracted: ExtractedPlaylistTrack,
    query: string,
  ): Promise<(PlaylistTrackMatchResult & { progressiveScore?: number }) | null> {
    if (!this.deezerProvider || !this.canonicalCatalog || !this.fullTrackResolver) {
      return null;
    }

    let candidates: NormalizedTrack[] = [];
    try {
      candidates = await this.runWithTransientRetry(`deezer:${query}`, () =>
        withTimeout(
          this.deezerProvider!.searchTracks(query, 8),
          PROVIDER_SEARCH_TIMEOUT_MS,
          'Deezer fallback search',
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Deezer fallback search failed for "${extracted.title}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    let best: ScoredCandidate | null = null;
    for (const cand of candidates) {
      const scored = evaluatePlaylistCandidate(
        extracted.artist,
        extracted.title,
        extracted.durationMs,
        cand,
        { allowPreviewMetadataOnly: true },
      );
      if (!scored) continue;
      if (
        !best ||
        tierWeight(scored.tier) > tierWeight(best.tier) ||
        (tierWeight(scored.tier) === tierWeight(best.tier) &&
          scored.confidence > best.confidence)
      ) {
        best = scored;
      }
    }

    if (!best) return null;

    // Never accept a Deezer 30s preview! Must resolve to a verified full-length source.
    try {
      const isPrevOnly = Boolean(best.candidate.isPreviewOnly ?? true);
      const upserted = await this.canonicalCatalog.upsertProviderTrackAsset({
        provider: 'deezer',
        providerTrackId: best.candidate.externalId,
        title: best.candidate.title,
        artistName: best.candidate.artistName,
        albumTitle: best.candidate.albumTitle,
        durationMs: best.candidate.durationMs,
        artworkUrl: best.candidate.artworkUrl,
        availabilityState: isPrevOnly
          ? TrackAssetAvailabilityState.PreviewOnly
          : TrackAssetAvailabilityState.Available,
        playbackCapability: isPrevOnly
          ? TrackAssetPlaybackCapability.Preview
          : TrackAssetPlaybackCapability.Stream,
      });

      const resolvedFull = await withTimeout(
        this.fullTrackResolver.resolveCanonicalTrack(upserted.canonicalTrack.id),
        DEEZER_CANONICAL_TIMEOUT_MS,
        'Deezer canonical full-track resolution',
      );

      if (
        !resolvedFull.playable ||
        resolvedFull.isPreviewOnly ||
        !resolvedFull.preferredProvider ||
        !resolvedFull.preferredExternalId
      ) {
        return null;
      }

      if (
        resolvedFull.preferredProvider === 'deezer' &&
        !resolvedFull.resolvedSource
      ) {
        return null;
      }

      const targetProvider = resolvedFull.preferredProvider as
        | 'youtube'
        | 'soundcloud'
        | 'deezer'
        | 'telegram_vault';

      return {
        position: extracted.position,
        originalTitle: extracted.title,
        originalArtist: extracted.artist,
        originalDurationMs: extracted.durationMs || 0,
        status: 'fallback_matched',
        provider: targetProvider,
        externalId: resolvedFull.preferredExternalId,
        matchedTitle: best.candidate.title,
        matchedArtist: best.candidate.artistName,
        durationMs: best.candidate.durationMs || extracted.durationMs || 0,
        artworkUrl: best.candidate.artworkUrl ?? null,
        matchTier: best.tier,
        matchMethod: `deezer_canonical_resolved_${targetProvider}`,
        confidence: best.confidence,
        reason: `Fallback matched via Deezer metadata (${targetProvider} full-track verified)`,
        canonicalTrackId: upserted.canonicalTrack.id,
        legacyTrackId: resolvedFull.preferredTrackId,
        resolvedSource: resolvedFull.resolvedSource,
        progressiveScore: resolvedFull.resolvedSource?.isHls ? 1 : 2,
      };
    } catch {
      return null;
    }
  }
}
