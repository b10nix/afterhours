import {
  Album,
  AlbumArtist,
  AlbumTrack,
  AlbumType,
  Artist,
  ArtistCreditRole,
  CanonicalTrack,
  CanonicalTrackArtist,
  CanonicalVersionType,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
} from '../database/entities';
import { DeezerCatalogError } from '../providers/adapters/deezer.provider';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { CatalogDiscoveryService } from './catalog-discovery.service';
import { TrackMatcherService } from './track-matcher.service';

function createCatalogMemoryHarness() {
  let seq = 1;
  const uid = () => `10000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  const artists = new Map<string, Artist>();
  const albums = new Map<string, Album>();
  const albumTracks = new Map<string, AlbumTrack>();
  const albumArtists = new Map<string, AlbumArtist>();
  const trackArtists = new Map<string, CanonicalTrackArtist>();
  const canonicals = new Map<string, CanonicalTrack>();
  const trackAssets = new Map<string, TrackAsset>();
  const redisStore = new Map<string, any>();

  const artistRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), updatedAt: new Date(), verified: false, ...x }),
    save: jest.fn(async (entity: Artist) => {
      if (entity.provider && entity.providerArtistId) {
        for (const a of artists.values()) {
          if (
            a.id !== entity.id &&
            a.provider === entity.provider &&
            a.providerArtistId === entity.providerArtistId
          ) {
            throw Object.assign(new Error('UQ_artists_provider_artist violation'), { code: '23505' });
          }
        }
      }
      const saved = { ...entity, updatedAt: new Date() };
      artists.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const list = Array.from(artists.values());
      const found = list.find((a) => {
        if (where.id && a.id !== where.id) return false;
        if (where.provider !== undefined && a.provider !== where.provider) return false;
        if (where.providerArtistId !== undefined && a.providerArtistId !== where.providerArtistId) return false;
        if (where.nameNormalized && a.nameNormalized !== where.nameNormalized) return false;
        return true;
      });
      if (!found) return null;
      return {
        ...found,
        albums: Array.from(albums.values()).filter((al) => al.artistId === found.id),
        tracks: [],
      };
    }),
    find: jest.fn(async () => Array.from(artists.values())),
    findAndCount: jest.fn(async () => [Array.from(artists.values()), artists.size]),
  };

  const albumRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), updatedAt: new Date(), albumType: AlbumType.Album, ...x }),
    save: jest.fn(async (entity: Album) => {
      if (entity.provider && entity.providerAlbumId) {
        for (const al of albums.values()) {
          if (
            al.id !== entity.id &&
            al.provider === entity.provider &&
            al.providerAlbumId === entity.providerAlbumId
          ) {
            throw Object.assign(new Error('UQ_albums_provider_album violation'), { code: '23505' });
          }
        }
      }
      const saved = { ...entity, updatedAt: new Date() };
      albums.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const found = Array.from(albums.values()).find((al) => {
        if (where.id && al.id !== where.id) return false;
        if (where.provider !== undefined && al.provider !== where.provider) return false;
        if (where.providerAlbumId !== undefined && al.providerAlbumId !== where.providerAlbumId) return false;
        return true;
      });
      if (!found) return null;
      return {
        ...found,
        artist: found.artistId ? artists.get(found.artistId) || null : null,
        tracks: [],
      };
    }),
    find: jest.fn(async ({ where }: any = {}) => {
      const all = Array.from(albums.values()).map((al) => ({
        ...al,
        artist: al.artistId ? artists.get(al.artistId) || null : null,
      }));
      if (!where) return all;
      if (Array.isArray(where)) return [];
      return all.filter((al) => (!where.artistId || al.artistId === where.artistId));
    }),
    findAndCount: jest.fn(async () => [Array.from(albums.values()), albums.size]),
  };

  const albumTrackRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), updatedAt: new Date(), ...x }),
    save: jest.fn(async (entity: AlbumTrack) => {
      const saved = { ...entity, updatedAt: new Date() };
      albumTracks.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      return (
        Array.from(albumTracks.values()).find(
          (at) =>
            at.albumId === where.albumId &&
            at.discNumber === where.discNumber &&
            at.trackPosition === where.trackPosition,
        ) || null
      );
    }),
    find: jest.fn(async ({ where, order }: any) => {
      const list = Array.from(albumTracks.values())
        .filter((at) => !where?.albumId || at.albumId === where.albumId)
        .map((at) => {
          const ct = canonicals.get(at.canonicalTrackId)!;
          return {
            ...at,
            canonicalTrack: {
              ...ct,
              assets: Array.from(trackAssets.values()).filter((a) => a.canonicalTrackId === ct.id),
            },
          };
        });
      if (order?.discNumber === 'ASC') {
        list.sort((a, b) => a.discNumber - b.discNumber || a.trackPosition - b.trackPosition);
      }
      return list;
    }),
  };

  const albumArtistRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), ...x }),
    save: jest.fn(async (entity: AlbumArtist) => {
      albumArtists.set(entity.id, entity);
      return entity;
    }),
    findOne: jest.fn(async ({ where }: any) =>
      Array.from(albumArtists.values()).find(
        (x) => x.albumId === where.albumId && x.artistId === where.artistId && x.role === where.role,
      ) || null,
    ),
    find: jest.fn(async ({ where }: any) =>
      Array.from(albumArtists.values())
        .filter((x) => x.albumId === where.albumId)
        .map((x) => ({ ...x, artist: artists.get(x.artistId) })),
    ),
  };

  const trackArtistRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), ...x }),
    save: jest.fn(async (entity: CanonicalTrackArtist) => {
      trackArtists.set(entity.id, entity);
      return entity;
    }),
    findOne: jest.fn(async ({ where }: any) =>
      Array.from(trackArtists.values()).find(
        (x) =>
          x.canonicalTrackId === where.canonicalTrackId &&
          x.artistId === where.artistId &&
          x.role === where.role,
      ) || null,
    ),
    find: jest.fn(async () =>
      Array.from(trackArtists.values()).map((x) => ({ ...x, artist: artists.get(x.artistId) })),
    ),
  };

  const canonicalRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), updatedAt: new Date(), versionType: CanonicalVersionType.Original, ...x }),
    save: jest.fn(async (x: any) => {
      canonicals.set(x.id, x);
      return x;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const c = canonicals.get(where.id);
      return c ? { ...c, assets: Array.from(trackAssets.values()).filter((a) => a.canonicalTrackId === c.id) } : null;
    }),
    find: jest.fn(async ({ where }: any = {}) => {
      const list = Array.from(canonicals.values());
      if (!where) return list;
      return list.filter((c) => {
        if (where.isrc && c.isrc !== where.isrc) return false;
        if (where.normalizedTitle && c.normalizedTitle !== where.normalizedTitle) return false;
        if (where.normalizedArtist && c.normalizedArtist !== where.normalizedArtist) return false;
        return true;
      });
    }),
  };

  const assetRepo: any = {
    create: (x: any) => ({ id: x.id || uid(), createdAt: new Date(), updatedAt: new Date(), ...x }),
    save: jest.fn(async (x: any) => {
      trackAssets.set(x.id, x);
      return x;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      const a = Array.from(trackAssets.values()).find(
        (row) => row.provider === where.provider && row.providerTrackId === where.providerTrackId,
      );
      if (!a) return null;
      return { ...a, canonicalTrack: canonicals.get(a.canonicalTrackId) };
    }),
    find: jest.fn(async ({ where }: any) =>
      Array.from(trackAssets.values()).filter((a) => a.canonicalTrackId === where.canonicalTrackId),
    ),
  };

  const cache: any = {
    get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
    set: jest.fn(async (k: string, val: any) => {
      redisStore.set(k, val);
    }),
    del: jest.fn(async (k: string) => {
      redisStore.delete(k);
    }),
  };

  const matcher = new TrackMatcherService();
  const canonicalCatalog = new CanonicalCatalogService(canonicalRepo, assetRepo, matcher);

  return {
    stores: { artists, albums, albumTracks, albumArtists, trackArtists, canonicals, trackAssets, redisStore },
    artistRepo,
    albumRepo,
    albumTrackRepo,
    albumArtistRepo,
    trackArtistRepo,
    matcher,
    canonicalCatalog,
    cache,
  };
}

describe('CatalogDiscoveryService — M8.1 Album & Artist Catalog System', () => {
  it('enforces provider ID uniqueness on duplicate album/artist upserts, orders multi-disc AlbumTracks deterministically, and links normalized credits', async () => {
    const h = createCatalogMemoryHarness();
    const policy = { vaultEnabled: true, deezerEnabled: true, soundcloudEnabled: true, youtubeMode: 'on' as const };
    const musicSourceConfig: any = {
      getPolicy: jest.fn(async () => policy),
      registerOnPolicyChanged: jest.fn(),
    };

    const deezer: any = {
      isEnabled: () => true,
      checkCatalogAvailability: jest.fn(async () => ({ available: true })),
      searchAlbumsPaged: jest.fn(),
      searchArtistsPaged: jest.fn(),
      getAlbumDetails: jest.fn(async () => ({
        id: 'deezer:302127',
        provider: 'deezer',
        externalId: '302127',
        title: 'Discovery',
        artistName: 'Daft Punk',
        artistId: '27',
        artists: [
          { id: '27', name: 'Daft Punk', role: 'album_artist' },
          { id: '99', name: 'Romanthony', role: 'featured' },
        ],
        artworkUrl: 'https://cdn/discovery.jpg',
        releaseDate: '2001-03-12',
        releaseYear: 2001,
        albumType: 'album',
        trackCount: 3,
        explicit: false,
        sourceAttribution: 'Deezer',
        tracks: [
          {
            id: 'deezer:3002',
            provider: 'deezer',
            externalId: '3002',
            title: 'One More Time',
            artistName: 'Daft Punk',
            artistId: '27',
            durationMs: 320000,
            isrc: 'GBDUW0000053',
            trackPosition: 1,
            discNumber: 1,
            sourceAttribution: 'Deezer',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: true,
            playbackCapabilities: { streamType: 'direct_url', seekable: true },
            artistCredits: [
              { id: '27', name: 'Daft Punk', role: 'primary' },
              { id: '99', name: 'Romanthony', role: 'featured' },
            ],
          },
          {
            id: 'deezer:3099',
            provider: 'deezer',
            externalId: '3099',
            title: 'Bonus Live Track',
            artistName: 'Daft Punk',
            artistId: '27',
            durationMs: 250000,
            trackPosition: 1,
            discNumber: 2,
            sourceAttribution: 'Deezer',
            isPlayable: false,
            isAvailable: true,
            playbackCapabilities: { streamType: 'none', seekable: false },
          },
          {
            id: 'deezer:3003',
            provider: 'deezer',
            externalId: '3003',
            title: 'Aerodynamic',
            artistName: 'Daft Punk',
            artistId: '27',
            durationMs: 212000,
            trackPosition: 2,
            discNumber: 1,
            sourceAttribution: 'Deezer',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: true,
            playbackCapabilities: { streamType: 'direct_url', seekable: true },
          },
        ],
      })),
    };

    // Pre-seed a canonical sibling asset from YouTube for 'One More Time' matching ISRC
    const preMapped = await h.canonicalCatalog.upsertProviderTrackAsset({
      provider: 'youtube',
      providerTrackId: 'FGBhQbmPwH8',
      title: 'One More Time',
      artistName: 'Daft Punk',
      durationMs: 320000,
      isrc: 'GBDUW0000053',
      availabilityState: TrackAssetAvailabilityState.Available,
      playbackCapability: TrackAssetPlaybackCapability.Stream,
    });

    const svc = new CatalogDiscoveryService(
      h.artistRepo,
      h.albumRepo,
      h.albumTrackRepo,
      h.albumArtistRepo,
      h.trackArtistRepo,
      h.matcher,
      h.canonicalCatalog,
      deezer,
      musicSourceConfig,
      h.cache,
    );

    // Concurrent calls for the same provider album ID should coalesce and create exactly 1 Album
    const [d1, d2] = await Promise.all([
      svc.getAlbumDetail('deezer:302127'),
      svc.getAlbumDetail('deezer:302127'),
    ]);
    expect(d1.id).toBe(d2.id);
    expect(h.stores.albums.size).toBe(1);

    // Ordering: only playable non-preview tracks appear in user-visible album tracklists
    // (Disc 1 #1 One More Time resolved to YouTube);
    // Deezer preview-only #2 Aerodynamic & unplayable Bonus Live Track stay persisted internally ONLY.
    expect(d1.tracks.map((t) => `${t.discNumber}.${t.trackPosition}:${t.title}`)).toEqual([
      '1.1:One More Time',
    ]);

    // Internal canonical + preview asset metadata stays persisted for future sibling resolution
    expect(h.stores.canonicals.size).toBe(3);

    // First track reused existing CanonicalTrack via ISRC and picked full-track YouTube sibling
    expect(d1.tracks[0].canonicalTrackId).toBe(preMapped.canonicalTrack.id);
    expect(d1.tracks[0].isPlayable).toBe(true);
    expect(d1.tracks[0].isPreviewOnly).toBe(false);
    expect(d1.tracks[0].preferredProvider).toBe('youtube');
    expect(d1.tracks[0].preferredExternalId).toBe('FGBhQbmPwH8');

    // Normalized AlbumArtist & CanonicalTrackArtist roles preserved
    expect(d1.artists.some((c) => c.name === 'Daft Punk' && c.role === ArtistCreditRole.AlbumArtist)).toBe(true);
    expect(d1.artists.some((c) => c.name === 'Romanthony' && c.role === ArtistCreditRole.Featured)).toBe(true);
    expect(d1.tracks[0].artistCredits.map((c) => c.role)).toEqual([
      ArtistCreditRole.Primary,
      ArtistCreditRole.Featured,
    ]);

    // Pagination on /albums/:id/tracks counts only non-preview visible tracks
    const pagedTracks = await svc.getAlbumTracks('deezer:302127', 1, 2);
    expect(pagedTracks.items).toHaveLength(1);
    expect(pagedTracks.items[0].title).toBe('One More Time');
    expect(pagedTracks.total).toBe(1);
    expect(pagedTracks.hasMore).toBe(false);

    // Redis cache hit on second call
    expect(h.cache.set).toHaveBeenCalled();
    const callsBeforeCached = deezer.getAlbumDetails.mock.calls.length;
    await svc.getAlbumDetail('deezer:302127');
    expect(deezer.getAlbumDetails).toHaveBeenCalledTimes(callsBeforeCached);

    // Explicit invalidation clears cache key
    await svc.invalidateAlbumCache('deezer:302127');
    expect(h.cache.del).toHaveBeenCalled();
  });

  it('handles artist discography categorization, top tracks pagination, disabled policy, and never caches provider errors', async () => {
    const h = createCatalogMemoryHarness();
    let deezerEnabled = true;
    let onPolicyChangedCb: (() => void) | undefined;
    const musicSourceConfig: any = {
      getPolicy: jest.fn(async () => ({
        vaultEnabled: true,
        deezerEnabled,
        soundcloudEnabled: true,
        youtubeMode: 'on' as const,
      })),
      registerOnPolicyChanged: jest.fn((cb: () => void) => {
        onPolicyChangedCb = cb;
      }),
    };

    const deezer: any = {
      isEnabled: () => true,
      checkCatalogAvailability: jest.fn(async () => ({ available: false, country: 'IN', reason: 'region_restricted' })),
      searchAlbumsPaged: jest.fn(),
      searchArtistsPaged: jest.fn(),
      getArtistDetails: jest.fn(async () => ({
        id: 'deezer:27',
        provider: 'deezer',
        externalId: '27',
        name: 'Daft Punk',
        albumCount: 2,
        fanCount: 1000,
        sourceAttribution: 'Deezer',
      })),
      getArtistTopTracks: jest.fn(async () => [
        {
          id: 'deezer:3135556',
          provider: 'deezer',
          externalId: '3135556',
          title: 'Harder, Better, Faster, Stronger',
          artistName: 'Daft Punk',
          durationMs: 226000,
          sourceAttribution: 'Deezer',
          isPlayable: true,
          isAvailable: true,
          isPreviewOnly: true,
          playbackCapabilities: { streamType: 'direct_url', seekable: true },
        },
      ]),
      getArtistTopTracksPaged: jest.fn(async (_id: string, limit: number, offset: number) => ({
        items:
          offset === 0
            ? [
                {
                  id: 'deezer:3135556',
                  provider: 'deezer',
                  externalId: '3135556',
                  title: 'Harder, Better, Faster, Stronger',
                  artistName: 'Daft Punk',
                  durationMs: 226000,
                  sourceAttribution: 'Deezer',
                  isPlayable: true,
                  isAvailable: true,
                  isPreviewOnly: true,
                  playbackCapabilities: { streamType: 'direct_url', seekable: true },
                },
              ]
            : [],
        total: 1,
        offset,
        limit,
        hasMore: false,
      })),
      getArtistAlbums: jest.fn(async () => [
        {
          id: 'deezer:10',
          provider: 'deezer',
          externalId: '10',
          title: 'Homework',
          artistName: 'Daft Punk',
          artistId: '27',
          albumType: 'album',
          releaseYear: 1997,
          sourceAttribution: 'Deezer',
        },
        {
          id: 'deezer:11',
          provider: 'deezer',
          externalId: '11',
          title: 'Get Lucky',
          artistName: 'Daft Punk',
          artistId: '27',
          albumType: 'single',
          releaseYear: 2013,
          sourceAttribution: 'Deezer',
        },
      ]),
    };

    const svc = new CatalogDiscoveryService(
      h.artistRepo,
      h.albumRepo,
      h.albumTrackRepo,
      h.albumArtistRepo,
      h.trackArtistRepo,
      h.matcher,
      h.canonicalCatalog,
      deezer,
      musicSourceConfig,
      h.cache,
    );

    const artistDetail = await svc.getArtistDetail('deezer:27');
    expect(artistDetail.albums.map((a) => a.title)).toEqual(['Homework']);
    expect(artistDetail.singlesAndEps.map((a) => a.title)).toEqual(['Get Lucky']);
    // Unresolved preview-only Deezer top track is excluded from visible UI topTracks (count = 0),
    // while canonical track metadata remains stored internally for sibling resolution.
    expect(artistDetail.topTracks).toHaveLength(0);
    expect(artistDetail.topTracksTotal).toBe(0);

    // Provider error on searchAlbums -> returns unavailable and MUST NOT cache empty result
    deezer.searchAlbumsPaged.mockRejectedValueOnce(
      new DeezerCatalogError('provider_unavailable', 'Network unreachable', 503),
    );
    const failedSearch = await svc.searchAlbums('daft', 1, 20);
    expect(failedSearch.providerStatus).toBe('unavailable');
    expect(failedSearch.availabilityReason).toBe('provider_unavailable');
    const cachedKeysAfterErr = Array.from(h.stores.redisStore.keys()).filter((k) =>
      k.includes(':search:albums:daft'),
    );
    expect(cachedKeysAfterErr).toHaveLength(0);

    // Region-restricted empty items (items: [], total: 285) -> hasMore must be false, total=0, not cached
    deezer.searchAlbumsPaged.mockResolvedValueOnce({
      items: [],
      total: 285,
      offset: 0,
      limit: 20,
      hasMore: true,
    });
    const restrictedSearch = await svc.searchAlbums('discovery', 1, 20);
    expect(restrictedSearch.providerStatus).toBe('unavailable');
    expect(restrictedSearch.availabilityReason).toBe('region_restricted');
    expect(restrictedSearch.hasMore).toBe(false);
    expect(restrictedSearch.total).toBe(0);

    // Admin disables Deezer -> returns disabled and bumps cache epoch
    deezerEnabled = false;
    onPolicyChangedCb?.();
    const disabledSearch = await svc.searchArtists('daft', 1, 20);
    expect(disabledSearch.providerStatus).toBe('disabled');
    expect(deezer.searchArtistsPaged).not.toHaveBeenCalled();
  });

  it('M8.2: deduplicates concurrent requests, separates compilations, paginates artist albums, and returns cached fallback when provider fails', async () => {
    const h = createCatalogMemoryHarness();
    const musicSourceConfig: any = {
      getPolicy: jest.fn(async () => ({
        vaultEnabled: true,
        soundcloudEnabled: true,
        youtubeMode: 'fallback_only',
        deezerEnabled: true,
      })),
      registerOnPolicyChanged: jest.fn(),
    };

    const deezer: any = {
      isEnabled: () => true,
      checkCatalogAvailability: jest.fn(async () => ({ available: true })),
      getArtistDetails: jest.fn(async () => ({
        id: 'deezer:99',
        provider: 'deezer',
        externalId: '99',
        name: 'Olivia Rodrigo',
        artworkUrl: 'https://cdn-images.dzcdn.net/images/artist/olivia.jpg',
        albumCount: 4,
        fanCount: 8000000,
      })),
      getArtistTopTracksPaged: jest.fn(async () => ({
        items: [
          {
            id: 'deezer:901',
            provider: 'deezer',
            externalId: '901',
            title: 'drivers license',
            artistName: 'Olivia Rodrigo',
            artists: ['Olivia Rodrigo'],
            durationMs: 242000,
            isrc: 'USUG12004628',
            isPlayable: true,
            previewUrl: 'https://cdnt-preview.dzcdn.net/901.mp3',
          },
        ],
        total: 15,
        offset: 0,
        limit: 20,
        hasMore: true,
      })),
      getArtistAlbumsPaged: jest.fn(async (_id: string, limit: number, offset: number) => {
        if (offset === 0) {
          return {
            items: [
              {
                id: 'deezer:910',
                provider: 'deezer',
                externalId: '910',
                title: 'SOUR',
                artistName: 'Olivia Rodrigo',
                artistId: '99',
                albumType: 'album',
                releaseYear: 2021,
                sourceAttribution: 'Deezer',
              },
              {
                id: 'deezer:911',
                provider: 'deezer',
                externalId: '911',
                title: 'vampire',
                artistName: 'Olivia Rodrigo',
                artistId: '99',
                albumType: 'single',
                releaseYear: 2023,
                sourceAttribution: 'Deezer',
              },
              {
                id: 'deezer:912',
                provider: 'deezer',
                externalId: '912',
                title: 'Live Essentials',
                artistName: 'Olivia Rodrigo',
                artistId: '99',
                albumType: 'compilation',
                releaseYear: 2024,
                sourceAttribution: 'Deezer',
              },
            ],
            total: 4,
            offset: 0,
            limit,
            hasMore: true,
          };
        }
        return {
          items: [
            {
              id: 'deezer:913',
              provider: 'deezer',
              externalId: '913',
              title: 'GUTS',
              artistName: 'Olivia Rodrigo',
              artistId: '99',
              albumType: 'album',
              releaseYear: 2023,
              sourceAttribution: 'Deezer',
            },
          ],
          total: 4,
          offset,
          limit,
          hasMore: false,
        };
      }),
    };

    const svc = new CatalogDiscoveryService(
      h.artistRepo,
      h.albumRepo,
      h.albumTrackRepo,
      h.albumArtistRepo,
      h.trackArtistRepo,
      h.matcher,
      h.canonicalCatalog,
      deezer,
      musicSourceConfig,
      h.cache,
    );

    // Concurrent calls to getArtistDetail share one single-flight provider execution
    const [d1, d2] = await Promise.all([
      svc.getArtistDetail('deezer:99'),
      svc.getArtistDetail('deezer:99'),
    ]);
    expect(deezer.getArtistDetails).toHaveBeenCalledTimes(1);
    expect(d1.albums.map((a) => a.title)).toEqual(['SOUR']);
    expect(d1.singlesAndEps.map((a) => a.title)).toEqual(['vampire']);
    expect(d1.compilations.map((a) => a.title)).toEqual(['Live Essentials']);
    expect(d1.topTracksHasMore).toBe(true);
    expect(d1.albumsHasMore).toBe(true);
    expect(d2.id).toBe(d1.id);

    // Page 2 of artist albums fetches incrementally from provider
    const page2 = await svc.getArtistAlbums('deezer:99', 2, 3);
    expect(page2.items.map((a) => a.title)).toEqual(['GUTS']);
    expect(page2.hasMore).toBe(false);

    // Clear Redis cache & force provider outage -> falls back to persisted DB data with isCachedFallback=true
    h.stores.redisStore.clear();
    deezer.getArtistDetails.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const fallback = await svc.getArtistDetail('deezer:99');
    expect(fallback.providerStatus).toBe('unavailable');
    expect(fallback.isCachedFallback).toBe(true);
    expect(fallback.cachedAt).toBeTruthy();
    expect(fallback.albums.map((a) => a.title)).toEqual(expect.arrayContaining(['SOUR', 'GUTS']));
  });
});
