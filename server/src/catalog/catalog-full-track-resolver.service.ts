import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CanonicalTrack,
  HotCacheEntry,
  HotCacheStatus,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetSourceKind,
  TrackAssetVerificationState,
} from '../database/entities';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import {
  NormalizedTrack,
  ResolvedPlaybackSource,
} from '../providers/interfaces/music-provider.interface';
import {
  MusicSourcesPolicy,
  ProviderManagerService,
} from '../providers/provider-manager.service';
import {
  extractVersionModifiers,
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../providers/youtube/youtube-match.util';
import { HotCacheService } from '../storage/hot-cache.service';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { TrackMatcherService } from './track-matcher.service';

export type FullTrackResolutionStatus =
  | 'resolved'
  | 'preview_only'
  | 'metadata_only'
  | 'unavailable'
  | 'temporarily_unavailable'
  | 'provider_restricted'
  | 'provider_disabled';

export type ProviderProbeOutcome =
  | 'available'
  | 'preview_only'
  | 'not_found'
  | 'region_restricted'
  | 'timeout'
  | 'disabled'
  | 'error';

export interface FullTrackResolutionResult {
  canonicalTrackId: string;
  status: FullTrackResolutionStatus;
  playable: boolean;
  isPreviewOnly: boolean;
  preferredTrackId: string | null;
  preferredProvider: string | null;
  preferredExternalId: string | null;
  sourceKind: 'vault' | 'hot_cache' | 'provider' | null;
  reason: string;
  cached: boolean;
  providerStatuses: Record<string, ProviderProbeOutcome>;
  resolvedSource?: ResolvedPlaybackSource;
}

const RESOLVED_CACHE_TTL_SEC = 1800; // 30 minutes
const UNAVAILABLE_CACHE_TTL_SEC = 300; // 5 minutes
const TEMP_UNAVAILABLE_CACHE_TTL_SEC = 90; // 90 seconds
const MIN_FULL_DURATION_MS = 32_000;

@Injectable()
export class CatalogFullTrackResolverService {
  private readonly logger = new Logger(CatalogFullTrackResolverService.name);
  private readonly inFlight = new Map<string, Promise<FullTrackResolutionResult>>();

  constructor(
    @InjectRepository(CanonicalTrack)
    private readonly canonicalRepo: Repository<CanonicalTrack>,
    @InjectRepository(TrackAsset)
    private readonly assetRepo: Repository<TrackAsset>,
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo: Repository<HotCacheEntry>,
    private readonly canonicalCatalog: CanonicalCatalogService,
    private readonly trackMatcher: TrackMatcherService,
    private readonly providerManager: ProviderManagerService,
    @Optional() private readonly hotCacheService?: HotCacheService,
    @Optional() private readonly redisCache?: RedisCacheService,
  ) {}

  public async resolveCanonicalTrack(
    canonicalTrackId: string,
    options?: { bypassCache?: boolean },
  ): Promise<FullTrackResolutionResult> {
    const cleanId = (canonicalTrackId || '').trim();
    const canonical = await this.canonicalRepo.findOne({
      where: { id: cleanId },
      relations: ['assets'],
    });

    if (!canonical) {
      throw new NotFoundException(`CanonicalTrack ${cleanId} not found.`);
    }

    const policy = await this.providerManager.getSourcePolicy();
    const fingerprint = this.buildPolicyFingerprint(policy);
    const cacheKey = `m821:resolve:${canonical.id}:${fingerprint}`;

    if (!options?.bypassCache && this.redisCache) {
      const cached = await this.redisCache
        .get<FullTrackResolutionResult>(cacheKey)
        .catch(() => null);
      if (cached) {
        return { ...cached, cached: true };
      }
    }

    const existingInFlight = this.inFlight.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const promise = this.executeResolution(canonical, policy, cacheKey).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  public async resolveBatch(
    canonicalTrackIds: string[],
    concurrency = 3,
  ): Promise<FullTrackResolutionResult[]> {
    const uniqueIds = Array.from(new Set(canonicalTrackIds.filter(Boolean)));
    const results = new Map<string, FullTrackResolutionResult>();
    const bounded = Math.max(1, Math.min(4, concurrency));

    let idx = 0;
    const worker = async () => {
      while (idx < uniqueIds.length) {
        const currentIdx = idx++;
        const id = uniqueIds[currentIdx];
        try {
          const res = await this.resolveCanonicalTrack(id);
          results.set(id, res);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          results.set(id, {
            canonicalTrackId: id,
            status: 'unavailable',
            playable: false,
            isPreviewOnly: false,
            preferredTrackId: null,
            preferredProvider: null,
            preferredExternalId: null,
            sourceKind: null,
            reason: msg,
            cached: false,
            providerStatuses: {},
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(bounded, Math.max(1, uniqueIds.length)) }, () => worker()),
    );

    return canonicalTrackIds.map(
      (id) =>
        results.get(id) ?? {
          canonicalTrackId: id,
          status: 'unavailable',
          playable: false,
          isPreviewOnly: false,
          preferredTrackId: null,
          preferredProvider: null,
          preferredExternalId: null,
          sourceKind: null,
          reason: 'Track not resolved',
          cached: false,
          providerStatuses: {},
        },
    );
  }

  private async executeResolution(
    canonical: CanonicalTrack,
    policy: MusicSourcesPolicy,
    cacheKey: string,
  ): Promise<FullTrackResolutionResult> {
    const assets = canonical.assets?.length
      ? canonical.assets
      : await this.canonicalCatalog.getAssetsForCanonical(canonical.id);

    const providerStatuses: Record<string, ProviderProbeOutcome> = {};

    // 1. Telegram Vault (highest priority when enabled)
    if (policy.vaultEnabled) {
      const vaultAsset = assets.find(
        (a) =>
          a.provider === 'telegram_vault' &&
          a.availabilityState === TrackAssetAvailabilityState.Available &&
          Boolean(a.legacyTrackId || a.mediaAssetId),
      );
      if (vaultAsset) {
        providerStatuses.telegram_vault = 'available';
        const res: FullTrackResolutionResult = {
          canonicalTrackId: canonical.id,
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: vaultAsset.legacyTrackId ?? null,
          preferredProvider: 'telegram_vault',
          preferredExternalId: vaultAsset.providerTrackId,
          sourceKind: 'vault',
          reason: 'Resolved from Telegram Vault',
          cached: false,
          providerStatuses,
        };
        await this.cacheResult(cacheKey, res, RESOLVED_CACHE_TTL_SEC);
        return res;
      }
      providerStatuses.telegram_vault = 'not_found';
    } else {
      providerStatuses.telegram_vault = 'disabled';
    }

    // 2. Local SSD / Cloudflare R2 Hot Cache (eligible enabled full-track providers only)
    const eligibleHotProviders: string[] = [];
    if (policy.soundcloudEnabled) eligibleHotProviders.push('soundcloud');
    if (policy.youtubeMode !== 'off') eligibleHotProviders.push('youtube');
    if (policy.deezerEnabled) eligibleHotProviders.push('deezer');

    if (eligibleHotProviders.length > 0 && this.hotCacheService?.isEnabled()) {
      const hotHit = await this.hotCacheService
        .findReadyCanonicalEntry(canonical.id, eligibleHotProviders)
        .catch(() => null);
      if (hotHit) {
        const matchingAsset = assets.find(
          (a) =>
            a.provider === hotHit.entry.provider &&
            a.providerTrackId === hotHit.entry.externalId,
        );
        const res: FullTrackResolutionResult = {
          canonicalTrackId: canonical.id,
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: matchingAsset?.legacyTrackId ?? null,
          preferredProvider: hotHit.entry.provider,
          preferredExternalId: hotHit.entry.externalId,
          sourceKind: 'hot_cache',
          reason: `Resolved from Hot Cache (${hotHit.entry.storageBackend})`,
          cached: false,
          providerStatuses: {
            ...providerStatuses,
            [hotHit.entry.provider]: 'available',
          },
        };
        await this.cacheResult(cacheKey, res, RESOLVED_CACHE_TTL_SEC);
        return res;
      }
    }

    // Also check direct Ready HotCacheEntry by canonicalTrackId even if HotCacheService wrapper is mocked
    if (eligibleHotProviders.length > 0) {
      const readyEntry = await this.hotCacheRepo.findOne({
        where: { canonicalTrackId: canonical.id, status: HotCacheStatus.Ready },
        order: { lastAccessedAt: 'DESC' },
      });
      if (
        readyEntry &&
        eligibleHotProviders.includes((readyEntry.provider || '').toLowerCase()) &&
        readyEntry.provider !== 'deezer' &&
        (readyEntry.durationMs === 0 || readyEntry.durationMs >= MIN_FULL_DURATION_MS)
      ) {
        const matchingAsset = assets.find(
          (a) =>
            a.provider === readyEntry.provider &&
            a.providerTrackId === readyEntry.externalId,
        );
        const res: FullTrackResolutionResult = {
          canonicalTrackId: canonical.id,
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: matchingAsset?.legacyTrackId ?? null,
          preferredProvider: readyEntry.provider,
          preferredExternalId: readyEntry.externalId,
          sourceKind: 'hot_cache',
          reason: `Resolved from Hot Cache (${readyEntry.storageBackend})`,
          cached: false,
          providerStatuses: {
            ...providerStatuses,
            [readyEntry.provider]: 'available',
          },
        };
        await this.cacheResult(cacheKey, res, RESOLVED_CACHE_TTL_SEC);
        return res;
      }
    }

    // 3. SoundCloud (existing asset or search + conservative match)
    if (policy.soundcloudEnabled && this.providerManager.getProvider('soundcloud')?.isEnabled()) {
      const scRes = await this.tryResolveViaProvider(canonical, assets, 'soundcloud');
      providerStatuses.soundcloud = scRes.outcome;
      if (scRes.resolved) {
        const finalRes: FullTrackResolutionResult = {
          canonicalTrackId: canonical.id,
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: scRes.legacyTrackId ?? null,
          preferredProvider: 'soundcloud',
          preferredExternalId: scRes.externalId!,
          sourceKind: 'provider',
          reason: 'Resolved full-length audio from SoundCloud',
          cached: false,
          providerStatuses,
          ...(scRes.resolvedSource ? { resolvedSource: scRes.resolvedSource } : {}),
        };
        await this.cacheResult(cacheKey, finalRes, RESOLVED_CACHE_TTL_SEC);
        return finalRes;
      }
    } else {
      providerStatuses.soundcloud = 'disabled';
    }

    // 4. YouTube (existing asset or search + conservative match)
    if (policy.youtubeMode !== 'off' && this.providerManager.getProvider('youtube')?.isEnabled()) {
      const ytRes = await this.tryResolveViaProvider(canonical, assets, 'youtube');
      providerStatuses.youtube = ytRes.outcome;
      if (ytRes.resolved) {
        const finalRes: FullTrackResolutionResult = {
          canonicalTrackId: canonical.id,
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: ytRes.legacyTrackId ?? null,
          preferredProvider: 'youtube',
          preferredExternalId: ytRes.externalId!,
          sourceKind: 'provider',
          reason: 'Resolved full-length audio from YouTube',
          cached: false,
          providerStatuses,
          ...(ytRes.resolvedSource ? { resolvedSource: ytRes.resolvedSource } : {}),
        };
        await this.cacheResult(cacheKey, finalRes, RESOLVED_CACHE_TTL_SEC);
        return finalRes;
      }
    } else {
      providerStatuses.youtube = 'disabled';
    }

    // 5. Deezer (ONLY if genuinely streamable full-length source; NEVER 30s preview URLs)
    const deezerProvider = this.providerManager.getProvider('deezer');
    if (policy.deezerEnabled && deezerProvider?.isEnabled()) {
      const dzAsset = assets.find((a) => a.provider === 'deezer');
      if (dzAsset && deezerProvider.getCapabilities().canStream) {
        try {
          const resolved = await this.providerManager.resolvePlayback('deezer', dzAsset.providerTrackId);
          if (resolved?.uri && !resolved.isPreviewOnly && !this.isDeezerPreviewUrl(resolved.uri)) {
            providerStatuses.deezer = 'available';
            const finalRes: FullTrackResolutionResult = {
              canonicalTrackId: canonical.id,
              status: 'resolved',
              playable: true,
              isPreviewOnly: false,
              preferredTrackId: dzAsset.legacyTrackId ?? null,
              preferredProvider: 'deezer',
              preferredExternalId: dzAsset.providerTrackId,
              sourceKind: 'provider',
              reason: 'Resolved full-length audio from Deezer',
              cached: false,
              providerStatuses,
            };
            await this.cacheResult(cacheKey, finalRes, RESOLVED_CACHE_TTL_SEC);
            return finalRes;
          }
          providerStatuses.deezer = 'preview_only';
        } catch (err: unknown) {
          providerStatuses.deezer = this.classifyProviderError(err);
        }
      } else {
        providerStatuses.deezer = dzAsset ? 'preview_only' : 'not_found';
      }
    } else {
      providerStatuses.deezer = 'disabled';
    }

    // Classify final non-resolved status accurately
    const hasPreviewOnly = assets.some(
      (a) =>
        a.availabilityState === TrackAssetAvailabilityState.PreviewOnly ||
        a.playbackCapability === TrackAssetPlaybackCapability.Preview,
    ) || Object.values(providerStatuses).includes('preview_only');

    const outcomes = Object.values(providerStatuses);
    const allDisabled = outcomes.length > 0 && outcomes.every((o) => o === 'disabled');
    const hasRestricted = outcomes.includes('region_restricted');
    const hasTempFailure = outcomes.includes('timeout') || outcomes.includes('error');

    let status: FullTrackResolutionStatus = 'unavailable';
    let reason = 'No full-length audio match found on enabled providers.';

    if (allDisabled) {
      status = 'provider_disabled';
      reason = 'All audio providers are currently disabled in Admin settings.';
    } else if (hasRestricted && !hasTempFailure) {
      status = 'provider_restricted';
      reason = 'Track is restricted by provider region policy.';
    } else if (hasTempFailure) {
      status = 'temporarily_unavailable';
      reason = 'One or more providers timed out or failed temporarily. Please retry.';
    } else if (hasPreviewOnly) {
      status = 'preview_only';
      reason = 'Only a 30-second catalog preview is available; no full-length match found.';
    } else if (assets.length > 0) {
      status = 'metadata_only';
      reason = 'Catalog metadata exists, but no full-length streamable asset was found.';
    }

    const ttl =
      status === 'temporarily_unavailable'
        ? TEMP_UNAVAILABLE_CACHE_TTL_SEC
        : UNAVAILABLE_CACHE_TTL_SEC;

    const failedResult: FullTrackResolutionResult = {
      canonicalTrackId: canonical.id,
      status,
      playable: false,
      isPreviewOnly: hasPreviewOnly,
      preferredTrackId: null,
      preferredProvider: null,
      preferredExternalId: null,
      sourceKind: null,
      reason,
      cached: false,
      providerStatuses,
    };

    await this.cacheResult(cacheKey, failedResult, ttl);
    return failedResult;
  }

  private async tryResolveViaProvider(
    canonical: CanonicalTrack,
    assets: TrackAsset[],
    providerName: 'soundcloud' | 'youtube',
  ): Promise<{
    resolved: boolean;
    externalId?: string;
    legacyTrackId?: string | null;
    outcome: ProviderProbeOutcome;
    resolvedSource?: ResolvedPlaybackSource;
  }> {
    const provider = this.providerManager.getProvider(providerName);
    if (!provider || !provider.isEnabled()) {
      return { resolved: false, outcome: 'disabled' };
    }
    const resolveOpts = providerName === 'youtube' ? { isFallback: true } : undefined;

    // Check existing non-rejected asset first
    const existingAsset = assets.find(
      (a) =>
        a.provider === providerName &&
        a.availabilityState === TrackAssetAvailabilityState.Available,
    );

    if (existingAsset) {
      try {
        const resolved = await this.providerManager.resolvePlayback(
          providerName,
          existingAsset.providerTrackId,
          resolveOpts,
        );
        if (resolved?.uri && !resolved.isPreviewOnly) {
          return {
            resolved: true,
            externalId: existingAsset.providerTrackId,
            legacyTrackId: existingAsset.legacyTrackId ?? null,
            outcome: 'available',
            resolvedSource: resolved,
          };
        }
      } catch (err: unknown) {
        const outcome = this.classifyProviderError(err);
        if (outcome === 'preview_only' || outcome === 'not_found') {
          existingAsset.availabilityState =
            outcome === 'preview_only'
              ? TrackAssetAvailabilityState.PreviewOnly
              : TrackAssetAvailabilityState.Unavailable;
          await this.assetRepo.save(existingAsset).catch(() => {});
        }
        // Fall through to fresh search if existing asset failed
      }
    }

    // Search provider using primaryArtist + title
    const searchQuery = `${canonical.primaryArtist} ${canonical.title}`.trim();
    let candidates: NormalizedTrack[] = [];
    try {
      candidates = await provider.searchTracks(searchQuery, 8);
    } catch (err: unknown) {
      return { resolved: false, outcome: this.classifyProviderError(err) };
    }

    const best = this.selectConservativeMatch(canonical, candidates);
    if (!best) {
      return { resolved: false, outcome: 'not_found' };
    }

    // Verify full-track playback resolution (rejects SoundCloud SNIP/preview or broken URLs)
    try {
      const playback = await this.providerManager.resolvePlayback(
        providerName,
        best.externalId,
        resolveOpts,
      );
      if (!playback?.uri || playback.isPreviewOnly) {
        return { resolved: false, outcome: playback?.isPreviewOnly ? 'preview_only' : 'not_found' };
      }

      // Persist TrackAsset on the SAME CanonicalTrack without creating duplicate CanonicalTrack
      const savedAsset = await this.canonicalCatalog
        .upsertProviderTrackAsset({
          provider: providerName,
          providerTrackId: best.externalId,
          providerUrl: best.artworkUrl ?? null,
          sourceKind: TrackAssetSourceKind.ExternalTrack,
          availabilityState: TrackAssetAvailabilityState.Available,
          playbackCapability: TrackAssetPlaybackCapability.Stream,
          verificationState: TrackAssetVerificationState.Verified,
          title: canonical.title,
          artistName: canonical.primaryArtist,
          artists: canonical.artists ?? undefined,
          albumTitle: canonical.albumTitle,
          durationMs: best.durationMs || canonical.durationMs,
          isrc: canonical.isrc,
          explicit: canonical.explicit,
          artworkUrl: canonical.artworkUrl || best.artworkUrl || null,
          metadataSource: `resolver_${providerName}`,
        })
        .catch(() => null);

      return {
        resolved: true,
        externalId: best.externalId,
        legacyTrackId: savedAsset?.asset?.legacyTrackId ?? null,
        outcome: 'available',
        resolvedSource: playback,
      };
    } catch (err: unknown) {
      return { resolved: false, outcome: this.classifyProviderError(err) };
    }
  }

  /**
   * Conservative cross-provider matching:
   * - Enforces ISRC match when candidate supplies ISRC
   * - Enforces strict version parity (never matches Remix, Live, Acoustic, Cover, Sped-Up, Slowed to Original)
   * - Enforces artist + title match (never title alone)
   * - Enforces duration tolerance when both durations are known (> 31s)
   */
  public selectConservativeMatch(
    canonical: CanonicalTrack,
    candidates: NormalizedTrack[],
  ): NormalizedTrack | null {
    if (!Array.isArray(candidates) || candidates.length === 0) {
      return null;
    }

    const targetDuration = canonical.durationMs || 0;
    const targetMods = extractVersionModifiers(canonical.title);

    // 1. Exact ISRC match if candidate provides ISRC
    if (canonical.isrc) {
      const normIsrc = canonical.isrc.trim().toUpperCase();
      const isrcCandidate = candidates.find((c) => {
        if (!c.isPlayable || !c.externalId) return false;
        const cIsrc = (c as any).isrc ? String((c as any).isrc).trim().toUpperCase() : null;
        if (cIsrc !== normIsrc) return false;
        if (targetDuration > MIN_FULL_DURATION_MS && c.durationMs > 0) {
          return Math.abs(c.durationMs - targetDuration) <= 15_000;
        }
        return true;
      });
      if (isrcCandidate) return isrcCandidate;
    }

    // 2. Filter out duration mismatches, preview clips (<32s), and version-marker mismatches
    const filtered: NormalizedTrack[] = [];
    for (const c of candidates) {
      if (!c.isPlayable || !c.externalId) continue;
      if (c.durationMs > 0 && c.durationMs < MIN_FULL_DURATION_MS) continue;

      if (targetDuration > MIN_FULL_DURATION_MS && c.durationMs > 0) {
        const tolerance = Math.min(20_000, Math.max(10_000, Math.round(targetDuration * 0.15)));
        if (Math.abs(c.durationMs - targetDuration) > tolerance) {
          continue;
        }
      }

      const candMods = extractVersionModifiers(c.title || '');
      let modMismatch = false;
      for (const m of candMods) {
        if (m === 'remastered') continue;
        if (!targetMods.has(m)) {
          modMismatch = true;
          break;
        }
      }
      if (modMismatch) continue;

      for (const m of targetMods) {
        if (!candMods.has(m)) {
          modMismatch = true;
          break;
        }
      }
      if (modMismatch) continue;

      // Also check TrackMatcher version parity
      const parsedCand = this.trackMatcher.parseIdentity({
        title: c.title,
        artistName: (c.artistName || '').replace(/\s*-\s*Topic$/i, '').trim(),
      });
      if (parsedCand.versionType !== canonical.versionType) {
        // Allow Remastered on Original, reject all other version mismatches
        if (!(canonical.versionType === 'original' && parsedCand.versionType === 'remastered')) {
          continue;
        }
      }

      // Normalize "Artist - Title" YouTube/SoundCloud style titles for scoring
      const cleanedArtist = (c.artistName || '').replace(/\s*-\s*Topic$/i, '').trim();
      const targetArtistNorm = normalizeForMatch(canonical.primaryArtist);
      let cleanedTitle = c.title || '';
      if (targetArtistNorm) {
        const dashMatch = /^([^-]+)\s+-\s+(.+)$/.exec(cleanedTitle);
        if (dashMatch && normalizeForMatch(dashMatch[1]).includes(targetArtistNorm)) {
          cleanedTitle = dashMatch[2].trim();
        }
      }

      filtered.push({
        ...c,
        artistName: cleanedArtist || c.artistName,
        title: cleanedTitle,
      });
    }

    if (filtered.length === 0) return null;

    const match = selectBestYouTubeMatch(canonical.primaryArtist, canonical.title, filtered);
    if (!match) return null;

    // Require strong artist presence so similarly named tracks by wrong artists are rejected
    const orig = candidates.find((c) => c.externalId === match.candidate.externalId) ?? match.candidate;
    const targetArtistNorm = normalizeForMatch(canonical.primaryArtist);
    const combinedNorm = normalizeForMatch(`${orig.artistName || ''} ${orig.title || ''}`);
    if (targetArtistNorm && !combinedNorm.includes(targetArtistNorm)) {
      return null;
    }

    return orig;
  }

  private classifyProviderError(err: unknown): ProviderProbeOutcome {
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    if (msg.includes('preview') || msg.includes('snip') || msg.includes('30s')) {
      return 'preview_only';
    }
    if (msg.includes('region') || msg.includes('geo') || msg.includes('country')) {
      return 'region_restricted';
    }
    if (msg.includes('disabled')) {
      return 'disabled';
    }
    if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('econnreset')) {
      return 'timeout';
    }
    if (msg.includes('not found') || msg.includes('404')) {
      return 'not_found';
    }
    return 'error';
  }

  private isDeezerPreviewUrl(url: string): boolean {
    return /dzcdn\.net\/stream\/c-/i.test(url) || /preview/i.test(url);
  }

  private buildPolicyFingerprint(policy: MusicSourcesPolicy): string {
    return `v${policy.vaultEnabled ? 1 : 0}-s${policy.soundcloudEnabled ? 1 : 0}-y${policy.youtubeMode}-d${policy.deezerEnabled ? 1 : 0}`;
  }

  private async cacheResult(
    key: string,
    result: FullTrackResolutionResult,
    ttlSec: number,
  ): Promise<void> {
    if (!this.redisCache) return;
    const { resolvedSource: _omitResolvedSource, ...cacheSafe } = result;
    await this.redisCache.set(key, cacheSafe, ttlSec).catch(() => {});
  }
}
