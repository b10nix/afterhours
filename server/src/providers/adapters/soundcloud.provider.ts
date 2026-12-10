import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { RedisCacheService } from '../cache/redis-cache.service';
import {
  IMusicProvider,
  NormalizedTrack,
  ProviderCapabilities,
  ProviderSearchStatus,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';
import {
  buildSoundCloudTrackUrl,
  extractSoundCloudExternalId,
  isSoundCloudPreview,
  parseSoundCloudJsonLines,
  selectBestSoundCloudFormat,
  SoundCloudRawMetadata,
} from './soundcloud-preview.util';

const execFileAsync = promisify(execFile);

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

  private assertCircuitClosed(): void {
    if (Date.now() < this.circuitOpenUntilMs) {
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
    const cacheKey = `sc:search:${q.toLowerCase()}:${clampedLimit}`;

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
        .filter((t): t is NormalizedTrack => t !== null);

      const normalized = this.rankSearchResults(candidates, q).slice(0, clampedLimit);
      const status: ProviderSearchStatus = normalized.length > 0 ? 'ok' : 'zero_results';
      this.logger.debug(
        `[SoundCloudTelemetry] status=${status} ms=${Date.now() - startedAt} raw=${rawItems.length} previewsFiltered=${previewFilteredCount} normalized=${candidates.length} out=${normalized.length} cookies=${this.getCookieStatus()}`,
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
    const cacheKey = `sc:search:${q.toLowerCase()}:${clampedLimit}`;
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
      ['--dump-json', '-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist', targetUrl],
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

    const selected = selectBestSoundCloudFormat(raw);
    if (!selected || !selected.url) {
      throw new Error('No playable audio format found on SoundCloud');
    }

    const durationMs =
      typeof raw.duration === 'number' && raw.duration > 0
        ? Math.round(raw.duration * 1000)
        : undefined;

    return {
      sourceType: 'url',
      uri: selected.url,
      bitrateKbps: selected.bitrateKbps ?? undefined,
      seekable: true,
      durationMs,
    };
  }

  public async downloadAudioToFile(
    externalId: string,
    destPath: string,
  ): Promise<{
    ext: string;
    codec: string | null;
    bitrateKbps: number | null;
    durationMs: number;
  }> {
    const targetUrl = buildSoundCloudTrackUrl(externalId);
    const infoOut = await this.runYtdlp(
      [
        '--dump-json',
        '-f',
        'bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http][ext=mp3]/bestaudio[protocol^=http]/bestaudio[ext=m4a]/bestaudio',
        '--no-playlist',
        targetUrl,
      ],
      this.resolveTimeoutMs,
    );
    const [raw] = parseSoundCloudJsonLines(infoOut);
    if (!raw || isSoundCloudPreview(raw)) {
      throw new SoundCloudPreviewOnlyError();
    }

    const selected = selectBestSoundCloudFormat(raw);
    await this.runYtdlp(
      [
        '-f',
        'bestaudio[protocol^=http][ext=m4a]/bestaudio[protocol^=http][ext=mp3]/bestaudio[protocol^=http]/bestaudio[ext=m4a]/bestaudio',
        '--no-playlist',
        '-o',
        destPath,
        targetUrl,
      ],
      Math.max(this.resolveTimeoutMs, 60_000),
    );

    return {
      ext: selected?.ext ? `.${selected.ext}` : '.mp3',
      codec: selected?.codec ?? null,
      bitrateKbps: selected?.bitrateKbps ?? null,
      durationMs:
        typeof raw.duration === 'number' && raw.duration > 0
          ? Math.round(raw.duration * 1000)
          : 0,
    };
  }

  public normalizeTrack(raw: SoundCloudRawMetadata): NormalizedTrack | null {
    const externalId = extractSoundCloudExternalId(raw);
    const title = String(raw.track || raw.title || '').trim();
    if (!externalId || !title) return null;

    const artistName = String(raw.artist || raw.uploader || 'Unknown Artist').trim();
    const numericDuration = Number(raw.duration);
    const durationMs =
      Number.isFinite(numericDuration) && numericDuration > 0
        ? Math.round(numericDuration * 1000)
        : 0;
    const artworkUrl =
      raw.thumbnail ||
      (Array.isArray(raw.thumbnails) && raw.thumbnails[raw.thumbnails.length - 1]?.url) ||
      undefined;

    return {
      id: `soundcloud:${externalId}`,
      provider: 'soundcloud',
      externalId,
      title,
      artistName,
      albumTitle: raw.album || undefined,
      durationMs,
      artworkUrl,
      sourceAttribution: 'SoundCloud',
      isPlayable: !isSoundCloudPreview(raw),
      isAvailable: true,
      playbackCapabilities: {
        streamType: 'direct_url',
        seekable: true,
      },
    };
  }
}
