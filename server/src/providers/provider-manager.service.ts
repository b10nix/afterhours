/**
 * Music Provider Manager Service
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 *
 * Orchestrates external providers, dispatches parallel searches with timeout isolation,
 * enforces provider capability policies, manages short-lived metadata caching,
 * and handles secure playback resolution.
 */

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  classifyUpstreamPlaybackError,
  createPlaybackHttpException,
} from '../rooms/playback-error.util';
import { OperationalSwitchesService } from '../storage/operational-switches.service';
import {
  DEFAULT_MUSIC_SOURCES_POLICY,
  MusicSourceConfigService,
  MusicSourcesPolicy,
} from '../storage/music-source-config.service';
export type { MusicSourcesPolicy };
import { AudiusProvider } from './adapters/audius.provider';
import { DeezerProvider } from './adapters/deezer.provider';
import { JamendoProvider } from './adapters/jamendo.provider';
import { MusicBrainzProvider } from './adapters/musicbrainz.provider';
import { SoundCloudProvider, SoundCloudRateLimitError } from './adapters/soundcloud.provider';
import { YouTubeProvider } from './adapters/youtube.provider';
import { RedisCacheService } from './cache/redis-cache.service';
import { ProviderHealthService } from './provider-health.service';
import {
  evaluateSearchTrackMatch,
  isPreviewOnlyTrack,
  rankSearchTracks,
} from './search-relevance.util';
import {
  extractVersionModifiers,
  normalizeForMatch,
  selectBestYouTubeMatch,
} from './youtube/youtube-match.util';
import { YtdlpClassifiedError, YtdlpErrorCategory } from './youtube/ytdlp-error.types';
import {
  ExternalDiscoveryResponse,
  ExternalSearchProviderFilter,
  IMusicProvider,
  NormalizedArtist,
  NormalizedTrack,
  ProviderSearchStatus,
  ProviderSearchTelemetry,
  ResolvedPlaybackSource,
} from './interfaces/music-provider.interface';

interface CacheEntry<T> {
  data: T;
  cachedAt: number;
}

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

@Injectable()
export class ProviderManagerService {
  private readonly logger = new Logger(ProviderManagerService.name);
  private readonly providers = new Map<string, IMusicProvider>();
  private readonly searchCache = new Map<string, CacheEntry<NormalizedTrack[]>>();
  private readonly inFlightResolutions = new Map<string, Promise<ResolvedPlaybackSource>>();

  /**
   * M6.5: New external music search discovery is served strictly via YouTube InnerTube.
   * Audius remains registered in `providers` solely to resolve legacy saved tracks.
   */
  private static readonly DISCOVERY_SEARCH_PROVIDER_IDS = new Set([
    'soundcloud',
    'deezer',
    'youtube',
  ]);

  constructor(
    private readonly audiusProvider: AudiusProvider,
    private readonly musicBrainzProvider: MusicBrainzProvider,
    private readonly jamendoProvider: JamendoProvider,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly soundcloudProvider?: SoundCloudProvider,
    @Optional() private readonly operationalSwitches?: OperationalSwitchesService,
    @Optional() private readonly musicSourceConfig?: MusicSourceConfigService,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional() private readonly providerHealth?: ProviderHealthService,
  ) {
    this.registerProvider(this.audiusProvider);
    this.registerProvider(this.musicBrainzProvider);
    this.registerProvider(this.jamendoProvider);
    if (this.soundcloudProvider) {
      this.registerProvider(this.soundcloudProvider);
    }
    if (this.deezerProvider) {
      this.registerProvider(this.deezerProvider);
    }
    if (this.youtubeProvider) {
      this.registerProvider(this.youtubeProvider);
    }
    this.musicSourceConfig?.registerOnPolicyChanged(() => {
      this.searchCache.clear();
    });
  }

  public clearSearchCache(): void {
    this.searchCache.clear();
  }

  public async getSourcePolicy(): Promise<MusicSourcesPolicy> {
    if (!this.musicSourceConfig) {
      return { ...DEFAULT_MUSIC_SOURCES_POLICY };
    }
    return this.musicSourceConfig.getPolicy();
  }

