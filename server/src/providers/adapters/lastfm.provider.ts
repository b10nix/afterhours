import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from '../cache/redis-cache.service';

export interface LastFmSimilarTrack {
  artistName: string;
  trackName: string;
  url: string;
  matchScore: number;
  mbid: string | null;
}

export interface LastFmChartTrack {
  rank: number;
  artistName: string;
  trackName: string;
  url: string;
  listeners: number | null;
  playcount: number | null;
  mbid: string | null;
}

export interface LastFmTagAlbum {
  rank: number;
  albumName: string;
  artistName: string;
  url: string;
  mbid: string | null;
  tag: string;
}

export class LastFmProviderError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'NOT_CONFIGURED'
      | 'INVALID_KEY'
      | 'RATE_LIMITED'
      | 'TIMEOUT'
      | 'UPSTREAM_ERROR',
  ) {
    super(message);
    this.name = 'LastFmProviderError';
  }
}

interface LocalCacheEntry<T> {
  data: T;
  expiresAt: number;
}

const LASTFM_API_ROOT = 'https://ws.audioscrobbler.com/2.0/';
const DEFAULT_TIMEOUT_MS = 8000;
const SIMILAR_CACHE_TTL_SEC = 1800; // 30 minutes
const CHART_CACHE_TTL_SEC = 3600; // 1 hour
const MIN_REQUEST_INTERVAL_MS = 220; // <= ~4.5 req/s to stay well within Last.fm limits
const INVALID_KEY_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour circuit breaker for invalid/suspended keys

