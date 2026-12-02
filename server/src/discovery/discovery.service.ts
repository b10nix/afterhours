import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ILike, In, Repository } from 'typeorm';
import {
  AuditLog,
  RecordingType,
  SystemSetting,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import {
  LastFmProvider,
  LastFmProviderError,
} from '../providers/adapters/lastfm.provider';
import { ProviderManagerService } from '../providers/provider-manager.service';
import {
  normalizeForMatch,
  selectBestYouTubeMatch,
} from '../providers/youtube/youtube-match.util';
import {
  createDefaultDiscoveryConfig,
  DiscoveryAlbumDto,
  DiscoveryConfig,
  DiscoverySongDto,
  DiscoveryViewDto,
  LastFmStatusDto,
  sanitizeApprovedArtworkUrl,
} from './discovery.types';

const SETTING_DRAFT_KEY = 'discovery.draft';
const SETTING_PUBLISHED_KEY = 'discovery.published';
const SETTING_PUBLISHED_CUSTOM_KEY = 'discovery.published_custom';
const MAX_ARTWORK_BYTES = 2 * 1024 * 1024;

function capitalizeTag(tag: string): string {
  return tag
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);
  private lastSuccessfulRefreshAt: string | null = null;
  private lastError: string | null = null;

  constructor(
    @InjectRepository(SystemSetting)
    private readonly settingRepo: Repository<SystemSetting>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    private readonly configService: ConfigService,
    @Optional() private readonly lastFmProvider?: LastFmProvider,
    @Optional() private readonly providerManager?: ProviderManagerService,
  ) {}

  private getArtworkDir(): string {
    const dataDir = this.configService.get<string>('storage.dataDir') || './data';
    return path.resolve(dataDir, 'discovery-artwork');
  }

  private normalizeConfig(raw?: Partial<DiscoveryConfig> | null): DiscoveryConfig {
    const def = createDefaultDiscoveryConfig();
    if (!raw || typeof raw !== 'object') return def;

    const songs = raw.trendingSongs ?? ({} as any);
    const albums = raw.trendingAlbums ?? ({} as any);
    const lastfm = raw.lastfm ?? ({} as any);

    return {
      trendingSongs: {
        source: songs.source === 'lastfm' ? 'lastfm' : 'custom',
        lastfmMode: songs.lastfmMode === 'country' ? 'country' : 'global',
        country:
          typeof songs.country === 'string' && songs.country.trim()
            ? songs.country.trim()
            : def.trendingSongs.country,
        limit: Math.min(Math.max(Number(songs.limit) || def.trendingSongs.limit, 1), 50),
        customItems: Array.isArray(songs.customItems)
          ? songs.customItems
              .filter((x: any) => x && typeof x.trackId === 'string')
              .map((x: any, idx: number) => ({
                id: String(x.id || randomUUID()),
                trackId: String(x.trackId),
                order: Number.isFinite(Number(x.order)) ? Number(x.order) : idx,
                enabled: x.enabled !== false,
                description: typeof x.description === 'string' ? x.description.trim() || null : null,
                artworkUrl: sanitizeApprovedArtworkUrl(x.artworkUrl),
              }))
          : [],
      },
      trendingAlbums: {
        source: albums.source === 'lastfm_tags' ? 'lastfm_tags' : 'custom',
        tags: Array.isArray(albums.tags)
          ? Array.from(
              new Set<string>(
                albums.tags
                  .map((t: any) => String(t || '').trim().toLowerCase())
                  .filter(Boolean),
              ),
            ).slice(0, 10)
          : def.trendingAlbums.tags,
        limit: Math.min(Math.max(Number(albums.limit) || def.trendingAlbums.limit, 1), 40),
        customItems: Array.isArray(albums.customItems)
          ? albums.customItems
              .filter((x: any) => x && typeof x.title === 'string' && typeof x.artistName === 'string')
              .map((x: any, idx: number) => ({
                id: String(x.id || randomUUID()),
                title: String(x.title).trim(),
                artistName: String(x.artistName).trim(),
                artworkUrl: sanitizeApprovedArtworkUrl(x.artworkUrl),
                trackIds: Array.isArray(x.trackIds)
                  ? x.trackIds.map((id: any) => String(id)).filter(Boolean)
                  : [],
                order: Number.isFinite(Number(x.order)) ? Number(x.order) : idx,
                enabled: x.enabled !== false,
                description: typeof x.description === 'string' ? x.description.trim() || null : null,
              }))
          : [],
      },
      lastfm: {
        enabled: lastfm.enabled !== false,
        refreshIntervalMinutes: Math.min(
          Math.max(Number(lastfm.refreshIntervalMinutes) || 60, 5),
          1440,
        ),
        publicApprovalConfirmed: Boolean(lastfm.publicApprovalConfirmed),
        attributionText:
          typeof lastfm.attributionText === 'string' && lastfm.attributionText.trim()
            ? lastfm.attributionText.trim()
            : def.lastfm.attributionText,
      },
    };
  }

  private async getSetting(key: string): Promise<SystemSetting | null> {
    return this.settingRepo.findOne({ where: { key } });
  }

  private async upsertSetting(
    key: string,
    value: Record<string, unknown>,
    userId: string,
  ): Promise<SystemSetting> {
    const existing = await this.getSetting(key);
    if (existing) {
      existing.value = value;
      existing.updatedBy = userId;
      return this.settingRepo.save(existing);
    }
    const created = this.settingRepo.create({
      key,
      value,
      updatedBy: userId,
    });
    return this.settingRepo.save(created);
  }

  private async recordAudit(
    userId: string,
    action: string,
    targetId: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.auditRepo.save(
        this.auditRepo.create({
          actorUserId: userId,
          action,
          targetType: 'discovery',
          targetId,
          metadata: metadata ?? {},
        }),
      );
    } catch {
      // Non-fatal audit logging
    }
  }

  public isLastFmPublicUseApproved(): boolean {
    return Boolean(this.configService.get<boolean>('lastfm.publicUseApproved', false));
  }

  public getLastFmStatus(config: DiscoveryConfig): LastFmStatusDto {
    const configured = Boolean(this.lastFmProvider?.isConfigured());
    return {
      configured,
      enabled: config.lastfm.enabled,
      publicApprovalConfirmed: this.isLastFmPublicUseApproved(),
      cacheStatus: this.lastError
        ? 'error'
        : this.lastSuccessfulRefreshAt
          ? 'fresh'
          : 'idle',
      lastSuccessfulRefreshAt: this.lastSuccessfulRefreshAt,
      lastError: this.lastError,
    };
  }

  public async getAdminConfig() {
    const draftSetting = await this.getSetting(SETTING_DRAFT_KEY);
    const pubSetting = await this.getSetting(SETTING_PUBLISHED_KEY);

    const publishedRaw = pubSetting?.value as
      | { config?: DiscoveryConfig; publishedAt?: string; isPublished?: boolean }
      | undefined;
    const draft = this.normalizeConfig(
      (draftSetting?.value as any)?.config ?? publishedRaw?.config ?? null,
    );
    const published = publishedRaw?.config ? this.normalizeConfig(publishedRaw.config) : null;

    return {
      draft,
      published,
      isPublished: Boolean(publishedRaw?.isPublished && published),
      publishedAt: publishedRaw?.publishedAt ?? null,
      lastfmStatus: this.getLastFmStatus(draft),
    };
  }

  public async saveDraft(
    rawConfig: Partial<DiscoveryConfig>,
    adminUserId: string,
  ): Promise<{ draft: DiscoveryConfig; lastfmStatus: LastFmStatusDto }> {
    const draft = this.normalizeConfig(rawConfig);
    await this.upsertSetting(SETTING_DRAFT_KEY, { config: draft }, adminUserId);
    await this.recordAudit(adminUserId, 'admin_discovery_save_draft', SETTING_DRAFT_KEY, {
      songsSource: draft.trendingSongs.source,
      albumsSource: draft.trendingAlbums.source,
    });
    return { draft, lastfmStatus: this.getLastFmStatus(draft) };
  }

  public async previewDraft(
    rawConfig: Partial<DiscoveryConfig>,
    options?: { bypassCache?: boolean },
  ): Promise<DiscoveryViewDto> {
    const draft = this.normalizeConfig(rawConfig);
    return this.buildDiscoveryView(draft, {
      isPublished: false,
      isPreview: true,
      publishedAt: null,
      bypassCache: Boolean(options?.bypassCache),
      throwOnProviderError: true,
    });
  }

  public async publishDraft(
    rawConfig: Partial<DiscoveryConfig> | undefined,
    adminUserId: string,
  ): Promise<{
    published: DiscoveryConfig;
    publishedAt: string;
    view: DiscoveryViewDto;
  }> {
    const currentAdmin = await this.getAdminConfig();
    const candidate = rawConfig ? this.normalizeConfig(rawConfig) : currentAdmin.draft;

    const usesLastFm =
      candidate.trendingSongs.source === 'lastfm' ||
      candidate.trendingAlbums.source === 'lastfm_tags';

    if (usesLastFm && !this.isLastFmPublicUseApproved()) {
      throw new BadRequestException(
        'Public Last.fm-powered Discovery cannot be published while LASTFM_PUBLIC_USE_APPROVED is false. You may preview Last.fm in Admin Draft Preview or publish Custom Discovery content.',
      );
    }

    if (usesLastFm && !candidate.lastfm.enabled) {
      throw new BadRequestException(
        'Last.fm integration is disabled in configuration. Enable Last.fm or switch sections to Custom before publishing.',
      );
    }

    // Validate provider availability before overwriting last published configuration
    const view = await this.buildDiscoveryView(candidate, {
      isPublished: true,
      isPreview: false,
      publishedAt: new Date().toISOString(),
      bypassCache: false,
      throwOnProviderError: true,
    });

    const publishedAt = view.publishedAt!;
    await this.upsertSetting(SETTING_DRAFT_KEY, { config: candidate }, adminUserId);
    await this.upsertSetting(
      SETTING_PUBLISHED_KEY,
      { config: candidate, isPublished: true, publishedAt },
      adminUserId,
    );
    if (!usesLastFm) {
      await this.upsertSetting(
        SETTING_PUBLISHED_CUSTOM_KEY,
        { config: candidate, isPublished: true, publishedAt },
        adminUserId,
      );
    }
    await this.recordAudit(adminUserId, 'admin_discovery_publish', SETTING_PUBLISHED_KEY, {
      songsSource: candidate.trendingSongs.source,
      albumsSource: candidate.trendingAlbums.source,
    });

    return { published: candidate, publishedAt, view };
  }

  public async unpublish(adminUserId: string): Promise<{ isPublished: boolean }> {
    const pubSetting = await this.getSetting(SETTING_PUBLISHED_KEY);
    if (pubSetting) {
      await this.upsertSetting(
        SETTING_PUBLISHED_KEY,
        { ...(pubSetting.value || {}), isPublished: false },
        adminUserId,
      );
    }
    await this.recordAudit(adminUserId, 'admin_discovery_unpublish', SETTING_PUBLISHED_KEY);
    return { isPublished: false };
  }

  public async restorePublishedToDraft(
    adminUserId: string,
  ): Promise<{ draft: DiscoveryConfig }> {
    const pubSetting = await this.getSetting(SETTING_PUBLISHED_KEY);
    const pubConfig = (pubSetting?.value as any)?.config;
    if (!pubConfig) {
      throw new NotFoundException('No published Discovery configuration found to restore.');
    }
    const restored = this.normalizeConfig(pubConfig);
    await this.upsertSetting(SETTING_DRAFT_KEY, { config: restored }, adminUserId);
    await this.recordAudit(adminUserId, 'admin_discovery_restore', SETTING_DRAFT_KEY);
    return { draft: restored };
  }

  public async getPublicDiscovery(): Promise<DiscoveryViewDto> {
    const pubSetting = await this.getSetting(SETTING_PUBLISHED_KEY);
    const pubVal = pubSetting?.value as
      | { config?: DiscoveryConfig; isPublished?: boolean; publishedAt?: string }
      | undefined;

    if (!pubVal?.isPublished || !pubVal.config) {
      return {
        isPublished: false,
        isPreview: false,
        publishedAt: null,
        songsSource: 'custom',
        albumsSource: 'custom',
        trendingSongs: [],
        trendingAlbums: [],
        attribution: {
          usesLastFm: false,
          text: '',
          url: 'https://www.last.fm',
        },
        warnings: [],
      };
    }

    const config = this.normalizeConfig(pubVal.config);
    const usesLastFm =
      config.trendingSongs.source === 'lastfm' ||
      config.trendingAlbums.source === 'lastfm_tags';

    if (usesLastFm && !this.isLastFmPublicUseApproved()) {
      const customFallback = await this.getSetting(SETTING_PUBLISHED_CUSTOM_KEY);
      const fallbackVal = customFallback?.value as
        | { config?: DiscoveryConfig; isPublished?: boolean; publishedAt?: string }
        | undefined;
      if (fallbackVal?.isPublished && fallbackVal.config) {
        const fbConfig = this.normalizeConfig(fallbackVal.config);
        const fbView = await this.buildDiscoveryView(fbConfig, {
          isPublished: true,
          isPreview: false,
          publishedAt: fallbackVal.publishedAt ?? null,
          bypassCache: false,
          throwOnProviderError: false,
        });
        return {
          ...fbView,
          warnings: [
            'Last.fm public-use approval is currently disabled; serving published Custom Discovery.',
          ],
        };
      }

      return {
        isPublished: false,
        isPreview: false,
        publishedAt: null,
        songsSource: 'custom',
        albumsSource: 'custom',
        trendingSongs: [],
        trendingAlbums: [],
        attribution: {
          usesLastFm: false,
          text: '',
          url: 'https://www.last.fm',
        },
        warnings: [
          'Last.fm public discovery is gated until LASTFM_PUBLIC_USE_APPROVED=true is configured.',
        ],
      };
    }

    return this.buildDiscoveryView(config, {
      isPublished: true,
      isPreview: false,
      publishedAt: pubVal.publishedAt ?? null,
      bypassCache: false,
      throwOnProviderError: false,
    });
  }

  private async buildDiscoveryView(
    config: DiscoveryConfig,
    opts: {
      isPublished: boolean;
      isPreview: boolean;
      publishedAt: string | null;
      bypassCache: boolean;
      throwOnProviderError: boolean;
    },
  ): Promise<DiscoveryViewDto> {
    const warnings: string[] = [];
    const ttlSec = config.lastfm.refreshIntervalMinutes * 60;

    // 1. Trending Songs
    let trendingSongs: DiscoverySongDto[] = [];
    if (config.trendingSongs.source === 'custom') {
      trendingSongs = await this.buildCustomSongs(config);
    } else if (!config.lastfm.enabled || !this.lastFmProvider?.isConfigured()) {
      const msg = !config.lastfm.enabled
        ? 'Last.fm integration is disabled.'
        : 'LASTFM_API_KEY is not configured on the server.';
      if (opts.throwOnProviderError) throw new BadRequestException(msg);
      warnings.push(msg);
    } else {
      try {
        const rawTracks =
          config.trendingSongs.lastfmMode === 'country'
            ? await this.lastFmProvider.getCountryTopTracks(
                config.trendingSongs.country,
                config.trendingSongs.limit,
                { bypassCache: opts.bypassCache, ttlSec },
              )
            : await this.lastFmProvider.getGlobalTopTracks(
                config.trendingSongs.limit,
                { bypassCache: opts.bypassCache, ttlSec },
              );
        this.lastSuccessfulRefreshAt = new Date().toISOString();
        this.lastError = null;
        trendingSongs = await this.mapLastFmSongs(rawTracks);
      } catch (err: any) {
        const msg = err instanceof LastFmProviderError ? err.message : 'Failed to load Last.fm trending songs.';
        this.lastError = msg;
        if (opts.throwOnProviderError) throw new BadRequestException(msg);
        warnings.push(msg);
      }
    }

    // 2. Trending Albums
    let trendingAlbums: DiscoveryAlbumDto[] = [];
    if (config.trendingAlbums.source === 'custom') {
      trendingAlbums = await this.buildCustomAlbums(config);
    } else if (!config.lastfm.enabled || !this.lastFmProvider?.isConfigured()) {
      const msg = !config.lastfm.enabled
        ? 'Last.fm integration is disabled.'
        : 'LASTFM_API_KEY is not configured on the server.';
      if (opts.throwOnProviderError) throw new BadRequestException(msg);
      if (!warnings.includes(msg)) warnings.push(msg);
    } else {
      try {
        const tags = config.trendingAlbums.tags.length
          ? config.trendingAlbums.tags
          : ['indie'];
        const perTagLimit = Math.max(4, Math.ceil(config.trendingAlbums.limit / tags.length) + 2);
        const deduped = new Map<string, DiscoveryAlbumDto>();

        for (const tag of tags) {
          const tagAlbums = await this.lastFmProvider.getTagTopAlbums(tag, perTagLimit, {
            bypassCache: opts.bypassCache,
            ttlSec,
          });
          for (const alb of tagAlbums) {
            const stableKey = alb.mbid
              ? `mbid:${alb.mbid}`
              : `key:${normalizeForMatch(alb.artistName)}|${normalizeForMatch(alb.albumName)}`;
            if (deduped.has(stableKey)) continue;
            deduped.set(stableKey, {
              id: stableKey,
              title: alb.albumName,
              artistName: alb.artistName,
              rank: alb.rank,
              artworkUrl: null, // Last.fm API images are excluded by Terms
              description: null,
              source: 'lastfm_tags',
              tag: alb.tag,
              tagLabel: `Popular in ${capitalizeTag(alb.tag)}`,
              lastfmUrl: alb.url,
              attribution: 'Last.fm',
              trackCount: 0,
              playableTrackCount: 0,
              isPlayable: false,
            });
            if (deduped.size >= config.trendingAlbums.limit) break;
          }
          if (deduped.size >= config.trendingAlbums.limit) break;
        }
        this.lastSuccessfulRefreshAt = new Date().toISOString();
        this.lastError = null;
        trendingAlbums = Array.from(deduped.values());
      } catch (err: any) {
        const msg = err instanceof LastFmProviderError ? err.message : 'Failed to load Last.fm tag albums.';
        this.lastError = msg;
        if (opts.throwOnProviderError) throw new BadRequestException(msg);
        warnings.push(msg);
      }
    }

    const usesLastFm =
      config.trendingSongs.source === 'lastfm' ||
      config.trendingAlbums.source === 'lastfm_tags';

    return {
      isPublished: opts.isPublished,
      isPreview: opts.isPreview,
      publishedAt: opts.publishedAt,
      songsSource: config.trendingSongs.source,
      albumsSource: config.trendingAlbums.source,
      trendingSongs,
      trendingAlbums,
      attribution: {
        usesLastFm,
        text: config.lastfm.attributionText,
        url: 'https://www.last.fm',
      },
      warnings,
    };
  }

  private async buildCustomSongs(config: DiscoveryConfig): Promise<DiscoverySongDto[]> {
    const enabledItems = config.trendingSongs.customItems
      .filter((i) => i.enabled)
      .sort((a, b) => a.order - b.order)
      .slice(0, config.trendingSongs.limit);

    if (enabledItems.length === 0) return [];
    const trackIds = Array.from(new Set(enabledItems.map((i) => i.trackId)));
    const tracks = await this.trackRepo.find({
      where: { id: In(trackIds) },
      relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
    });
    const trackMap = new Map(tracks.map((t) => [t.id, t]));

    const results: DiscoverySongDto[] = [];
    for (let idx = 0; idx < enabledItems.length; idx++) {
      const item = enabledItems[idx];
      const track = trackMap.get(item.trackId);
      if (!track) continue;

      const playable = this.isTrackPlayable(track);
      results.push({
        id: item.id,
        trackId: track.id,
        title: track.title,
        artistName: track.artistName || track.artist?.name || 'Unknown Artist',
        albumTitle: track.albumTitle || track.album?.title || null,
        rank: idx + 1,
        listeners: null,
        durationMs: track.durationMs,
        artworkUrl:
          sanitizeApprovedArtworkUrl(item.artworkUrl) ??
          sanitizeApprovedArtworkUrl(track.coverUrl),
        description: item.description ?? null,
        source: 'custom',
        isPlayable: playable,
        lastfmUrl: null,
        attribution: null,
      });
    }
    return results;
  }

  private async buildCustomAlbums(config: DiscoveryConfig): Promise<DiscoveryAlbumDto[]> {
    const enabledAlbums = config.trendingAlbums.customItems
      .filter((a) => a.enabled)
      .sort((a, b) => a.order - b.order)
      .slice(0, config.trendingAlbums.limit);

    if (enabledAlbums.length === 0) return [];

    const allTrackIds = Array.from(
      new Set(enabledAlbums.flatMap((a) => a.trackIds || [])),
    );
    const tracks = allTrackIds.length
      ? await this.trackRepo.find({
          where: { id: In(allTrackIds) },
          relations: ['sources', 'sources.mediaAsset'],
        })
      : [];
    const trackMap = new Map(tracks.map((t) => [t.id, t]));

    return enabledAlbums.map((alb, idx) => {
      const resolvedTracks = (alb.trackIds || [])
        .map((tid) => trackMap.get(tid))
        .filter((t): t is Track => Boolean(t));
      const playableCount = resolvedTracks.filter((t) => this.isTrackPlayable(t)).length;

      return {
        id: alb.id,
        title: alb.title,
        artistName: alb.artistName,
        rank: idx + 1,
        artworkUrl: sanitizeApprovedArtworkUrl(alb.artworkUrl),
        description: alb.description ?? null,
        source: 'custom',
        tag: null,
        tagLabel: null,
        lastfmUrl: null,
        attribution: null,
        trackCount: resolvedTracks.length,
        playableTrackCount: playableCount,
        isPlayable: playableCount > 0,
        trackIds: alb.trackIds,
      };
    });
  }

  private async mapLastFmSongs(
    rawTracks: Array<{
      rank: number;
      artistName: string;
      trackName: string;
      url: string;
      listeners: number | null;
    }>,
  ): Promise<DiscoverySongDto[]> {
    return rawTracks.map((t) => ({
      id: `lastfm:${normalizeForMatch(t.artistName)}:${normalizeForMatch(t.trackName)}:${t.rank}`,
      trackId: null,
      title: t.trackName,
      artistName: t.artistName,
      albumTitle: null,
      rank: t.rank,
      listeners: t.listeners,
      durationMs: null,
      artworkUrl: null, // Never use Last.fm image URLs
      description: null,
      source: 'lastfm',
      isPlayable: true, // Will be resolved strictly via YouTube on Play / Add to Queue
      lastfmUrl: t.url,
      attribution: 'Last.fm',
    }));
  }

  private isTrackPlayable(track: Track): boolean {
    if (!track.sources || track.sources.length === 0) return false;
    return track.sources.some(
      (s) =>
        s.status === TrackSourceStatus.Active &&
        ((s.sourceType === TrackSourceType.External && Boolean(s.externalId)) ||
          (s.sourceType === TrackSourceType.LocalFlac && Boolean(s.mediaAssetId))),
    );
  }

  /**
   * Resolves a Discovery track (either canonical trackId or Last.fm artist+title)
   * into a verified playable Track with preserved YouTube video ID.
   * Rejects weak/ambiguous matches and never creates fake entries.
   */
  public async resolveDiscoveryTrack(params: {
    trackId?: string | null;
    artistName: string;
    trackName: string;
  }): Promise<Track> {
    if (
      params.trackId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        params.trackId,
      )
    ) {
      const existing = await this.trackRepo.findOne({
        where: { id: params.trackId },
        relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
      });
      if (!existing || !this.isTrackPlayable(existing)) {
        throw new BadRequestException('Selected catalog track has no playable audio source.');
      }
      return existing;
    }

    if (!this.providerManager) {
      throw new BadRequestException('Music provider manager is unavailable.');
    }

    const candidates = await this.providerManager.searchTracks(
      `${params.artistName} ${params.trackName}`,
      6,
    );
    const matched = selectBestYouTubeMatch(
      params.artistName,
      params.trackName,
      candidates,
    );
    if (!matched) {
      throw new NotFoundException(
        `No reliable playable recording found for "${params.trackName}" by ${params.artistName}.`,
      );
    }

    const existingSource = await this.trackSourceRepo.findOne({
      where: {
        provider: 'youtube',
        externalId: matched.candidate.externalId,
        status: TrackSourceStatus.Active,
      },
      relations: ['track', 'track.artist', 'track.album'],
    });
    if (existingSource?.track) {
      return existingSource.track;
    }

    const createdTrack = await this.trackRepo.save(
      this.trackRepo.create({
        title: params.trackName || matched.candidate.title,
        artistName: params.artistName || matched.candidate.artistName,
        albumTitle: matched.candidate.albumTitle || null,
        durationMs: matched.candidate.durationMs || 0,
        coverUrl: sanitizeApprovedArtworkUrl(matched.candidate.artworkUrl),
        recordingType: RecordingType.Original,
        metadataStatus: 'verified',
      }),
    );

    await this.trackSourceRepo.save(
      this.trackSourceRepo.create({
        trackId: createdTrack.id,
        sourceType: TrackSourceType.External,
        provider: 'youtube',
        externalId: matched.candidate.externalId,
        priority: 1,
        status: TrackSourceStatus.Active,
      }),
    );

    return createdTrack;
  }

  public async getAlbumTracklist(params: {
    customAlbumId?: string;
    albumTitle?: string;
    artistName?: string;
  }): Promise<{
    title: string;
    artistName: string;
    tracks: Track[];
    isPlayable: boolean;
  }> {
    if (params.customAlbumId) {
      const pubSetting = await this.getSetting(SETTING_PUBLISHED_KEY);
      const draftSetting = await this.getSetting(SETTING_DRAFT_KEY);
      const pubConfig = this.normalizeConfig((pubSetting?.value as any)?.config);
      const draftConfig = this.normalizeConfig((draftSetting?.value as any)?.config);

      const customAlbum =
        pubConfig.trendingAlbums.customItems.find((a) => a.id === params.customAlbumId) ??
        draftConfig.trendingAlbums.customItems.find((a) => a.id === params.customAlbumId);

      if (customAlbum) {
        const tracks = customAlbum.trackIds.length
          ? await this.trackRepo.find({
              where: { id: In(customAlbum.trackIds) },
              relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
            })
          : [];
        const byId = new Map(tracks.map((t) => [t.id, t]));
        const ordered = customAlbum.trackIds
          .map((id) => byId.get(id))
          .filter((t): t is Track => Boolean(t && this.isTrackPlayable(t)));
        return {
          title: customAlbum.title,
          artistName: customAlbum.artistName,
          tracks: ordered,
          isPlayable: ordered.length > 0,
        };
      }
    }

    const title = (params.albumTitle || '').trim();
    const artist = (params.artistName || '').trim();
    if (!title) {
      return { title: '', artistName: artist, tracks: [], isPlayable: false };
    }

    const matching = await this.trackRepo.find({
      where: artist
        ? { albumTitle: ILike(title), artistName: ILike(`%${artist}%`) }
        : { albumTitle: ILike(title) },
      relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
      order: { trackNumber: 'ASC', createdAt: 'ASC' },
      take: 40,
    });
    const playable = matching.filter((t) => this.isTrackPlayable(t));
    return {
      title,
      artistName: artist,
      tracks: playable,
      isPlayable: playable.length > 0,
    };
  }

  public async searchPlayableCatalogTracks(query: string, limit = 20): Promise<Track[]> {
    const q = (query || '').trim();
    const take = Math.min(Math.max(limit, 1), 40);

    const qb = this.trackRepo
      .createQueryBuilder('track')
      .leftJoinAndSelect('track.artist', 'artist')
      .leftJoinAndSelect('track.album', 'album')
      .innerJoin(
        'track.sources',
        'source',
        `source.status = :activeStatus AND (
          (source.source_type = :externalType AND source.external_id IS NOT NULL)
          OR (source.source_type = :localFlacType AND source.media_asset_id IS NOT NULL)
        )`,
        {
          activeStatus: TrackSourceStatus.Active,
          externalType: TrackSourceType.External,
          localFlacType: TrackSourceType.LocalFlac,
        },
      )
      .orderBy('track.createdAt', 'DESC')
      .take(take);

    if (q) {
      qb.andWhere(
        '(track.title ILIKE :pattern OR track.artist_name ILIKE :pattern OR track.album_title ILIKE :pattern)',
        { pattern: `%${q}%` },
      );
    }

    return qb.getMany();
  }

  public async saveAuthorizedArtwork(params: {
    dataUrl: string;
    adminUserId: string;
  }): Promise<{ artworkUrl: string }> {
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(
      (params.dataUrl || '').trim(),
    );
    if (!match) {
      throw new BadRequestException(
        'Artwork must be a valid base64 PNG, JPEG, or WEBP image.',
      );
    }
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > MAX_ARTWORK_BYTES) {
      throw new BadRequestException('Artwork image must be between 1 byte and 2 MB.');
    }

    const dir = this.getArtworkDir();
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(dir, filename), buf);

    const artworkUrl = `/api/discovery/artwork/${filename}`;
    await this.recordAudit(params.adminUserId, 'admin_discovery_artwork_upload', filename);
    return { artworkUrl };
  }

  public getArtworkFilePath(filename: string): { filePath: string; contentType: string } {
    if (!/^[0-9a-f-]+\.(png|jpg|webp)$/i.test(filename)) {
      throw new NotFoundException('Artwork not found');
    }
    const filePath = path.join(this.getArtworkDir(), filename);
    if (!fs.existsSync(filePath)) {
      throw new NotFoundException('Artwork not found');
    }
    const ext = path.extname(filename).toLowerCase();
    const contentType =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { filePath, contentType };
  }
}
