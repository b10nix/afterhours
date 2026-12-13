import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';
import { CanonicalCatalogService } from '../catalog/canonical-catalog.service';
import {
  CatalogAlbumSummaryDto,
  CatalogArtistSummaryDto,
  CatalogDiscoveryService,
  CatalogProviderStatus,
} from '../catalog/catalog-discovery.service';
import {
  Album,
  Artist,
  Playlist,
  Profile,
  Room,
  RoomStatus,
  Track,
  VisibilityLevel,
} from '../database/entities';
import {
  ExternalPlaylistResult,
  ExternalSearchProviderFilter,
  NormalizedTrack,
  ProviderSearchTelemetry,
} from '../providers/interfaces/music-provider.interface';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import {
  isPreviewOnlyTrack,
  rankSearchTracks,
} from '../providers/search-relevance.util';

export interface CatalogSearchSectionMeta {
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
}

export interface SearchResults {
  tracks: Track[];
  externalTracks: NormalizedTrack[];
  externalPlaylists?: ExternalPlaylistResult[];
  continuation?: string;
  artists: Array<Artist | CatalogArtistSummaryDto>;
  albums: Array<Album | CatalogAlbumSummaryDto>;
  artistsMeta?: CatalogSearchSectionMeta;
  albumsMeta?: CatalogSearchSectionMeta;
  rooms: Room[];
  playlists: Playlist[];
  people: Profile[];
  providerTelemetry?: ProviderSearchTelemetry[];
  total: number;
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private readonly inFlightSearches = new Map<string, Promise<SearchResults>>();

