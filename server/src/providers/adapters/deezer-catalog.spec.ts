import { ConfigService } from '@nestjs/config';
import {
  DeezerCatalogError,
  DeezerProvider,
} from './deezer.provider';

describe('DeezerProvider — M8.1 Album & Artist Catalog', () => {
  let provider: DeezerProvider;
  const originalFetch = global.fetch;

  beforeEach(() => {
    const cfg = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'deezer.enabled') return true;
        return def;
      }),
    } as unknown as ConfigService;
    provider = new DeezerProvider(cfg);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('normalizes album search results and pagination metadata cleanly', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        total: 42,
        next: 'https://api.deezer.com/search/album?q=daft&index=2',
        data: [
          {
            id: 302127,
            title: 'Discovery',
            cover_xl: 'https://cdn-images.dzcdn.net/images/cover/disc-xl.jpg',
            release_date: '2001-03-12',
            record_type: 'album',
            nb_tracks: 14,
            explicit_lyrics: false,
            link: 'https://www.deezer.com/album/302127',
            artist: { id: 27, name: 'Daft Punk' },
          },
          {
            id: 999111,
            title: 'Get Lucky (EP)',
            cover_medium: 'https://cdn-images.dzcdn.net/images/cover/gl-med.jpg',
            release_date: '2013-04-19',
            record_type: 'ep',
            nb_tracks: 4,
            artist: { id: 27, name: 'Daft Punk' },
          },
        ],
      }),
    }) as any;

    const res = await provider.searchAlbumsPaged('daft', 2, 0);
    expect(res.total).toBe(42);
    expect(res.hasMore).toBe(true);
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      id: 'deezer:302127',
      provider: 'deezer',
      externalId: '302127',
      title: 'Discovery',
      artistName: 'Daft Punk',
      artistId: '27',
      releaseDate: '2001-03-12',
      releaseYear: 2001,
      albumType: 'album',
      trackCount: 14,
      explicit: false,
      artworkUrl: 'https://cdn-images.dzcdn.net/images/cover/disc-xl.jpg',
      sourceAttribution: 'Deezer',
    });
    expect(res.items[1].albumType).toBe('ep');
  });

  it('normalizes artist search, profile details, top tracks, and albums', async () => {
    const mockFetch = jest
      .fn()
      // 1. searchArtistsPaged
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          total: 1,
          data: [
            {
              id: 27,
              name: 'Daft Punk',
              picture_xl: 'https://cdn-images.dzcdn.net/artist/27.jpg',
              nb_album: 32,
              nb_fan: 4500000,
              link: 'https://www.deezer.com/artist/27',
            },
          ],
        }),
      })
      // 2. getArtistTopTracksPaged
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          total: 2,
          data: [
            {
              id: 3135556,
              title: 'Harder, Better, Faster, Stronger',
              duration: 226,
              preview: 'https://cdnt-preview.dzcdn.net/preview.mp3',
              readable: true,
              isrc: 'GBDUW0000059',
              artist: { id: 27, name: 'Daft Punk' },
              album: { id: 302127, title: 'Discovery', cover_xl: 'https://cdn/cover.jpg' },
            },
          ],
        }),
      })
      // 3. getArtistAlbumsPaged
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          total: 1,
          data: [
            {
              id: 302127,
              title: 'Discovery',
              record_type: 'compile',
              release_date: '2001-03-12',
            },
          ],
        }),
      });
    global.fetch = mockFetch as any;

    const artists = await provider.searchArtistsPaged('Daft Punk', 10, 0);
    expect(artists.items).toHaveLength(1);
    expect(artists.items[0]).toMatchObject({
      id: 'deezer:27',
      externalId: '27',
      name: 'Daft Punk',
      albumCount: 32,
      fanCount: 4500000,
    });

    const topTracks = await provider.getArtistTopTracksPaged('27', 10, 0);
    expect(topTracks.items[0]).toMatchObject({
      provider: 'deezer',
      externalId: '3135556',
      isrc: 'GBDUW0000059',
      isPreviewOnly: true,
    });

    const albums = await provider.getArtistAlbumsPaged('27', 10, 0);
    expect(albums.items[0].albumType).toBe('compilation');
  });

  it('normalizes multi-disc album tracklists with secondary /tracks fetch when truncated', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 500,
          title: 'Deluxe Anthology',
          record_type: 'album',
          nb_tracks: 3,
          release_date: '2020-05-01',
          artist: { id: 10, name: 'M83' },
          contributors: [
            { id: 10, name: 'M83', role: 'Main' },
            { id: 11, name: 'Susanne Sundfør', role: 'Featured' },
          ],
          tracks: {
            data: [
              { id: 101, title: 'Intro', duration: 120, track_position: 1, disk_number: 1 },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 101, title: 'Intro', duration: 120, track_position: 1, disk_number: 1 },
            { id: 102, title: 'Midnight City', duration: 243, track_position: 2, disk_number: 1 },
            {
              id: 201,
              title: 'Oblivion',
              duration: 356,
              track_position: 1,
              disk_number: 2,
              contributors: [
                { id: 10, name: 'M83', role: 'Main' },
                { id: 11, name: 'Susanne Sundfør', role: 'Featured' },
              ],
            },
          ],
        }),
      });
    global.fetch = mockFetch as any;

    const album = await provider.getAlbumDetails('500');
    expect(album).not.toBeNull();
    expect(album?.tracks).toHaveLength(3);
    expect(album?.tracks?.[2]).toMatchObject({
      externalId: '201',
      trackPosition: 1,
      discNumber: 2,
    });
    expect(album?.tracks?.[2].artistCredits?.map((c) => `${c.name}:${c.role}`)).toEqual([
      'M83:primary',
      'Susanne Sundfør:featured',
    ]);
  });

  it('classifies HTTP 429, quota error code 4, timeout, 800 not found, and regional open:false cleanly', async () => {
    // Rate limit HTTP 429
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
    }) as any;
    await expect(provider.searchAlbumsPaged('test', 10, 0)).rejects.toMatchObject({
      name: 'DeezerCatalogError',
      reason: 'rate_limited',
    });

    // Quota error JSON code 4
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }),
    }) as any;
    await expect(provider.searchArtistsPaged('test', 10, 0)).rejects.toThrow(DeezerCatalogError);

    // Timeout
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    global.fetch = jest.fn().mockRejectedValueOnce(abortErr) as any;
    await expect(provider.searchAlbumsPaged('test', 10, 0)).rejects.toMatchObject({
      reason: 'timeout',
    });

    // Not found code 800 returns null on details
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ error: { type: 'DataException', message: 'no data', code: 800 } }),
    }) as any;
    await expect(provider.getAlbumDetails('123456')).resolves.toBeNull();

    // Regional restriction
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ country: 'IN', open: false }),
    }) as any;
    await expect(provider.checkCatalogAvailability()).resolves.toEqual({
      available: false,
      country: 'IN',
      reason: 'region_restricted',
    });
  });
});