  private isAllowedForSearch(providerId: string, policy: MusicSourcesPolicy): boolean {
    const id = (providerId || '').toLowerCase();
    if (id === 'soundcloud') return policy.soundcloudEnabled;
    if (id === 'deezer') return policy.deezerEnabled;
    if (id === 'youtube') return policy.youtubeMode === 'on';
    return true;
  }

  private assertAllowedForPlayback(
    providerId: string,
    policy: MusicSourcesPolicy,
    isFallback = false,
  ): void {
    const id = (providerId || '').toLowerCase();
    if (id === 'soundcloud' && !policy.soundcloudEnabled) {
      throw new ServiceUnavailableException(
        'SoundCloud is currently disabled by administrator policy.',
      );
    }
    if (id === 'deezer' && !policy.deezerEnabled) {
      throw new ServiceUnavailableException(
        'Deezer is currently disabled by administrator policy.',
      );
    }
    if (id === 'youtube') {
      if (policy.youtubeMode === 'off') {
        throw new ServiceUnavailableException(
          'YouTube is currently disabled by administrator policy.',
        );
      }
      if (policy.youtubeMode === 'fallback_only' && !isFallback) {
        throw new ServiceUnavailableException(
          'YouTube direct playback is disabled (FALLBACK_ONLY mode is active).',
        );
      }
    }
  }

  public registerProvider(provider: IMusicProvider): void {
    this.providers.set(provider.id.toLowerCase(), provider);
    this.logger.log(
      `Registered music provider: "${provider.name}" (id: ${provider.id}, enabled: ${provider.isEnabled()})`,
    );
  }

  public getProvider(id: string): IMusicProvider | undefined {
    return this.providers.get((id || '').toLowerCase());
  }

  public getEnabledProviders(): IMusicProvider[] {
    return Array.from(this.providers.values()).filter((p) => p.isEnabled());
  }

