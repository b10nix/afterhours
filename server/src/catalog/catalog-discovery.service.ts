import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, In, Repository } from 'typeorm';
import {
  Album,
  AlbumArtist,
  AlbumTrack,
  AlbumType,
  Artist,
  ArtistCreditRole,
  CanonicalTrack,
  CanonicalTrackArtist,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
} from '../database/entities';
import {
  DeezerCatalogError,
  DeezerProvider,
} from '../providers/adapters/deezer.provider';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { isPreviewOnlyTrack } from '../providers/search-relevance.util';
import {
  NormalizedAlbum,
  NormalizedAlbumTrackItem,
  NormalizedArtist,
  NormalizedArtistCredit,
  NormalizedTrack,
} from '../providers/interfaces/music-provider.interface';
import {
  DEFAULT_MUSIC_SOURCES_POLICY,
  MusicSourceConfigService,
  MusicSourcesPolicy,
} from '../storage/music-source-config.service';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { TrackMatcherService } from './track-matcher.service';

export type CatalogProviderStatus = 'available' | 'disabled' | 'unavailable';

export interface CatalogArtistCreditDto {
  id?: string | null;
  providerArtistId?: string | null;
  name: string;
  role: ArtistCreditRole | string;
}

export interface CatalogTrackItemDto {
  id: string;
  canonicalTrackId: string;
  title: string;
  artistName: string;
  artistId: string | null;
  albumTitle: string | null;
  albumId: string | null;
  durationMs: number;
  coverUrl: string | null;
  artworkUrl: string | null;
  provider: string;
  externalId: string;
  providerTrackId: string;
  trackNumber: number | null;
  trackPosition: number | null;
  discNumber: number | null;
  explicit: boolean | null;
  isPlayable: boolean;
  isPreviewOnly: boolean;
  preferredTrackId: string | null;
  preferredProvider: string | null;
  preferredExternalId: string | null;
  artistCredits: CatalogArtistCreditDto[];
}

export interface CatalogAlbumSummaryDto {
  id: string;
  provider: string | null;
  providerAlbumId: string | null;
  title: string;
  titleNormalized: string;
  artistId: string | null;
  artist: {
    id: string;
    name: string;
    artworkUrl: string | null;
    provider?: string | null;
    providerArtistId?: string | null;
  } | null;
  albumType: AlbumType | string;
  releaseDate: string | null;
  releaseYear: number | null;
  trackCount: number;
  explicit: boolean | null;
  coverUrl: string | null;
  externalUrl: string | null;
  availabilityState: string;
  createdAt: Date | string;
}

export interface CatalogAlbumDetailDto extends CatalogAlbumSummaryDto {
  artists: CatalogArtistCreditDto[];
  tracks: CatalogTrackItemDto[];
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
  isCachedFallback?: boolean;
  cachedAt?: string;
}

export interface CatalogArtistSummaryDto {
  id: string;
  provider: string | null;
  providerArtistId: string | null;
  name: string;
  nameNormalized: string;
  artworkUrl: string | null;
  bio: string | null;
  externalUrl: string | null;
  verified: boolean;
  fanCount: number | null;
  albumCount: number | null;
  availabilityState: string;
  createdAt: Date | string;
}

export interface CatalogArtistDetailDto extends CatalogArtistSummaryDto {
  topTracks: CatalogTrackItemDto[];
  tracks: CatalogTrackItemDto[];
  topTracksTotal?: number;
  topTracksHasMore?: boolean;
  albums: CatalogAlbumSummaryDto[];
  singlesAndEps: CatalogAlbumSummaryDto[];
  compilations: CatalogAlbumSummaryDto[];
  allAlbums: CatalogAlbumSummaryDto[];
  albumsHasMore?: boolean;
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
  isCachedFallback?: boolean;
  cachedAt?: string;
}

export interface PagedCatalogApiResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
  isCachedFallback?: boolean;
  cachedAt?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVIDER_KEY_REGEX = /^([a-z0-9_-]+):([a-zA-Z0-9_-]+)$/;

const SEARCH_CACHE_TTL_SEC = 300; // 5 min
const DETAIL_CACHE_TTL_SEC = 900; // 15 min
const CACHE_PREFIX = 'm81:catalog:';

@Injectable()
export class CatalogDiscoveryService {
  private readonly logger = new Logger(CatalogDiscoveryService.name);
  private readonly inFlightArtistUpserts = new Map<string, Promise<Artist>>();
  private readonly inFlightAlbumUpserts = new Map<string, Promise<Album>>();
  private readonly inFlightRequests = new Map<string, Promise<unknown>>();
  private cacheEpoch = 1;

  constructor(
    @InjectRepository(Artist)
    private readonly artistRepo: Repository<Artist>,
    @InjectRepository(Album)
    private readonly albumRepo: Repository<Album>,
    @InjectRepository(AlbumTrack)
    private readonly albumTrackRepo: Repository<AlbumTrack>,
    @InjectRepository(AlbumArtist)
    private readonly albumArtistRepo: Repository<AlbumArtist>,
    @InjectRepository(CanonicalTrackArtist)
    private readonly trackArtistRepo: Repository<CanonicalTrackArtist>,
    private readonly matcher: TrackMatcherService,
    private readonly canonicalCatalog: CanonicalCatalogService,
    @Optional() private readonly deezerProvider?: DeezerProvider,
    @Optional() private readonly musicSourceConfig?: MusicSourceConfigService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {
    this.musicSourceConfig?.registerOnPolicyChanged(() => {
      this.invalidateAllCaches();
    });
  }

  public invalidateAllCaches(): void {
    this.cacheEpoch += 1;
  }

  private async runSingleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlightRequests.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const promise = fn().finally(() => {
      if (this.inFlightRequests.get(key) === promise) {
        this.inFlightRequests.delete(key);
      }
    });
    this.inFlightRequests.set(key, promise);
    return promise;
  }

  public async invalidateAlbumCache(idOrKey: string): Promise<void> {
    if (!this.cache) return;
    await this.cache.del(this.albumDetailCacheKey(idOrKey)).catch(() => {});
  }

  public async invalidateArtistCache(idOrKey: string): Promise<void> {
    if (!this.cache) return;
    await this.cache.del(this.artistDetailCacheKey(idOrKey)).catch(() => {});
  }

  private searchCacheKey(kind: 'albums' | 'artists', q: string, page: number, limit: number): string {
    return `${CACHE_PREFIX}v${this.cacheEpoch}:search:${kind}:${q.toLowerCase().trim()}:${page}:${limit}`;
  }

  private albumDetailCacheKey(idOrKey: string): string {
    return `${CACHE_PREFIX}v${this.cacheEpoch}:album:${idOrKey}`;
  }

  private artistDetailCacheKey(idOrKey: string): string {
    return `${CACHE_PREFIX}v${this.cacheEpoch}:artist:${idOrKey}`;
  }

  private artistTopTracksCacheKey(idOrKey: string, page: number, limit: number): string {
    return `${CACHE_PREFIX}v${this.cacheEpoch}:artist:${idOrKey}:top:${page}:${limit}`;
  }

  private artistAlbumsCacheKey(
    idOrKey: string,
    page: number,
    limit: number,
    type?: string,
  ): string {
    return `${CACHE_PREFIX}v${this.cacheEpoch}:artist:${idOrKey}:albums:${type || 'all'}:${page}:${limit}`;
  }

  private async getPolicy(): Promise<MusicSourcesPolicy> {
    if (!this.musicSourceConfig) {
      return { ...DEFAULT_MUSIC_SOURCES_POLICY };
    }
    return this.musicSourceConfig.getPolicy();
  }

  private isDeezerEnabled(policy: MusicSourcesPolicy): boolean {
    return Boolean(
      policy.deezerEnabled && this.deezerProvider && this.deezerProvider.isEnabled(),
    );
  }

