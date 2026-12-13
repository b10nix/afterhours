/**
 * YouTube Music Provider Adapter
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Implements IMusicProvider using yt-dlp subprocess runner with:
 * - PO token sidecar integration
 * - Multiple cookie files with controlled failover
 * - Strict SSRF validation on all extracted URLs (*.googlevideo.com, *.youtube.com)
 * - Dynamic Redis caching for search, metadata, and short-lived stream URLs
 * - Fault tolerance (never throws on search failure to preserve multi-provider resilience)
 */

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveConservativeArtistTitle } from '../../common/title-cleaner';
import { RedisCacheService } from '../cache/redis-cache.service';
import {
  ExternalDiscoveryResponse,
  IMusicProvider,
  NormalizedTrack,
  ProviderCapabilities,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';
import { UrlValidator } from '../security/url-validator';
import {
  classifyYtdlpError,
  YtdlpClassifiedError,
  YtdlpErrorCategory,
} from '../youtube/ytdlp-error.types';
import { YtdlpRunnerService } from '../youtube/ytdlp-runner.service';
import { YouTubeInnertubeService } from '../youtube/youtube-innertube.service';
import { createPlaybackHttpException } from '../../rooms/playback-error.util';

export const ALLOWED_YOUTUBE_HOSTS = [
  '.googlevideo.com',
  '.youtube.com',
  '.ytimg.com',
  '.ggpht.com',
];

interface YtdlpJsonDump {
  id?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url: string }>;
  url?: string;
  http_headers?: Record<string, string>;
  abr?: number;
  is_live?: boolean;
}

@Injectable()
export class YouTubeProvider implements IMusicProvider {
  public readonly id = 'youtube';
  public readonly name = 'YouTube';

  private readonly logger = new Logger(YouTubeProvider.name);
  private readonly enabled: boolean;
  private readonly searchCacheTtlSec: number;
  private readonly metadataCacheTtlSec: number;
  private readonly resolvedUrlTtlMaxSec: number;
  private readonly inFlightPlayback = new Map<string, Promise<ResolvedPlaybackSource | null>>();