  /**
   * Dispatches parallel searches across all enabled providers.
   * Isolates provider timeouts so one slow provider cannot block or degrade the user experience.
   */
  public async searchTracks(query: string, limit = 20): Promise<NormalizedTrack[]> {
    const q = (query || '').trim();
    if (!q) return [];

    const cacheKey = `tracks:${q.toLowerCase()}:${limit}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < SEARCH_CACHE_TTL_MS) {
      return cached.data;
    }

    const policy = await this.getSourcePolicy();
    const enabled = this.getEnabledProviders().filter(
      (p) =>
        ProviderManagerService.DISCOVERY_SEARCH_PROVIDER_IDS.has(p.id) &&
        this.isAllowedForSearch(p.id, policy) &&
        p.getCapabilities().canSearchTracks,
    );

    if (enabled.length === 0) return [];

    const searchPromises = enabled.map(async (provider) => {
      try {
        return await provider.searchTracks(q, limit);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Provider "${provider.name}" search threw error: ${msg}`);
        return [];
      }
    });

    const settled = await Promise.allSettled(searchPromises);
    const combined: NormalizedTrack[] = [];

    for (const result of settled) {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        for (const item of result.value) {
          if (!isPreviewOnlyTrack(item)) {
            combined.push(item);
          }
        }
      }
    }

    const ranked = rankSearchTracks(combined, q);
    const sliced = ranked.slice(0, limit);
    this.searchCache.set(cacheKey, { data: sliced, cachedAt: Date.now() });

    return sliced;
  }

  /**
   * Executes unified discovery search:
   * 1. SoundCloud (Primary Search)
   * 2. YouTube InnerTube (Secondary Search)
   * Orders SoundCloud results first, YouTube underneath, with conservative deduplication.
   */
  public async searchDiscovery(
    query: string,
    limit = 20,
    continuation?: string,
    options?: { mode?: 'fast' | 'full'; provider?: ExternalSearchProviderFilter },
  ): Promise<ExternalDiscoveryResponse> {
    const q = (query || '').trim();
    if (!q && !continuation) {
      return { tracks: [], playlists: [], providerTelemetry: [] };
    }

    const providerFilter: ExternalSearchProviderFilter = options?.provider || 'all';
    if (providerFilter === 'local') {
      return { tracks: [], playlists: [], providerTelemetry: [] };
    }

    const policy = await this.getSourcePolicy();

    // Continuation pages belong to YouTube InnerTube pagination
    if (continuation) {
      if (
        (providerFilter !== 'all' && providerFilter !== 'youtube') ||
        policy.youtubeMode !== 'on' ||
        !this.youtubeProvider ||
        !this.youtubeProvider.isEnabled()
      ) {
        return { tracks: [], playlists: [], providerTelemetry: [] };
      }
      return this.youtubeProvider.searchDiscovery(q, limit, continuation);
    }

    // Deezer is strictly background metadata enrichment — never returned as standalone search tracks.
    if (providerFilter === 'deezer') {
      return {
        tracks: [],
        playlists: [],
        providerTelemetry: [
          {
            provider: 'deezer',
            enabled: Boolean(
              policy.deezerEnabled && this.deezerProvider && this.deezerProvider.isEnabled(),
            ),
            status: 'disabled',
            durationMs: 0,
            rawCount: 0,
            normalizedCount: 0,
            deduplicatedCount: 0,
            finalCount: 0,
            omittedReason: 'metadata_only_enrichment',
          },
        ],
      };
    }

    // Fast & full discovery both run SoundCloud and YouTube concurrently; Deezer enriches in background.
    const shouldRunSc =
      providerFilter === 'all' || providerFilter === 'soundcloud';
    const shouldRunYt =
      providerFilter === 'all' || providerFilter === 'youtube';

    const sanitizeReason = (raw: unknown): string =>
      String(raw || 'unknown error')
        .replace(/(arl|token|cookie|password|secret)=[^&\s]+/gi, '$1=***')
        .replace(/--cookies\s+\S+/gi, '--cookies ***')
        .replace(/\/run\/secrets\/\S+/gi, '/run/secrets/***')
        .slice(0, 140);

    const classifyError = (err: unknown): { status: ProviderSearchStatus; reason: string } => {
      const msg = sanitizeReason(err instanceof Error ? err.message : String(err));
      const statusCode = (err as { statusCode?: number })?.statusCode;
      const reasonProp = (err as { reason?: string })?.reason;
      if (
        err instanceof SoundCloudRateLimitError ||
        reasonProp === 'rate_limited' ||
        statusCode === 429 ||
        /429|rate.?limit/i.test(msg)
      ) {
        return { status: 'rate_limited', reason: msg };
      }
      if (
        statusCode === 401 ||
        statusCode === 403 ||
        /401|403|cookie|arl|auth|login|sign in|unauthorized/i.test(msg)
      ) {
        return { status: 'auth_error', reason: msg };
      }
      if (
        reasonProp === 'timeout' ||
        /timed out|timeout|aborted|etimedout/i.test(msg)
      ) {
        return { status: 'timeout', reason: msg };
      }
      return { status: 'error', reason: msg };
    };

    const runTimedSearch = async <T extends { tracks: NormalizedTrack[]; rawCount?: number; normalizedCount?: number; status?: ProviderSearchStatus; errorReason?: string }>(
      providerName: string,
      enabled: boolean,
      timeoutMs: number,
      disabledReason: string | undefined,
      fn: () => Promise<T>,
      emptyFallback: T,
    ): Promise<{ data: T; telemetry: ProviderSearchTelemetry }> => {
      const startedAt = Date.now();
      if (!enabled) {
        return {
          data: emptyFallback,
          telemetry: {
            provider: providerName,
            enabled: false,
            status: 'disabled',
            durationMs: 0,
            rawCount: 0,
            normalizedCount: 0,
            deduplicatedCount: 0,
            finalCount: 0,
            omittedReason: disabledReason || 'disabled_by_policy',
          },
        };
      }

      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const timeoutPromise = new Promise<T>((resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                ...emptyFallback,
                status: 'timeout',
                errorReason: `Timed out after ${timeoutMs}ms`,
              }),
            timeoutMs,
          );
        });
        const result = await Promise.race([fn(), timeoutPromise]);
        if (timer) clearTimeout(timer);
        const durationMs = Date.now() - startedAt;
        const rawCount = result.rawCount ?? result.tracks.length;
        const normalizedCount = result.normalizedCount ?? result.tracks.length;
        const status: ProviderSearchStatus =
          result.status ?? (result.tracks.length > 0 ? 'ok' : 'zero_results');
        if (status === 'ok' || status === 'zero_results') {
          this.providerHealth?.recordSearchSuccess(providerName, durationMs);
        } else {
          this.providerHealth?.recordSearchFailure(providerName, durationMs, status);
        }
        return {
          data: result,
          telemetry: {
            provider: providerName,
            enabled: true,
            status,
            durationMs,
            rawCount,
            normalizedCount,
            deduplicatedCount: result.tracks.length,
            finalCount: result.tracks.length,
            ...(result.errorReason ? { omittedReason: sanitizeReason(result.errorReason) } : {}),
          },
        };
      } catch (err: unknown) {
        if (timer) clearTimeout(timer);
        const durationMs = Date.now() - startedAt;
        const { status, reason } = classifyError(err);
        this.providerHealth?.recordSearchFailure(providerName, durationMs, status);
        return {
          data: emptyFallback,
          telemetry: {
            provider: providerName,
            enabled: true,
            status,
            durationMs,
            rawCount: 0,
            normalizedCount: 0,
            deduplicatedCount: 0,
            finalCount: 0,
            omittedReason: reason,
          },
        };
      }
    };

    const scEnabled = Boolean(
      shouldRunSc &&
        policy.soundcloudEnabled &&
        this.soundcloudProvider &&
        this.soundcloudProvider.isEnabled(),
    );
    const ytEnabled = Boolean(
      shouldRunYt &&
        policy.youtubeMode === 'on' &&
        this.youtubeProvider &&
        this.youtubeProvider.isEnabled(),
    );

    const scTimeoutMs = Math.min(
      15000,
      Math.max(8000, this.soundcloudProvider?.getSearchTimeoutMs?.() ?? 12000),
    );
    const scLimit = Math.min(Math.max(1, limit), 15);

    const [scOutcome, ytOutcome] = await Promise.all([
      shouldRunSc
        ? runTimedSearch(
            'soundcloud',
            scEnabled,
            scTimeoutMs,
            !policy.soundcloudEnabled ? 'disabled_by_policy' : 'provider_disabled',
            async () => {
              if (typeof this.soundcloudProvider!.searchTracksWithTelemetry === 'function') {
                return this.soundcloudProvider!.searchTracksWithTelemetry(q, scLimit);
              }
              const tracks = await this.soundcloudProvider!.searchTracks(q, scLimit);
              return { tracks };
            },
            { tracks: [] },
          )
        : Promise.resolve(null),
      shouldRunYt
        ? runTimedSearch(
            'youtube',
            ytEnabled,
            5500,
            policy.youtubeMode !== 'on' ? `youtube_${policy.youtubeMode}` : 'provider_disabled',
            async () => this.youtubeProvider!.searchDiscovery(q, limit),
            { tracks: [], playlists: [] },
          )
        : Promise.resolve(null),
    ]);

    const scAll = scOutcome?.data.tracks ?? [];
    const scTracks = scAll
      .filter((t) => !isPreviewOnlyTrack(t))
      .map((t) => ({
        ...t,
        sourceProviders: t.sourceProviders?.length ? t.sourceProviders : [t.provider],
      }));
    const ytRaw = ytOutcome?.data ?? {
      tracks: [],
      playlists: [],
    };
    const ytDiscovery: ExternalDiscoveryResponse = {
      ...ytRaw,
      tracks: (ytRaw.tracks ?? []).filter((t) => !isPreviewOnlyTrack(t)),
    };

    const mergeWithDedup = (
      existing: NormalizedTrack[],
      incoming: NormalizedTrack[],
    ): NormalizedTrack[] => {
      const merged = [...existing];
      for (const item of incoming) {
        const dupIdx = merged.findIndex((p) => this.isSameRecording(p, item));
        if (dupIdx >= 0) {
          const dup = merged[dupIdx];
          const prevProviders = dup.sourceProviders ?? [dup.provider];
          const nextProviders = Array.from(new Set([...prevProviders, item.provider]));
          const itemEval = q ? evaluateSearchTrackMatch(item, q) : null;
          const dupEval = q ? evaluateSearchTrackMatch(dup, q) : null;
          if (itemEval?.isVerifiedExactYouTube && !dupEval?.isVerifiedExactYouTube) {
            merged[dupIdx] = {
              ...item,
              isOfficialArtist: Boolean(item.isOfficialArtist || dup.isOfficialArtist),
              isVerified: Boolean(item.isVerified || dup.isVerified),
              sourceProviders: nextProviders,
            };
          } else {
            merged[dupIdx] = {
              ...dup,
              isOfficialArtist: Boolean(dup.isOfficialArtist || item.isOfficialArtist),
              isVerified: Boolean(dup.isVerified || item.isVerified),
              sourceProviders: nextProviders,
            };
          }
        } else {
          merged.push({
            ...item,
            sourceProviders: item.sourceProviders?.length ? item.sourceProviders : [item.provider],
          });
        }
      }
      return merged;
    };

    const mergedAll = mergeWithDedup(scTracks, ytDiscovery.tracks);
    const rankedAll = q ? rankSearchTracks(mergedAll, q) : mergedAll;
    const finalTracks = rankedAll.slice(0, limit);

    const playableCountByProvider: Record<string, number> = {
      soundcloud: scTracks.length,
      youtube: ytDiscovery.tracks.length,
    };

    const providerTelemetry: ProviderSearchTelemetry[] = [];
    for (const outcome of [scOutcome, ytOutcome]) {
      if (!outcome) continue;
      const tel = { ...outcome.telemetry };
      const playableCount = playableCountByProvider[tel.provider] ?? tel.normalizedCount;
      tel.normalizedCount = playableCount;
      const keptForProvider = finalTracks.filter((t) => t.provider === tel.provider).length;
      const dedupedForProvider = rankedAll.filter((t) => t.provider === tel.provider).length;
      tel.deduplicatedCount = dedupedForProvider;
      tel.finalCount = keptForProvider;
      if (tel.status === 'ok' && tel.rawCount > 0 && playableCount === 0) {
        tel.omittedReason = 'preview_only_filtered';
      } else if (tel.status === 'ok' && tel.rawCount > 0 && tel.finalCount === 0 && !tel.omittedReason) {
        tel.omittedReason = 'deduplicated_or_sliced';
      }
      providerTelemetry.push(tel);
    }

    this.logger.debug(
      `[SearchTelemetry] q="${q.slice(0, 48)}" filter=${providerFilter} mode=${options?.mode || 'full'} stats=${JSON.stringify(
        providerTelemetry.map((p) => ({
          p: p.provider,
          s: p.status,
          ms: p.durationMs,
          raw: p.rawCount,
          out: p.finalCount,
        })),
      )}`,
    );

    return {
      tracks: finalTracks,
      playlists: ytDiscovery.playlists || [],
      continuation: ytDiscovery.continuation,
      providerTelemetry,
    };
  }

  private isSameRecording(primary: NormalizedTrack, secondary: NormalizedTrack): boolean {
    const pTitle = normalizeForMatch(primary.title);
    const sTitle = normalizeForMatch(secondary.title);
    if (!pTitle || !sTitle || pTitle !== sTitle) {
      return false;
    }

    // Never merge different versions (remix, live, cover, acoustic, etc.)
    const pMods = extractVersionModifiers(primary.title);
    const sMods = extractVersionModifiers(secondary.title);
    if (pMods.size !== sMods.size) return false;
    for (const mod of pMods) {
      if (!sMods.has(mod)) return false;
    }

    const pArtist = normalizeForMatch(primary.artistName);
    const sArtist = normalizeForMatch(secondary.artistName);
    const artistMatches =
      pArtist === sArtist ||
      (pArtist.length > 2 && sArtist.includes(pArtist)) ||
      (sArtist.length > 2 && pArtist.includes(sArtist));
    if (!artistMatches) {
      return false;
    }

    if (primary.durationMs > 0 && secondary.durationMs > 0) {
      if (Math.abs(primary.durationMs - secondary.durationMs) > 15_000) {
        return false;
      }
    }

    return true;
  }

  /**
   * Discovers related tracks via YouTube Music InnerTube (for autoplay / radio).
   * Never delegates to Audius or mutates explicit user queues.
   */
  public async getRelatedTracks(
    providerId: string,
    externalId: string,
    limit = 12,
  ): Promise<NormalizedTrack[]> {
    if (
      providerId.toLowerCase() !== 'youtube' ||
      !this.youtubeProvider ||
      !this.youtubeProvider.isEnabled()
    ) {
      return [];
    }
    return this.youtubeProvider.getRelatedTracks(externalId, limit);
  }

  /**
   * Dispatches artist search across active discovery providers only.
   */
  public async searchArtists(query: string, limit = 10): Promise<NormalizedArtist[]> {
    const q = (query || '').trim();
    if (!q) return [];

    const enabled = this.getEnabledProviders().filter(
      (p) =>
        ProviderManagerService.DISCOVERY_SEARCH_PROVIDER_IDS.has(p.id) &&
        p.getCapabilities().canSearchArtists &&
        typeof p.searchArtists === 'function',
    );

    const promises = enabled.map(async (p) => {
      try {
        return await p.searchArtists!(q, limit);
      } catch {
        return [];
      }
    });

    const settled = await Promise.allSettled(promises);
    const combined: NormalizedArtist[] = [];
    for (const res of settled) {
      if (res.status === 'fulfilled') combined.push(...res.value);
    }
    return combined.slice(0, limit);
  }

  /**
   * Retrieves track metadata from designated provider.
   */
  public async getTrackDetails(
    providerId: string,
    externalId: string,
  ): Promise<NormalizedTrack | null> {
    const provider = this.getProvider(providerId);
    if (!provider || !provider.isEnabled()) {
      throw new NotFoundException(`Provider "${providerId}" is not available`);
    }

    return provider.getTrackDetails(externalId);
  }

  /**
   * Resolves direct, authorized playable audio source for an external track.
   * Includes Redis stream caching (warm repeat playback) and single-flight in-flight deduplication.
   */
  public async resolvePlayback(
    providerId: string,
    externalId: string,
    opts?: { isFallback?: boolean },
  ): Promise<ResolvedPlaybackSource> {
    if (await this.operationalSwitches?.isVaultOnlyMode()) {
      throw new ServiceUnavailableException(
        'Vault-Only Mode is active: external streaming extraction is temporarily disabled.',
      );
    }

    const policy = await this.getSourcePolicy();
    this.assertAllowedForPlayback(providerId, policy, Boolean(opts?.isFallback));

    const provider = this.getProvider(providerId);
    if (!provider) {
      throw createPlaybackHttpException(HttpStatus.BAD_REQUEST, {
        code: 'PLAYBACK_REQUEST_INVALID',
        message: `Unknown music provider: "${providerId}"`,
        retryable: false,
        provider: providerId,
      });
    }

    if (!provider.isEnabled()) {
      throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'PROVIDER_UNAVAILABLE',
        message: `Music provider "${provider.name}" is currently disabled`,
        retryable: false,
        provider: provider.id,
      });
    }

    const caps = provider.getCapabilities();
    if (!caps.canStream) {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: `Provider "${provider.name}" does not support direct audio playback (search/metadata only)`,
        retryable: false,
        provider: provider.id,
      });
    }

    const cleanProviderId = providerId.toLowerCase();
    const cacheKey = RedisCacheService.getStreamKey(cleanProviderId, externalId);

    // 1. Check Redis / memory stream cache for warm repeated playback (never serve preview-only entries)
    if (this.cache) {
      try {
        const cached = await this.cache.get<ResolvedPlaybackSource>(cacheKey);
        if (cached && cached.uri && !cached.isPreviewOnly) {
          this.logger.log(
            `[ProviderManager] Stream cache hit for ${cleanProviderId}:${externalId} (warm startup)`,
          );
          return cached;
        }
      } catch (err) {
        this.logger.warn(`[ProviderManager] Stream cache lookup error: ${err}`);
      }
    }

    // 2. Single-Flight Deduplication: share existing in-flight promise for concurrent identical requests
    const flightKey = `${cleanProviderId}:${externalId}`;
    const inFlight = this.inFlightResolutions.get(flightKey);
    if (inFlight) {
      this.logger.log(`[ProviderManager] Deduplicating concurrent resolution for ${flightKey}`);
      return inFlight;
    }

    const resolutionPromise = (async () => {
      const startedAt = Date.now();
      try {
        const resolved = await provider.resolvePlayback(externalId);
        if (!resolved || !resolved.uri) {
          this.providerHealth?.recordPlaybackFailure(
            cleanProviderId,
            Date.now() - startedAt,
            'no_playable_source',
          );
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `Failed to resolve playable media source for track "${externalId}" from provider "${provider.name}"`,
            retryable: true,
            provider: cleanProviderId,
          });
        }

        if (resolved.isPreviewOnly) {
          this.providerHealth?.recordPlaybackFailure(
            cleanProviderId,
            Date.now() - startedAt,
            'preview_only',
          );
        } else {
          this.providerHealth?.recordPlaybackSuccess(cleanProviderId, Date.now() - startedAt);
        }

        // Cache full-track resolved stream URL with safe, bounded TTL (never cache preview-only results)
        if (this.cache && !resolved.isPreviewOnly) {
          try {
            let ttlSec = cleanProviderId === 'youtube' ? 120 : 600; // 2 min max for YouTube, 10 min for Audius/Jamendo
            if (resolved.expiresAt) {
              const expSec = resolved.expiresAt > 1e11 ? Math.floor(resolved.expiresAt / 1000) : resolved.expiresAt;
              const remaining = expSec - Math.floor(Date.now() / 1000) - 30;
              if (remaining > 10) {
                ttlSec = Math.min(ttlSec, remaining);
              }
            }
            await this.cache.set(cacheKey, resolved, ttlSec);
          } catch (cacheErr) {
            this.logger.warn(`[ProviderManager] Failed to cache stream for ${flightKey}: ${cacheErr}`);
          }
        }

        return resolved;
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const category = /429|rate.?limit/i.test(errMsg)
          ? 'rate_limited'
          : /preview/i.test(errMsg)
            ? 'preview_only'
            : /timeout/i.test(errMsg)
              ? 'timeout'
              : 'error';
        this.providerHealth?.recordPlaybackFailure(cleanProviderId, Date.now() - startedAt, category);
        if (err instanceof HttpException) {
          throw err;
        }
        throw classifyUpstreamPlaybackError(err, { provider: cleanProviderId });
      } finally {
        this.inFlightResolutions.delete(flightKey);
      }
    })();

    this.inFlightResolutions.set(flightKey, resolutionPromise);
    return resolutionPromise;
  }

  /**
   * Resolves playback for an external track with conservative bidirectional fallback:
   * - soundcloud <-> youtube (only when target provider is enabled by policy & healthy)
   * - Never falls back to Deezer (strictly metadata-only).
   */
  public async resolvePlaybackWithFallback(
    providerId: string,
    externalId: string,
    trackMeta?: { title?: string | null; artistName?: string | null; durationMs?: number | null },
  ): Promise<{
    actualProvider: string;
    actualExternalId: string;
    resolved: ResolvedPlaybackSource;
    fellBack: boolean;
  }> {
    const cleanProvider = (providerId || '').toLowerCase();
    try {
      const resolved = await this.resolvePlayback(cleanProvider, externalId);
      return {
        actualProvider: cleanProvider,
        actualExternalId: externalId,
        resolved,
        fellBack: false,
      };
    } catch (err: unknown) {
      const policy = await this.getSourcePolicy();

      if (cleanProvider === 'deezer') {
        throw err;
      }

      let title = (trackMeta?.title || '').trim();
      let artistName = (trackMeta?.artistName || '').trim();
      let durationMs = trackMeta?.durationMs || 0;

      if (cleanProvider === 'soundcloud') {
        if (!policy.soundcloudEnabled) {
          throw err;
        }
        if (
          policy.youtubeMode === 'off' ||
          !this.youtubeProvider ||
          !this.youtubeProvider.isEnabled() ||
          this.providerHealth?.isCircuitOpen('youtube')
        ) {
          throw err;
        }

        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `SoundCloud resolution failed for "${externalId}" (${msg}); attempting YouTube fallback`,
        );

        if (!title || !artistName) {
          const details = await this.soundcloudProvider?.getTrackDetails(externalId).catch(() => null);
          if (details) {
            title = title || details.title;
            artistName = artistName || details.artistName;
            durationMs = durationMs || details.durationMs;
          }
        }

        if (!title || !artistName) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message:
              'SoundCloud track is preview-only or unavailable, and insufficient metadata exists for YouTube fallback.',
            retryable: false,
            provider: cleanProvider,
          });
        }

        const ytCandidates = await this.youtubeProvider.searchTracks(`${artistName} ${title}`, 8);
        const filteredByDuration =
          durationMs > 31_000
            ? ytCandidates.filter(
                (c) => !c.durationMs || Math.abs(c.durationMs - durationMs) <= 25_000,
              )
            : ytCandidates;

        const match = selectBestYouTubeMatch(artistName, title, filteredByDuration);
        if (!match) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `SoundCloud track "${title}" is unavailable/preview-only and no reliable YouTube match was found.`,
            retryable: false,
            provider: cleanProvider,
          });
        }

        const ytResolved = await this.resolvePlayback('youtube', match.candidate.externalId, {
          isFallback: true,
        });
        if (ytResolved.isPreviewOnly === true) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `Track "${title}" only resolved a preview snippet and has no full-length playable source.`,
            retryable: false,
            provider: cleanProvider,
          });
        }
        return {
          actualProvider: 'youtube',
          actualExternalId: match.candidate.externalId,
          resolved: ytResolved,
          fellBack: true,
        };
      }

      if (cleanProvider === 'youtube') {
        if (policy.youtubeMode === 'off') {
          throw err;
        }
        if (
          !policy.soundcloudEnabled ||
          !this.soundcloudProvider ||
          !this.soundcloudProvider.isEnabled() ||
          this.soundcloudProvider.isCircuitOpen?.() ||
          this.providerHealth?.isCircuitOpen('soundcloud')
        ) {
          throw err;
        }

        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `YouTube resolution failed for "${externalId}" (${msg}); attempting SoundCloud fallback`,
        );

        if (!title || !artistName) {
          const details = await this.youtubeProvider?.getTrackDetails(externalId).catch(() => null);
          if (details) {
            title = title || details.title;
            artistName = artistName || details.artistName;
            durationMs = durationMs || details.durationMs;
          }
        }

        if (!title || !artistName) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message:
              'YouTube track is unavailable, and insufficient metadata exists for SoundCloud fallback.',
            retryable: false,
            provider: cleanProvider,
          });
        }

        const scCandidates = await this.soundcloudProvider.searchTracks(`${artistName} ${title}`, 8);
        const match = this.selectConservativeSoundCloudFallback(
          artistName,
          title,
          durationMs,
          scCandidates,
        );
        if (!match) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `YouTube track "${title}" failed to resolve and no reliable SoundCloud match was found.`,
            retryable: false,
            provider: cleanProvider,
          });
        }

        const scResolved = await this.resolvePlayback('soundcloud', match.externalId, {
          isFallback: true,
        });
        if (scResolved.isPreviewOnly === true) {
          throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
            code: 'NO_PLAYABLE_SOURCE',
            message: `Track "${title}" only resolved a preview snippet on SoundCloud and has no full-length playable source.`,
            retryable: false,
            provider: cleanProvider,
          });
        }

        return {
          actualProvider: 'soundcloud',
          actualExternalId: match.externalId,
          resolved: scResolved,
          fellBack: true,
        };
      }

      throw err;
    }
  }

  private selectConservativeSoundCloudFallback(
    artistName: string,
    title: string,
    durationMs: number,
    candidates: NormalizedTrack[],
  ): NormalizedTrack | null {
    if (!Array.isArray(candidates) || candidates.length === 0) return null;
    const normTargetTitle = normalizeForMatch(title);
    const normTargetArtist = normalizeForMatch(artistName);
    if (!normTargetTitle || !normTargetArtist) return null;
    const targetMods = extractVersionModifiers(title);

    const eligible: NormalizedTrack[] = [];
    for (const c of candidates) {
      if (!c || !c.externalId || !c.isPlayable || isPreviewOnlyTrack(c)) continue;
      if (c.durationMs > 0 && c.durationMs < 32_000) continue;
      if (durationMs > 31_000 && c.durationMs > 0 && Math.abs(c.durationMs - durationMs) > 15_000) {
        continue;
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
      if (!modMismatch) {
        for (const m of targetMods) {
          if (!candMods.has(m)) {
            modMismatch = true;
            break;
          }
        }
      }
      if (modMismatch) continue;

      const combinedNorm = normalizeForMatch(`${c.artistName || ''} ${c.title || ''}`);
      if (!combinedNorm.includes(normTargetArtist)) continue;
      const candTitleNorm = normalizeForMatch(c.title || '');
      if (!candTitleNorm.includes(normTargetTitle) && !normTargetTitle.includes(candTitleNorm)) {
        continue;
      }
      eligible.push(c);
    }

    if (eligible.length === 0) return null;
    const ranked = rankSearchTracks(eligible, `${artistName} ${title}`);
    return ranked[0] ?? eligible[0];
  }
}