  constructor(
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(Artist)
    private readonly artistRepo: Repository<Artist>,
    @InjectRepository(Album)
    private readonly albumRepo: Repository<Album>,
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(Profile)
    private readonly profileRepo: Repository<Profile>,
    private readonly providerManager: ProviderManagerService,
    @Optional() private readonly canonicalCatalog?: CanonicalCatalogService,
    @Optional() private readonly catalogDiscovery?: CatalogDiscoveryService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  public async search(
    rawQuery: string,
    category: string = 'all',
    limit: number = 20,
    continuation?: string,
    page: number = 1,
    mode: 'fast' | 'full' = 'full',
    provider: ExternalSearchProviderFilter = 'all',
  ): Promise<SearchResults> {
    const q = (rawQuery || '').trim();
    const cleanCont = (continuation || '').trim() || undefined;
    const take = Math.min(Math.max(limit, 1), 50);
    const safePage = Math.max(1, page);

    const emptyResult: SearchResults = {
      tracks: [],
      externalTracks: [],
      externalPlaylists: [],
      artists: [],
      albums: [],
      rooms: [],
      playlists: [],
      people: [],
      total: 0,
    };

    if (!q && !cleanCont) {
      // If query is empty, return latest/recommended items
      if (category === 'all' || category === 'tracks' || category === 'songs') {
        emptyResult.tracks = await this.trackRepo.find({
          relations: ['artist', 'album'],
          order: { createdAt: 'DESC' },
          take: 10,
        });
      }
      // Public room discovery is disabled for private 2-person Jams
      emptyResult.rooms = [];
      emptyResult.total = emptyResult.tracks.length;
      return emptyResult;
    }

    const likePattern = `%${q}%`;
    const normalized = q.toLowerCase().replace(/\s+/g, ' ');
    const normPattern = `%${normalized}%`;
    const searchMode: 'fast' | 'full' = mode === 'fast' ? 'fast' : 'full';
    const providerFilter: ExternalSearchProviderFilter = provider || 'all';
    const cacheKey = `search:v1:${normalized}:${category}:${safePage}:${take}:${cleanCont || ''}:${searchMode}:${providerFilter}`;

    if (this.cache) {
      const cached = await this.cache.get<SearchResults>(cacheKey).catch(() => null);
      if (cached) {
        return cached;
      }
    }

    const existingFlight = this.inFlightSearches.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const executeSearch = async (): Promise<SearchResults> => {
      const results: SearchResults = {
      tracks: [],
      externalTracks: [],
      externalPlaylists: [],
      artists: [],
      albums: [],
      rooms: [],
      playlists: [],
      people: [],
      total: 0,
    };

    const isExternalOnlySlice =
      providerFilter === 'deezer' ||
      providerFilter === 'soundcloud' ||
      providerFilter === 'youtube';
    const searchTracks =
      Boolean(cleanCont) || category === 'all' || category === 'tracks' || category === 'songs';
    const searchArtists = !cleanCont && !isExternalOnlySlice && (category === 'all' || category === 'artists');
    const searchAlbums = !cleanCont && !isExternalOnlySlice && (category === 'all' || category === 'albums');
    const searchPlaylists = !cleanCont && !isExternalOnlySlice && (category === 'all' || category === 'playlists');
    const searchPeople = !cleanCont && !isExternalOnlySlice && (category === 'all' || category === 'people');

    // Dispatched in parallel: local catalog search and external YouTube InnerTube discovery
    const tasks: Promise<void>[] = [];

    if (searchTracks) {
      tasks.push(
        (async () => {
          // 1. Local PostgreSQL catalog search (skip on continuation pages or external-only provider slices)
          const rawLocalTracks = cleanCont || !q || isExternalOnlySlice
            ? []
            : await this.trackRepo.find({
                where: [
                  { title: ILike(likePattern) },
                  { artistName: ILike(likePattern) },
                  { albumTitle: ILike(likePattern) },
                ],
                relations: ['artist', 'album', 'sources', 'sources.mediaAsset'],
                take,
              });

          // Exclude unimported/unverified Telegram Vault tracks from user-facing search
          const localTracks = rawLocalTracks.filter((track) => {
            if (!track.sources || track.sources.length === 0) return true;
            const hasExternal = track.sources.some(
              (s) => s.sourceType === 'external' && s.status === 'active',
            );
            const hasVerifiedVault = track.sources.some(
              (s) =>
                s.sourceType === 'local_flac' &&
                s.status === 'active' &&
                s.mediaAsset &&
                s.mediaAsset.verificationStatus === 'verified',
            );
            if (hasVerifiedVault) {
              (track as Track & { sourceOrigin?: string }).sourceOrigin = 'telegram_vault';
              return true;
            }
            return hasExternal;
          });
          results.tracks = localTracks;

          // 2. External discovery (skip when requesting local-only slice)
          if (providerFilter !== 'local') try {
            let externalResults: NormalizedTrack[] = [];
            if (typeof this.providerManager.searchDiscovery === 'function') {
              const discovery =
                searchMode === 'fast' || providerFilter !== 'all'
                  ? await this.providerManager.searchDiscovery(q, take, cleanCont, {
                      mode: searchMode,
                      ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
                    })
                  : await this.providerManager.searchDiscovery(q, take, cleanCont);
              externalResults = discovery.tracks;
              results.externalPlaylists = discovery.playlists;
              results.continuation = discovery.continuation;
              if (discovery.providerTelemetry) {
                results.providerTelemetry = discovery.providerTelemetry;
              }
            } else {
              externalResults = await this.providerManager.searchTracks(q, take);
            }

            // Conservative deduplication:
            // If an external track matches an existing local track's normalized title and artist,
            // suppress the external copy so the local lossless/vault asset takes priority.
            const localSignatures = new Set(
              localTracks.map(
                (t) =>
                  `${t.title.toLowerCase().trim()}|${(t.artistName || '').toLowerCase().trim()}`,
              ),
            );

            const filteredExternal = externalResults.filter((ext) => {
              if (isPreviewOnlyTrack(ext)) return false;
              const extSig = `${ext.title.toLowerCase().trim()}|${ext.artistName.toLowerCase().trim()}`;
              return !localSignatures.has(extSig);
            });

            results.externalTracks =
              !cleanCont && q ? rankSearchTracks(filteredExternal, q) : filteredExternal;

            if (this.canonicalCatalog && results.externalTracks.length > 0) {
              await Promise.allSettled(
                results.externalTracks.map(async (ext) => {
                  const normalized = await this.canonicalCatalog!.normalizeProviderTrack(ext);
                  (ext as NormalizedTrack & { canonicalTrackId?: string }).canonicalTrackId =
                    normalized.canonicalTrack.id;
                }),
              );
            }
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(`External track search error: ${msg}`);
            results.externalTracks = [];
          }
        })(),
      );
    }

    if (searchArtists) {
      tasks.push(
        (async () => {
          if (this.catalogDiscovery) {
            const artistPage = await this.catalogDiscovery.searchArtists(
              q,
              safePage,
              take,
            );
            results.artists = artistPage.items;
            results.artistsMeta = {
              total: artistPage.total,
              page: artistPage.page,
              limit: artistPage.limit,
              hasMore: artistPage.hasMore,
              providerStatus: artistPage.providerStatus,
              ...(artistPage.availabilityReason
                ? { availabilityReason: artistPage.availabilityReason }
                : {}),
            };
          } else {
            results.artists = await this.artistRepo.find({
              where: [
                { name: ILike(likePattern) },
                { nameNormalized: ILike(normPattern) },
              ],
              take,
            });
          }
        })(),
      );
    }

    if (searchAlbums) {
      tasks.push(
        (async () => {
          if (this.catalogDiscovery) {
            const albumPage = await this.catalogDiscovery.searchAlbums(
              q,
              safePage,
              take,
            );
            results.albums = albumPage.items;
            results.albumsMeta = {
              total: albumPage.total,
              page: albumPage.page,
              limit: albumPage.limit,
              hasMore: albumPage.hasMore,
              providerStatus: albumPage.providerStatus,
              ...(albumPage.availabilityReason
                ? { availabilityReason: albumPage.availabilityReason }
                : {}),
            };
          } else {
            results.albums = await this.albumRepo.find({
              where: [
                { title: ILike(likePattern) },
                { titleNormalized: ILike(normPattern) },
              ],
              relations: ['artist'],
              take,
            });
          }
        })(),
      );
    }

    // Public room discovery removed for invite-only 2-person Jams

    if (searchPlaylists) {
      tasks.push(
        (async () => {
          results.playlists = await this.playlistRepo.find({
            where: { title: ILike(likePattern), isPublic: true },
            relations: ['user', 'user.profile'],
            take,
          });
        })(),
      );
    }

    if (searchPeople) {
      tasks.push(
        (async () => {
          results.people = await this.profileRepo.find({
            where: [
              {
                displayName: ILike(likePattern),
                isPublic: true,
                currentlyListeningVisibility: VisibilityLevel.Public,
              },
              {
                username: ILike(likePattern),
                isPublic: true,
                currentlyListeningVisibility: VisibilityLevel.Public,
              },
            ],
            relations: ['user'],
            take,
          });
        })(),
      );
    }

    await Promise.all(tasks);

      results.total =
        results.tracks.length +
        results.externalTracks.length +
        (results.externalPlaylists?.length ?? 0) +
        results.artists.length +
        results.albums.length +
        results.rooms.length +
        results.playlists.length +
        results.people.length;

      const hasTransientProviderFailure = Boolean(
        results.providerTelemetry?.some(
          (p) =>
            p.status === 'timeout' ||
            p.status === 'error' ||
            p.status === 'rate_limited' ||
            p.status === 'auth_error',
        ),
      );
      if (this.cache && results.total > 0 && !hasTransientProviderFailure) {
        const ttlSec = searchMode === 'fast' ? 30 : 60;
        await this.cache.set(cacheKey, results, ttlSec).catch(() => {});
      }

      return results;
    };

    const flightPromise = executeSearch().finally(() => {
      this.inFlightSearches.delete(cacheKey);
    });
    this.inFlightSearches.set(cacheKey, flightPromise);
    return flightPromise;
  }

  /**
   * Returns related YouTube Music tracks for discovery / autoplay without mutating queues.
   */
  public async getRelatedTracks(
    externalId: string,
    limit = 12,
  ): Promise<NormalizedTrack[]> {
    const cleanId = (externalId || '').trim();
    if (!cleanId) return [];
    if (typeof this.providerManager.getRelatedTracks !== 'function') return [];
    return this.providerManager.getRelatedTracks('youtube', cleanId, Math.min(Math.max(limit, 1), 25));
  }
}
