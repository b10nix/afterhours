import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import * as https from 'https';
import * as net from 'net';
import { UrlValidator, ValidatedUrlResolution } from '../providers/security/url-validator';
import { YtdlpRunnerService } from '../providers/youtube/ytdlp-runner.service';

export type PlaylistSourcePlatform = 'youtube' | 'spotify' | 'apple_music';

export interface ExtractedPlaylistTrack {
  position: number;
  title: string;
  artist: string;
  durationMs: number;
  sourceTrackId?: string;
  isUnavailable?: boolean;
  rawLabel?: string;
}

export interface ExtractedPlaylist {
  platform: PlaylistSourcePlatform;
  sourceUrl: string;
  externalPlaylistId: string;
  title: string;
  description?: string;
  coverUrl?: string | null;
  tracks: ExtractedPlaylistTrack[];
  isComplete: boolean;
  truncated: boolean;
  sourceTrackCount: number | null;
  warnings: string[];
}

export interface DetectedPlaylistTarget {
  platform: PlaylistSourcePlatform;
  normalizedUrl: string;
  externalPlaylistId: string;
  hostname: string;
}

const MAX_PLAYLIST_IMPORT_TRACKS = 250;
const FETCH_TIMEOUT_MS = 12_000;
const YTDLP_PLAYLIST_TIMEOUT_MS = 30_000;
const MAX_HTML_REDIRECTS = 4;
const MAX_HTML_BYTES = 3 * 1024 * 1024; // 3 MB upper bound while streaming HTML
const MAX_EXTRACTION_PAGES = 10;
const MAX_COVER_URL_LENGTH = 1024;

export function validateSafeCoverUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_COVER_URL_LENGTH) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!bareHost) return null;
  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal')
  ) {
    return null;
  }
  if (net.isIP(bareHost) !== 0) {
    if (UrlValidator.isPrivateIp(bareHost)) return null;
  } else if (!bareHost.includes('.')) {
    return null;
  }

  return parsed.toString();
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YOUTUBE_HOST_SET = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

function parseIsoDurationToMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 10_000 ? Math.round(raw) : Math.round(raw * 1000);
  }
  if (typeof raw !== 'string') return 0;
  const match = raw.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!match) return 0;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const totalSec = hours * 3600 + minutes * 60 + seconds;
  return totalSec > 0 ? Math.round(totalSec * 1000) : 0;
}

function splitArtistAndTitleFromYouTubeLabel(
  rawTitle: string,
  fallbackUploader?: string,
): { artist: string; title: string } {
  const cleanTitle = (rawTitle || '').trim();
  const dashIdx = cleanTitle.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < cleanTitle.length - 3) {
    const left = cleanTitle.slice(0, dashIdx).trim();
    const right = cleanTitle.slice(dashIdx + 3).trim();
    if (left && right) {
      return { artist: left, title: right };
    }
  }
  const cleanUploader = (fallbackUploader || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .trim();
  return {
    artist: cleanUploader || 'Unknown Artist',
    title: cleanTitle || 'Untitled Track',
  };
}

function extractScriptContent(html: string, idAttr: string): string | null {
  const escapedId = idAttr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `<script[^>]*\\bid=["']${escapedId}["'][^>]*>([\\s\\S]*?)<\\/script>`,
    'i',
  );
  const m = html.match(re);
  return m?.[1]?.trim() || null;
}

function extractLdJsonBlocks(html: string): any[] {
  const blocks: any[] = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[1] || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        blocks.push(...parsed);
      } else {
        blocks.push(parsed);
      }
    } catch {
      // Skip malformed LD+JSON script blocks
    }
  }
  return blocks;
}

@Injectable()
export class PlaylistUrlExtractorService {
  private readonly logger = new Logger(PlaylistUrlExtractorService.name);

  constructor(@Optional() private readonly ytdlpRunner?: YtdlpRunnerService) {}

  /**
   * Validates and classifies a public playlist URL against strict allowlisted platforms.
   */
  public detectPlaylistPlatform(rawUrl: string): DetectedPlaylistTarget {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      throw new BadRequestException('Please provide a playlist URL.');
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('The playlist URL format is invalid.');
    }

    if (parsed.protocol !== 'https:') {
      throw new BadRequestException('Only HTTPS playlist URLs are supported.');
    }

    if (parsed.username || parsed.password) {
      throw new BadRequestException('Playlist URLs with embedded credentials are not supported.');
    }

    if (parsed.port && parsed.port !== '443') {
      throw new BadRequestException('Playlist URLs with custom ports are not supported.');
    }

    const hostname = parsed.hostname.toLowerCase();

