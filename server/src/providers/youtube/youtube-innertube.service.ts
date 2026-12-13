/**
 * YouTube InnerTube & YouTube Music Discovery Service
 * Milestone 6.5 — ShareAux-Architecture Search & Related-Track Engine
 *
 * Replaces yt-dlp search subprocesses with direct YouTube InnerTube API calls
 * (`youtubei/v1/search`, `music.youtube.com/youtubei/v1/next`, `music.youtube.com/youtubei/v1/browse`)
 * and bounded non-blocking metadata enrichment.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ExternalDiscoveryResponse,
  ExternalPlaylistResult,
  NormalizedTrack,
} from '../interfaces/music-provider.interface';
import { RedisCacheService } from '../cache/redis-cache.service';
import {
  evaluateSearchTrackMatch,
  rankSearchTracks,
} from '../search-relevance.util';
import {
  extractBaseSongIdentity,
  isSameUnderlyingSong,
  resolveConservativeArtistTitle,
  type BaseSongIdentity,
} from '../../common/title-cleaner';

const YOUTUBE_INNERTUBE_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
const YOUTUBE_INNERTUBE_NEXT_URL = 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false';
const YTM_INNERTUBE_NEXT_URL = 'https://music.youtube.com/youtubei/v1/next?prettyPrint=false';
const YTM_INNERTUBE_BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';
const MUSICBRAINZ_RECORDING_URL = 'https://musicbrainz.org/ws/2/recording';

const WEB_CLIENT_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250101.00.00',
    hl: 'en',
    gl: 'US',
  },
};

const WEB_REMIX_CLIENT_CONTEXT = {
  client: {
    clientName: 'WEB_REMIX',
    clientVersion: '1.20250101.01.00',
    hl: 'en',
    gl: 'US',
  },
};

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VIDEO_SEARCH_PARAMS = 'EgIQAQ==';
const PLAYLIST_SEARCH_PARAMS = 'EgIQAw==';

const TRACK_MIN_DURATION_SEC = 30;
const TRACK_MAX_DURATION_SEC = 900;
const RELATED_MIN_DURATION_SEC = 45;
const RELATED_MAX_DURATION_SEC = 600;
const INNERTUBE_TIMEOUT_MS = 8000;
const ENRICHMENT_TIMEOUT_MS = 1800;
const MUSICBRAINZ_MIN_INTERVAL_MS = 1100;
const RADIO_CACHE_TTL_SEC = 1800;
const RADIO_FAILURE_THRESHOLD = 2;
const RADIO_BASE_COOLDOWN_MS = 60_000;
const RADIO_MAX_COOLDOWN_MS = 300_000;

export type InnerTubeCircuitState = 'closed' | 'open' | 'half_open';

export interface InnerTubeCircuitStatus {
  state: InnerTubeCircuitState;
  consecutiveFailures: number;
  openCount: number;
  cooldownRemainingMs: number;
  halfOpenInFlight: boolean;
}

export interface ParsedInnertubeVideo {
  videoId: string;
  title: string;
  channelName: string;
  artistBrowseId?: string;
  durationSec: number;
  views: number;
  isOfficialArtist: boolean;
  isVerified: boolean;
  isTopicChannel: boolean;
  thumbnail: string;
}

@Injectable()
export class YouTubeInnertubeService {
  private readonly logger = new Logger(YouTubeInnertubeService.name);
  private readonly searchCacheTtlSec: number;
  private readonly metadataCacheTtlSec: number;
  private mbLastRequestAt = 0;
  private mbQueue: Promise<void> = Promise.resolve();
  private readonly inFlightRelated = new Map<string, Promise<NormalizedTrack[]>>();
  private radioCircuitState: InnerTubeCircuitState = 'closed';
  private radioConsecutiveFailures = 0;
  private radioCooldownUntilMs = 0;
  private radioHalfOpenInFlight = false;
  private radioOpenCount = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly cache: RedisCacheService,
  ) {
    this.searchCacheTtlSec = this.configService.get<number>('youtube.searchCacheTtlSec', 300);
    this.metadataCacheTtlSec = this.configService.get<number>('youtube.metadataCacheTtlSec', 900);
  }

  public getRadioCircuitStatus(): InnerTubeCircuitStatus {
    return {
      state: this.radioCircuitState,
      consecutiveFailures: this.radioConsecutiveFailures,
      openCount: this.radioOpenCount,
      cooldownRemainingMs: Math.max(0, this.radioCooldownUntilMs - Date.now()),
      halfOpenInFlight: this.radioHalfOpenInFlight,
    };
  }

  public resetRadioCircuitState(): void {
    this.radioCircuitState = 'closed';
    this.radioConsecutiveFailures = 0;
    this.radioCooldownUntilMs = 0;
    this.radioHalfOpenInFlight = false;
    this.radioOpenCount = 0;
  }

  private tryEnterRadioCircuit(): { allowed: boolean; isProbe: boolean } {
    const now = Date.now();
    if (this.radioCircuitState === 'open') {
      if (now < this.radioCooldownUntilMs) {
        return { allowed: false, isProbe: false };
      }
      this.radioCircuitState = 'half_open';
    }
    if (this.radioCircuitState === 'half_open') {
      if (this.radioHalfOpenInFlight) {
        return { allowed: false, isProbe: false };
      }
      this.radioHalfOpenInFlight = true;
      return { allowed: true, isProbe: true };
    }
    return { allowed: true, isProbe: false };
  }

  private recordRadioSuccess(isProbe: boolean): void {
    if (isProbe) {
      this.radioHalfOpenInFlight = false;
    }
    if (this.radioCircuitState !== 'closed') {
      this.logger.log('[YTMusicRadio] Circuit breaker closed after successful recovery probe');
    }
    this.radioCircuitState = 'closed';
    this.radioConsecutiveFailures = 0;
    this.radioCooldownUntilMs = 0;
    this.radioOpenCount = 0;
  }

  private recordRadioFailure(err: unknown, isProbe: boolean): void {
    if (isProbe) {
      this.radioHalfOpenInFlight = false;
    }
    const statusCode =
      typeof (err as { statusCode?: unknown })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : undefined;
    const isRateLimited = statusCode === 429;
    const isServerError = typeof statusCode === 'number' && statusCode >= 500;
    const isAbortOrNetwork =
      statusCode === undefined ||
      (err instanceof Error && (err.name === 'AbortError' || /timeout|fetch|network|ECONN|ENOTFOUND|ETIMEDOUT/i.test(err.message)));

    if (!isRateLimited && !isServerError && !isAbortOrNetwork && !isProbe) {
      return;
    }

    this.radioConsecutiveFailures += 1;
    if (isRateLimited || isProbe || this.radioConsecutiveFailures >= RADIO_FAILURE_THRESHOLD) {
      this.radioOpenCount += 1;
      const exponent = Math.min(Math.max(0, this.radioOpenCount - 1), 4);
      const cooldownMs = Math.min(
        RADIO_BASE_COOLDOWN_MS * Math.pow(2, exponent),
        RADIO_MAX_COOLDOWN_MS,
      );
      this.radioCircuitState = 'open';
      this.radioCooldownUntilMs = Date.now() + cooldownMs;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[YTMusicRadio] Circuit breaker opened for ${Math.round(cooldownMs / 1000)}s (status=${statusCode ?? 'network'}, failures=${this.radioConsecutiveFailures}): ${msg}`,
      );
    }
  }

  /**
   * Executes direct YouTube InnerTube video search (+ playlist discovery on page 1)
   * with music-specific relevance ranking, filtering, and continuation support.
   */
  public async searchDiscovery(
    rawQuery: string,
    limit = 20,
    continuation?: string,
  ): Promise<ExternalDiscoveryResponse> {
    const query = (rawQuery || '').trim();
    const cleanCont = (continuation || '').trim() || undefined;
    if (!query && !cleanCont) {
      return { tracks: [], playlists: [] };
    }

    const safeLimit = Math.min(Math.max(limit, 1), 40);
    const cacheKey = cleanCont
      ? `youtube:innertube:cont:${Buffer.from(cleanCont).toString('base64url').slice(0, 64)}:${safeLimit}`
      : `youtube:innertube:search:${query.toLowerCase()}:${safeLimit}`;

    const cached = await this.cache.get<ExternalDiscoveryResponse>(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const videoSearchPromise = this.fetchVideoSearchPage(query, cleanCont);
      const playlistSearchPromise =
        !cleanCont && query ? this.searchPlaylists(query, 6) : Promise.resolve([]);

      const [videoPage, playlists] = await Promise.all([
        videoSearchPromise,
        playlistSearchPromise,
      ]);

      const ranked = this.rankAndFilterVideos(videoPage.videos, query).slice(0, safeLimit);
      const normalized = ranked.map((v) => this.toNormalizedTrack(v));
      const tracks = !cleanCont && query ? rankSearchTracks(normalized, query) : normalized;

      const response: ExternalDiscoveryResponse = {
        tracks,
        playlists,
        continuation: videoPage.continuation,
      };

      await this.cache.set(cacheKey, response, this.searchCacheTtlSec);
      for (const track of tracks) {
        const metaKey = RedisCacheService.getMetadataKey('youtube', track.externalId);
        void this.cache.set(metaKey, track, this.metadataCacheTtlSec).catch(() => {});
      }

      return response;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`InnerTube search failed for "${query}": ${msg}`);
      return { tracks: [], playlists: [] };
    }
  }

  /**
   * Searches YouTube playlists via InnerTube `params=EgIQAw==`.
   */
  public async searchPlaylists(
    rawQuery: string,
    limit = 6,
  ): Promise<ExternalPlaylistResult[]> {
    const query = (rawQuery || '').trim();
    if (!query) return [];

    const cacheKey = `youtube:innertube:playlists:${query.toLowerCase()}:${limit}`;
    const cached = await this.cache.get<ExternalPlaylistResult[]>(cacheKey);
    if (cached) return cached;

    try {
      const json = await this.postJson(YOUTUBE_INNERTUBE_SEARCH_URL, {
        context: WEB_CLIENT_CONTEXT,
        query,
        params: PLAYLIST_SEARCH_PARAMS,
      });

      const playlists = this.extractPlaylistsFromSearch(json).slice(0, limit);
      await this.cache.set(cacheKey, playlists, this.searchCacheTtlSec);
      return playlists;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(`InnerTube playlist search failed for "${query}": ${msg}`);
      return [];
    }
  }

  /**
   * Discovers related tracks via YouTube Music InnerTube (`WEB_REMIX` Watch Next + Browse)
   * with single-flight coalescing, circuit breaker cooldown/recovery, and base-song deduplication.
   */
  public async getRelatedTracks(
    rawVideoId: string,
    limit = 12,
  ): Promise<NormalizedTrack[]> {
    const videoId = (rawVideoId || '').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return [];

    const safeLimit = Math.min(Math.max(limit, 1), 25);
    const cacheKey = `smartqueue:v2:ytm:radio:${videoId}`;
    const cached = await this.cache.get<NormalizedTrack[]>(cacheKey);
    if (cached) {
      return cached.slice(0, safeLimit);
    }

    const existingFlight = this.inFlightRelated.get(videoId);
    if (existingFlight) {
      const shared = await existingFlight;
      return shared.slice(0, safeLimit);
    }

    const runPromise = this.fetchRelatedTracksInternal(videoId, cacheKey)
      .finally(() => {
        if (this.inFlightRelated.get(videoId) === runPromise) {
          this.inFlightRelated.delete(videoId);
        }
      });

    this.inFlightRelated.set(videoId, runPromise);
    const results = await runPromise;
    return results.slice(0, safeLimit);
  }

  private async fetchRelatedTracksInternal(
    videoId: string,
    cacheKey: string,
  ): Promise<NormalizedTrack[]> {
    const gate = this.tryEnterRadioCircuit();
    if (!gate.allowed) {
      return [];
    }

    const collected: ParsedInnertubeVideo[] = [];
    let currentTitle = '';
    let currentArtist = '';
    let artistBrowseId: string | undefined;
    let primarySucceeded = false;

    // 1. Primary: YouTube Music Watch Next (WEB_REMIX)
    try {
      const ytmNext = await this.postJson(
        YTM_INNERTUBE_NEXT_URL,
        {
          context: WEB_REMIX_CLIENT_CONTEXT,
          videoId,
          isAudioOnly: true,
          params: 'wAEB',
        },
        {
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
        },
      );

      primarySucceeded = true;
      const parsedYtm = this.parseYtmWatchNext(ytmNext, videoId);
      currentTitle = parsedYtm.currentTitle;
      currentArtist = parsedYtm.currentArtist;
      artistBrowseId = parsedYtm.artistBrowseId;
      collected.push(...parsedYtm.related);

      // 1b. If YouTube Music returned an automix radio endpoint (e.g. RDAMVM<videoId>), resolve its 50-track radio mix!
      if (collected.length < 25 && parsedYtm.automixPlaylistId) {
        const ytmRadio = await this.postJson(
          YTM_INNERTUBE_NEXT_URL,
          {
            context: WEB_REMIX_CLIENT_CONTEXT,
            videoId,
            playlistId: parsedYtm.automixPlaylistId,
            params: parsedYtm.automixParams || 'wAEB',
            isAudioOnly: true,
          },
          {
            Origin: 'https://music.youtube.com',
            Referer: 'https://music.youtube.com/',
          },
        );
        const parsedRadio = this.parseYtmWatchNext(ytmRadio, videoId);
        collected.push(...parsedRadio.related);
      }
      this.recordRadioSuccess(gate.isProbe);
    } catch (err: unknown) {
      this.recordRadioFailure(err, gate.isProbe);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(`YT Music next failed for ${videoId}: ${msg}`);
    }

    if (!primarySucceeded && this.radioCircuitState === 'open') {
      return [];
    }

    // 2. Secondary: YT Music Artist Browse ("Fans might also like" / "Top songs") when Watch Next is sparse
    if (collected.length < 15 && artistBrowseId) {
      try {
        const browse = await this.postJson(
          YTM_INNERTUBE_BROWSE_URL,
          {
            context: WEB_REMIX_CLIENT_CONTEXT,
            browseId: artistBrowseId,
          },
          {
            Origin: 'https://music.youtube.com',
            Referer: 'https://music.youtube.com/',
          },
        );
        const browseTracks = this.parseYtmArtistBrowseTracks(browse, videoId);
        collected.push(...browseTracks);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`YT Music browse failed for ${artistBrowseId}: ${msg}`);
      }
    }

    // 3. Fallback: Standard YouTube Watch Next secondaryResults if still sparse
    if (collected.length < 5) {
      try {
        const ytNext = await this.postJson(YOUTUBE_INNERTUBE_NEXT_URL, {
          context: WEB_CLIENT_CONTEXT,
          videoId,
        });
        collected.push(...this.parseYoutubeWatchNext(ytNext, videoId));
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`YouTube Watch Next fallback failed for ${videoId}: ${msg}`);
      }
    }

    // Filter, deduplicate by videoId & shared BaseSongIdentity (preferring studio over alternate versions),
    // and exclude active videoId & seed versions.
    const seenIds = new Set<string>([videoId]);
    const seenIdentities: BaseSongIdentity[] = [];
    if (currentTitle) {
      seenIdentities.push(extractBaseSongIdentity(currentTitle, currentArtist));
    }

    const withIdentities = collected.map((item) => ({
      item,
      identity: extractBaseSongIdentity(item.title, item.channelName),
    }));
    // Stable sort puts studio/clean recordings ahead of live/remix/slowed alternates
    // before deduplicating shared base songs.
    withIdentities.sort((a, b) => {
      if (a.identity.isAlternateVersion === b.identity.isAlternateVersion) return 0;
      return a.identity.isAlternateVersion ? 1 : -1;
    });

    const unique: NormalizedTrack[] = [];
    for (const { item, identity: itemIdentity } of withIdentities) {
      if (!item.videoId || seenIds.has(item.videoId)) continue;
      if (
        item.durationSec > 0 &&
        (item.durationSec < RELATED_MIN_DURATION_SEC || item.durationSec > RELATED_MAX_DURATION_SEC)
      ) {
        continue;
      }

      if (
        itemIdentity.normalizedBaseTitle &&
        seenIdentities.some((existing) => isSameUnderlyingSong(existing, itemIdentity))
      ) {
        continue;
      }

      seenIds.add(item.videoId);
      if (itemIdentity.normalizedBaseTitle) {
        seenIdentities.push(itemIdentity);
      }
      unique.push(this.toNormalizedTrack(item));

      if (unique.length >= 25) break;
    }

    if (unique.length > 0) {
      await this.cache.set(
        cacheKey,
        unique,
        Math.max(this.searchCacheTtlSec, RADIO_CACHE_TTL_SEC),
      );
    }
    return unique;
  }

  /**
   * Bounded non-blocking metadata enrichment for a YouTube track using
   * YT Music InnerTube `next` and rate-limited MusicBrainz recording lookup.
   */
  public async enrichTrackMetadata(track: NormalizedTrack): Promise<NormalizedTrack> {
    const cleanId = (track.externalId || '').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) return track;

    const enrichKey = `youtube:innertube:enriched:${cleanId}`;
    const cached = await this.cache.get<NormalizedTrack>(enrichKey);
    if (cached) return cached;

    let enriched = { ...track };

    try {
      const ytmMeta = await this.fetchYtmTrackMeta(cleanId);
      if (ytmMeta) {
        enriched = {
          ...enriched,
          title: ytmMeta.title || enriched.title,
          artistName: ytmMeta.artistName || enriched.artistName,
          albumTitle: ytmMeta.albumTitle || enriched.albumTitle,
          durationMs: ytmMeta.durationMs > 0 ? ytmMeta.durationMs : enriched.durationMs,
        };
      }

      if (!enriched.albumTitle) {
        const mbMeta = await this.lookupMusicBrainzRecording(
          enriched.title,
          enriched.artistName,
          Math.round(enriched.durationMs / 1000),
        );
        if (mbMeta) {
          enriched = {
            ...enriched,
            albumTitle: mbMeta.albumTitle || enriched.albumTitle,
            releaseDate: mbMeta.releaseDate || enriched.releaseDate,
          };
        }
      }

      await this.cache.set(enrichKey, enriched, this.metadataCacheTtlSec);
    } catch {
      // Enrichment failure must never fail playback or track lookup
    }

    return enriched;
  }

  /**
   * Fetches initial or continuation InnerTube search payload and parses video renderers.
   */
  private async fetchVideoSearchPage(
    query: string,
    continuation?: string,
  ): Promise<{ videos: ParsedInnertubeVideo[]; continuation?: string }> {
    const body = continuation
      ? { context: WEB_CLIENT_CONTEXT, continuation }
      : { context: WEB_CLIENT_CONTEXT, query, params: VIDEO_SEARCH_PARAMS };

    const json = await this.postJson(YOUTUBE_INNERTUBE_SEARCH_URL, body);
    const videos: ParsedInnertubeVideo[] = [];
    let nextContinuation: string | undefined;

    // Initial search path
    const primarySections =
      json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (Array.isArray(primarySections)) {
      for (const section of primarySections) {
        const items = section?.itemSectionRenderer?.contents;
        if (Array.isArray(items)) {
          for (const item of items) {
            const parsed = this.parseVideoRenderer(item?.videoRenderer);
            if (parsed) videos.push(parsed);
          }
        }
        const token = section?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
        if (typeof token === 'string' && token) {
          nextContinuation = token;
        }
      }
    }

    // Continuation search path
    const commands = json?.onResponseReceivedCommands;
    if (Array.isArray(commands)) {
      for (const cmd of commands) {
        const contItems = cmd?.appendContinuationItemsAction?.continuationItems;
        if (!Array.isArray(contItems)) continue;
        for (const entry of contItems) {
          const items = entry?.itemSectionRenderer?.contents;
          if (Array.isArray(items)) {
            for (const item of items) {
              const parsed = this.parseVideoRenderer(item?.videoRenderer);
              if (parsed) videos.push(parsed);
            }
          }
          const directParsed = this.parseVideoRenderer(entry?.videoRenderer);
          if (directParsed) videos.push(directParsed);

          const token =
            entry?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
          if (typeof token === 'string' && token) {
            nextContinuation = token;
          }
        }
      }
    }

    return { videos, continuation: nextContinuation };
  }

  public parseVideoRenderer(vr: any): ParsedInnertubeVideo | null {
    if (!vr || typeof vr.videoId !== 'string' || !vr.videoId) return null;

    const title = this.extractText(vr.title);
    if (!title) return null;

    const lengthText = this.extractText(vr.lengthText);
    // Exclude live streams / upcoming premieres lacking finite length
    if (!lengthText || /live/i.test(lengthText)) return null;

    const durationSec = this.parseDurationSec(lengthText);
    if (durationSec < TRACK_MIN_DURATION_SEC || durationSec > TRACK_MAX_DURATION_SEC) {
      return null;
    }

    const rawChannel =
      this.extractText(vr.ownerText) ||
      this.extractText(vr.longBylineText) ||
      this.extractText(vr.shortBylineText) ||
      'YouTube';

    const isTopicChannel = / - Topic$/i.test(rawChannel);
    const channelName = rawChannel.replace(/\s*-\s*Topic$/i, '').trim() || rawChannel;

    const badges: any[] = Array.isArray(vr.ownerBadges) ? vr.ownerBadges : [];
    const isOfficialArtist = badges.some((b) => {
      const mbr = b?.metadataBadgeRenderer;
      const style = mbr?.style || '';
      const icon = mbr?.icon?.iconType || '';
      const tooltip = mbr?.tooltip || '';
      return (
        style === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' ||
        style.includes('OFFICIAL_ARTIST') ||
        style.includes('MUSIC') ||
        icon === 'AUDIO_BADGE' ||
        /official artist/i.test(tooltip)
      );
    });
    const isVerified =
      isOfficialArtist ||
      badges.some((b) => (b?.metadataBadgeRenderer?.style || '').includes('BADGE_STYLE_TYPE_VERIFIED'));

    const viewsText = this.extractText(vr.viewCountText);
    const views = this.parseViewCount(viewsText);

    return {
      videoId: vr.videoId,
      title,
      channelName,
      durationSec,
      views,
      isOfficialArtist,
      isVerified,
      isTopicChannel,
      thumbnail: `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`,
    };
  }

  public rankAndFilterVideos(
    videos: ParsedInnertubeVideo[],
    rawQuery: string,
  ): ParsedInnertubeVideo[] {
    const queryLower = (rawQuery || '').toLowerCase().trim();
    const queryTokens = this.tokenize(queryLower);

    // Respect explicit user intent for versions/types
    const wantsCover = /\b(cover|tribute|acoustic cover)\b/i.test(queryLower);
    const wantsKaraoke = /\b(karaoke|instrumental)\b/i.test(queryLower);
    const wantsReaction = /\b(react|reaction|review|analysis|breakdown)\b/i.test(queryLower);
    const wantsTutorial = /\b(tutorial|lesson|chords|guitar|piano|how to play|tabs)\b/i.test(queryLower);
    const wantsModified = /\b(slowed|reverb|nightcore|sped up|8d|bass boosted)\b/i.test(queryLower);
    const wantsExtended = /\b(10 minute|extended|long|full album|hour)\b/i.test(queryLower);

    const scored = videos.map((video) => {
      let score = 0;
      const titleLower = video.title.toLowerCase();
      const channelLower = video.channelName.toLowerCase();
      const combined = `${titleLower} ${channelLower}`;

      // Pre-evaluate exact artist/title & version match tier to prevent exact official
      // studio uploads from being pushed below covers/live/wrong-artist before outer ranking.
      const matchEval = queryLower
        ? evaluateSearchTrackMatch(
            {
              id: `youtube:${video.videoId}`,
              provider: 'youtube',
              externalId: video.videoId,
              title: video.title,
              artistName: video.channelName || 'YouTube',
              artistId: video.artistBrowseId,
              durationMs: Math.round((video.durationSec || 0) * 1000),
              artworkUrl: video.thumbnail || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
              sourceAttribution: 'YouTube',
              isOfficialArtist: video.isOfficialArtist,
              isVerified: video.isVerified,
              views: video.views || undefined,
              isPlayable: true,
              isAvailable: true,
              playbackCapabilities: { streamType: 'direct_url', seekable: true },
            },
            rawQuery,
          )
        : null;
      if (matchEval?.isVerifiedExactYouTube) {
        score += 120;
      } else if (matchEval?.isExactArtistTitle) {
        score += 75;
      } else if (matchEval?.priority === 3) {
        score += 25;
      }

      // 1. Query relevance
      if (queryTokens.length > 0) {
        let matched = 0;
        for (const tok of queryTokens) {
          if (combined.includes(tok)) matched++;
        }
        score += (matched / queryTokens.length) * 45;
        if (titleLower.includes(queryLower)) score += 20;
      }

      // 2. Official & Art Track Signals
      if (video.isOfficialArtist) score += 38;
      else if (video.isVerified) score += 16;
      if (video.isTopicChannel) score += 30;

      if (/\b(official audio|official music video|official video)\b/i.test(video.title)) {
        score += 20;
      } else if (/\b(official|lyric video|lyrics|audio|m\/?v)\b/i.test(video.title)) {
        score += 10;
      }

      // 3. Penalties for non-song noise unless explicitly requested (or reward if explicitly requested)
      if (wantsReaction && /\b(reacts?|reaction|review|breakdown|explained)\b/i.test(video.title)) {
        score += 50;
      } else if (!wantsReaction && /\b(reacts?|reaction|review|breakdown|explained|interview|podcast)\b/i.test(video.title)) {
        score -= 65;
      }
      if (wantsTutorial && /\b(tutorial|lesson|how to play|chords?|guitar lesson|piano lesson)\b/i.test(video.title)) {
        score += 50;
      } else if (!wantsTutorial && /\b(tutorial|lesson|how to play|chords?|guitar lesson|piano lesson)\b/i.test(video.title)) {
        score -= 60;
      }
      if (wantsKaraoke && /\b(karaoke|backing track|off vocal|instrumental)\b/i.test(video.title)) {
        score += 50;
      } else if (!wantsKaraoke && /\b(karaoke|backing track|off vocal)\b/i.test(video.title)) {
        score -= 45;
      }
      if (wantsModified && /\b(slowed|reverb|nightcore|sped up|8d|bass boosted)\b/i.test(video.title)) {
        score += 45;
      } else if (!wantsModified && /\b(slowed|reverb|nightcore|sped up|8d audio|bass boosted)\b/i.test(video.title)) {
        score -= 35;
      }
      if (wantsCover && /\b(cover|tribute)\b/i.test(video.title)) {
        score += 45;
      } else if (!wantsCover && !video.isOfficialArtist && /\b(cover|parody|tribute)\b/i.test(video.title)) {
        score -= 32;
      }
      if (/#shorts?\b/i.test(video.title)) {
        score -= 50;
      }
      if (!wantsExtended && video.durationSec > 540) {
        score -= 10;
      }

      // Preserve live/acoustic/remix as valid music entries slightly behind primary studio track (or reward when requested)
      if (/\b(live|acoustic|remix)\b/i.test(queryLower) && /\b(live|acoustic|remix)\b/i.test(video.title)) {
        score += 35;
      } else if (!/\b(live|acoustic|remix)\b/i.test(queryLower) && /\b(live|acoustic|remix)\b/i.test(video.title)) {
        score -= 4;
      }

      // 4. Popularity signal (logarithmic so mega-viral memes can't overwhelm exact artist relevance)
      if (video.views > 0) {
        score += Math.min(18, Math.log10(video.views + 1) * 2.1);
      }

      return { video, score };
    });

    scored.sort((a, b) => b.score - a.score);

    // Deduplicate by videoId and near-identical normalized title+artist+duration
    const seenIds = new Set<string>();
    const seenFuzzy = new Set<string>();
    const results: ParsedInnertubeVideo[] = [];

    for (const { video } of scored) {
      if (seenIds.has(video.videoId)) continue;
      seenIds.add(video.videoId);

      // Keep distinct versions (e.g. Studio vs Taylor's Version vs 10 Minute Version vs Live)
      const fuzzyKey = `${this.normalizeTitleForDedup(video.title)}|${video.channelName.toLowerCase()}|${Math.round(video.durationSec / 4)}`;
      if (seenFuzzy.has(fuzzyKey)) continue;
      seenFuzzy.add(fuzzyKey);

      results.push(video);
    }

    return results;
  }

  private extractPlaylistsFromSearch(json: any): ExternalPlaylistResult[] {
    const results: ExternalPlaylistResult[] = [];
    const seen = new Set<string>();

    const sections =
      json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (!Array.isArray(sections)) return results;

    for (const section of sections) {
      const items = section?.itemSectionRenderer?.contents;
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        const pr = item?.playlistRenderer;
        if (pr?.playlistId && !seen.has(pr.playlistId)) {
          seen.add(pr.playlistId);
          const title = this.extractText(pr.title);
          if (!title) continue;
          const channelName =
            this.extractText(pr.shortBylineText) ||
            this.extractText(pr.longBylineText) ||
            'YouTube';
          const countNum = parseInt(String(pr.videoCount || '').replace(/[^0-9]/g, ''), 10);
          const thumbs = pr?.thumbnails?.[0]?.thumbnails;
          const thumbUrl = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : undefined;

          results.push({
            id: `youtube_playlist:${pr.playlistId}`,
            provider: 'youtube',
            externalId: pr.playlistId,
            title,
            channelName: channelName.replace(/\s*-\s*Topic$/i, '').trim() || channelName,
            artworkUrl: thumbUrl,
            trackCount: Number.isFinite(countNum) ? countNum : undefined,
            sourceAttribution: 'YouTube',
          });
          continue;
        }

        // Handle lockupViewModel playlist responses in newer InnerTube builds
        const lockup = item?.lockupViewModel;
        if (lockup?.contentId && lockup?.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' && !seen.has(lockup.contentId)) {
          seen.add(lockup.contentId);
          const title = lockup?.metadata?.lockupMetadataViewModel?.title?.content;
          if (!title) continue;
          const rows = lockup?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
          const firstRowText = rows?.[0]?.metadataParts?.[0]?.text?.content || 'YouTube';
          const thumbSources =
            lockup?.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image?.sources;
          const thumbUrl =
            Array.isArray(thumbSources) && thumbSources.length > 0
              ? thumbSources[thumbSources.length - 1]?.url
              : undefined;

          results.push({
            id: `youtube_playlist:${lockup.contentId}`,
            provider: 'youtube',
            externalId: lockup.contentId,
            title,
            channelName: firstRowText,
            artworkUrl: thumbUrl,
            sourceAttribution: 'YouTube',
          });
        }
      }
    }

    return results;
  }

  private parseYtmWatchNext(
    json: any,
    excludeVideoId: string,
  ): {
    currentTitle: string;
    currentArtist: string;
    artistBrowseId?: string;
    automixPlaylistId?: string;
    automixParams?: string;
    related: ParsedInnertubeVideo[];
  } {
    const related: ParsedInnertubeVideo[] = [];
    let currentTitle = '';
    let currentArtist = '';
    let artistBrowseId: string | undefined;
    let automixPlaylistId: string | undefined;
    let automixParams: string | undefined;

    const tabs =
      json?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs;
    const contents =
      tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents;

    if (!Array.isArray(contents)) {
      return { currentTitle, currentArtist, related };
    }

    for (const entry of contents) {
      const automix = entry?.automixPreviewVideoRenderer?.content?.automixPlaylistVideoRenderer?.navigationEndpoint?.watchPlaylistEndpoint;
      if (automix?.playlistId) {
        automixPlaylistId = String(automix.playlistId);
        automixParams = automix.params ? String(automix.params) : undefined;
        continue;
      }

      const item = entry?.playlistPanelVideoRenderer;
      if (!item?.videoId) continue;

      const title = this.extractText(item.title);
      const rawArtist =
        this.extractText(item.shortBylineText) ||
        this.extractText(item.longBylineText) ||
        'YouTube Music';
      const channelName = rawArtist.replace(/\s*-\s*Topic$/i, '').trim() || rawArtist;
      const durationSec = this.parseDurationSec(this.extractText(item.lengthText));

      if (item.videoId === excludeVideoId) {
        currentTitle = title;
        currentArtist = channelName;
        const runs = item?.longBylineText?.runs;
        if (Array.isArray(runs)) {
          for (const r of runs) {
            const bid = r?.navigationEndpoint?.browseEndpoint?.browseId;
            if (typeof bid === 'string' && bid.startsWith('UC')) {
              artistBrowseId = bid;
              break;
            }
          }
        }
        continue;
      }

      if (!title) continue;

      const thumbs = item?.thumbnail?.thumbnails;
      const thumbUrl =
        Array.isArray(thumbs) && thumbs.length > 0
          ? thumbs[thumbs.length - 1]?.url
          : `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`;

      related.push({
        videoId: item.videoId,
        title,
        channelName,
        durationSec,
        views: 0,
        isOfficialArtist: false,
        isVerified: true,
        isTopicChannel: true,
        thumbnail: thumbUrl,
      });
    }

    return {
      currentTitle,
      currentArtist,
      artistBrowseId,
      automixPlaylistId,
      automixParams,
      related,
    };
  }

  private parseYtmArtistBrowseTracks(
    json: any,
    excludeVideoId: string,
  ): ParsedInnertubeVideo[] {
    const tracks: ParsedInnertubeVideo[] = [];
    const sections =
      json?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents;
    if (!Array.isArray(sections)) return tracks;

    for (const section of sections) {
      const shelfItems = section?.musicShelfRenderer?.contents;
      if (!Array.isArray(shelfItems)) continue;

      for (const entry of shelfItems) {
        const mrlir = entry?.musicResponsiveListItemRenderer;
        const vid = mrlir?.playlistItemData?.videoId;
        if (!vid || vid === excludeVideoId) continue;

        const cols = mrlir?.flexColumns;
        const title = this.extractText(cols?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
        const artist = this.extractText(cols?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text) || 'YouTube Music';
        if (!title) continue;

        const thumbs = mrlir?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
        const thumbUrl =
          Array.isArray(thumbs) && thumbs.length > 0
            ? thumbs[thumbs.length - 1]?.url
            : `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

        tracks.push({
          videoId: vid,
          title,
          channelName: artist.split('•')[0].trim() || artist,
          durationSec: 0,
          views: 0,
          isOfficialArtist: true,
          isVerified: true,
          isTopicChannel: true,
          thumbnail: thumbUrl,
        });
      }
    }

    return tracks;
  }

  private parseYoutubeWatchNext(json: any, excludeVideoId: string): ParsedInnertubeVideo[] {
    const items: ParsedInnertubeVideo[] = [];
    const results =
      json?.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results;
    if (!Array.isArray(results)) return items;

    for (const entry of results) {
      const lockup = entry?.lockupViewModel;
      if (lockup?.contentId && lockup?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && lockup.contentId !== excludeVideoId) {
        const title = lockup?.metadata?.lockupMetadataViewModel?.title?.content || '';
        const rows = lockup?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
        const rawChannel = rows?.[0]?.metadataParts?.[0]?.text?.content || 'YouTube';
        if (title) {
          items.push({
            videoId: lockup.contentId,
            title,
            channelName: rawChannel.replace(/\s*-\s*Topic$/i, '').trim() || rawChannel,
            durationSec: 0,
            views: 0,
            isOfficialArtist: false,
            isVerified: false,
            isTopicChannel: / - Topic$/i.test(rawChannel),
            thumbnail: `https://i.ytimg.com/vi/${lockup.contentId}/hqdefault.jpg`,
          });
        }
        continue;
      }

      const cvr = entry?.compactVideoRenderer;
      if (!cvr?.videoId || cvr.videoId === excludeVideoId) continue;
      const title = this.extractText(cvr.title);
      const lengthText = this.extractText(cvr.lengthText);
      if (!title || !lengthText || /live/i.test(lengthText)) continue;
      const durationSec = this.parseDurationSec(lengthText);
      if (durationSec < RELATED_MIN_DURATION_SEC || durationSec > RELATED_MAX_DURATION_SEC) continue;

      const rawChannel =
        this.extractText(cvr.longBylineText) ||
        this.extractText(cvr.shortBylineText) ||
        'YouTube';

      items.push({
        videoId: cvr.videoId,
        title,
        channelName: rawChannel.replace(/\s*-\s*Topic$/i, '').trim() || rawChannel,
        durationSec,
        views: this.parseViewCount(this.extractText(cvr.viewCountText)),
        isOfficialArtist: false,
        isVerified: false,
        isTopicChannel: / - Topic$/i.test(rawChannel),
        thumbnail: `https://i.ytimg.com/vi/${cvr.videoId}/hqdefault.jpg`,
      });
    }
    return items;
  }

  private async fetchYtmTrackMeta(
    videoId: string,
  ): Promise<{ title?: string; artistName?: string; albumTitle?: string; durationMs: number } | null> {
    try {
      const json = await this.postJson(
        YTM_INNERTUBE_NEXT_URL,
        {
          context: WEB_REMIX_CLIENT_CONTEXT,
          videoId,
          isAudioOnly: true,
        },
        {
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
        },
        ENRICHMENT_TIMEOUT_MS,
      );

      const tabs =
        json?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs;
      const contents =
        tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents;
      if (!Array.isArray(contents)) return null;

      const current = contents.find((c: any) => c?.playlistPanelVideoRenderer?.videoId === videoId)
        ?.playlistPanelVideoRenderer;
      if (!current) return null;

      const title = this.extractText(current.title);
      const artistName = (
        this.extractText(current.shortBylineText) ||
        this.extractText(current.longBylineText) ||
        ''
      )
        .replace(/\s*-\s*Topic$/i, '')
        .trim();

      let albumTitle: string | undefined;
      const runs = current?.longBylineText?.runs;
      if (Array.isArray(runs)) {
        for (const r of runs) {
          const pageType =
            r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
              ?.browseEndpointContextMusicConfig?.pageType;
          if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && r?.text) {
            albumTitle = String(r.text).trim();
            break;
          }
        }
      }

      const durationSec = this.parseDurationSec(this.extractText(current.lengthText));
      return {
        title: title || undefined,
        artistName: artistName || undefined,
        albumTitle,
        durationMs: durationSec > 0 ? durationSec * 1000 : 0,
      };
    } catch {
      return null;
    }
  }

  private async lookupMusicBrainzRecording(
    title: string,
    artist: string,
    durationSec: number,
  ): Promise<{ albumTitle?: string; releaseDate?: string } | null> {
    if (!title || !artist) return null;

    // Rate-limit MusicBrainz calls (>= 1.1s between outgoing HTTP requests)
    const runTask = async (): Promise<{ albumTitle?: string; releaseDate?: string } | null> => {
      const waitMs = Math.max(0, MUSICBRAINZ_MIN_INTERVAL_MS - (Date.now() - this.mbLastRequestAt));
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      this.mbLastRequestAt = Date.now();

      const cleanTitle = this.normalizeTitleForDedup(title);
      const query = `recording:"${cleanTitle}" AND artist:"${artist}"`;
      const url = `${MUSICBRAINZ_RECORDING_URL}?query=${encodeURIComponent(query)}&fmt=json&limit=5`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ENRICHMENT_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Afterhours/2.0 ( contact@afterhours.local )',
          },
        });
        if (!res.ok) return null;
        const json = await res.json();
        const recordings: any[] = Array.isArray(json?.recordings) ? json.recordings : [];
        if (recordings.length === 0) return null;

        // Pick closest recording matching duration if available
        let best = recordings[0];
        let bestScore = -1;
        for (const rec of recordings) {
          const mbScore = Number(rec.score || 0);
          const recSec = rec.length ? Math.round(rec.length / 1000) : 0;
          const durPenalty =
            durationSec > 0 && recSec > 0 ? Math.min(40, Math.abs(durationSec - recSec) * 2) : 0;
          const total = mbScore - durPenalty;
          if (total > bestScore) {
            bestScore = total;
            best = rec;
          }
        }

        const firstRelease = Array.isArray(best?.releases) ? best.releases[0] : undefined;
        return {
          albumTitle: firstRelease?.title ? String(firstRelease.title) : undefined,
          releaseDate: firstRelease?.date ? String(firstRelease.date) : undefined,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
      }
    };

    const resultPromise = this.mbQueue.then(runTask, runTask);
    this.mbQueue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  public toNormalizedTrack(video: ParsedInnertubeVideo): NormalizedTrack {
    const cleaned = resolveConservativeArtistTitle({
      title: video.title,
      artistName: video.channelName,
      uploaderName: video.channelName,
      isOfficialArtist: video.isOfficialArtist,
      isTopicChannel: video.isTopicChannel,
      provider: 'youtube',
    });
    const uploaderNorm = (video.channelName || '').toLowerCase().trim();
    const artistNorm = cleaned.artistName.toLowerCase().trim();
    const thirdPartyUploader =
      cleaned.splitApplied &&
      !video.isOfficialArtist &&
      !video.isTopicChannel &&
      Boolean(uploaderNorm) &&
      !uploaderNorm.includes(artistNorm) &&
      !artistNorm.includes(uploaderNorm);

    return {
      id: `youtube:${video.videoId}`,
      provider: 'youtube',
      externalId: video.videoId,
      title: cleaned.title,
      artistName: cleaned.artistName || 'YouTube',
      ...(video.channelName ? { uploaderName: video.channelName } : {}),
      ...(cleaned.artists.length > 0 ? { artists: cleaned.artists } : {}),
      artistId: video.artistBrowseId,
      durationMs: Math.round((video.durationSec || 0) * 1000),
      artworkUrl: video.thumbnail || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
      sourceAttribution: 'YouTube',
      isOfficialArtist: thirdPartyUploader ? false : video.isOfficialArtist,
      isVerified: thirdPartyUploader ? false : video.isVerified,
      views: video.views || undefined,
      isPlayable: true,
      isAvailable: true,
      isPreviewOnly: false,
      metadataAvailable: true,
      hasFullTrackPlayback: true,
      hasPreviewOnlyPlayback: false,
      playbackVerified: false,
      playbackCapabilities: {
        streamType: 'direct_url',
        seekable: true,
      },
    };
  }

  private async postJson(
    url: string,
    payload: unknown,
    extraHeaders: Record<string, string> = {},
    timeoutMs = INNERTUBE_TIMEOUT_MS,
  ): Promise<any> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': DESKTOP_USER_AGENT,
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`) as Error & { statusCode?: number };
        err.statusCode = res.status;
        throw err;
      }
      return await res.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  private extractText(field: any): string {
    if (!field) return '';
    if (typeof field === 'string') return field.trim();
    if (typeof field.simpleText === 'string') return field.simpleText.trim();
    if (Array.isArray(field.runs)) {
      return field.runs
        .map((r: any) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
    }
    return '';
  }

  public parseDurationSec(text: string): number {
    if (!text) return 0;
    const parts = text
      .trim()
      .split(':')
      .map((p) => parseInt(p, 10));
    if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return parts[0];
    return 0;
  }

  public parseViewCount(text: string): number {
    if (!text) return 0;
    const clean = text.replace(/views?/i, '').trim().toUpperCase();
    const match = clean.match(/^([\d,.]+)\s*([KMB])?$/);
    if (!match) {
      const digits = parseInt(clean.replace(/[^0-9]/g, ''), 10);
      return Number.isFinite(digits) ? digits : 0;
    }
    const num = parseFloat(match[1].replace(/,/g, ''));
    if (!Number.isFinite(num)) return 0;
    const suffix = match[2];
    if (suffix === 'B') return Math.round(num * 1_000_000_000);
    if (suffix === 'M') return Math.round(num * 1_000_000);
    if (suffix === 'K') return Math.round(num * 1_000);
    return Math.round(num);
  }

  private tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2);
  }

  private normalizeTitleForDedup(title: string): string {
    return title
      .toLowerCase()
      .replace(/\[(official|audio|video|hd|4k|lyrics?)\]/gi, '')
      .replace(/\((official\s*(music\s*)?(video|audio)|lyric\s*video|lyrics|hd|4k)\)/gi, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeSignature(title: string, artist: string): string {
    const t = this.normalizeTitleForDedup(title);
    const a = (artist || '')
      .toLowerCase()
      .replace(/\s*-\s*topic$/i, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return t ? `${t}|${a}` : '';
  }
}
