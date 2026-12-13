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
import { ProviderManagerService } from '../providers/provider-manager.service';
import { isPreviewOnlyTrack } from '../providers/search-relevance.util';
import { selectBestYouTubeMatch } from '../providers/youtube/youtube-match.util';
import {
  createDefaultDiscoveryConfig,
  DiscoveryAlbumDto,
  DiscoveryConfig,
  DiscoverySongDto,
  DiscoveryViewDto,
  sanitizeApprovedArtworkUrl,
} from './discovery.types';

const SETTING_DRAFT_KEY = 'discovery.draft';
const SETTING_PUBLISHED_KEY = 'discovery.published';
const SETTING_PUBLISHED_CUSTOM_KEY = 'discovery.published_custom';
const MAX_ARTWORK_BYTES = 2 * 1024 * 1024;

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);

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

    return {
      trendingSongs: {
        source: 'custom',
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
        source: 'custom',
        limit: Math.min(Math.max(Number(albums.limit) || def.trendingAlbums.limit, 1), 40),
        customItems: Array.isArray(albums.customItems)
          ? albums.customItems
              .filter(
                (x: any) =>
                  x &&
                  typeof x.title === 'string' &&
                  x.title.trim().length > 0 &&
                  typeof x.artistName === 'string' &&
                  x.artistName.trim().length > 0,
              )
              .map((x: any, idx: number) => ({
                id: String(x.id || randomUUID()),
                title: String(x.title).trim(),
                artistName: String(x.artistName).trim(),
                artworkUrl: sanitizeApprovedArtworkUrl(x.artworkUrl),
                trackIds: Array.isArray(x.trackIds)
                  ? Array.from(
                      new Set(x.trackIds.map((id: any) => String(id).trim()).filter(Boolean)),
                    )
                  : [],
                order: Number.isFinite(Number(x.order)) ? Number(x.order) : idx,
                enabled: x.enabled !== false,
                description: typeof x.description === 'string' ? x.description.trim() || null : null,
              }))
          : [],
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

    const trackIds = new Set<string>();
    for (const cfg of [draft, published]) {
      if (!cfg) continue;
      for (const s of cfg.trendingSongs.customItems) {
        if (s.trackId) trackIds.add(s.trackId);
      }
      for (const alb of cfg.trendingAlbums.customItems) {
        for (const tid of alb.trackIds) {
          if (tid) trackIds.add(tid);
        }
      }
    }

    const resolvedTracks: Record<
      string,
      {
        id: string;
        title: string;
        artistName: string;
        albumTitle: string | null;
        coverUrl: string | null;
        durationMs: number | null;
      }
    > = {};

    if (trackIds.size > 0) {
      const tracks = await this.trackRepo.find({
        where: { id: In(Array.from(trackIds)) },
        relations: ['artist', 'album'],
      });
      if (Array.isArray(tracks)) {
        for (const t of tracks) {
          if (!t?.id) continue;
          resolvedTracks[t.id] = {
            id: t.id,
            title: t.title,
            artistName: t.artistName || t.artist?.name || 'Unknown Artist',
            albumTitle: t.albumTitle || t.album?.title || null,
            coverUrl: sanitizeApprovedArtworkUrl(t.coverUrl) ?? t.coverUrl ?? null,
            durationMs: typeof t.durationMs === 'number' ? t.durationMs : null,
          };
        }
      }
    }

    return {
      draft,
      published,
      isPublished: Boolean(publishedRaw?.isPublished && published),
      publishedAt: publishedRaw?.publishedAt ?? null,
      resolvedTracks,
    };
  }

  public async saveDraft(
    rawConfig: Partial<DiscoveryConfig>,
    adminUserId: string,
  ): Promise<{ draft: DiscoveryConfig }> {
    const draft = this.normalizeConfig(rawConfig);
    await this.upsertSetting(SETTING_DRAFT_KEY, { config: draft }, adminUserId);
    await this.recordAudit(adminUserId, 'admin_discovery_save_draft', SETTING_DRAFT_KEY, {
      songsSource: draft.trendingSongs.source,
      albumsSource: draft.trendingAlbums.source,
    });
    return { draft };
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
    await this.upsertSetting(
      SETTING_PUBLISHED_CUSTOM_KEY,
      { config: candidate, isPublished: true, publishedAt },
      adminUserId,
    );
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
        warnings: [],
      };
    }

    const config = this.normalizeConfig(pubVal.config);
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
    const trendingSongs = await this.buildCustomSongs(config);
    const trendingAlbums = await this.buildCustomAlbums(config);

    return {
      isPublished: opts.isPublished,
      isPreview: opts.isPreview,
      publishedAt: opts.publishedAt,
      songsSource: config.trendingSongs.source,
      albumsSource: config.trendingAlbums.source,
      trendingSongs,
      trendingAlbums,
      warnings: [],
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
        attribution: null,
        trackCount: resolvedTracks.length,
        playableTrackCount: playableCount,
        isPlayable: playableCount > 0,
        trackIds: alb.trackIds,
      };
    });
  }

  private isTrackPlayable(track: Track): boolean {
    if (!track.sources || track.sources.length === 0) return false;
    return track.sources.some(
      (s) =>
        s.status === TrackSourceStatus.Active &&
        ((s.sourceType === TrackSourceType.External &&
          Boolean(s.externalId) &&
          (s.provider || '').toLowerCase() !== 'deezer') ||
          (s.sourceType === TrackSourceType.LocalFlac && Boolean(s.mediaAssetId))),
    );
  }

  /**
   * Resolves a Discovery track (either canonical trackId or artist+title)
   * into a verified playable Track with preserved full-length provider asset IDs.
   * Rejects preview-only/weak/ambiguous matches and never creates fake entries.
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

    const rawCandidates = await this.providerManager.searchTracks(
      `${params.artistName} ${params.trackName}`,
      6,
    );
    const candidates = (rawCandidates || []).filter((c) => !isPreviewOnlyTrack(c));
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

    const actualProvider = (matched.candidate.provider || 'youtube').toLowerCase();
    const existingSource = await this.trackSourceRepo.findOne({
      where: {
        provider: actualProvider,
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
        provider: actualProvider,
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
          (source.source_type = :externalType AND source.external_id IS NOT NULL AND LOWER(COALESCE(source.provider, '')) != :excludedProvider)
          OR (source.source_type = :localFlacType AND source.media_asset_id IS NOT NULL)
        )`,
        {
          activeStatus: TrackSourceStatus.Active,
          externalType: TrackSourceType.External,
          excludedProvider: 'deezer',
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
