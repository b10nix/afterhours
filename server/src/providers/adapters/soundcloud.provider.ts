import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { resolveConservativeArtistTitle } from '../../common/title-cleaner';
import { detectAudioContainerFromFile } from '../../storage/http-range.util';
import {
  evaluateSearchTrackMatch,
  extractDetailedVersionModifiers,
  isPreviewOnlyTrack,
  normalizeSearchText,
  parseSearchQuery,
} from '../search-relevance.util';
import { RedisCacheService } from '../cache/redis-cache.service';
import {
  IMusicProvider,
  NormalizedTrack,
  ProviderCapabilities,
  ProviderSearchStatus,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';
import { UrlValidator } from '../security/url-validator';
import {
  buildSoundCloudTrackUrl,
  extractSoundCloudExternalId,
  isSoundCloudHlsFormat,
  isSoundCloudPreview,
  parseSoundCloudJsonLines,
  selectBestSoundCloudFormatDetails,
  SoundCloudRawMetadata,
} from './soundcloud-preview.util';

const execFileAsync = promisify(execFile);

const SOUNDCLOUD_ALLOWED_CDN_SUFFIXES = [
  '.soundcloud.com',
  '.sndcdn.com',
  '.akamaized.net',
  '.cloudfront.net',
  '.fastly.net',
];

const DEFAULT_SOUNDCLOUD_MAX_TRACK_BYTES = 100 * 1024 * 1024;
const SOUNDCLOUD_DOWNLOAD_CONNECT_TIMEOUT_MS = 15_000;
const SOUNDCLOUD_DOWNLOAD_TOTAL_TIMEOUT_MS = 90_000;
const SOUNDCLOUD_HLS_REMUX_TIMEOUT_MS = 90_000;
const SOUNDCLOUD_MAX_REDIRECTS = 5;

export class SoundCloudPreviewOnlyError extends Error {
  constructor(message = 'SoundCloud track is preview-only (SNIP or <=31s)') {
    super(message);
    this.name = 'SoundCloudPreviewOnlyError';
  }
}

export class SoundCloudRateLimitError extends Error {
  constructor(message = 'SoundCloud rate limit reached') {
    super(message);
    this.name = 'SoundCloudRateLimitError';
  }
}

export type SoundCloudDownloadErrorCode =
  | 'invalid_url'
  | 'expired_url'
  | 'http_error'
  | 'size_exceeded'
  | 'timeout'
  | 'hls_remux_failed'
  | 'invalid_container';

export class SoundCloudDownloadError extends Error {
  constructor(
    public readonly code: SoundCloudDownloadErrorCode,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'SoundCloudDownloadError';
  }
}

@Injectable()
export class SoundCloudProvider implements IMusicProvider {
  public readonly id = 'soundcloud';
  public readonly name = 'SoundCloud';
  private readonly logger = new Logger(SoundCloudProvider.name);

  private readonly enabled: boolean;
  private readonly ytdlpPath: string;
  private cookiesFile: string;
  private readonly searchTimeoutMs: number;
  private readonly resolveTimeoutMs: number;
  private readonly maxConcurrent: number;
  private readonly searchCacheTtlSec: number;

  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];
  private readonly inFlightSearches = new Map<string, Promise<NormalizedTrack[]>>();
  private consecutiveRateLimits = 0;
  private circuitOpenUntilMs = 0;

  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {
    this.enabled = this.configService?.get<boolean>('soundcloud.enabled', true) ?? true;
    this.ytdlpPath =
      this.configService?.get<string>('soundcloud.ytdlpPath') ||
      this.configService?.get<string>('ytdlp.path') ||
      this.configService?.get<string>('youtube.ytdlpPath') ||
      'yt-dlp';
    const dataDir = this.configService?.get<string>('storage.dataDir', '/app/data') || '/app/data';
    const managedCookiePath = path.join(dataDir, 'secrets', 'sc_cookies.txt');
    const configuredCookiePath =
      this.configService?.get<string>('soundcloud.cookiesFile', '/run/secrets/sc_cookies.txt') ||
      '/run/secrets/sc_cookies.txt';
    this.cookiesFile = fs.existsSync(managedCookiePath)
      ? managedCookiePath
      : configuredCookiePath;
    this.searchTimeoutMs =
      this.configService?.get<number>('soundcloud.searchTimeoutMs', 12000) ?? 12000;
    this.resolveTimeoutMs =
      this.configService?.get<number>('soundcloud.resolveTimeoutMs', 15000) ?? 15000;
    this.maxConcurrent = Math.max(
      1,
      this.configService?.get<number>('soundcloud.maxConcurrent', 2) ?? 2,
    );
    this.searchCacheTtlSec =
      this.configService?.get<number>('soundcloud.searchCacheTtlSec', 300) ?? 300;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getSearchTimeoutMs(): number {
    return this.searchTimeoutMs;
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

  public getCookieStatus(): 'present' | 'missing' {
    return this.hasCookieFile() ? 'present' : 'missing';
  }

  public getCookieFilePath(): string {
    return this.cookiesFile;
  }

  public setCookieFilePath(filePath: string): void {
    this.cookiesFile = filePath;
    this.consecutiveRateLimits = 0;
    this.circuitOpenUntilMs = 0;
    this.logger.log('SoundCloud cookie path refreshed at runtime');
  }

  private hasCookieFile(): boolean {
    try {
      const stat = fs.statSync(this.cookiesFile);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      return;
    }
    return new Promise<void>((resolve) => {
      this.waitQueue.push(() => {
        this.activeCount += 1;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.waitQueue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  public isCircuitOpen(): boolean {
    return Date.now() < this.circuitOpenUntilMs;
  }

  private assertCircuitClosed(): void {
    if (this.isCircuitOpen()) {
      throw new SoundCloudRateLimitError(
        'SoundCloud provider temporarily paused due to rate limiting',
      );
    }
  }

  public sanitizeOutput(text: string): string {
    return String(text || '')
      .replace(/--cookies\s+\S+/gi, '--cookies ***')
      .replace(/\/run\/secrets\/\S+/gi, '/run/secrets/***')
      .replace(/afterhours-sc-cookie-[a-f0-9-]+\.tmp/gi, 'afterhours-sc-cookie-***.tmp')
      .replace(/(https?:\/\/[^\s'"<>]+?)\?[^\s'"<>]+/gi, '$1?[REDACTED]');
  }

  /**
   * Executes yt-dlp with argument arrays (never shell interpolation) and optional
   * restrictive temp cookie copy cleaned up in finally.
   * When cookies fail (auth/rate-limit/timeout), falls back once to cookie-less public mode
   * before tripping rate-limit breakers.
   */
  public async runYtdlp(
    args: string[],
    timeoutMs: number,
    options?: { skipCookies?: boolean; allowCookieFallback?: boolean },
  ): Promise<string> {
    this.assertCircuitClosed();
    await this.acquireSlot();

    let tempCookiePath: string | null = null;
    try {
      const baseArgs = ['--no-warnings', ...args];
      const useCookies = !options?.skipCookies && this.hasCookieFile();
      if (useCookies) {
        tempCookiePath = path.join(os.tmpdir(), `afterhours-sc-cookie-${randomUUID()}.tmp`);
        const content = await fs.promises.readFile(this.cookiesFile, 'utf8');
        await fs.promises.writeFile(tempCookiePath, content, { mode: 0o600 });
        try {
          await fs.promises.chmod(tempCookiePath, 0o600);
        } catch {}
      }

      const execArgs = tempCookiePath
        ? ['--cookies', tempCookiePath, ...baseArgs]
        : baseArgs;
      const primaryTimeoutMs =
        tempCookiePath && options?.allowCookieFallback !== false
          ? Math.max(4000, Math.min(timeoutMs, Math.round(timeoutMs * 0.55)))
          : timeoutMs;

      try {
        const { stdout } = await execFileAsync(this.ytdlpPath, execArgs, {
          timeout: primaryTimeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        });
        this.consecutiveRateLimits = 0;
        return stdout;
      } catch (err: any) {
        const rawErr = this.sanitizeOutput(
          `${err?.stderr || ''} ${err?.message || ''}`,
        );
        const isRateLimit = /429|rate.?limit|too many requests/i.test(rawErr);

        // If cookie-authenticated execution failed (401/403/429/timeout), retry once without cookies
        if (tempCookiePath && options?.allowCookieFallback !== false) {
          this.logger.warn(
            `SoundCloud cookie request failed (${isRateLimit ? 'rate_limit' : 'fallback'}); retrying in public cookie-less mode`,
          );
          try {
            const fallbackTimeoutMs = Math.max(4000, timeoutMs - Math.min(primaryTimeoutMs, 4000));
            const { stdout } = await execFileAsync(this.ytdlpPath, baseArgs, {
              timeout: fallbackTimeoutMs,
              maxBuffer: 10 * 1024 * 1024,
            });
            this.consecutiveRateLimits = 0;
            return stdout;
          } catch (publicErr: any) {
            const publicRawErr = this.sanitizeOutput(
              `${publicErr?.stderr || ''} ${publicErr?.message || ''}`,
            );
            if (/429|rate.?limit|too many requests/i.test(publicRawErr)) {
              this.consecutiveRateLimits += 1;
              if (this.consecutiveRateLimits >= 2) {
                this.circuitOpenUntilMs = Date.now() + 60_000;
              }
              throw new SoundCloudRateLimitError(
                'SoundCloud temporarily rate-limited requests',
              );
            }
            throw new Error(`SoundCloud yt-dlp error: ${publicRawErr.slice(0, 240)}`);
          }
        }

        if (isRateLimit) {
          this.consecutiveRateLimits += 1;
          if (this.consecutiveRateLimits >= 2) {
            this.circuitOpenUntilMs = Date.now() + 60_000;
          }
          throw new SoundCloudRateLimitError(
            'SoundCloud temporarily rate-limited requests',
          );
        }

        throw new Error(`SoundCloud yt-dlp error: ${rawErr.slice(0, 240)}`);
      }
    } finally {
      if (tempCookiePath) {
        await fs.promises.unlink(tempCookiePath).catch(() => {});
      }
      this.releaseSlot();
    }
  }

  public async searchTracksWithTelemetry(
    query: string,
    limit = 10,
  ): Promise<{
    tracks: NormalizedTrack[];
    rawCount: number;
    normalizedCount: number;
    status: ProviderSearchStatus;
    errorReason?: string;
  }> {
    if (!this.isEnabled()) {
      return { tracks: [], rawCount: 0, normalizedCount: 0, status: 'disabled' };
    }
    const q = (query || '')
      .replace(/[\u2018\u2019\u201C\u201D]/g, "'")
      .replace(/[^\p{L}\p{N}\s'&-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!q) {
      return { tracks: [], rawCount: 0, normalizedCount: 0, status: 'zero_results' };
    }

    const clampedLimit = Math.min(Math.max(limit, 1), 15);
    const cacheKey = `sc:search:v2:${q.toLowerCase()}:${clampedLimit}`;

    if (this.cache) {
      try {
        const cached = await this.cache.get<NormalizedTrack[]>(cacheKey);
        if (Array.isArray(cached)) {
          return {
            tracks: cached,
            rawCount: cached.length,
            normalizedCount: cached.length,
            status: cached.length > 0 ? 'ok' : 'zero_results',
          };
        }
      } catch {}
    }

    const startedAt = Date.now();
    try {
      const fetchCount = Math.min(Math.max(clampedLimit + 5, 12), 15);
      const searchArgs = [
        '--socket-timeout',
        '8',
        '--dump-json',
        '--flat-playlist',
        '--ignore-errors',
        `scsearch${fetchCount}:${q}`,
      ];
      let stdout = await this.runYtdlp(searchArgs, this.searchTimeoutMs);
      let rawItems = parseSoundCloudJsonLines(stdout);
      if (rawItems.length === 0 && this.hasCookieFile()) {
        stdout = await this.runYtdlp(searchArgs, Math.min(this.searchTimeoutMs, 8000), {
          skipCookies: true,
          allowCookieFallback: false,
        });
        rawItems = parseSoundCloudJsonLines(stdout);
      }

      const playableRaw = rawItems.filter((item) => !isSoundCloudPreview(item));
      const previewFilteredCount = rawItems.length - playableRaw.length;
      const candidates = playableRaw
        .map((item) => this.normalizeTrack(item))
        .filter((t): t is NormalizedTrack => t !== null && !isPreviewOnlyTrack(t));

      const relevant = this.filterRelevantSearchResults(candidates, q);
      const normalized = this.rankSearchResults(relevant, q).slice(0, clampedLimit);
      const status: ProviderSearchStatus = normalized.length > 0 ? 'ok' : 'zero_results';
      this.logger.debug(
        `[SoundCloudTelemetry] status=${status} ms=${Date.now() - startedAt} raw=${rawItems.length} previewsFiltered=${previewFilteredCount} normalized=${candidates.length} relevant=${relevant.length} out=${normalized.length} cookies=${this.getCookieStatus()}`,
      );
      if (this.cache && normalized.length > 0) {
        await this.cache.set(cacheKey, normalized, this.searchCacheTtlSec).catch(() => {});
      }
      return {
        tracks: normalized,
        rawCount: rawItems.length,
        normalizedCount: candidates.length,
        status,
      };
    } catch (err: any) {
      const sanitized = this.sanitizeOutput(err?.message || 'SoundCloud search failed');
      const status: ProviderSearchStatus =
        err instanceof SoundCloudRateLimitError || /429|rate.?limit/i.test(sanitized)
          ? 'rate_limited'
          : /cookie|401|403|auth|sign in|login/i.test(sanitized)
            ? 'auth_error'
            : /timed out|timeout|etimedout/i.test(sanitized)
              ? 'timeout'
              : 'error';
      this.logger.warn(`SoundCloud search failed (${status}): ${sanitized}`);
      return {
        tracks: [],
        rawCount: 0,
        normalizedCount: 0,
        status,
        errorReason: sanitized.slice(0, 160),
      };
    }
  }

  public async searchTracks(query: string, limit = 10): Promise<NormalizedTrack[]> {
    if (!this.isEnabled()) return [];
    const q = (query || '')
      .replace(/[\u2018\u2019\u201C\u201D]/g, "'")
      .replace(/[^\p{L}\p{N}\s'&-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!q) return [];

    const clampedLimit = Math.min(Math.max(limit, 1), 15);
    const cacheKey = `sc:search:v2:${q.toLowerCase()}:${clampedLimit}`;
    const existingFlight = this.inFlightSearches.get(cacheKey);
    if (existingFlight) return existingFlight;

    const searchPromise = this.searchTracksWithTelemetry(q, clampedLimit)
      .then((res) => res.tracks)
      .finally(() => {
        this.inFlightSearches.delete(cacheKey);
      });

    this.inFlightSearches.set(cacheKey, searchPromise);
    return searchPromise;
  }

  private filterRelevantSearchResults(
    tracks: NormalizedTrack[],
    query: string,
  ): NormalizedTrack[] {
    if (!Array.isArray(tracks) || tracks.length === 0) return [];
    const parsedQuery = parseSearchQuery(query);
    if (!parsedQuery.normalizedQuery) return tracks;

    const queryLower = query.toLowerCase().trim();
    const queryTokens = parsedQuery.normalizedQuery.split(' ').filter(Boolean);
    const queryWantsMixOrPodcast =
      /\b(podcast|episode|interview|audiobook|mix|megamix|dj\s+set|continuous\s+mix|compilation|full\s+album|hour|mashup)\b/i.test(
        queryLower,
      );

    const nonMusicOrMixRe =
      /\b(podcast|episode\s*\d+|ep\.?\s*\d+|interview|audiobook|lecture|sermon|reacts?|reaction|review|tutorial|lesson|how\s+to\s+play|full\s+album|compilation|megamix|continuous\s+mix|dj\s+set|mixed\s+by|live\s+set|yearmix|best\s+of\s+20\d{2}|#\s*shorts?)\b/i;

    const strictDistinctVersions = new Set([
      'remix',
      'live',
      'acoustic',
      'cover',
      'slowed',
      'sped up',
      'instrumental',
      'karaoke',
    ]);

    return tracks.filter((track) => {
      if (isPreviewOnlyTrack(track)) return false;

      const rawTitle = String(track.title || '').trim();
      const rawArtist = String(track.artistName || '').trim();
      if (!rawTitle) return false;

      // Reject podcasts, non-music uploads, and unrelated mixes/compilations unless requested
      if (!queryWantsMixOrPodcast) {
        if (nonMusicOrMixRe.test(rawTitle)) {
          return false;
        }
        // Reject very long mixes/podcasts (>15 min) while preserving missing (0ms) and short full songs
        if (track.durationMs > 15 * 60_000) {
          return false;
        }
      }

      const candMods = extractDetailedVersionModifiers(rawTitle);
      const evalRes = evaluateSearchTrackMatch(track, query);

      // Strict version safety:
      // 1. If query specifies a distinct version, reject candidates lacking it.
      for (const qMod of parsedQuery.queryMods) {
        if (strictDistinctVersions.has(qMod) && !candMods.has(qMod)) {
          return false;
        }
      }

      // 2. Reject candidates introducing unrequested distinct versions so Remix/Acoustic/Live/Slowed/etc.
      //    are never treated as interchangeable with Original.
      for (const cMod of candMods) {
        if (strictDistinctVersions.has(cMod) && !parsedQuery.queryMods.has(cMod)) {
          return false;
        }
      }

      const normTitle = normalizeSearchText(rawTitle);
      const normArtist =
        !rawArtist || rawArtist.toLowerCase() === 'unknown artist'
          ? ''
          : normalizeSearchText(rawArtist);
      const combinedTokens = new Set(
        `${normTitle} ${normArtist}`.split(' ').filter(Boolean),
      );

      let matchedQueryTokens = 0;
      for (const tok of queryTokens) {
        if (combinedTokens.has(tok)) matchedQueryTokens += 1;
      }

      // Guard against 1-token accidental matches on multi-word queries
      if (queryTokens.length >= 2) {
        if (matchedQueryTokens < 2 && matchedQueryTokens / queryTokens.length < 0.5) {
          return false;
        }
      } else if (queryTokens.length === 1) {
        if (matchedQueryTokens === 0 && !`${normTitle} ${normArtist}`.includes(queryTokens[0])) {
          return false;
        }
      }

      // Reject explicit wrong-artist uploads and low-confidence Priority 4 matches when artist metadata exists,
      // while still allowing partial matches by the right artist or tracks missing artist metadata when title is strong.
      if (normArtist) {
        if (evalRes.priority === 4 && evalRes.score < 68) {
          return false;
        }
      } else if (evalRes.score < 42) {
        return false;
      }

      return true;
    });
  }

  private rankSearchResults(tracks: NormalizedTrack[], query: string): NormalizedTrack[] {
    const cleanQuery = query.toLowerCase().trim();
    const queryTokens = cleanQuery.split(/\s+/).filter((t) => t.length > 1);
    const queryWantsAlt = /\b(remix|cover|live|acoustic|slowed|reverb|nightcore|sped up|mashup|karaoke|instrumental)\b/i.test(
      cleanQuery,
    );

    return [...tracks].sort((a, b) => {
      const scoreA = this.scoreSearchCandidate(a, cleanQuery, queryTokens, queryWantsAlt);
      const scoreB = this.scoreSearchCandidate(b, cleanQuery, queryTokens, queryWantsAlt);
      return scoreB - scoreA;
    });
  }

  private scoreSearchCandidate(
    track: NormalizedTrack,
    cleanQuery: string,
    queryTokens: string[],
    queryWantsAlt: boolean,
  ): number {
    const title = (track.title || '').toLowerCase();
    const artist = (track.artistName || '').toLowerCase();
    const combined = `${artist} ${title}`.trim();

    let score = 0;
    if (title === cleanQuery) score += 50;
    else if (title.includes(cleanQuery)) score += 30;
    else if (combined.includes(cleanQuery)) score += 25;

    for (const token of queryTokens) {
      if (title.includes(token)) score += 8;
      else if (artist.includes(token)) score += 6;
    }

    if (
      !queryWantsAlt &&
      /\b(remix|cover|slowed|reverb|nightcore|sped up|mashup|karaoke)\b/i.test(title)
    ) {
      score -= 10;
    }

    return score;
  }

  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    if (!this.isEnabled() || !externalId) return null;
    try {
      const targetUrl = buildSoundCloudTrackUrl(externalId);
      const stdout = await this.runYtdlp(
        ['--dump-json', '--no-playlist', targetUrl],
        this.resolveTimeoutMs,
      );
      const [raw] = parseSoundCloudJsonLines(stdout);
      if (!raw) return null;
      return this.normalizeTrack(raw);
    } catch (err: any) {
      this.logger.warn(`SoundCloud getTrackDetails failed: ${this.sanitizeOutput(err?.message)}`);
      return null;
    }
  }

  public async resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource | null> {
    if (!this.isEnabled() || !externalId) return null;

    const targetUrl = buildSoundCloudTrackUrl(externalId);
    const stdout = await this.runYtdlp(
      [
        '--dump-json',
        '-f',
        'bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http][ext=mp3]/bestaudio[protocol^=http]/bestaudio[ext=m4a]/bestaudio',
        '--no-playlist',
        targetUrl,
      ],
      this.resolveTimeoutMs,
    );

    const [raw] = parseSoundCloudJsonLines(stdout);
    if (!raw) {
      throw new Error('SoundCloud track metadata not returned');
    }

    if (isSoundCloudPreview(raw)) {
      throw new SoundCloudPreviewOnlyError(
        `SoundCloud track "${raw.title || externalId}" is preview-only`,
      );
    }

    const selected = selectBestSoundCloudFormatDetails(raw);
    if (!selected || !selected.url) {
      throw new Error('No playable audio format found on SoundCloud');
    }

    const durationMs =
      typeof raw.duration === 'number' && raw.duration > 0
        ? Math.round(raw.duration * 1000)
        : undefined;

    const expiresAt = this.extractUrlExpiryMs(selected.url);

    return {
      sourceType: 'url',
      uri: selected.url,
      bitrateKbps: selected.bitrateKbps ?? undefined,
      seekable: true,
      durationMs,
      ...(selected.httpHeaders ? { headers: selected.httpHeaders } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(selected.protocol ? { protocol: selected.protocol } : {}),
      ext: selected.ext,
      codec: selected.codec,
      isHls: selected.isHls,
    };
  }

  private extractUrlExpiryMs(urlString: string): number | undefined {
    try {
      const parsed = new URL(urlString);
      const rawExp =
        parsed.searchParams.get('Expires') ||
        parsed.searchParams.get('expires') ||
        parsed.searchParams.get('exp');
      if (!rawExp || !/^\d+$/.test(rawExp)) return undefined;
      const num = Number(rawExp);
      if (!Number.isFinite(num) || num <= 0) return undefined;
      return num > 1e11 ? num : num * 1000;
    } catch {
      return undefined;
    }
  }

  private filterSafeHttpHeaders(
    headers?: Record<string, string>,
  ): Record<string, string> {
    if (!headers) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      if (!k || typeof v !== 'string') continue;
      const lower = k.toLowerCase();
      if (
        lower === 'authorization' ||
        lower === 'cookie' ||
        lower === 'host' ||
        lower === 'content-length'
      ) {
        continue;
      }
      if (/[\r\n]/.test(k) || /[\r\n]/.test(v)) continue;
      out[k] = v;
    }
    return out;
  }

  private resolveFfmpegBinary(): string {
    return (
      process.env.FFMPEG_PATH ||
      this.configService?.get<string>('streaming.ffmpegPath') ||
      'ffmpeg'
    );
  }

  public async downloadAudioToFile(
    externalId: string,
    destPath: string,
    options?: {
      preResolved?: ResolvedPlaybackSource;
      maxBytes?: number;
      signal?: AbortSignal;
    },
  ): Promise<{
    ext: string;
    codec: string | null;
    bitrateKbps: number | null;
    durationMs: number;
  }> {
    const maxBytes =
      typeof options?.maxBytes === 'number' && options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : DEFAULT_SOUNDCLOUD_MAX_TRACK_BYTES;

    let activeSource = options?.preResolved;
    const usedPreResolved = Boolean(
      activeSource &&
        activeSource.sourceType === 'url' &&
        activeSource.uri &&
        !activeSource.isPreviewOnly &&
        (!activeSource.expiresAt || activeSource.expiresAt > Date.now() + 10_000),
    );

    if (!usedPreResolved) {
      activeSource = (await this.resolvePlayback(externalId)) ?? undefined;
    }

    if (!activeSource || !activeSource.uri || activeSource.isPreviewOnly) {
      throw new SoundCloudDownloadError(
        'invalid_url',
        'No full-length SoundCloud stream URL available for download',
      );
    }

    const executeDownload = async (source: ResolvedPlaybackSource) => {
      const isHls = Boolean(
        source.isHls ||
          isSoundCloudHlsFormat({
            url: source.uri,
            protocol: source.protocol,
            ext: source.ext,
          }),
      );

      if (isHls) {
        return this.remuxHlsToFile(source, destPath, maxBytes, options?.signal);
      }
      return this.downloadProgressiveHttpToFile(source, destPath, maxBytes, options?.signal);
    };

    try {
      return await executeDownload(activeSource);
    } catch (err: unknown) {
      await fs.promises.unlink(destPath).catch(() => {});

      const isExpiredError =
        err instanceof SoundCloudDownloadError && err.code === 'expired_url';

      if (usedPreResolved && isExpiredError) {
        this.logger.warn(
          `[SoundCloudDownload] Pre-resolved URL expired (${err.httpStatus ?? 'expired'}) for "${externalId}"; re-resolving once`,
        );
        const refreshed = await this.resolvePlayback(externalId);
        if (!refreshed || !refreshed.uri || refreshed.isPreviewOnly) {
          throw err;
        }
        try {
          return await executeDownload(refreshed);
        } catch (retryErr: unknown) {
          await fs.promises.unlink(destPath).catch(() => {});
          throw retryErr;
        }
      }

      throw err;
    }
  }

  private async downloadProgressiveHttpToFile(
    source: ResolvedPlaybackSource,
    destPath: string,
    maxBytes: number,
    externalSignal?: AbortSignal,
  ): Promise<{
    ext: string;
    codec: string | null;
    bitrateKbps: number | null;
    durationMs: number;
  }> {
    const safeHeaders = this.filterSafeHttpHeaders(source.headers);
    const abortController = new AbortController();
    const totalTimer = setTimeout(
      () => abortController.abort(new Error('SoundCloud download timed out')),
      SOUNDCLOUD_DOWNLOAD_TOTAL_TIMEOUT_MS,
    );
    const onExternalAbort = () => abortController.abort(externalSignal?.reason);
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    let currentUrl = source.uri;
    let redirects = 0;

    try {
      let response: Response | null = null;
      while (redirects <= SOUNDCLOUD_MAX_REDIRECTS) {
        try {
          await UrlValidator.validateUrl(currentUrl, SOUNDCLOUD_ALLOWED_CDN_SUFFIXES);
        } catch (err: unknown) {
          throw new SoundCloudDownloadError(
            'invalid_url',
            this.sanitizeOutput(err instanceof Error ? err.message : 'Invalid SoundCloud URL'),
          );
        }

        const connectController = new AbortController();
        const connectTimer = setTimeout(
          () => connectController.abort(new Error('SoundCloud download connection timeout')),
          SOUNDCLOUD_DOWNLOAD_CONNECT_TIMEOUT_MS,
        );
        const onTotalAbort = () => connectController.abort(abortController.signal.reason);
        abortController.signal.addEventListener('abort', onTotalAbort, { once: true });

        try {
          response = await fetch(currentUrl, {
            method: 'GET',
            headers: safeHeaders,
            redirect: 'manual',
            signal: connectController.signal,
          });
        } catch (fetchErr: unknown) {
          const msg = this.sanitizeOutput(
            fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
          );
          if (/abort|timeout/i.test(msg)) {
            throw new SoundCloudDownloadError('timeout', `SoundCloud HTTP timeout: ${msg}`);
          }
          throw new SoundCloudDownloadError('http_error', `SoundCloud HTTP error: ${msg}`);
        } finally {
          clearTimeout(connectTimer);
          abortController.signal.removeEventListener('abort', onTotalAbort);
        }

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel?.().catch(() => {});
          if (!location) {
            throw new SoundCloudDownloadError(
              'http_error',
              `SoundCloud HTTP redirect (${response.status}) missing Location header`,
              response.status,
            );
          }
          currentUrl = new URL(location, currentUrl).toString();
          redirects += 1;
          continue;
        }
        break;
      }

      if (!response || [301, 302, 303, 307, 308].includes(response.status)) {
        throw new SoundCloudDownloadError(
          'http_error',
          `SoundCloud exceeded maximum HTTP redirects (${SOUNDCLOUD_MAX_REDIRECTS})`,
        );
      }

      if (response.status === 401 || response.status === 403 || response.status === 410) {
        await response.body?.cancel?.().catch(() => {});
        throw new SoundCloudDownloadError(
          'expired_url',
          `SoundCloud CDN rejected URL with HTTP ${response.status}`,
          response.status,
        );
      }

      if (!response.ok || !response.body) {
        await response.body?.cancel?.().catch(() => {});
        throw new SoundCloudDownloadError(
          'http_error',
          `SoundCloud CDN returned HTTP ${response.status}`,
          response.status,
        );
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader) {
        const expectedLen = Number(contentLengthHeader);
        if (Number.isFinite(expectedLen) && expectedLen > maxBytes) {
          await response.body?.cancel?.().catch(() => {});
          throw new SoundCloudDownloadError(
            'size_exceeded',
            `SoundCloud content-length (${expectedLen} bytes) exceeds maxBytes (${maxBytes})`,
          );
        }
      }

      const writeStream = fs.createWriteStream(destPath);
      const reader = response.body.getReader();
      let bytesWritten = 0;

      const cleanupStreamAndReader = async () => {
        await reader.cancel().catch(() => {});
        writeStream.destroy();
      };
      const onStreamAbort = () => {
        void cleanupStreamAndReader();
      };
      abortController.signal.addEventListener('abort', onStreamAbort, { once: true });

      try {
        while (true) {
          if (abortController.signal.aborted) {
            throw new SoundCloudDownloadError('timeout', 'SoundCloud download aborted or timed out');
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          bytesWritten += value.byteLength;
          if (bytesWritten > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new SoundCloudDownloadError(
              'size_exceeded',
              `SoundCloud download exceeded maxBytes (${maxBytes})`,
            );
          }

          if (!writeStream.write(Buffer.from(value))) {
            await new Promise<void>((res, rej) => {
              const onDrain = () => {
                writeStream.off('error', onError);
                res();
              };
              const onError = (writeErr: Error) => {
                writeStream.off('drain', onDrain);
                rej(writeErr);
              };
              writeStream.once('drain', onDrain);
              writeStream.once('error', onError);
            });
          }
        }

        await new Promise<void>((res, rej) => {
          writeStream.once('error', rej);
          writeStream.end(() => res());
        });
      } catch (streamErr: unknown) {
        await new Promise<void>((res) => {
          if (writeStream.closed) {
            res();
            return;
          }
          writeStream.once('close', () => res());
          writeStream.destroy();
        });
        if (streamErr instanceof SoundCloudDownloadError) throw streamErr;
        const msg = this.sanitizeOutput(
          streamErr instanceof Error ? streamErr.message : String(streamErr),
        );
        if (/abort|timeout/i.test(msg) || abortController.signal.aborted) {
          throw new SoundCloudDownloadError('timeout', `SoundCloud stream timed out: ${msg}`);
        }
        throw new SoundCloudDownloadError('http_error', `SoundCloud stream write failed: ${msg}`);
      } finally {
        abortController.signal.removeEventListener('abort', onStreamAbort);
      }

      if (bytesWritten <= 0) {
        throw new SoundCloudDownloadError(
          'http_error',
          'SoundCloud downloaded empty audio payload (0 bytes)',
        );
      }

      const extNormalized = source.ext
        ? `.${source.ext.replace(/^\./, '')}`
        : '.m4a';
      return {
        ext: extNormalized,
        codec: source.codec ?? null,
        bitrateKbps: source.bitrateKbps ?? null,
        durationMs: source.durationMs || 0,
      };
    } finally {
      clearTimeout(totalTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  protected spawnFfmpegProcess(ffmpegBin: string, args: string[]) {
    return spawn(ffmpegBin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  }

  private async remuxHlsToFile(
    source: ResolvedPlaybackSource,
    destPath: string,
    maxBytes: number,
    externalSignal?: AbortSignal,
  ): Promise<{
    ext: string;
    codec: string | null;
    bitrateKbps: number | null;
    durationMs: number;
  }> {
    try {
      await UrlValidator.validateUrl(source.uri, SOUNDCLOUD_ALLOWED_CDN_SUFFIXES);
    } catch (err: unknown) {
      throw new SoundCloudDownloadError(
        'invalid_url',
        this.sanitizeOutput(err instanceof Error ? err.message : 'Invalid SoundCloud HLS URL'),
      );
    }

    const codecLower = String(source.codec || '').toLowerCase();
    const isAac =
      !codecLower ||
      codecLower === 'aac' ||
      codecLower.startsWith('mp4a') ||
      codecLower === 'm4a';
    const isMp3 = codecLower === 'mp3' || codecLower === 'mp3_0';
    const isOpus = codecLower.includes('opus');

    // Offline cache-miss remux: copy frames into a browser-compatible container without re-encoding
    const outputFormat = isOpus ? 'webm' : 'mp4';
    const args: string[] = [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file,http,https,tcp,tls,crypto',
    ];

    const safeHeaders = this.filterSafeHttpHeaders(source.headers);
    const headerLines = Object.entries(safeHeaders).map(([k, v]) => `${k}: ${v}`);
    if (headerLines.length > 0) {
      args.push('-headers', `${headerLines.join('\r\n')}\r\n`);
    }

    args.push('-i', source.uri, '-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'copy');

    // ADTS-to-ASC bitstream filter applies ONLY to AAC ADTS-in-MPEGTS streams
    if (isAac) {
      args.push('-bsf:a', 'aac_adtstoasc');
    }

    if (outputFormat === 'mp4') {
      args.push('-movflags', '+faststart');
    }

    args.push('-fs', String(maxBytes), '-f', outputFormat, destPath);

    const ffmpegBin = this.resolveFfmpegBinary();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>(
      (resolve, reject) => {
        const proc = this.spawnFfmpegProcess(ffmpegBin, args);
        const stderrChunks: Buffer[] = [];
        let settled = false;

        const cleanup = () => {
          clearTimeout(timer);
          externalSignal?.removeEventListener('abort', onAbort);
        };

        const killProc = () => {
          try {
            proc.kill('SIGTERM');
            setTimeout(() => {
              try {
                if (!proc.killed) proc.kill('SIGKILL');
              } catch {}
            }, 1500).unref?.();
          } catch {}
        };

        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          killProc();
          reject(new SoundCloudDownloadError('timeout', 'SoundCloud HLS remux aborted'));
        };
        externalSignal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          killProc();
          reject(
            new SoundCloudDownloadError(
              'timeout',
              `SoundCloud HLS remux timed out after ${SOUNDCLOUD_HLS_REMUX_TIMEOUT_MS}ms`,
            ),
          );
        }, SOUNDCLOUD_HLS_REMUX_TIMEOUT_MS);

        proc.stderr?.on('data', (chunk: Buffer) => {
          if (Buffer.concat(stderrChunks).length < 16_384) {
            stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        });

        proc.once('error', (spawnErr) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(
            new SoundCloudDownloadError(
              'hls_remux_failed',
              `FFmpeg spawn error: ${this.sanitizeOutput(spawnErr.message)}`,
            ),
          );
        });

        proc.once('close', (exitCode) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({
            code: exitCode,
            stderr: this.sanitizeOutput(Buffer.concat(stderrChunks).toString('utf8')),
          });
        });
      },
    );

    if (code !== 0) {
      if (/\b(401|403|410)\b/.test(stderr)) {
        const statusMatch = stderr.match(/\b(401|403|410)\b/);
        throw new SoundCloudDownloadError(
          'expired_url',
          `SoundCloud HLS endpoint returned HTTP ${statusMatch?.[1] || '403'}`,
          statusMatch ? Number(statusMatch[1]) : 403,
        );
      }
      throw new SoundCloudDownloadError(
        'hls_remux_failed',
        `SoundCloud HLS FFmpeg remux exited with code ${code}: ${stderr.slice(0, 240)}`,
      );
    }

    const stat = await fs.promises.stat(destPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0) {
      throw new SoundCloudDownloadError(
        'hls_remux_failed',
        'SoundCloud HLS remux produced an empty output file',
      );
    }
    if (stat.size > maxBytes) {
      throw new SoundCloudDownloadError(
        'size_exceeded',
        `SoundCloud HLS remux size (${stat.size} bytes) exceeded maxBytes (${maxBytes})`,
      );
    }

    const detected = await detectAudioContainerFromFile(destPath);
    if (!detected) {
      throw new SoundCloudDownloadError(
        'invalid_container',
        'SoundCloud HLS remux did not produce a valid browser-compatible audio container',
      );
    }

    return {
      ext: detected.ext || (isOpus ? '.webm' : '.m4a'),
      codec: detected.codec ?? source.codec ?? (isMp3 ? 'mp3' : isOpus ? 'opus' : 'aac'),
      bitrateKbps: source.bitrateKbps ?? null,
      durationMs: source.durationMs || 0,
    };
  }

  public normalizeTrack(raw: SoundCloudRawMetadata): NormalizedTrack | null {
    const externalId = extractSoundCloudExternalId(raw);
    const rawTitle = String(raw.track || raw.title || '').trim();
    if (!externalId || !rawTitle) return null;

    const explicitArtist = String(raw.artist || '').trim() || undefined;
    const rawUploader = String(raw.uploader || '').trim() || undefined;
    const cleaned = resolveConservativeArtistTitle({
      title: rawTitle,
      artistName: explicitArtist || rawUploader || 'Unknown Artist',
      explicitArtist,
      uploaderName: rawUploader,
      provider: 'soundcloud',
    });

    const numericDuration = Number(raw.duration);
    const durationMs =
      Number.isFinite(numericDuration) && numericDuration > 0
        ? Math.round(numericDuration * 1000)
        : 0;
    const artworkUrl =
      raw.thumbnail ||
      (Array.isArray(raw.thumbnails) && raw.thumbnails[raw.thumbnails.length - 1]?.url) ||
      undefined;
    const previewOnly = isSoundCloudPreview(raw);

    return {
      id: `soundcloud:${externalId}`,
      provider: 'soundcloud',
      externalId,
      title: cleaned.title,
      artistName: cleaned.artistName,
      ...(rawUploader ? { uploaderName: rawUploader } : {}),
      ...(cleaned.artists.length > 0 ? { artists: cleaned.artists } : {}),
      albumTitle: raw.album || undefined,
      durationMs,
      artworkUrl,
      sourceAttribution: 'SoundCloud',
      isPlayable: !previewOnly,
      isAvailable: true,
      isPreviewOnly: previewOnly,
      metadataAvailable: true,
      hasFullTrackPlayback: !previewOnly,
      hasPreviewOnlyPlayback: previewOnly,
      playbackVerified: false,
      playbackCapabilities: {
        streamType: previewOnly ? 'none' : 'direct_url',
        seekable: !previewOnly,
      },
    };
  }
}