  private parseIdentifier(raw: string): { uuid?: string; provider?: string; externalId?: string } {
    const clean = (raw || '').trim();
    if (UUID_REGEX.test(clean)) {
      return { uuid: clean };
    }
    const m = clean.match(PROVIDER_KEY_REGEX);
    if (m) {
      return { provider: m[1].toLowerCase(), externalId: m[2] };
    }
    throw new BadRequestException('Invalid catalog identifier format');
  }

  private isUniqueConstraintError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const anyErr = err as Record<string, any>;
    const code = String(anyErr.code || anyErr.driverError?.code || '');
    const msg = String(anyErr.message || anyErr.driverError?.message || '');
    return (
      code === '23505' ||
      msg.includes('UQ_artists_provider_artist') ||
      msg.includes('UQ_albums_provider_album') ||
      msg.includes('UQ_album_tracks_album_disc_pos') ||
      msg.toLowerCase().includes('duplicate key value')
    );
  }

  private classifyProviderError(err: unknown): string {
    if (err instanceof DeezerCatalogError) {
      return err.reason;
    }
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('429') || msg.includes('rate') || msg.includes('quota')) {
      return 'rate_limited';
    }
    if (msg.includes('timeout') || msg.includes('abort')) {
      return 'timeout';
    }
    return 'provider_unavailable';
  }

  public async upsertArtistFromNormalized(input: {
    provider?: string | null;
    externalId?: string | null;
    name: string;
    artworkUrl?: string | null;
    bio?: string | null;
    externalUrl?: string | null;
    albumCount?: number | null;
    fanCount?: number | null;
    verified?: boolean;
  }): Promise<Artist> {
    const cleanProvider = input.provider ? input.provider.toLowerCase().trim() : null;
    const cleanExternalId = input.externalId ? String(input.externalId).trim() : null;
    const cleanName = (input.name || '').trim() || 'Unknown Artist';
    const nameNorm = this.matcher.normalizeArtistToken(cleanName) || cleanName.toLowerCase();

    if (cleanProvider && cleanExternalId) {
      const key = `${cleanProvider}:${cleanExternalId}`;
      const existingFlight = this.inFlightArtistUpserts.get(key);
      if (existingFlight) {
        return existingFlight;
      }

      const promise = this.upsertProviderArtistInternal(
        cleanProvider,
        cleanExternalId,
        cleanName,
        nameNorm,
        input,
      ).finally(() => {
        if (this.inFlightArtistUpserts.get(key) === promise) {
          this.inFlightArtistUpserts.delete(key);
        }
      });

      this.inFlightArtistUpserts.set(key, promise);
      return promise;
    }

    // Name-only artist (used when normalized artist lacks provider ID)
    const existingByName = await this.artistRepo.findOne({
      where: { nameNormalized: nameNorm },
    });
    if (existingByName) {
      return existingByName;
    }
    return this.artistRepo.save(
      this.artistRepo.create({
        provider: null,
        providerArtistId: null,
        name: cleanName,
        nameNormalized: nameNorm,
        artworkUrl: input.artworkUrl ?? null,
        bio: input.bio ?? null,
      }),
    );
  }

  private async upsertProviderArtistInternal(
    cleanProvider: string,
    cleanExternalId: string,
    cleanName: string,
    nameNorm: string,
    input: {
      artworkUrl?: string | null;
      bio?: string | null;
      externalUrl?: string | null;
      albumCount?: number | null;
      fanCount?: number | null;
      verified?: boolean;
    },
  ): Promise<Artist> {
    const existing = await this.artistRepo.findOne({
      where: { provider: cleanProvider, providerArtistId: cleanExternalId },
    });

    if (existing) {
      let dirty = false;
      if (!existing.artworkUrl && input.artworkUrl) {
        existing.artworkUrl = input.artworkUrl;
        dirty = true;
      }
      if (!existing.bio && input.bio) {
        existing.bio = input.bio;
        dirty = true;
      }
      if (!existing.externalUrl && input.externalUrl) {
        existing.externalUrl = input.externalUrl;
        dirty = true;
      }
      if (typeof input.albumCount === 'number' && existing.albumCount !== input.albumCount) {
        existing.albumCount = input.albumCount;
        dirty = true;
      }
      if (typeof input.fanCount === 'number' && existing.fanCount !== input.fanCount) {
        existing.fanCount = input.fanCount;
        dirty = true;
      }
      if (input.verified && !existing.verified) {
        existing.verified = true;
        dirty = true;
      }
      return dirty ? this.artistRepo.save(existing) : existing;
    }

    try {
      return await this.artistRepo.save(
        this.artistRepo.create({
          provider: cleanProvider,
          providerArtistId: cleanExternalId,
          name: cleanName,
          nameNormalized: nameNorm,
          artworkUrl: input.artworkUrl ?? null,
          bio: input.bio ?? null,
          externalUrl: input.externalUrl ?? null,
          albumCount: typeof input.albumCount === 'number' ? input.albumCount : null,
          fanCount: typeof input.fanCount === 'number' ? input.fanCount : null,
          verified: Boolean(input.verified),
          availabilityState: 'available',
        }),
      );
    } catch (err) {
      if (!this.isUniqueConstraintError(err)) {
        throw err;
      }
      const winner = await this.artistRepo.findOne({
        where: { provider: cleanProvider, providerArtistId: cleanExternalId },
      });
      if (!winner) throw err;
      return winner;
    }
  }

  public async upsertAlbumFromNormalized(normalized: NormalizedAlbum): Promise<Album> {
    const cleanProvider = (normalized.provider || 'deezer').toLowerCase().trim();
    const cleanExternalId = String(normalized.externalId).trim();
    const key = `${cleanProvider}:${cleanExternalId}`;

    const inFlight = this.inFlightAlbumUpserts.get(key);
    if (inFlight) {
      return inFlight;
    }

    const promise = this.upsertAlbumInternal(cleanProvider, cleanExternalId, normalized).finally(
      () => {
        if (this.inFlightAlbumUpserts.get(key) === promise) {
          this.inFlightAlbumUpserts.delete(key);
        }
      },
    );
    this.inFlightAlbumUpserts.set(key, promise);
    return promise;
  }

  private async upsertAlbumInternal(
    cleanProvider: string,
    cleanExternalId: string,
    normalized: NormalizedAlbum,
  ): Promise<Album> {
    // 1. Ensure primary/album artist record exists cleanly
    let primaryArtist: Artist | null = null;
    if (normalized.artistName) {
      primaryArtist = await this.upsertArtistFromNormalized({
        provider: normalized.artistId ? cleanProvider : null,
        externalId: normalized.artistId ?? null,
        name: normalized.artistName,
      });
    }

    const cleanTitle = (normalized.title || '').trim() || 'Unknown Album';
    const titleNorm = this.matcher.normalizeText(cleanTitle) || cleanTitle.toLowerCase();
    const albumType = this.toAlbumType(normalized.albumType);

    let album = await this.albumRepo.findOne({
      where: { provider: cleanProvider, providerAlbumId: cleanExternalId },
      relations: ['artist'],
    });

    if (!album) {
      try {
        album = await this.albumRepo.save(
          this.albumRepo.create({
            provider: cleanProvider,
            providerAlbumId: cleanExternalId,
            title: cleanTitle,
            titleNormalized: titleNorm,
            artistId: primaryArtist?.id ?? null,
            albumType,
            releaseDate: normalized.releaseDate ?? null,
            releaseYear: normalized.releaseYear ?? null,
            trackCount:
              normalized.trackCount ??
              (Array.isArray(normalized.tracks) ? normalized.tracks.length : null),
            explicit: typeof normalized.explicit === 'boolean' ? normalized.explicit : null,
            coverUrl: normalized.artworkUrl ?? null,
            externalUrl: normalized.externalUrl ?? null,
            availabilityState: 'available',
          }),
        );
      } catch (err) {
        if (!this.isUniqueConstraintError(err)) {
          throw err;
        }
        album = await this.albumRepo.findOne({
          where: { provider: cleanProvider, providerAlbumId: cleanExternalId },
          relations: ['artist'],
        });
        if (!album) throw err;
      }
    } else {
      let dirty = false;
      if (!album.artistId && primaryArtist) {
        album.artistId = primaryArtist.id;
        dirty = true;
      }
      if (!album.coverUrl && normalized.artworkUrl) {
        album.coverUrl = normalized.artworkUrl;
        dirty = true;
      }
      if (!album.releaseDate && normalized.releaseDate) {
        album.releaseDate = normalized.releaseDate;
        dirty = true;
      }
      if (!album.releaseYear && normalized.releaseYear) {
        album.releaseYear = normalized.releaseYear;
        dirty = true;
      }
      if (album.albumType === AlbumType.Unknown && albumType !== AlbumType.Unknown) {
        album.albumType = albumType;
        dirty = true;
      }
      if (
        (album.trackCount === null || album.trackCount === 0) &&
        (normalized.trackCount || normalized.tracks?.length)
      ) {
        album.trackCount = normalized.trackCount ?? normalized.tracks?.length ?? null;
        dirty = true;
      }
      if (album.explicit === null && typeof normalized.explicit === 'boolean') {
        album.explicit = normalized.explicit;
        dirty = true;
      }
      if (!album.externalUrl && normalized.externalUrl) {
        album.externalUrl = normalized.externalUrl;
        dirty = true;
      }
      if (dirty) {
        album = await this.albumRepo.save(album);
      }
    }

    if (primaryArtist) {
      album.artist = primaryArtist;
    }

    // 2. Link normalized AlbumArtist credits
    await this.syncAlbumArtistCredits(album.id, cleanProvider, primaryArtist, normalized.artists);

    // 3. Map & link ordered AlbumTrack -> CanonicalTrack + CanonicalTrackArtist
    if (Array.isArray(normalized.tracks) && normalized.tracks.length > 0) {
      for (let i = 0; i < normalized.tracks.length; i++) {
        const trackItem = normalized.tracks[i];
        await this.linkAlbumTrack(album, cleanProvider, trackItem, i + 1);
      }
    }

    return album;
  }

  private async syncAlbumArtistCredits(
    albumId: string,
    provider: string,
    primaryArtist: Artist | null,
    credits?: NormalizedArtistCredit[],
  ): Promise<void> {
    const entries: Array<{ artistId: string; role: ArtistCreditRole; position: number }> = [];
    const seen = new Set<string>();

    if (primaryArtist) {
      const k = `${primaryArtist.id}|${ArtistCreditRole.AlbumArtist}`;
      seen.add(k);
      entries.push({
        artistId: primaryArtist.id,
        role: ArtistCreditRole.AlbumArtist,
        position: 0,
      });
    }

    if (Array.isArray(credits)) {
      for (let i = 0; i < credits.length; i++) {
        const c = credits[i];
        const artistEntity = await this.upsertArtistFromNormalized({
          provider: c.id ? provider : null,
          externalId: c.id ?? null,
          name: c.name,
        });
        const role = this.toCreditRole(c.role);
        const k = `${artistEntity.id}|${role}`;
        if (seen.has(k)) continue;
        seen.add(k);
        entries.push({ artistId: artistEntity.id, role, position: i });
      }
    }

    for (const item of entries) {
      const existing = await this.albumArtistRepo.findOne({
        where: { albumId, artistId: item.artistId, role: item.role },
      });
      if (!existing) {
        await this.albumArtistRepo
          .save(
            this.albumArtistRepo.create({
              albumId,
              artistId: item.artistId,
              role: item.role,
              position: item.position,
            }),
          )
          .catch(() => {});
      }
    }
  }

  private async linkAlbumTrack(
    album: Album,
    provider: string,
    track: NormalizedAlbumTrackItem,
    fallbackPos: number,
  ): Promise<void> {
    const mapped = await this.canonicalCatalog.normalizeProviderTrack({
      ...track,
      albumTitle: track.albumTitle || album.title,
      artworkUrl: track.artworkUrl || album.coverUrl || undefined,
      releaseDate: track.releaseDate || album.releaseDate || undefined,
    });

    const discNumber = Math.max(1, Number(track.discNumber || 1));
    const trackPosition = Math.max(1, Number(track.trackPosition || fallbackPos));

    // Upsert deterministic slot in album_tracks
    const existingSlot = await this.albumTrackRepo.findOne({
      where: { albumId: album.id, discNumber, trackPosition },
    });
    if (!existingSlot) {
      await this.albumTrackRepo
        .save(
          this.albumTrackRepo.create({
            albumId: album.id,
            canonicalTrackId: mapped.canonicalTrack.id,
            trackPosition,
            discNumber,
            providerTrackId: `${provider}:${track.externalId}`,
            trackTitleSnapshot: track.title,
          }),
        )
        .catch(() => {});
    } else if (existingSlot.canonicalTrackId !== mapped.canonicalTrack.id) {
      existingSlot.canonicalTrackId = mapped.canonicalTrack.id;
      existingSlot.providerTrackId = `${provider}:${track.externalId}`;
      existingSlot.trackTitleSnapshot = track.title;
      await this.albumTrackRepo.save(existingSlot).catch(() => {});
    }

    // Link normalized track artist credits
    const credits: NormalizedArtistCredit[] =
      track.artistCredits && track.artistCredits.length > 0
        ? track.artistCredits
        : [{ id: track.artistId, name: track.artistName, role: 'primary' }];

    for (let idx = 0; idx < credits.length; idx++) {
      const credit = credits[idx];
      const artistEntity = await this.upsertArtistFromNormalized({
        provider: credit.id ? provider : null,
        externalId: credit.id ?? null,
        name: credit.name,
      });
      const role = this.toCreditRole(credit.role);
      const existsCredit = await this.trackArtistRepo.findOne({
        where: {
          canonicalTrackId: mapped.canonicalTrack.id,
          artistId: artistEntity.id,
          role,
        },
      });
      if (!existsCredit) {
        await this.trackArtistRepo
          .save(
            this.trackArtistRepo.create({
              canonicalTrackId: mapped.canonicalTrack.id,
              artistId: artistEntity.id,
              role,
              position: idx,
            }),
          )
          .catch(() => {});
      }
    }
  }

  public async searchAlbums(
    query: string,
    page = 1,
    limit = 20,
  ): Promise<PagedCatalogApiResponse<CatalogAlbumSummaryDto>> {
    const q = (query || '').trim();
    const safePage = Math.max(1, page);
    const take = Math.min(Math.max(1, limit), 50);
    const offset = (safePage - 1) * take;
    const policy = await this.getPolicy();

    if (!q) {
      const [localRows, total] = await this.albumRepo.findAndCount({
        relations: ['artist'],
        order: { createdAt: 'DESC' },
        take,
        skip: offset,
      });
      return {
        items: localRows.map((a) => this.toAlbumSummaryDto(a)),
        total,
        page: safePage,
        limit: take,
        hasMore: offset + localRows.length < total,
        providerStatus: this.isDeezerEnabled(policy) ? 'available' : 'disabled',
      };
    }

    // Check Redis cache first for non-empty query searches
    const cacheKey = this.searchCacheKey('albums', q, safePage, take);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<PagedCatalogApiResponse<CatalogAlbumSummaryDto>>(cacheKey)
        .catch(() => null);
      if (cached) {
        return cached;
      }
    }

    // 1. Local catalog matches on page 1
    const localRows =
      safePage === 1
        ? await this.albumRepo.find({
            where: [
              { title: ILike(`%${q}%`) },
              { titleNormalized: ILike(`%${q.toLowerCase()}%`) },
            ],
            relations: ['artist'],
            take,
          })
        : [];

    const itemsByKey = new Map<string, CatalogAlbumSummaryDto>();
    for (const local of localRows) {
      const dto = this.toAlbumSummaryDto(local);
      const key =
        local.provider && local.providerAlbumId
          ? `${local.provider}:${local.providerAlbumId}`
          : `local:${local.id}`;
      itemsByKey.set(key, dto);
    }

    let providerStatus: CatalogProviderStatus = 'available';
    let availabilityReason: string | undefined;
    let total = localRows.length;
    let hasMore = false;

    if (!this.isDeezerEnabled(policy)) {
      providerStatus = 'disabled';
      availabilityReason = 'Deezer catalog provider is disabled by administrator policy.';
    } else {
      try {
        const paged = await this.deezerProvider!.searchAlbumsPaged(q, take, offset);
        if (paged.items.length === 0 && offset === 0) {
          const avail = await this.deezerProvider!.checkCatalogAvailability();
          if (!avail.available) {
            providerStatus = 'unavailable';
            availabilityReason = avail.reason || 'region_restricted';
          }
        }

        const persisted = await Promise.all(
          paged.items.map(async (norm) => this.upsertAlbumFromNormalized(norm)),
        );
        for (const albumEntity of persisted) {
          const dto = this.toAlbumSummaryDto(albumEntity);
          const key = `${albumEntity.provider}:${albumEntity.providerAlbumId}`;
          itemsByKey.set(key, dto);
        }

        total = paged.items.length > 0 ? Math.max(paged.total, itemsByKey.size) : itemsByKey.size;
        hasMore = paged.items.length > 0 && paged.hasMore;
      } catch (err: unknown) {
        providerStatus = 'unavailable';
        availabilityReason = this.classifyProviderError(err);
        this.logger.warn(`Deezer album search unavailable (${availabilityReason})`);
      }
    }

    const response: PagedCatalogApiResponse<CatalogAlbumSummaryDto> = {
      items: Array.from(itemsByKey.values()).slice(0, take),
      total,
      page: safePage,
      limit: take,
      hasMore,
      providerStatus,
      ...(availabilityReason ? { availabilityReason } : {}),
    };

    // Only cache healthy provider responses (never cache disabled or error/unavailable results)
    if (this.cache && providerStatus === 'available') {
      await this.cache.set(cacheKey, response, SEARCH_CACHE_TTL_SEC).catch(() => {});
    }

    return response;
  }

  public async searchArtists(
    query: string,
    page = 1,
    limit = 20,
  ): Promise<PagedCatalogApiResponse<CatalogArtistSummaryDto>> {
    const q = (query || '').trim();
    const safePage = Math.max(1, page);
    const take = Math.min(Math.max(1, limit), 50);
    const offset = (safePage - 1) * take;
    const policy = await this.getPolicy();

    if (!q) {
      const [localRows, total] = await this.artistRepo.findAndCount({
        order: { name: 'ASC' },
        take,
        skip: offset,
      });
      return {
        items: localRows.map((a) => this.toArtistSummaryDto(a)),
        total,
        page: safePage,
        limit: take,
        hasMore: offset + localRows.length < total,
        providerStatus: this.isDeezerEnabled(policy) ? 'available' : 'disabled',
      };
    }

    const cacheKey = this.searchCacheKey('artists', q, safePage, take);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<PagedCatalogApiResponse<CatalogArtistSummaryDto>>(cacheKey)
        .catch(() => null);
      if (cached) {
        return cached;
      }
    }

    return this.runSingleFlight(cacheKey, async () => {
    const localRows =
      safePage === 1
        ? await this.artistRepo.find({
            where: [
              { name: ILike(`%${q}%`) },
              { nameNormalized: ILike(`%${q.toLowerCase()}%`) },
            ],
            take,
          })
        : [];

    const itemsByKey = new Map<string, CatalogArtistSummaryDto>();
    for (const local of localRows) {
      const key =
        local.provider && local.providerArtistId
          ? `${local.provider}:${local.providerArtistId}`
          : `local:${local.id}`;
      itemsByKey.set(key, this.toArtistSummaryDto(local));
    }

    let providerStatus: CatalogProviderStatus = 'available';
    let availabilityReason: string | undefined;
    let total = localRows.length;
    let hasMore = false;

    if (!this.isDeezerEnabled(policy)) {
      providerStatus = 'disabled';
      availabilityReason = 'Deezer catalog provider is disabled by administrator policy.';
    } else {
      try {
        const paged = await this.deezerProvider!.searchArtistsPaged(q, take, offset);
        if (paged.items.length === 0 && offset === 0) {
          const avail = await this.deezerProvider!.checkCatalogAvailability();
          if (!avail.available) {
            providerStatus = 'unavailable';
            availabilityReason = avail.reason || 'region_restricted';
          }
        }

        const persisted = await Promise.all(
          paged.items.map(async (norm) =>
            this.upsertArtistFromNormalized({
              provider: norm.provider,
              externalId: norm.externalId,
              name: norm.name,
              artworkUrl: norm.artworkUrl,
              bio: norm.bio,
              externalUrl: norm.externalUrl,
              albumCount: norm.albumCount,
              fanCount: norm.fanCount,
              verified: norm.verified,
            }),
          ),
        );
        for (const artistEntity of persisted) {
          const key = `${artistEntity.provider}:${artistEntity.providerArtistId}`;
          itemsByKey.set(key, this.toArtistSummaryDto(artistEntity));
        }

        total = paged.items.length > 0 ? Math.max(paged.total, itemsByKey.size) : itemsByKey.size;
        hasMore = paged.items.length > 0 && paged.hasMore;
      } catch (err: unknown) {
        providerStatus = 'unavailable';
        availabilityReason = this.classifyProviderError(err);
        this.logger.warn(`Deezer artist search unavailable (${availabilityReason})`);
      }
    }

    const response: PagedCatalogApiResponse<CatalogArtistSummaryDto> = {
      items: Array.from(itemsByKey.values()).slice(0, take),
      total,
      page: safePage,
      limit: take,
      hasMore,
      providerStatus,
      ...(availabilityReason ? { availabilityReason } : {}),
    };

    if (this.cache && providerStatus === 'available') {
      await this.cache.set(cacheKey, response, SEARCH_CACHE_TTL_SEC).catch(() => {});
    }

    return response;
    });
  }

  public async getAlbumDetail(idOrKey: string): Promise<CatalogAlbumDetailDto> {
    const parsed = this.parseIdentifier(idOrKey);
    const policy = await this.getPolicy();

    const cacheKey = this.albumDetailCacheKey(idOrKey);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<CatalogAlbumDetailDto>(cacheKey)
        .catch(() => null);
      if (cached) {
        return cached;
      }
    }

    let album = parsed.uuid
      ? await this.albumRepo.findOne({
          where: { id: parsed.uuid },
          relations: ['artist', 'tracks', 'tracks.artist'],
        })
      : await this.albumRepo.findOne({
          where: { provider: parsed.provider, providerAlbumId: parsed.externalId },
          relations: ['artist', 'tracks', 'tracks.artist'],
        });

    let providerStatus: CatalogProviderStatus = 'available';
    let availabilityReason: string | undefined;

    const providerId = parsed.provider || album?.provider || null;
    const providerAlbumId = parsed.externalId || album?.providerAlbumId || null;

    const existingOrderedTracks = album
      ? await this.albumTrackRepo.find({
          where: { albumId: album.id },
          relations: ['canonicalTrack', 'canonicalTrack.assets'],
          order: { discNumber: 'ASC', trackPosition: 'ASC' },
        })
      : [];

    // Hydrate from Deezer if not yet cached locally or ordered tracklist is missing
    const needsDeezerHydration =
      (!album || existingOrderedTracks.length === 0) &&
      (providerId === 'deezer' || (!album && parsed.provider === 'deezer'));

    if (needsDeezerHydration && providerAlbumId) {
      if (!this.isDeezerEnabled(policy)) {
        providerStatus = 'disabled';
        availabilityReason = 'Deezer catalog provider is disabled by administrator policy.';
      } else {
        try {
          const remote = await this.deezerProvider!.getAlbumDetails(providerAlbumId);
          if (remote) {
            album = await this.upsertAlbumFromNormalized(remote);
          }
        } catch (err: unknown) {
          providerStatus = 'unavailable';
          availabilityReason = this.classifyProviderError(err);
          this.logger.warn(`Failed to hydrate Deezer album ${providerAlbumId}: ${availabilityReason}`);
        }
      }
    }

    if (!album) {
      if (providerStatus === 'unavailable' || providerStatus === 'disabled') {
        throw new NotFoundException(
          `Album ${idOrKey} could not be loaded (${availabilityReason || providerStatus})`,
        );
      }
      throw new NotFoundException(`Album ${idOrKey} not found`);
    }

    const hydratedAlbumTracks = await this.albumTrackRepo.find({
      where: { albumId: album.id },
      relations: ['canonicalTrack', 'canonicalTrack.assets'],
      order: { discNumber: 'ASC', trackPosition: 'ASC' },
    });

    const albumCredits = await this.albumArtistRepo.find({
      where: { albumId: album.id },
      relations: ['artist'],
      order: { position: 'ASC' },
    });

    const trackIds = hydratedAlbumTracks.map((at) => at.canonicalTrackId);
    const trackCredits =
      trackIds.length > 0
        ? await this.trackArtistRepo.find({
            where: { canonicalTrackId: In(trackIds) },
            relations: ['artist'],
            order: { position: 'ASC' },
          })
        : [];
    const creditsByTrack = new Map<string, CatalogArtistCreditDto[]>();
    for (const tc of trackCredits) {
      const arr = creditsByTrack.get(tc.canonicalTrackId) || [];
      arr.push({
        id: tc.artist?.id ?? tc.artistId,
        providerArtistId: tc.artist?.providerArtistId ?? null,
        name: tc.artist?.name || 'Unknown Artist',
        role: tc.role,
      });
      creditsByTrack.set(tc.canonicalTrackId, arr);
    }

    const seenCanonicalIds = new Set<string>();
    let tracksDto: CatalogTrackItemDto[] = [];
    for (const at of hydratedAlbumTracks) {
      if (at.canonicalTrackId && seenCanonicalIds.has(at.canonicalTrackId)) {
        continue;
      }
      if (at.canonicalTrackId) {
        seenCanonicalIds.add(at.canonicalTrackId);
      }
      tracksDto.push(
        this.toCatalogTrackDtoFromAlbumTrack(
          album!,
          at,
          creditsByTrack.get(at.canonicalTrackId) || [],
          policy,
        ),
      );
    }

    // Fallback to legacy Track rows if album_tracks wasn't populated yet
    if (tracksDto.length === 0 && Array.isArray(album.tracks) && album.tracks.length > 0) {
      const sortedLegacy = [...album.tracks].sort(
        (a, b) => (a.discNumber || 1) - (b.discNumber || 1) || (a.trackNumber || 0) - (b.trackNumber || 0),
      );
      tracksDto = sortedLegacy.map((t, idx) => ({
        id: t.id,
        canonicalTrackId: t.canonicalTrackId || t.id,
        title: t.title,
        artistName: t.artist?.name || t.artistName || album!.artist?.name || 'Unknown Artist',
        artistId: t.artistId || album!.artistId,
        albumTitle: album!.title,
        albumId: album!.id,
        durationMs: t.durationMs || 0,
        coverUrl: t.coverUrl || album!.coverUrl,
        artworkUrl: t.coverUrl || album!.coverUrl,
        provider: 'telegram_vault',
        externalId: t.id,
        providerTrackId: `track:${t.id}`,
        trackNumber: t.trackNumber || idx + 1,
        trackPosition: t.trackNumber || idx + 1,
        discNumber: t.discNumber || 1,
        explicit: null,
        isPlayable: true,
        isPreviewOnly: false,
        preferredTrackId: t.id,
        preferredProvider: 'telegram_vault',
        preferredExternalId: t.id,
        artistCredits: t.artist
          ? [{ id: t.artist.id, name: t.artist.name, role: ArtistCreditRole.Primary }]
          : [],
      }));
    }

    // Never surface Deezer 30s preview-only tracks in user-facing album tracklists
    // while keeping internal CanonicalTrack + TrackAsset records for full-track resolution.
    const visibleTracksDto = tracksDto.filter((dto) => this.isVisibleCatalogTrack(dto));

    const isCachedFallback =
      (providerStatus === 'unavailable' || providerStatus === 'disabled') && Boolean(album);

    const dto: CatalogAlbumDetailDto = {
      ...this.toAlbumSummaryDto(album),
      trackCount: visibleTracksDto.length,
      artists: albumCredits.map((ac) => ({
        id: ac.artist?.id ?? ac.artistId,
        providerArtistId: ac.artist?.providerArtistId ?? null,
        name: ac.artist?.name || 'Unknown Artist',
        role: ac.role,
      })),
      tracks: visibleTracksDto,
      providerStatus,
      ...(availabilityReason ? { availabilityReason } : {}),
      ...(isCachedFallback
        ? {
            isCachedFallback: true,
            cachedAt: (album.updatedAt || album.createdAt)?.toISOString?.() || new Date().toISOString(),
          }
        : {}),
    };

    if (this.cache && providerStatus === 'available' && tracksDto.length > 0) {
      await this.cache.set(cacheKey, dto, DETAIL_CACHE_TTL_SEC).catch(() => {});
    }

    return dto;
  }

  public async getAlbumTracks(
    idOrKey: string,
    page = 1,
    limit = 50,
  ): Promise<PagedCatalogApiResponse<CatalogTrackItemDto>> {
    const safePage = Math.max(1, page);
    const take = Math.min(Math.max(1, limit), 100);
    const detail = await this.getAlbumDetail(idOrKey);
    const offset = (safePage - 1) * take;
    const sliced = detail.tracks.slice(offset, offset + take);
    return {
      items: sliced,
      total: detail.tracks.length,
      page: safePage,
      limit: take,
      hasMore: offset + sliced.length < detail.tracks.length,
      providerStatus: detail.providerStatus,
      ...(detail.availabilityReason ? { availabilityReason: detail.availabilityReason } : {}),
    };
  }

  public async getArtistDetail(idOrKey: string): Promise<CatalogArtistDetailDto> {
    const parsed = this.parseIdentifier(idOrKey);
    const policy = await this.getPolicy();

    const cacheKey = this.artistDetailCacheKey(idOrKey);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<CatalogArtistDetailDto>(cacheKey)
        .catch(() => null);
      if (cached) {
        return cached;
      }
    }

    return this.runSingleFlight(cacheKey, async () => {
    let artist = parsed.uuid
      ? await this.artistRepo.findOne({
          where: { id: parsed.uuid },
          relations: ['albums', 'tracks', 'tracks.album'],
        })
      : await this.artistRepo.findOne({
          where: { provider: parsed.provider, providerArtistId: parsed.externalId },
          relations: ['albums', 'tracks', 'tracks.album'],
        });

    let providerStatus: CatalogProviderStatus = 'available';
    let availabilityReason: string | undefined;

    const providerId = parsed.provider || artist?.provider || null;
    const providerArtistId = parsed.externalId || artist?.providerArtistId || null;

    let remoteTopTracks: NormalizedTrack[] = [];
    let remoteAlbums: NormalizedAlbum[] = [];
    let topTracksTotal = 0;
    let topTracksHasMore = false;
    let albumsHasMore = false;

    if ((providerId === 'deezer' || (!artist && parsed.provider === 'deezer')) && providerArtistId) {
      if (!this.isDeezerEnabled(policy)) {
        providerStatus = 'disabled';
        availabilityReason = 'Deezer catalog provider is disabled by administrator policy.';
      } else {
        try {
          const [details, topTracksPaged, albumsPaged] = await Promise.all([
            this.deezerProvider!.getArtistDetails(providerArtistId),
            typeof this.deezerProvider?.getArtistTopTracksPaged === 'function'
              ? this.deezerProvider!.getArtistTopTracksPaged(providerArtistId, 20, 0)
              : this.deezerProvider!.getArtistTopTracks(providerArtistId, 20, 0).then((items) => ({
                  items,
                  total: items.length,
                  offset: 0,
                  limit: 20,
                  hasMore: false,
                })),
            typeof this.deezerProvider?.getArtistAlbumsPaged === 'function'
              ? this.deezerProvider!.getArtistAlbumsPaged(providerArtistId, 30, 0)
              : this.deezerProvider!.getArtistAlbums(providerArtistId, 30, 0).then((items) => ({
                  items,
                  total: items.length,
                  offset: 0,
                  limit: 30,
                  hasMore: false,
                })),
          ]);
          if (details) {
            artist = await this.upsertArtistFromNormalized({
              provider: details.provider,
              externalId: details.externalId,
              name: details.name,
              artworkUrl: details.artworkUrl,
              bio: details.bio,
              externalUrl: details.externalUrl,
              albumCount: details.albumCount,
              fanCount: details.fanCount,
              verified: details.verified,
            });
          }
          remoteTopTracks = topTracksPaged.items;
          topTracksTotal = topTracksPaged.total;
          topTracksHasMore = topTracksPaged.hasMore;
          remoteAlbums = albumsPaged.items;
          albumsHasMore = albumsPaged.hasMore;

          if (
            remoteTopTracks.length === 0 &&
            remoteAlbums.length === 0 &&
            typeof this.deezerProvider?.checkCatalogAvailability === 'function'
          ) {
            const avail = await this.deezerProvider.checkCatalogAvailability().catch(() => ({
              available: true,
            }));
            if (!avail.available) {
              providerStatus = 'unavailable';
              availabilityReason =
                ('reason' in avail && avail.reason) || 'region_restricted';
            }
          }
        } catch (err: unknown) {
          providerStatus = 'unavailable';
          availabilityReason = this.classifyProviderError(err);
          this.logger.warn(
            `Deezer artist hydration unavailable for ${providerArtistId}: ${availabilityReason}`,
          );
        }
      }
    }

    if (!artist) {
      throw new NotFoundException(`Artist ${idOrKey} not found`);
    }

    // Persist remote discography and top tracks cleanly
    for (const normAlbum of remoteAlbums) {
      await this.upsertAlbumFromNormalized(normAlbum).catch(() => {});
    }

    const mappedTopTracks: CatalogTrackItemDto[] = [];
    for (let i = 0; i < remoteTopTracks.length; i++) {
      const nt = remoteTopTracks[i];
      const mapped = await this.canonicalCatalog.normalizeProviderTrack(nt);
      const assets = await this.canonicalCatalog.getAssetsForCanonical(mapped.canonicalTrack.id);
      mappedTopTracks.push(
        this.toCatalogTrackDtoFromCanonical(
          mapped.canonicalTrack,
          assets,
          {
            provider: nt.provider,
            externalId: nt.externalId,
            position: i + 1,
            artistId: artist.id,
          },
          policy,
        ),
      );
    }

    // Merge local + persisted albums cleanly (by artistId and album_artists credits)
    const [directAlbums, creditLinks] = await Promise.all([
      this.albumRepo.find({
        where: { artistId: artist.id },
        relations: ['artist'],
        order: { releaseYear: 'DESC', createdAt: 'DESC' },
      }),
      this.albumArtistRepo.find({
        where: { artistId: artist.id },
        relations: ['album', 'album.artist'],
      }),
    ]);

    const albumById = new Map<string, Album>();
    for (const a of directAlbums) {
      albumById.set(a.id, a);
    }
    for (const link of creditLinks) {
      if (link.album && !albumById.has(link.album.id)) {
        albumById.set(link.album.id, link.album);
      }
    }
    const dbAlbums = Array.from(albumById.values()).sort(
      (a, b) => (b.releaseYear || 0) - (a.releaseYear || 0),
    );

    const albumDtos = dbAlbums.map((a) => this.toAlbumSummaryDto(a));
    const albums = albumDtos.filter((a) => a.albumType === AlbumType.Album || a.albumType === AlbumType.Unknown);
    const singlesAndEps = albumDtos.filter(
      (a) => a.albumType === AlbumType.Single || a.albumType === AlbumType.Ep,
    );
    const compilations = albumDtos.filter((a) => a.albumType === AlbumType.Compilation);

    const filteredMappedTopTracks = mappedTopTracks.filter((t) =>
      this.isVisibleCatalogTrack(t),
    );
    const filteredOutCount = mappedTopTracks.length - filteredMappedTopTracks.length;

    // Fallback top tracks from local DB tracks or persisted album/artist canonical tracks if no remote top tracks returned
    let topTracks = filteredMappedTopTracks;
    if (topTracks.length === 0) {
      const localTracks = artist.tracks || [];
      topTracks = localTracks.map((t, idx) => ({
        id: t.id,
        canonicalTrackId: t.canonicalTrackId || t.id,
        title: t.title,
        artistName: artist!.name,
        artistId: artist!.id,
        albumTitle: t.album?.title || t.albumTitle || null,
        albumId: t.albumId,
        durationMs: t.durationMs || 0,
        coverUrl: t.coverUrl || t.album?.coverUrl || null,
        artworkUrl: t.coverUrl || t.album?.coverUrl || null,
        provider: 'telegram_vault',
        externalId: t.id,
        providerTrackId: `track:${t.id}`,
        trackNumber: idx + 1,
        trackPosition: idx + 1,
        discNumber: t.discNumber || 1,
        explicit: null,
        isPlayable: true,
        isPreviewOnly: false,
        preferredTrackId: t.id,
        preferredProvider: 'telegram_vault',
        preferredExternalId: t.id,
        artistCredits: [{ id: artist!.id, name: artist!.name, role: ArtistCreditRole.Primary }],
      }));
    }

    if (topTracks.length === 0 && dbAlbums.length > 0) {
      const albumIds = dbAlbums.slice(0, 10).map((a) => a.id);
      const albumTracks = await this.albumTrackRepo.find({
        where: { albumId: In(albumIds) },
        relations: ['canonicalTrack', 'canonicalTrack.assets', 'album'],
        order: { discNumber: 'ASC', trackPosition: 'ASC' },
        take: 20,
      });
      const seenCanonical = new Set<string>();
      const albumByIdLookup = new Map(dbAlbums.map((a) => [a.id, a]));
      for (const at of albumTracks) {
        if (!at.canonicalTrackId || seenCanonical.has(at.canonicalTrackId)) continue;
        seenCanonical.add(at.canonicalTrackId);
        const parentAlbum = at.album || albumByIdLookup.get(at.albumId);
        if (!parentAlbum) continue;
        const candidateDto = this.toCatalogTrackDtoFromAlbumTrack(
          parentAlbum,
          at,
          [{ id: artist.id, name: artist.name, role: ArtistCreditRole.Primary }],
          policy,
        );
        if (this.isVisibleCatalogTrack(candidateDto)) {
          topTracks.push(candidateDto);
        }
      }
    }

    const isCachedFallback =
      (providerStatus === 'unavailable' || providerStatus === 'disabled') &&
      Boolean(artist);

    const adjustedTotal = topTracksHasMore
      ? Math.max(topTracks.length, topTracksTotal - filteredOutCount)
      : topTracks.length;

    const dto: CatalogArtistDetailDto = {
      ...this.toArtistSummaryDto(artist),
      topTracks,
      tracks: topTracks,
      topTracksTotal: adjustedTotal,
      topTracksHasMore,
      albums,
      singlesAndEps,
      compilations,
      allAlbums: albumDtos,
      albumsHasMore,
      providerStatus,
      ...(availabilityReason ? { availabilityReason } : {}),
      ...(isCachedFallback
        ? {
            isCachedFallback: true,
            cachedAt: (artist.updatedAt || artist.createdAt)?.toISOString?.() || new Date().toISOString(),
          }
        : {}),
    };

    if (this.cache && providerStatus === 'available') {
      await this.cache.set(cacheKey, dto, DETAIL_CACHE_TTL_SEC).catch(() => {});
    }

    return dto;
    });
  }

  public async getArtistTopTracks(
    idOrKey: string,
    page = 1,
    limit = 20,
  ): Promise<PagedCatalogApiResponse<CatalogTrackItemDto>> {
    const safePage = Math.max(1, page);
    const take = Math.min(Math.max(1, limit), 50);
    const offset = (safePage - 1) * take;
    const parsed = this.parseIdentifier(idOrKey);
    const policy = await this.getPolicy();

    const cacheKey = this.artistTopTracksCacheKey(idOrKey, safePage, take);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<PagedCatalogApiResponse<CatalogTrackItemDto>>(cacheKey)
        .catch(() => null);
      if (cached) return cached;
    }

    const artist = parsed.uuid
      ? await this.artistRepo.findOne({ where: { id: parsed.uuid } })
      : await this.artistRepo.findOne({
          where: { provider: parsed.provider, providerArtistId: parsed.externalId },
        });

    const providerArtistId = parsed.externalId || artist?.providerArtistId;
    const isDeezer = parsed.provider === 'deezer' || artist?.provider === 'deezer';

    if (isDeezer && providerArtistId && this.isDeezerEnabled(policy)) {
      try {
        const paged = await this.deezerProvider!.getArtistTopTracksPaged(
          providerArtistId,
          take,
          offset,
        );
        const items: CatalogTrackItemDto[] = [];
        for (let i = 0; i < paged.items.length; i++) {
          const nt = paged.items[i];
          const mapped = await this.canonicalCatalog.normalizeProviderTrack(nt);
          const assets = await this.canonicalCatalog.getAssetsForCanonical(mapped.canonicalTrack.id);
          items.push(
            this.toCatalogTrackDtoFromCanonical(
              mapped.canonicalTrack,
              assets,
              {
                provider: nt.provider,
                externalId: nt.externalId,
                position: offset + i + 1,
                artistId: artist?.id ?? null,
              },
              policy,
            ),
          );
        }
        const visibleItems = items.filter((dto) => this.isVisibleCatalogTrack(dto));
        const filteredOnPage = items.length - visibleItems.length;
        const totalAdjusted = paged.hasMore
          ? Math.max(offset + visibleItems.length, paged.total - filteredOnPage)
          : offset + visibleItems.length;
        const res: PagedCatalogApiResponse<CatalogTrackItemDto> = {
          items: visibleItems,
          total: totalAdjusted,
          page: safePage,
          limit: take,
          hasMore: paged.hasMore,
          providerStatus: 'available',
        };
        if (this.cache && items.length > 0) {
          await this.cache.set(cacheKey, res, DETAIL_CACHE_TTL_SEC).catch(() => {});
        }
        return res;
      } catch (err: unknown) {
        const reason = this.classifyProviderError(err);
        const detail = await this.getArtistDetail(idOrKey);
        return {
          items: detail.topTracks.slice(offset, offset + take),
          total: detail.topTracks.length,
          page: safePage,
          limit: take,
          hasMore: offset + take < detail.topTracks.length,
          providerStatus: 'unavailable',
          availabilityReason: reason,
          isCachedFallback: true,
          cachedAt: detail.cachedAt || new Date().toISOString(),
        };
      }
    }

    const detail = await this.getArtistDetail(idOrKey);
    const sliced = detail.topTracks.slice(offset, offset + take);
    return {
      items: sliced,
      total: detail.topTracks.length,
      page: safePage,
      limit: take,
      hasMore: offset + sliced.length < detail.topTracks.length,
      providerStatus: detail.providerStatus,
      ...(detail.availabilityReason ? { availabilityReason: detail.availabilityReason } : {}),
    };
  }

  public async getArtistAlbums(
    idOrKey: string,
    page = 1,
    limit = 20,
    type?: 'album' | 'single' | 'ep' | 'compilation',
  ): Promise<PagedCatalogApiResponse<CatalogAlbumSummaryDto>> {
    const safePage = Math.max(1, page);
    const take = Math.min(Math.max(1, limit), 50);
    const offset = (safePage - 1) * take;
    const policy = await this.getPolicy();

    const cacheKey = this.artistAlbumsCacheKey(idOrKey, safePage, take, type);
    if (this.cache && this.isDeezerEnabled(policy)) {
      const cached = await this.cache
        .get<PagedCatalogApiResponse<CatalogAlbumSummaryDto>>(cacheKey)
        .catch(() => null);
      if (cached) return cached;
    }

    return this.runSingleFlight(cacheKey, async () => {
    const parsed = this.parseIdentifier(idOrKey);
    const artist = parsed.uuid
      ? await this.artistRepo.findOne({ where: { id: parsed.uuid } })
      : await this.artistRepo.findOne({
          where: { provider: parsed.provider, providerArtistId: parsed.externalId },
        });
    const providerArtistId = parsed.externalId || artist?.providerArtistId;
    const isDeezer = parsed.provider === 'deezer' || artist?.provider === 'deezer';

    if (
      isDeezer &&
      providerArtistId &&
      this.isDeezerEnabled(policy) &&
      typeof this.deezerProvider?.getArtistAlbumsPaged === 'function' &&
      (safePage > 1 || type)
    ) {
      try {
        const paged = await this.deezerProvider.getArtistAlbumsPaged(
          providerArtistId,
          type ? 50 : take,
          type ? 0 : offset,
        );
        const persisted: CatalogAlbumSummaryDto[] = [];
        for (const normAlbum of paged.items) {
          const saved = await this.upsertAlbumFromNormalized(normAlbum).catch(() => null);
          if (saved) {
            persisted.push(this.toAlbumSummaryDto(saved));
          }
        }
        const filtered = type
          ? persisted.filter((a) => a.albumType === type)
          : persisted;
        const pageItems = type ? filtered.slice(offset, offset + take) : filtered;
        const total = type ? filtered.length : Math.max(paged.total, filtered.length);
        const hasMore = type
          ? offset + pageItems.length < filtered.length
          : paged.items.length > 0 && paged.hasMore;

        const remoteRes: PagedCatalogApiResponse<CatalogAlbumSummaryDto> = {
          items: pageItems,
          total,
          page: safePage,
          limit: take,
          hasMore,
          providerStatus: 'available',
        };
        if (this.cache && pageItems.length > 0) {
          await this.cache.set(cacheKey, remoteRes, DETAIL_CACHE_TTL_SEC).catch(() => {});
        }
        if (pageItems.length > 0 || safePage > 1) {
          return remoteRes;
        }
      } catch {
        // Fall through to cached DB albums below
      }
    }

    const detail = await this.getArtistDetail(idOrKey);
    const filtered = type
      ? detail.allAlbums.filter((a) => a.albumType === type)
      : detail.allAlbums;
    const sliced = filtered.slice(offset, offset + take);

    const res: PagedCatalogApiResponse<CatalogAlbumSummaryDto> = {
      items: sliced,
      total: filtered.length,
      page: safePage,
      limit: take,
      hasMore: offset + sliced.length < filtered.length,
      providerStatus: detail.providerStatus,
      ...(detail.availabilityReason ? { availabilityReason: detail.availabilityReason } : {}),
      ...(detail.isCachedFallback
        ? { isCachedFallback: true, cachedAt: detail.cachedAt }
        : {}),
    };

    if (this.cache && detail.providerStatus === 'available') {
      await this.cache.set(cacheKey, res, DETAIL_CACHE_TTL_SEC).catch(() => {});
    }
    return res;
    });
  }

  private pickPreferredPlayableAsset(
    assets: TrackAsset[],
    policy: MusicSourcesPolicy,
  ): {
    isPlayable: boolean;
    isPreviewOnly: boolean;
    preferredTrackId: string | null;
    preferredProvider: string | null;
    preferredExternalId: string | null;
  } {
    const enabledAssets = (assets || []).filter((a) => {
      const p = (a.provider || '').toLowerCase();
      if (p === 'telegram_vault') return policy.vaultEnabled;
      if (p === 'soundcloud') return policy.soundcloudEnabled;
      if (p === 'youtube') return policy.youtubeMode !== 'off';
      if (p === 'deezer') return policy.deezerEnabled;
      return true;
    });

    const vaultAsset = enabledAssets.find(
      (a) =>
        a.provider === 'telegram_vault' &&
        a.availabilityState === TrackAssetAvailabilityState.Available &&
        Boolean(a.legacyTrackId),
    );
    if (vaultAsset) {
      return {
        isPlayable: true,
        isPreviewOnly: false,
        preferredTrackId: vaultAsset.legacyTrackId,
        preferredProvider: 'telegram_vault',
        preferredExternalId: vaultAsset.providerTrackId,
      };
    }

    const scAsset = enabledAssets.find(
      (a) =>
        a.provider === 'soundcloud' &&
        a.availabilityState === TrackAssetAvailabilityState.Available,
    );
    if (scAsset) {
      return {
        isPlayable: true,
        isPreviewOnly: false,
        preferredTrackId: scAsset.legacyTrackId ?? null,
        preferredProvider: 'soundcloud',
        preferredExternalId: scAsset.providerTrackId,
      };
    }

    const ytAsset = enabledAssets.find(
      (a) =>
        a.provider === 'youtube' &&
        a.availabilityState === TrackAssetAvailabilityState.Available,
    );
    if (ytAsset) {
      return {
        isPlayable: true,
        isPreviewOnly: false,
        preferredTrackId: ytAsset.legacyTrackId ?? null,
        preferredProvider: 'youtube',
        preferredExternalId: ytAsset.providerTrackId,
      };
    }

    // Deezer preview assets are NEVER exposed as full-track playable sources
    const previewOnly = enabledAssets.some(
      (a) =>
        a.availabilityState === TrackAssetAvailabilityState.PreviewOnly ||
        a.playbackCapability === TrackAssetPlaybackCapability.Preview,
    );
    return {
      isPlayable: false,
      isPreviewOnly: previewOnly,
      preferredTrackId: null,
      preferredProvider: null,
      preferredExternalId: null,
    };
  }

  private isVisibleCatalogTrack(dto: CatalogTrackItemDto): boolean {
    return !isPreviewOnlyTrack({
      provider: dto.preferredProvider || dto.provider,
      preferredProvider: dto.preferredProvider,
      isPlayable: dto.isPlayable,
      isPreviewOnly: dto.isPreviewOnly,
    });
  }

  private toCatalogTrackDtoFromAlbumTrack(
    album: Album,
    at: AlbumTrack,
    credits: CatalogArtistCreditDto[],
    policy: MusicSourcesPolicy,
  ): CatalogTrackItemDto {
    const ct = at.canonicalTrack;
    const assets = ct?.assets || [];
    const primaryAsset = assets[0];
    const resolvedPlayback = this.pickPreferredPlayableAsset(assets, policy);
    const providerKey = at.providerTrackId || '';
    const [prov, extId] = providerKey.includes(':')
      ? providerKey.split(':', 2)
      : [primaryAsset?.provider || album.provider || 'canonical', primaryAsset?.providerTrackId || ct.id];

    return {
      id: resolvedPlayback.preferredTrackId || `${prov}:${extId}`,
      canonicalTrackId: ct.id,
      title: ct.title || at.trackTitleSnapshot || 'Unknown Track',
      artistName: ct.primaryArtist || album.artist?.name || 'Unknown Artist',
      artistId: credits[0]?.id ?? album.artistId ?? null,
      albumTitle: album.title,
      albumId: album.id,
      durationMs: ct.durationMs || 0,
      coverUrl: ct.artworkUrl || album.coverUrl || null,
      artworkUrl: ct.artworkUrl || album.coverUrl || null,
      provider: resolvedPlayback.preferredProvider || prov,
      externalId: resolvedPlayback.preferredExternalId || extId,
      providerTrackId: providerKey || `${prov}:${extId}`,
      trackNumber: at.trackPosition,
      trackPosition: at.trackPosition,
      discNumber: at.discNumber,
      explicit: ct.explicit ?? null,
      isPlayable: resolvedPlayback.isPlayable,
      isPreviewOnly: resolvedPlayback.isPreviewOnly,
      preferredTrackId: resolvedPlayback.preferredTrackId,
      preferredProvider: resolvedPlayback.preferredProvider,
      preferredExternalId: resolvedPlayback.preferredExternalId,
      artistCredits: credits,
    };
  }

  private toCatalogTrackDtoFromCanonical(
    ct: CanonicalTrack,
    assets: TrackAsset[],
    ctx: { provider: string; externalId: string; position: number; artistId: string | null },
    policy: MusicSourcesPolicy,
  ): CatalogTrackItemDto {
    const resolvedPlayback = this.pickPreferredPlayableAsset(assets, policy);
    return {
      id: resolvedPlayback.preferredTrackId || `${ctx.provider}:${ctx.externalId}`,
      canonicalTrackId: ct.id,
      title: ct.title,
      artistName: ct.primaryArtist,
      artistId: ctx.artistId,
      albumTitle: ct.albumTitle || null,
      albumId: null,
      durationMs: ct.durationMs || 0,
      coverUrl: ct.artworkUrl || null,
      artworkUrl: ct.artworkUrl || null,
      provider: resolvedPlayback.preferredProvider || ctx.provider,
      externalId: resolvedPlayback.preferredExternalId || ctx.externalId,
      providerTrackId: `${ctx.provider}:${ctx.externalId}`,
      trackNumber: ctx.position,
      trackPosition: ctx.position,
      discNumber: 1,
      explicit: ct.explicit ?? null,
      isPlayable: resolvedPlayback.isPlayable,
      isPreviewOnly: resolvedPlayback.isPreviewOnly,
      preferredTrackId: resolvedPlayback.preferredTrackId,
      preferredProvider: resolvedPlayback.preferredProvider,
      preferredExternalId: resolvedPlayback.preferredExternalId,
      artistCredits: [{ id: ctx.artistId, name: ct.primaryArtist, role: ArtistCreditRole.Primary }],
    };
  }

  private toAlbumSummaryDto(album: Album): CatalogAlbumSummaryDto {
    return {
      id: album.id,
      provider: album.provider ?? null,
      providerAlbumId: album.providerAlbumId ?? null,
      title: album.title,
      titleNormalized: album.titleNormalized,
      artistId: album.artistId ?? null,
      artist: album.artist
        ? {
            id: album.artist.id,
            name: album.artist.name,
            artworkUrl: album.artist.artworkUrl ?? null,
            provider: album.artist.provider ?? null,
            providerArtistId: album.artist.providerArtistId ?? null,
          }
        : null,
      albumType: album.albumType || AlbumType.Album,
      releaseDate: album.releaseDate ?? null,
      releaseYear: album.releaseYear ?? null,
      trackCount: album.trackCount ?? album.tracks?.length ?? 0,
      explicit: album.explicit ?? null,
      coverUrl: album.coverUrl ?? null,
      externalUrl: album.externalUrl ?? null,
      availabilityState: album.availabilityState || 'available',
      createdAt: album.createdAt,
    };
  }

  private toArtistSummaryDto(artist: Artist): CatalogArtistSummaryDto {
    return {
      id: artist.id,
      provider: artist.provider ?? null,
      providerArtistId: artist.providerArtistId ?? null,
      name: artist.name,
      nameNormalized: artist.nameNormalized,
      artworkUrl: artist.artworkUrl ?? null,
      bio: artist.bio ?? null,
      externalUrl: artist.externalUrl ?? null,
      verified: Boolean(artist.verified),
      fanCount: artist.fanCount ?? null,
      albumCount: artist.albumCount ?? null,
      availabilityState: artist.availabilityState || 'available',
      createdAt: artist.createdAt,
    };
  }

  private toAlbumType(raw?: string): AlbumType {
    if (raw === 'album') return AlbumType.Album;
    if (raw === 'single') return AlbumType.Single;
    if (raw === 'ep') return AlbumType.Ep;
    if (raw === 'compilation') return AlbumType.Compilation;
    return AlbumType.Unknown;
  }

  private toCreditRole(raw?: string): ArtistCreditRole {
    if (raw === 'featured') return ArtistCreditRole.Featured;
    if (raw === 'album_artist') return ArtistCreditRole.AlbumArtist;
    if (raw === 'contributor') return ArtistCreditRole.Contributor;
    return ArtistCreditRole.Primary;
  }
}