    if (YOUTUBE_HOST_SET.has(hostname)) {
      const listId = parsed.searchParams.get('list')?.trim() || '';
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(listId)) {
        throw new BadRequestException(
          'YouTube URL must point to a valid playlist (missing or invalid "list" parameter).',
        );
      }
      const normalizedHost =
        hostname === 'music.youtube.com' ? 'music.youtube.com' : 'www.youtube.com';
      return {
        platform: 'youtube',
        normalizedUrl: `https://${normalizedHost}/playlist?list=${encodeURIComponent(listId)}`,
        externalPlaylistId: listId,
        hostname: normalizedHost,
      };
    }

    if (hostname === 'open.spotify.com') {
      const match = parsed.pathname.match(
        /^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/([A-Za-z0-9]{10,64})\/?$/i,
      );
      if (!match) {
        throw new BadRequestException(
          'Spotify URL must link to a public playlist (open.spotify.com/playlist/...).',
        );
      }
      const playlistId = match[1];
      return {
        platform: 'spotify',
        normalizedUrl: `https://open.spotify.com/playlist/${playlistId}`,
        externalPlaylistId: playlistId,
        hostname: 'open.spotify.com',
      };
    }

    if (hostname === 'music.apple.com') {
      const match = parsed.pathname.match(
        /^\/([a-z]{2})\/playlist\/(?:[^/]+\/)?(pl\.[A-Za-z0-9._-]+)\/?$/i,
      );
      if (!match) {
        throw new BadRequestException(
          'Apple Music URL must link to a public playlist (music.apple.com/.../playlist/...).',
        );
      }
      const country = match[1].toLowerCase();
      const playlistId = match[2];
      return {
        platform: 'apple_music',
        normalizedUrl: `https://music.apple.com/${country}/playlist/${playlistId}`,
        externalPlaylistId: playlistId,
        hostname: 'music.apple.com',
      };
    }

    throw new BadRequestException(
      'Unsupported playlist URL. Supported sources: Spotify, Apple Music, and YouTube / YouTube Music.',
    );
  }

  public async extractPlaylist(
    rawUrl: string,
    options?: { signal?: AbortSignal },
  ): Promise<ExtractedPlaylist> {
    if (options?.signal?.aborted) {
      throw new BadRequestException('Playlist extraction was aborted.');
    }
    const target = this.detectPlaylistPlatform(rawUrl);

    if (target.platform === 'youtube') {
      return this.extractYouTubePlaylist(target, options?.signal);
    }
    if (target.platform === 'spotify') {
      return this.extractSpotifyPlaylist(target, options?.signal);
    }
    return this.extractAppleMusicPlaylist(target, options?.signal);
  }

  private async extractYouTubePlaylist(
    target: DetectedPlaylistTarget,
    signal?: AbortSignal,
  ): Promise<ExtractedPlaylist> {
    if (!this.ytdlpRunner) {
      throw new BadRequestException('YouTube playlist extractor is unavailable.');
    }
    if (signal?.aborted) {
      throw new BadRequestException('Playlist extraction was aborted.');
    }

    await UrlValidator.resolveAndValidateUrl(target.normalizedUrl, [target.hostname]);

    let stdout: string;
    try {
      // Request MAX+1 entries so we can deterministically detect truncation past the 250-track limit
      stdout = await this.ytdlpRunner.execute(
        [
          '--flat-playlist',
          '--dump-single-json',
          '--no-warnings',
          '--ignore-errors',
          '--playlist-end',
          String(MAX_PLAYLIST_IMPORT_TRACKS + 1),
          target.normalizedUrl,
        ],
        {
          timeoutMs: YTDLP_PLAYLIST_TIMEOUT_MS,
          fallbackTimeoutMs: 25_000,
        },
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/429|too many requests|rate limit/i.test(msg)) {
        throw new BadRequestException(
          'YouTube is temporarily rate-limiting playlist requests. Please try again shortly.',
        );
      }
      throw err;
    }

    if (!stdout || !stdout.trim()) {
      throw new BadRequestException(
        'Could not read tracks from this YouTube playlist. Make sure it is public or unlisted.',
      );
    }

    let playlistTitle = 'Imported YouTube Playlist';
    let description: string | undefined;
    let coverUrl: string | null = null;
    let declaredCount: number | null = null;
    let rawEntries: any[] = [];

    const trimmed = stdout.trim();
    if (trimmed.startsWith('{') && !trimmed.includes('\n{')) {
      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, any>;
      } catch {
        throw new BadRequestException('YouTube returned a malformed playlist response.');
      }
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        playlistTitle = parsed.title.trim();
      }
      if (typeof parsed.description === 'string' && parsed.description.trim()) {
        description = parsed.description.trim().slice(0, 300);
      }
      if (typeof parsed.playlist_count === 'number' && parsed.playlist_count > 0) {
        declaredCount = parsed.playlist_count;
      } else if (typeof parsed.n_entries === 'number' && parsed.n_entries > 0) {
        declaredCount = parsed.n_entries;
      }
      if (Array.isArray(parsed.thumbnails) && parsed.thumbnails.length > 0) {
        const lastThumb = parsed.thumbnails[parsed.thumbnails.length - 1];
        coverUrl = validateSafeCoverUrl(lastThumb?.url);
      }
      rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    } else {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      rawEntries = lines
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      const firstPlaylistTitle = rawEntries.find((e) => typeof e?.playlist_title === 'string')?.playlist_title;
      if (firstPlaylistTitle) {
        playlistTitle = String(firstPlaylistTitle).trim();
      }
    }

    const truncated =
      rawEntries.length > MAX_PLAYLIST_IMPORT_TRACKS ||
      (declaredCount !== null && declaredCount > MAX_PLAYLIST_IMPORT_TRACKS);
    const totalInSource = declaredCount ?? (rawEntries.length > 0 ? rawEntries.length : null);
    const boundedEntries = rawEntries.slice(0, MAX_PLAYLIST_IMPORT_TRACKS);

    const tracks: ExtractedPlaylistTrack[] = boundedEntries.map((entry, idx) => {
      const rawTitle = String(entry?.title || '').trim();
      const isUnavailable =
        !entry?.id ||
        rawTitle === '[Deleted video]' ||
        rawTitle === '[Private video]' ||
        entry?.availability === 'private' ||
        entry?.availability === 'needs_auth';

      const uploader = String(
        entry?.uploader || entry?.channel || entry?.artist || '',
      ).trim();

      const split = splitArtistAndTitleFromYouTubeLabel(rawTitle, uploader);
      const durationSec = typeof entry?.duration === 'number' ? entry.duration : 0;

      if (!coverUrl && typeof entry?.id === 'string' && !isUnavailable) {
        coverUrl = validateSafeCoverUrl(`https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`);
      }

      return {
        position: idx,
        title: isUnavailable ? rawTitle || `Unavailable Track #${idx + 1}` : split.title,
        artist: isUnavailable ? uploader || 'Unknown Artist' : split.artist,
        durationMs: durationSec > 0 ? Math.round(durationSec * 1000) : 0,
        ...(typeof entry?.id === 'string' && !isUnavailable
          ? { sourceTrackId: entry.id }
          : {}),
        isUnavailable,
        rawLabel: rawTitle || undefined,
      };
    });

    if (tracks.length === 0) {
      throw new BadRequestException('This YouTube playlist is empty or private.');
    }

    const warnings: string[] = [];
    if (truncated) {
      warnings.push(
        `YouTube playlist imports are capped at ${MAX_PLAYLIST_IMPORT_TRACKS} tracks; extracted ${tracks.length}${totalInSource ? ` of ${totalInSource}` : ''} tracks.`,
      );
    }

    return {
      platform: 'youtube',
      sourceUrl: target.normalizedUrl,
      externalPlaylistId: target.externalPlaylistId,
      title: playlistTitle,
      description,
      coverUrl,
      tracks,
      isComplete: !truncated,
      truncated,
      sourceTrackCount: totalInSource,
      warnings,
    };
  }

  private async fetchPinnedHtmlOnce(
    resolved: ValidatedUrlResolution,
    allowedHost: string,
    signal?: AbortSignal,
  ): Promise<{
    statusCode: number;
    location?: string;
    html?: string;
  }> {
    const parsed = resolved.url;
    const pinned = resolved.addresses[0];
    if (!pinned) {
      throw new BadRequestException(`No validated IP address available for ${parsed.hostname}`);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let overallTimer: NodeJS.Timeout | undefined;
      let activeRes: { destroy: (err?: Error) => void } | undefined;

      const cleanup = () => {
        if (overallTimer) {
          clearTimeout(overallTimer);
          overallTimer = undefined;
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const finishResolve = (val: { statusCode: number; location?: string; html?: string }) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      let req: ReturnType<typeof https.request>;

      const onAbort = () => {
        const abortErr = new BadRequestException('Playlist fetch was aborted.');
        activeRes?.destroy();
        req?.destroy(abortErr);
        finishReject(abortErr);
      };

      if (signal?.aborted) {
        finishReject(new BadRequestException('Playlist fetch was aborted.'));
        return;
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      overallTimer = setTimeout(() => {
        const timeoutErr = new BadRequestException(
          `Request to ${allowedHost} timed out after ${FETCH_TIMEOUT_MS}ms.`,
        );
        activeRes?.destroy();
        req?.destroy(timeoutErr);
        finishReject(timeoutErr);
      }, FETCH_TIMEOUT_MS);

      req = https.request(
        {
          protocol: 'https:',
          hostname: parsed.hostname,
          port: 443,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          agent: false,
          servername: parsed.hostname,
          rejectUnauthorized: true,
          timeout: FETCH_TIMEOUT_MS,
          headers: {
            Host: parsed.hostname,
            'User-Agent': BROWSER_USER_AGENT,
            'Accept-Language': 'en-US,en;q=0.9',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Encoding': 'identity',
          },
          lookup: (_host, lookupOpts, cb) => {
            if (lookupOpts && typeof lookupOpts === 'object' && (lookupOpts as any).all) {
              (cb as any)(null, [{ address: pinned.address, family: pinned.family }]);
            } else {
              (cb as any)(null, pinned.address, pinned.family);
            }
          },
        },
        (res) => {
          activeRes = res;
          const peerIp = res.socket?.remoteAddress;
          if (peerIp) {
            const cleanPeer = peerIp.replace(/^\[|\]$/g, '');
            if (UrlValidator.isPrivateIp(cleanPeer)) {
              res.destroy();
              finishReject(
                new BadRequestException('Blocked connection to private/reserved remote peer.'),
              );
              return;
            }
          }

          const statusCode = res.statusCode ?? 0;

          if ([301, 302, 303, 307, 308].includes(statusCode)) {
            const locHeader = res.headers['location'];
            const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
            res.resume();
            finishResolve({ statusCode, location });
            return;
          }

          if (statusCode === 429) {
            res.resume();
            finishReject(
              new BadRequestException(
                'Playlist platform is temporarily rate-limiting requests. Please try again shortly.',
              ),
            );
            return;
          }

          if (statusCode === 404 || statusCode === 403 || statusCode === 401) {
            res.resume();
            finishReject(
              new BadRequestException(
                'Playlist could not be accessed. Please verify the playlist is public and the URL is valid.',
              ),
            );
            return;
          }

          if (statusCode < 200 || statusCode >= 300) {
            res.resume();
            finishReject(
              new BadRequestException(
                `Playlist page could not be fetched (status ${statusCode}).`,
              ),
            );
            return;
          }

          // Strict Content-Type validation before reading/parsing body (L1)
          const rawCtHeader = res.headers['content-type'];
          const rawCt = Array.isArray(rawCtHeader) ? rawCtHeader[0] : rawCtHeader || '';
          const mediaType = String(rawCt).split(';')[0].trim().toLowerCase();
          if (mediaType !== 'text/html' && mediaType !== 'application/xhtml+xml') {
            res.destroy();
            finishReject(
              new BadRequestException(
                `Playlist endpoint returned unsupported content type "${mediaType || 'unknown'}". Expected HTML.`,
              ),
            );
            return;
          }

          // Reject declared oversized body upfront
          const lenHeader = res.headers['content-length'];
          const rawLen = Array.isArray(lenHeader) ? lenHeader[0] : lenHeader;
          if (rawLen && /^\d+$/.test(String(rawLen).trim())) {
            const declaredBytes = Number(String(rawLen).trim());
            if (Number.isFinite(declaredBytes) && declaredBytes > MAX_HTML_BYTES) {
              res.destroy();
              finishReject(
                new BadRequestException('Playlist page exceeded maximum allowed response size.'),
              );
              return;
            }
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on('data', (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (buf.byteLength === 0) return;
            totalBytes += buf.byteLength;
            if (totalBytes > MAX_HTML_BYTES) {
              res.destroy();
              finishReject(
                new BadRequestException('Playlist page exceeded maximum allowed response size.'),
              );
              return;
            }
            chunks.push(buf);
          });

          res.on('end', () => {
            if (settled) return;
            finishResolve({
              statusCode,
              html: Buffer.concat(chunks).toString('utf8'),
            });
          });

          res.on('error', (streamErr) => {
            finishReject(streamErr);
          });
        },
      );

      req.setTimeout(FETCH_TIMEOUT_MS, () => {
        const timeoutErr = new BadRequestException(
          `Connection to ${allowedHost} timed out after ${FETCH_TIMEOUT_MS}ms.`,
        );
        req.destroy(timeoutErr);
        finishReject(timeoutErr);
      });

      req.on('error', (reqErr) => {
        finishReject(reqErr);
      });

      req.end();
    });
  }

  private async fetchPublicHtml(
    url: string,
    allowedHost: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const visited = new Set<string>();
    let currentUrl = url;

    try {
      for (let hop = 0; hop <= MAX_HTML_REDIRECTS; hop++) {
        // Resolve + validate DNS and pin resolved address per hop
        const resolved = await UrlValidator.resolveAndValidateUrl(currentUrl, [allowedHost]);

        if (visited.has(currentUrl)) {
          throw new BadRequestException('Playlist URL redirect loop detected.');
        }
        visited.add(currentUrl);

        const response = await this.fetchPinnedHtmlOnce(resolved, allowedHost, signal);

        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          if (!response.location) {
            throw new BadRequestException(
              'Playlist platform returned an incomplete redirect response.',
            );
          }
          if (hop >= MAX_HTML_REDIRECTS) {
            throw new BadRequestException(
              'Playlist URL exceeded maximum allowed redirects.',
            );
          }

          let nextUrl: string;
          try {
            nextUrl = new URL(response.location, currentUrl).toString();
          } catch {
            throw new BadRequestException('Playlist redirect destination URL is invalid.');
          }
          currentUrl = nextUrl;
          continue;
        }

        return response.html || '';
      }

      throw new BadRequestException('Playlist URL exceeded maximum allowed redirects.');
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(
        `Public playlist HTML fetch failed for host=${allowedHost}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadRequestException(
        'Could not fetch playlist details from the external platform. Please try again.',
      );
    }
  }

  private async extractSpotifyPlaylist(
    target: DetectedPlaylistTarget,
    signal?: AbortSignal,
  ): Promise<ExtractedPlaylist> {
    const startUrl = `https://open.spotify.com/embed/playlist/${target.externalPlaylistId}`;
    const visitedPages = new Set<string>();
    const allTracks: ExtractedPlaylistTrack[] = [];
    const warnings: string[] = [];

    let playlistTitle = 'Imported Spotify Playlist';
    let subtitle: string | undefined;
    let coverUrl: string | null = null;
    let declaredTotal: number | null = null;
    let hasMoreFromSource = false;
    let nextUrl: string | null = startUrl;

    for (let page = 0; page < MAX_EXTRACTION_PAGES && nextUrl; page++) {
      if (visitedPages.has(nextUrl)) {
        hasMoreFromSource = true;
        warnings.push('Spotify pagination repeated a cursor; stopped safely to preserve extracted tracks.');
        break;
      }
      visitedPages.add(nextUrl);

      const html = await this.fetchPublicHtml(nextUrl, 'open.spotify.com', signal);
      nextUrl = null;

      let parsedNextData = false;
      const nextDataRaw = extractScriptContent(html, '__NEXT_DATA__');
      if (nextDataRaw) {
        try {
          const nextData = JSON.parse(nextDataRaw) as Record<string, any>;
          const entity =
            nextData?.props?.pageProps?.state?.data?.entity ??
            nextData?.props?.pageProps?.entity;

          if (entity && Array.isArray(entity.trackList)) {
            parsedNextData = true;
            if (page === 0) {
              playlistTitle =
                String(entity.name || entity.title || 'Imported Spotify Playlist').trim();
              if (typeof entity.subtitle === 'string' && entity.subtitle.trim()) {
                subtitle = entity.subtitle.trim();
              }
              coverUrl = validateSafeCoverUrl(
                entity?.coverArt?.sources?.[0]?.url ?? entity?.images?.[0]?.url,
              );
            }

            const pageDeclaredTotal = Number(
              entity.totalTracks ?? entity.tracksTotal ?? entity.trackCount ?? entity.tracks?.total,
            );
            if (Number.isFinite(pageDeclaredTotal) && pageDeclaredTotal > 0) {
              declaredTotal = pageDeclaredTotal;
            }

            for (const item of entity.trackList) {
              if (allTracks.length >= MAX_PLAYLIST_IMPORT_TRACKS) {
                hasMoreFromSource = true;
                break;
              }
              const idx = allTracks.length;
              const rawTrackTitle = String(item?.title || item?.name || '').trim();
              const rawArtist = String(
                item?.subtitle ||
                  (Array.isArray(item?.artists)
                    ? item.artists.map((a: any) => a?.name).filter(Boolean).join(', ')
                    : ''),
              )
                .replace(/\u00a0/g, ' ')
                .trim();

              allTracks.push({
                position: idx,
                title: rawTrackTitle || `Track #${idx + 1}`,
                artist: rawArtist || 'Unknown Artist',
                durationMs:
                  typeof item?.duration === 'number' && item.duration > 0
                    ? Math.round(item.duration)
                    : 0,
                ...(typeof item?.uri === 'string' ? { sourceTrackId: item.uri } : {}),
                isUnavailable: !rawTrackTitle,
              });
            }

            const rawNextPage =
              entity?.nextPageUrl ?? entity?.pagingInfo?.nextUrl ?? entity?.nextUrl ?? null;
            if (
              allTracks.length < MAX_PLAYLIST_IMPORT_TRACKS &&
              typeof rawNextPage === 'string' &&
              rawNextPage.trim()
            ) {
              try {
                const candidate = new URL(rawNextPage.trim(), 'https://open.spotify.com').toString();
                if (new URL(candidate).hostname.toLowerCase() === 'open.spotify.com') {
                  nextUrl = candidate;
                }
              } catch {
                // Ignore invalid continuation URL
              }
            } else if (entity?.hasMore === true) {
              hasMoreFromSource = true;
            } else if (
              entity.trackList.length >= 100 &&
              (!declaredTotal || declaredTotal > allTracks.length)
            ) {
              // Spotify public embed truncates unpaginated playlists at 100 tracks
              hasMoreFromSource = true;
            }
          }
        } catch (err) {
          this.logger.warn(
            `Spotify __NEXT_DATA__ parse error: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (!parsedNextData && page === 0) {
        // Fallback to LD+JSON if embed structure shifts
        const ldBlocks = extractLdJsonBlocks(html);
        const ldPlaylist = ldBlocks.find((b) => b?.['@type'] === 'MusicPlaylist');
        if (ldPlaylist && Array.isArray(ldPlaylist.track) && ldPlaylist.track.length > 0) {
          const ldTotal = Number(ldPlaylist.numTracks);
          if (Number.isFinite(ldTotal) && ldTotal > 0) {
            declaredTotal = ldTotal;
          }
          playlistTitle = String(ldPlaylist.name || 'Imported Spotify Playlist').trim();
          subtitle =
            typeof ldPlaylist.description === 'string' ? ldPlaylist.description : undefined;
          coverUrl = validateSafeCoverUrl(ldPlaylist.image);
          for (const t of ldPlaylist.track) {
            if (allTracks.length >= MAX_PLAYLIST_IMPORT_TRACKS) {
              hasMoreFromSource = true;
              break;
            }
            const idx = allTracks.length;
            allTracks.push({
              position: idx,
              title: String(t?.name || `Track #${idx + 1}`).trim(),
              artist: String(
                t?.byArtist?.name ||
                  (Array.isArray(t?.byArtist) ? t.byArtist[0]?.name : '') ||
                  'Unknown Artist',
              ).trim(),
              durationMs: parseIsoDurationToMs(t?.duration),
              isUnavailable: !t?.name,
            });
          }
        }
      }
    }

    if (allTracks.length === 0) {
      throw new BadRequestException(
        'Could not extract tracks from this Spotify playlist. Make sure the playlist is public and not empty.',
      );
    }

    if (nextUrl !== null) {
      hasMoreFromSource = true;
    }
    if (declaredTotal !== null && allTracks.length < declaredTotal) {
      hasMoreFromSource = true;
    }

    if (hasMoreFromSource) {
      warnings.push(
        declaredTotal
          ? `Extracted ${allTracks.length} of ${declaredTotal} tracks from Spotify public embed.`
          : `Extracted ${allTracks.length} tracks; Spotify public embed responses do not guarantee completeness beyond 100 tracks.`,
      );
    }

    return {
      platform: 'spotify',
      sourceUrl: target.normalizedUrl,
      externalPlaylistId: target.externalPlaylistId,
      title: playlistTitle,
      description: subtitle,
      coverUrl,
      tracks: allTracks,
      isComplete: !hasMoreFromSource,
      truncated: hasMoreFromSource,
      sourceTrackCount: declaredTotal,
      warnings,
    };
  }

  private async extractAppleMusicPlaylist(
    target: DetectedPlaylistTarget,
    signal?: AbortSignal,
  ): Promise<ExtractedPlaylist> {
    const visitedPages = new Set<string>();
    const allTracks: ExtractedPlaylistTrack[] = [];
    const warnings: string[] = [];

    let playlistTitle = 'Imported Apple Music Playlist';
    let playlistDescription: string | undefined;
    let coverUrl: string | null = null;
    let declaredTotal: number | null = null;
    let hasMoreFromSource = false;
    let nextUrl: string | null = target.normalizedUrl;

    for (let page = 0; page < MAX_EXTRACTION_PAGES && nextUrl; page++) {
      if (visitedPages.has(nextUrl)) {
        hasMoreFromSource = true;
        warnings.push('Apple Music pagination repeated a cursor; stopped safely with extracted tracks.');
        break;
      }
      visitedPages.add(nextUrl);

      const html = await this.fetchPublicHtml(nextUrl, 'music.apple.com', signal);
      nextUrl = null;

      // Parse serialized-server-data up front so it can BOTH enrich JSON-LD tracks missing `byArtist`
      // AND act as primary structured tracklist fallback when JSON-LD is absent.
      const serverTracks: Array<ExtractedPlaylistTrack & { songId?: string }> = [];
      const serverById = new Map<string, { artist: string; durationMs: number }>();
      const serverByTitle = new Map<string, Array<{ artist: string; durationMs: number }>>();
      let ssdNextCursor: string | null = null;

      const serverDataRaw = extractScriptContent(html, 'serialized-server-data');
      if (serverDataRaw) {
        try {
          const parsed = JSON.parse(serverDataRaw);

          const walk = (node: unknown) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) {
              for (const item of node) walk(item);
              return;
            }
            const obj = node as Record<string, any>;
            if (
              obj.kind === 'playlist-detail-header' ||
              obj.itemKind === 'playlistHeader'
            ) {
              if (typeof obj.title === 'string' && obj.title.trim()) {
                playlistTitle = obj.title.trim();
              }
              const rawArtUrl = obj.artwork?.url;
              if (!coverUrl && typeof rawArtUrl === 'string' && rawArtUrl.trim()) {
                coverUrl = validateSafeCoverUrl(
                  rawArtUrl.replace('{w}', '600').replace('{h}', '600'),
                );
              }
            }
            const maybeTotal = Number(obj.trackCount ?? obj.numTracks ?? obj.totalTrackCount);
            if (Number.isFinite(maybeTotal) && maybeTotal > 0) {
              declaredTotal = Math.max(declaredTotal ?? 0, maybeTotal);
            }
            if (typeof obj.nextPageUrl === 'string' && obj.nextPageUrl.trim() && !ssdNextCursor) {
              ssdNextCursor = obj.nextPageUrl.trim();
            } else if (obj.hasMore === true) {
              hasMoreFromSource = true;
            }

            const rawSubtitleArtist = Array.isArray(obj.subtitleLinks)
              ? obj.subtitleLinks
                  .map((l: any) => (typeof l?.title === 'string' ? l.title.trim() : ''))
                  .filter(Boolean)
                  .join(', ')
              : '';
            const candidateArtist =
              typeof obj.artistName === 'string' && obj.artistName.trim()
                ? obj.artistName.trim()
                : rawSubtitleArtist;

            if (
              typeof obj.title === 'string' &&
              candidateArtist &&
              (typeof obj.duration === 'number' || typeof obj.trackNumber === 'number')
            ) {
              const titleStr = obj.title.trim();
              const durMs =
                typeof obj.duration === 'number' && obj.duration > 0
                  ? Math.round(obj.duration)
                  : 0;
              const songIdRaw =
                obj.contentDescriptor?.identifiers?.storeAdamID ??
                (typeof obj.id === 'string' ? obj.id.match(/(\d{5,})$/)?.[1] : undefined);
              const songId = typeof songIdRaw === 'string' && songIdRaw ? songIdRaw : undefined;

              if (songId && !serverById.has(songId)) {
                serverById.set(songId, { artist: candidateArtist, durationMs: durMs });
              }
              const normTitle = titleStr.toLowerCase();
              const titleList = serverByTitle.get(normTitle) ?? [];
              titleList.push({ artist: candidateArtist, durationMs: durMs });
              serverByTitle.set(normTitle, titleList);

              serverTracks.push({
                position: serverTracks.length,
                title: titleStr,
                artist: candidateArtist,
                durationMs: durMs,
                songId,
              });
              return;
            }
            for (const val of Object.values(obj)) {
              walk(val);
            }
          };

          walk(parsed);
        } catch {
          // Ignore parse fallback error
        }
      }

      // 1. Prefer structured schema.org MusicPlaylist JSON-LD (enriched with serialized-server-data artists when omitted)
      const ldBlocks = extractLdJsonBlocks(html);
      const ldPlaylist = ldBlocks.find(
        (b) =>
          b?.['@type'] === 'MusicPlaylist' ||
          (Array.isArray(b?.['@graph']) &&
            b['@graph'].some((g: any) => g?.['@type'] === 'MusicPlaylist')),
      );
      const resolvedLd =
        ldPlaylist?.['@type'] === 'MusicPlaylist'
          ? ldPlaylist
          : ldPlaylist?.['@graph']?.find((g: any) => g?.['@type'] === 'MusicPlaylist');

      if (resolvedLd && Array.isArray(resolvedLd.track) && resolvedLd.track.length > 0) {
        if (page === 0) {
          playlistTitle = String(resolvedLd.name || playlistTitle).trim();
          playlistDescription =
            typeof resolvedLd.description === 'string'
              ? resolvedLd.description.slice(0, 300)
              : undefined;
          coverUrl =
            coverUrl ||
            validateSafeCoverUrl(
              typeof resolvedLd.image === 'string' ? resolvedLd.image : resolvedLd.image?.url,
            );
        }
        const ldTotal = Number(resolvedLd.numTracks);
        if (Number.isFinite(ldTotal) && ldTotal > 0) {
          declaredTotal = ldTotal;
        }

        const consumedTitleIdx = new Map<string, number>();
        for (const t of resolvedLd.track) {
          if (allTracks.length >= MAX_PLAYLIST_IMPORT_TRACKS) {
            hasMoreFromSource = true;
            break;
          }
          const idx = allTracks.length;
          const item = t?.item ?? t;
          const ldArtist =
            typeof item?.byArtist === 'string'
              ? item.byArtist
              : Array.isArray(item?.byArtist)
                ? item.byArtist.map((a: any) => a?.name).filter(Boolean).join(', ')
                : item?.byArtist?.name || '';
          const title = String(item?.name || '').trim();
          const itemUrl = typeof item?.url === 'string' ? item.url : '';
          const songIdMatch = itemUrl.match(/[?&]i=(\d+)|\/(\d+)(?:\?|$)/);
          const songId = songIdMatch?.[1] || songIdMatch?.[2];

          let enriched = songId ? serverById.get(songId) : undefined;
          if (!enriched && title) {
            const norm = title.toLowerCase();
            const candidates = serverByTitle.get(norm);
            if (candidates && candidates.length > 0) {
              const seenCount = consumedTitleIdx.get(norm) ?? 0;
              enriched = candidates[Math.min(seenCount, candidates.length - 1)];
              consumedTitleIdx.set(norm, seenCount + 1);
            }
          }

          const finalArtist = String(ldArtist || enriched?.artist || 'Unknown Artist').trim();
          const ldDur = parseIsoDurationToMs(item?.duration);
          const finalDur = enriched?.durationMs && enriched.durationMs > 0 ? enriched.durationMs : ldDur;

          allTracks.push({
            position: idx,
            title: title || `Track #${idx + 1}`,
            artist: finalArtist || 'Unknown Artist',
            durationMs: finalDur,
            isUnavailable: !title,
          });
        }

        const linkNextMatch = html.match(/<link[^>]*\brel=["']next["'][^>]*\bhref=["']([^"']+)["']/i);
        const candidateNext = resolvedLd.nextUrl || ssdNextCursor || linkNextMatch?.[1] || null;
        if (
          allTracks.length < MAX_PLAYLIST_IMPORT_TRACKS &&
          typeof candidateNext === 'string' &&
          candidateNext.trim()
        ) {
          try {
            const absNext = new URL(candidateNext.trim(), 'https://music.apple.com').toString();
            if (
              new URL(absNext).hostname.toLowerCase() === 'music.apple.com' &&
              !absNext.includes('/v1/catalog/')
            ) {
              nextUrl = absNext;
            } else {
              hasMoreFromSource = true;
            }
          } catch {
            // Ignore malformed next link
          }
        } else if (declaredTotal === null && resolvedLd.track.length >= 100) {
          hasMoreFromSource = true;
        }
        continue;
      }

      // 2. Fallback: use Apple Music serialized-server-data extracted tracks when JSON-LD is absent
      if (serverTracks.length > 0) {
        for (const trk of serverTracks) {
          if (allTracks.length >= MAX_PLAYLIST_IMPORT_TRACKS) {
            hasMoreFromSource = true;
            break;
          }
          allTracks.push({
            position: allTracks.length,
            title: trk.title,
            artist: trk.artist,
            durationMs: trk.durationMs,
          });
        }
        if (ssdNextCursor && allTracks.length < MAX_PLAYLIST_IMPORT_TRACKS) {
          try {
            const cand = new URL(ssdNextCursor, 'https://music.apple.com').toString();
            if (
              new URL(cand).hostname.toLowerCase() === 'music.apple.com' &&
              !cand.includes('/v1/catalog/')
            ) {
              nextUrl = cand;
            } else {
              hasMoreFromSource = true;
            }
          } catch {
            hasMoreFromSource = true;
          }
        }
      }
    }

    if (allTracks.length === 0) {
      throw new BadRequestException(
        'Could not extract tracks from this Apple Music playlist. Make sure the playlist is public and not empty.',
      );
    }

    if (nextUrl !== null) {
      hasMoreFromSource = true;
    }
    if (declaredTotal !== null && allTracks.length < declaredTotal) {
      hasMoreFromSource = true;
    }

    if (hasMoreFromSource) {
      warnings.push(
        declaredTotal
          ? `Extracted ${allTracks.length} of ${declaredTotal} tracks from Apple Music public page (remaining tracks require paginated storefront loading).`
          : `Extracted ${allTracks.length} tracks; Apple Music public HTML did not expose full pagination for additional tracks.`,
      );
    }

    return {
      platform: 'apple_music',
      sourceUrl: target.normalizedUrl,
      externalPlaylistId: target.externalPlaylistId,
      title: playlistTitle,
      description: playlistDescription,
      coverUrl,
      tracks: allTracks,
      isComplete: !hasMoreFromSource,
      truncated: hasMoreFromSource,
      sourceTrackCount: declaredTotal,
      warnings,
    };
  }
}