@Injectable()
export class LastFmProvider {
  private readonly logger = new Logger(LastFmProvider.name);
  private readonly localCache = new Map<string, LocalCacheEntry<unknown>>();
  private lastRequestAtMs = 0;
  private invalidKeyUntilMs = 0;

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly redisCache?: RedisCacheService,
  ) {}

  public isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  private getApiKey(): string | undefined {
    const fromConfig = this.configService.get<string>('lastfm.apiKey');
    const raw = (fromConfig ?? process.env.LASTFM_API_KEY ?? '').trim();
    return raw && !raw.startsWith('placeholder') ? raw : undefined;
  }

  private getUserAgent(): string {
    return (
      this.configService.get<string>('lastfm.userAgent') ||
      'Afterhours/2.0 (server-discovery)'
    );
  }

  private async getCached<T>(key: string): Promise<T | null> {
    const local = this.localCache.get(key);
    if (local && local.expiresAt > Date.now()) {
      return local.data as T;
    }
    if (this.redisCache) {
      const fromRedis = await this.redisCache.get<T>(key).catch(() => null);
      if (fromRedis !== null) {
        this.localCache.set(key, {
          data: fromRedis,
          expiresAt: Date.now() + 5 * 60 * 1000,
        });
        return fromRedis;
      }
    }
    return null;
  }

  private async setCached<T>(key: string, data: T, ttlSec: number): Promise<void> {
    this.localCache.set(key, {
      data,
      expiresAt: Date.now() + ttlSec * 1000,
    });
    if (this.redisCache) {
      await this.redisCache.set(key, data, ttlSec).catch(() => {});
    }
  }

  private async requestJson(params: Record<string, string>): Promise<any> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new LastFmProviderError(
        'Last.fm API key (LASTFM_API_KEY) is not configured on the server.',
        'NOT_CONFIGURED',
      );
    }

    if (Date.now() < this.invalidKeyUntilMs) {
      throw new LastFmProviderError(
        'Last.fm requests temporarily suppressed due to invalid or suspended API key.',
        'INVALID_KEY',
      );
    }

    // Gentle pacing to respect Last.fm API rate limits
    const elapsed = Date.now() - this.lastRequestAtMs;
    if (elapsed < MIN_REQUEST_INTERVAL_MS) {
      await new Promise((resolve) =>
        setTimeout(resolve, MIN_REQUEST_INTERVAL_MS - elapsed),
      );
    }
    this.lastRequestAtMs = Date.now();

    const searchParams = new URLSearchParams({
      ...params,
      api_key: apiKey,
      format: 'json',
    });
    const url = `${LASTFM_API_ROOT}?${searchParams.toString()}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': this.getUserAgent(),
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (res.status === 429) {
        throw new LastFmProviderError(
          'Last.fm API rate limit exceeded. Please try again shortly.',
          'RATE_LIMITED',
        );
      }

      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const apiErrCode = Number(json?.error);
        if (apiErrCode === 10 || apiErrCode === 26 || res.status === 401 || res.status === 403) {
          this.invalidKeyUntilMs = Date.now() + INVALID_KEY_COOLDOWN_MS;
          this.logger.warn('Last.fm API key is invalid or suspended; suppressing Last.fm calls for 60 minutes.');
          throw new LastFmProviderError(
            'Last.fm API key is invalid or suspended.',
            'INVALID_KEY',
          );
        }
        if (apiErrCode === 29) {
          throw new LastFmProviderError(
            'Last.fm API rate limit exceeded.',
            'RATE_LIMITED',
          );
        }
        throw new LastFmProviderError(
          json?.message || `Last.fm request failed with HTTP ${res.status}`,
          'UPSTREAM_ERROR',
        );
      }

      if (json && typeof json.error === 'number') {
        if (json.error === 10 || json.error === 26) {
          this.invalidKeyUntilMs = Date.now() + INVALID_KEY_COOLDOWN_MS;
          this.logger.warn('Last.fm API key is invalid or suspended; suppressing Last.fm calls for 60 minutes.');
          throw new LastFmProviderError(
            json.message || 'Last.fm API key is invalid.',
            'INVALID_KEY',
          );
        }
        if (json.error === 29) {
          throw new LastFmProviderError(
            json.message || 'Last.fm API rate limit exceeded.',
            'RATE_LIMITED',
          );
        }
        throw new LastFmProviderError(
          json.message || `Last.fm API error ${json.error}`,
          'UPSTREAM_ERROR',
        );
      }

      return json;
    } catch (err: any) {
      if (err instanceof LastFmProviderError) {
        throw err;
      }
      if (err?.name === 'AbortError') {
        throw new LastFmProviderError(
          'Last.fm API request timed out.',
          'TIMEOUT',
        );
      }
      throw new LastFmProviderError(
        err?.message || 'Last.fm API request failed.',
        'UPSTREAM_ERROR',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Documented method: track.getSimilar
   * Returns similar tracks sorted by matchScore DESC. Never returns Last.fm image URLs.
   */
  public async getSimilarTracks(
    artist: string,
    track: string,
    limit = 15,
  ): Promise<LastFmSimilarTrack[]> {
    const cleanArtist = (artist || '').trim();
    const cleanTrack = (track || '').trim();
    if (!cleanArtist || !cleanTrack) return [];

    const clampedLimit = Math.min(Math.max(limit, 1), 50);
    const cacheKey = `lastfm:similar:${cleanArtist.toLowerCase()}:${cleanTrack.toLowerCase()}:${clampedLimit}`;
    const cached = await this.getCached<LastFmSimilarTrack[]>(cacheKey);
    if (cached) return cached;

    const json = await this.requestJson({
      method: 'track.getSimilar',
      artist: cleanArtist,
      track: cleanTrack,
      autocorrect: '1',
      limit: String(clampedLimit),
    });

    const rawList = Array.isArray(json?.similartracks?.track)
      ? json.similartracks.track
      : json?.similartracks?.track
        ? [json.similartracks.track]
        : [];

    const parsed: LastFmSimilarTrack[] = rawList
      .map((item: any): LastFmSimilarTrack | null => {
        const trackName = typeof item?.name === 'string' ? item.name.trim() : '';
        const artistName =
          typeof item?.artist?.name === 'string'
            ? item.artist.name.trim()
            : typeof item?.artist === 'string'
              ? item.artist.trim()
              : '';
        const url = typeof item?.url === 'string' ? item.url.trim() : '';
        const score = Number(item?.match);
        if (!trackName || !artistName) return null;
        return {
          artistName,
          trackName,
          url,
          matchScore: Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0,
          mbid: typeof item?.mbid === 'string' && item.mbid.trim() ? item.mbid.trim() : null,
        };
      })
      .filter((x: LastFmSimilarTrack | null): x is LastFmSimilarTrack => Boolean(x))
      .sort((a: LastFmSimilarTrack, b: LastFmSimilarTrack) => b.matchScore - a.matchScore);

    await this.setCached(cacheKey, parsed, SIMILAR_CACHE_TTL_SEC);
    return parsed;
  }

  /**
   * Documented method: chart.getTopTracks (global top tracks).
   * Never returns Last.fm image URLs.
   */
  public async getGlobalTopTracks(
    limit = 20,
    options?: { bypassCache?: boolean; ttlSec?: number },
  ): Promise<LastFmChartTrack[]> {
    const clampedLimit = Math.min(Math.max(limit, 1), 50);
    const cacheKey = `lastfm:chart:toptracks:${clampedLimit}`;
    if (!options?.bypassCache) {
      const cached = await this.getCached<LastFmChartTrack[]>(cacheKey);
      if (cached) return cached;
    }

    const json = await this.requestJson({
      method: 'chart.getTopTracks',
      limit: String(clampedLimit),
    });

    const rawList = Array.isArray(json?.tracks?.track) ? json.tracks.track : [];
    const parsed = this.parseChartTracks(rawList);
    await this.setCached(cacheKey, parsed, options?.ttlSec ?? CHART_CACHE_TTL_SEC);
    return parsed;
  }

  /**
   * Documented method: geo.getTopTracks (country-specific top tracks).
   * Never returns Last.fm image URLs.
   */
  public async getCountryTopTracks(
    country: string,
    limit = 20,
    options?: { bypassCache?: boolean; ttlSec?: number },
  ): Promise<LastFmChartTrack[]> {
    const cleanCountry = (country || 'United States').trim();
    const clampedLimit = Math.min(Math.max(limit, 1), 50);
    const cacheKey = `lastfm:geo:toptracks:${cleanCountry.toLowerCase()}:${clampedLimit}`;
    if (!options?.bypassCache) {
      const cached = await this.getCached<LastFmChartTrack[]>(cacheKey);
      if (cached) return cached;
    }

    const json = await this.requestJson({
      method: 'geo.getTopTracks',
      country: cleanCountry,
      limit: String(clampedLimit),
    });

    const rawList = Array.isArray(json?.tracks?.track) ? json.tracks.track : [];
    const parsed = this.parseChartTracks(rawList);
    await this.setCached(cacheKey, parsed, options?.ttlSec ?? CHART_CACHE_TTL_SEC);
    return parsed;
  }

  /**
   * Documented method: tag.getTopAlbums (popular albums for a specific tag).
   * Never invents chart.getTopAlbums and never returns Last.fm image URLs.
   */
  public async getTagTopAlbums(
    tag: string,
    limit = 12,
    options?: { bypassCache?: boolean; ttlSec?: number },
  ): Promise<LastFmTagAlbum[]> {
    const cleanTag = (tag || '').trim().toLowerCase();
    if (!cleanTag) return [];

    const clampedLimit = Math.min(Math.max(limit, 1), 40);
    const cacheKey = `lastfm:tag:topalbums:${cleanTag}:${clampedLimit}`;
    if (!options?.bypassCache) {
      const cached = await this.getCached<LastFmTagAlbum[]>(cacheKey);
      if (cached) return cached;
    }

    const json = await this.requestJson({
      method: 'tag.getTopAlbums',
      tag: cleanTag,
      limit: String(clampedLimit),
    });

    const rawList = Array.isArray(json?.albums?.album) ? json.albums.album : [];
    const parsed: LastFmTagAlbum[] = rawList
      .map((item: any, idx: number): LastFmTagAlbum | null => {
        const albumName = typeof item?.name === 'string' ? item.name.trim() : '';
        const artistName =
          typeof item?.artist?.name === 'string'
            ? item.artist.name.trim()
            : typeof item?.artist === 'string'
              ? item.artist.trim()
              : '';
        const url = typeof item?.url === 'string' ? item.url.trim() : '';
        if (!albumName || !artistName) return null;
        const rankRaw = Number(item?.['@attr']?.rank);
        return {
          rank: Number.isFinite(rankRaw) && rankRaw > 0 ? rankRaw : idx + 1,
          albumName,
          artistName,
          url,
          mbid: typeof item?.mbid === 'string' && item.mbid.trim() ? item.mbid.trim() : null,
          tag: cleanTag,
        };
      })
      .filter((x: LastFmTagAlbum | null): x is LastFmTagAlbum => Boolean(x));

    await this.setCached(cacheKey, parsed, options?.ttlSec ?? CHART_CACHE_TTL_SEC);
    return parsed;
  }

  private parseChartTracks(rawList: any[]): LastFmChartTrack[] {
    return rawList
      .map((item: any, idx: number): LastFmChartTrack | null => {
        const trackName = typeof item?.name === 'string' ? item.name.trim() : '';
        const artistName =
          typeof item?.artist?.name === 'string'
            ? item.artist.name.trim()
            : typeof item?.artist === 'string'
              ? item.artist.trim()
              : '';
        const url = typeof item?.url === 'string' ? item.url.trim() : '';
        if (!trackName || !artistName) return null;
        const listeners = Number(item?.listeners);
        const playcount = Number(item?.playcount);
        const rankRaw = Number(item?.['@attr']?.rank);
        return {
          rank: Number.isFinite(rankRaw) && rankRaw > 0 ? rankRaw : idx + 1,
          artistName,
          trackName,
          url,
          listeners: Number.isFinite(listeners) ? listeners : null,
          playcount: Number.isFinite(playcount) ? playcount : null,
          mbid: typeof item?.mbid === 'string' && item.mbid.trim() ? item.mbid.trim() : null,
        };
      })
      .filter((x: LastFmChartTrack | null): x is LastFmChartTrack => Boolean(x));
  }
}