  constructor(
    private readonly configService: ConfigService,
    private readonly runner: YtdlpRunnerService,
    private readonly cache: RedisCacheService,
    @Optional() private readonly innertube?: YouTubeInnertubeService,
  ) {
    this.enabled = this.configService.get<boolean>('youtube.enabled', true);
    this.searchCacheTtlSec = this.configService.get<number>(
      'youtube.searchCacheTtlSec',
      300,
    );
    this.metadataCacheTtlSec = this.configService.get<number>(
      'youtube.metadataCacheTtlSec',
      900,
    );
    this.resolvedUrlTtlMaxSec = this.configService.get<number>(
      'youtube.resolvedUrlTtlMaxSec',
      120,
    );
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getCapabilities(): ProviderCapabilities {
    return {
      canSearchTracks: true,
      canSearchArtists: false,
      canSearchAlbums: false,
      canGetTrackDetails: true,
      canStream: true,
      canSeek: true,
      requiresAuth: false,
    };
  }

  /**
   * Searches YouTube using InnerTube API (fast music-ranked search, no yt-dlp subprocess).
   */
  public async searchTracks(query: string, limit = 20): Promise<NormalizedTrack[]> {
    if (!this.isEnabled()) return [];
    const q = (query || '').trim();
    if (!q) return [];

    if (this.innertube) {
      const discovery = await this.innertube.searchDiscovery(q, limit);
      return discovery.tracks;
    }

    const cacheKey = RedisCacheService.getSearchKey(this.id, q, limit);
    const cached = await this.cache.get<NormalizedTrack[]>(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const args = [
        `ytsearch${limit}:${q}`,
        '--dump-json',
        '--flat-playlist',
        '--no-warnings',
        '--ignore-errors',
        '--skip-download',
      ];

      const stdout = await this.runner.execute(args, {
        timeoutMs: 25000,
        fallbackTimeoutMs: 20000,
      });
      if (!stdout || !stdout.trim()) {
        await this.cache.set(cacheKey, [], this.searchCacheTtlSec);
        return [];
      }

      const lines = stdout.trim().split(/\r?\n/);
      const tracks: NormalizedTrack[] = [];

      for (const line of lines) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const entry = JSON.parse(line) as YtdlpJsonDump;
          const id = entry.id;
          const title = entry.title || '';
          if (!id || title === '[Private video]' || title === '[Deleted video]' || entry.is_live) {
            continue;
          }

          const durationSec = entry.duration || 0;
          // Filter out tracks shorter than 5 seconds or longer than 3 hours
          if (durationSec > 0 && (durationSec < 5 || durationSec > 10800)) {
            continue;
          }

          const rawChannel = entry.uploader || entry.channel || 'YouTube Creator';
          const cleaned = resolveConservativeArtistTitle({
            title,
            artistName: rawChannel,
            uploaderName: rawChannel,
            provider: this.id,
          });
          const artworkUrl = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

          tracks.push({
            id: `youtube:${id}`,
            provider: this.id,
            externalId: id,
            title: cleaned.title,
            artistName: cleaned.artistName,
            ...(rawChannel !== cleaned.artistName
              ? { uploaderName: rawChannel, artists: cleaned.artists }
              : {}),
            durationMs: Math.round(durationSec * 1000),
            artworkUrl,
            sourceAttribution: 'YouTube',
            isPlayable: true,
            isAvailable: true,
            playbackCapabilities: {
              streamType: 'direct_url',
              seekable: true,
            },
          });
        } catch {
          // Skip corrupt JSON line
        }
      }

      const results = tracks.slice(0, limit);
      await this.cache.set(cacheKey, results, this.searchCacheTtlSec);
      for (const t of results) {
        const metaKey = RedisCacheService.getMetadataKey(this.id, t.externalId);
        void this.cache.set(metaKey, t, this.metadataCacheTtlSec).catch(() => {});
      }
      return results;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`YouTube search failed for "${q}": ${msg}`);
      // Return empty array to isolate failure from other providers
      return [];
    }
  }

  /**
   * Searches YouTube tracks + playlists with InnerTube continuation support.
   */
  public async searchDiscovery(
    query: string,
    limit = 20,
    continuation?: string,
  ): Promise<ExternalDiscoveryResponse> {
    if (!this.isEnabled()) return { tracks: [], playlists: [] };
    if (this.innertube) {
      return this.innertube.searchDiscovery(query, limit, continuation);
    }
    const tracks = continuation ? [] : await this.searchTracks(query, limit);
    return { tracks, playlists: [] };
  }

  /**
   * Returns related YouTube Music tracks for radio / autoplay discovery.
   */
  public async getRelatedTracks(externalId: string, limit = 12): Promise<NormalizedTrack[]> {
    if (!this.isEnabled() || !this.innertube) return [];
    return this.innertube.getRelatedTracks(externalId, limit);
  }

  public isRadioCircuitOpen(): boolean {
    if (!this.innertube) return false;
    return this.innertube.getRadioCircuitStatus().state === 'open';
  }

  /**
   * Retrieves detailed metadata for a video ID.
   */
  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    if (!this.isEnabled()) return null;
    const cleanId = (externalId || '').trim();
    if (!cleanId) return null;

    const cacheKey = RedisCacheService.getMetadataKey(this.id, cleanId);
    const cached = await this.cache.get<NormalizedTrack>(cacheKey);
    if (cached) {
      return cached;
    }

    if (this.innertube) {
      const seedTrack: NormalizedTrack = {
        id: `youtube:${cleanId}`,
        provider: this.id,
        externalId: cleanId,
        title: '',
        artistName: '',
        durationMs: 0,
        artworkUrl: `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url', seekable: true },
      };
      const enriched = await this.innertube.enrichTrackMetadata(seedTrack);
      if (enriched.title && enriched.durationMs > 0) {
        await this.cache.set(cacheKey, enriched, this.metadataCacheTtlSec);
        return enriched;
      }
    }

    try {
      const args = [
        `https://www.youtube.com/watch?v=${cleanId}`,
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '--no-playlist',
        '--dump-json',
        '--no-warnings',
        '--skip-download',
      ];

      const stdout = await this.runner.execute(args, {
        timeoutMs: 25000,
        fallbackTimeoutMs: 20000,
      });
      const entry = JSON.parse(stdout) as YtdlpJsonDump;

      const durationSec = entry.duration || 0;
      const rawChannel = entry.uploader || entry.channel || 'YouTube Creator';
      const cleaned = resolveConservativeArtistTitle({
        title: entry.title || 'Untitled Track',
        artistName: rawChannel,
        uploaderName: rawChannel,
        provider: this.id,
      });
      const track: NormalizedTrack = {
        id: `youtube:${cleanId}`,
        provider: this.id,
        externalId: cleanId,
        title: cleaned.title,
        artistName: cleaned.artistName,
        ...(rawChannel !== cleaned.artistName
          ? { uploaderName: rawChannel, artists: cleaned.artists }
          : {}),
        durationMs: Math.round(durationSec * 1000),
        artworkUrl: entry.thumbnail || `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: {
          streamType: 'direct_url',
          seekable: true,
        },
      };

      await this.cache.set(cacheKey, track, this.metadataCacheTtlSec);

      // Pre-seed stream cache if entry already contains resolved stream URL
      const rawStreamUrl = entry.url;
      if (rawStreamUrl) {
        try {
          await UrlValidator.validateUrl(rawStreamUrl, ALLOWED_YOUTUBE_HOSTS);
          let ttlSec = this.resolvedUrlTtlMaxSec;
          const parsedUrl = new URL(rawStreamUrl);
          const expireParam = parsedUrl.searchParams.get('expire');
          if (expireParam) {
            const expireTimestamp = parseInt(expireParam, 10);
            if (!isNaN(expireTimestamp)) {
              const remainingSec = expireTimestamp - Math.floor(Date.now() / 1000);
              ttlSec = Math.max(10, Math.min(this.resolvedUrlTtlMaxSec, remainingSec - 30));
            }
          }
          const streamSource: ResolvedPlaybackSource = {
            sourceType: 'url',
            uri: rawStreamUrl,
            headers: entry.http_headers || undefined,
            seekable: true,
            durationMs: Math.round(durationSec * 1000),
            expiresAt: expireParam ? parseInt(expireParam, 10) : undefined,
          };
          const streamKey = RedisCacheService.getStreamKey(this.id, cleanId);
          await this.cache.set(streamKey, streamSource, ttlSec);
        } catch {
          // Ignore pre-seed error
        }
      }

      return track;
    } catch (err: unknown) {
      if (err instanceof HttpException) {
        throw err;
      }
      const classified = err instanceof YtdlpClassifiedError ? err : classifyYtdlpError(err);
      this.logger.warn(
        `Failed to get YouTube track details for "${cleanId}": [${classified.category}] ${classified.message}`,
      );

      if (classified.category === YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED) {
        throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
          code: 'PROVIDER_UNAVAILABLE',
          message: `Content verification challenge required by platform for track "${cleanId}".`,
          retryable: true,
          provider: 'youtube',
        });
      }
      if (classified.category === YtdlpErrorCategory.AGE_RESTRICTED) {
        throw createPlaybackHttpException(HttpStatus.FORBIDDEN, {
          code: 'SOURCE_UNAVAILABLE',
          message: `Track "${cleanId}" is age-restricted and requires authenticated account access.`,
          retryable: false,
          provider: 'youtube',
        });
      }
      if (classified.category === YtdlpErrorCategory.CONTENT_UNAVAILABLE) {
        return null;
      }
      if (
        classified.category === YtdlpErrorCategory.NETWORK_TIMEOUT ||
        classified.category === YtdlpErrorCategory.NETWORK_CONNECTION_FAILED
      ) {
        throw createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'NETWORK_ERROR',
          message: classified.consumerMessage || `Network error while resolving track "${cleanId}".`,
          retryable: true,
          provider: 'youtube',
        });
      }
      throw createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
        code: 'SOURCE_UNAVAILABLE',
        message: classified.consumerMessage || `Failed to process track "${cleanId}".`,
        retryable: true,
        provider: 'youtube',
      });
    }
  }

  /**
   * Resolves a fresh, authorized direct audio streaming URL.
   * Enforces SSRF validation, header preservation, and conservative Redis caching.
   */
  public async resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource | null> {
    if (!this.isEnabled()) return null;
    const cleanId = (externalId || '').trim();
    if (!cleanId) return null;

    const existingFlight = this.inFlightPlayback.get(cleanId);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = this.resolvePlaybackInternal(cleanId).finally(() => {
      this.inFlightPlayback.delete(cleanId);
    });
    this.inFlightPlayback.set(cleanId, promise);
    return promise;
  }

  private async resolvePlaybackInternal(cleanId: string): Promise<ResolvedPlaybackSource | null> {

    const cacheKey = RedisCacheService.getStreamKey(this.id, cleanId);
    const cached = await this.cache.get<ResolvedPlaybackSource>(cacheKey);
    if (cached && cached.uri) {
      let isExpired = false;
      try {
        const parsed = new URL(cached.uri);
        const exp = parsed.searchParams.get('expire');
        if (exp) {
          const expSec = parseInt(exp, 10);
          if (!isNaN(expSec) && expSec <= Math.floor(Date.now() / 1000) + 15) {
            isExpired = true;
          }
        }
      } catch {
        isExpired = true;
      }

      if (isExpired || (cached.expiresAt && cached.expiresAt <= Math.floor(Date.now() / 1000) + 15)) {
        await this.cache.del(cacheKey);
      } else {
        // Re-verify cached URL hostname and IP before reuse
        try {
          await UrlValidator.validateUrl(cached.uri, ALLOWED_YOUTUBE_HOSTS);
          return cached;
        } catch {
          // If cached URL failed re-validation, evict and resolve fresh
          await this.cache.del(cacheKey);
        }
      }
    }

    try {
      const args = [
        `https://www.youtube.com/watch?v=${cleanId}`,
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '--no-playlist',
        '--dump-json',
        '--no-warnings',
        '--skip-download',
      ];

      const stdout = await this.runner.execute(args, {
        timeoutMs: 25000,
        fallbackTimeoutMs: 20000,
      });
      const entry = JSON.parse(stdout) as YtdlpJsonDump;

      const rawStreamUrl = entry.url;
      if (!rawStreamUrl) {
        throw new Error('yt-dlp did not return an audio stream URL');
      }

      // Enforce strict SSRF check on extracted Googlevideo URL
      await UrlValidator.validateUrl(rawStreamUrl, ALLOWED_YOUTUBE_HOSTS);

      // Calculate conservative cache TTL based on expire parameter
      let ttlSec = this.resolvedUrlTtlMaxSec;
      try {
        const parsedUrl = new URL(rawStreamUrl);
        const expireParam = parsedUrl.searchParams.get('expire');
        if (expireParam) {
          const expireTimestamp = parseInt(expireParam, 10);
          if (!isNaN(expireTimestamp)) {
            const nowSec = Math.floor(Date.now() / 1000);
            const remaining = expireTimestamp - nowSec - 30; // Expire 30s before platform expiry
            if (remaining > 10) {
              ttlSec = Math.min(remaining, this.resolvedUrlTtlMaxSec);
            }
          }
        }
      } catch {}

      // Preserve necessary request headers returned by yt-dlp (e.g. User-Agent)
      const sanitizedHeaders: Record<string, string> = {};
      if (entry.http_headers) {
        for (const [key, value] of Object.entries(entry.http_headers)) {
          // Never forward or cache sensitive auth/cookie headers
          if (/cookie|authorization|token/i.test(key)) continue;
          sanitizedHeaders[key] = value;
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const resolved: ResolvedPlaybackSource = {
        sourceType: 'url',
        uri: rawStreamUrl,
        bitrateKbps: Math.round(entry.abr || 128),
        seekable: true,
        durationMs: Math.round((entry.duration || 0) * 1000),
        headers: sanitizedHeaders,
        expiresAt: nowSec + ttlSec,
      };

      await this.cache.set(cacheKey, resolved, ttlSec);
      return resolved;
    } catch (err: unknown) {
      if (err instanceof HttpException) {
        throw err;
      }
      const classified = err instanceof YtdlpClassifiedError ? err : classifyYtdlpError(err);
      this.logger.warn(
        `Failed to resolve YouTube audio stream for "${cleanId}": [${classified.category}] ${classified.message}`,
      );

      if (classified.category === YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED) {
        throw createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
          code: 'PROVIDER_UNAVAILABLE',
          message: `Content verification challenge required by platform for track "${cleanId}".`,
          retryable: true,
          provider: 'youtube',
        });
      }
      if (classified.category === YtdlpErrorCategory.AGE_RESTRICTED) {
        throw createPlaybackHttpException(HttpStatus.FORBIDDEN, {
          code: 'SOURCE_UNAVAILABLE',
          message: `Track "${cleanId}" is age-restricted and requires authenticated account access.`,
          retryable: false,
          provider: 'youtube',
        });
      }
      if (classified.category === YtdlpErrorCategory.CONTENT_UNAVAILABLE) {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'SOURCE_UNAVAILABLE',
          message: classified.consumerMessage || `Track "${cleanId}" is unavailable on YouTube.`,
          retryable: false,
          provider: 'youtube',
        });
      }
      if (
        classified.category === YtdlpErrorCategory.NETWORK_TIMEOUT ||
        classified.category === YtdlpErrorCategory.NETWORK_CONNECTION_FAILED
      ) {
        throw createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'NETWORK_ERROR',
          message: classified.consumerMessage || `Network error while resolving track "${cleanId}".`,
          retryable: true,
          provider: 'youtube',
        });
      }
      throw createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
        code: 'SOURCE_UNAVAILABLE',
        message: classified.consumerMessage || `Failed to extract media for track "${cleanId}".`,
        retryable: true,
        provider: 'youtube',
      });
    }
  }
}
