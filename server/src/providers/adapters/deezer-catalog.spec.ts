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
      isPlayable: false,
      playbackCapabilities: { streamType: 'none', seekable: false },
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

  describe('Deezer Public Catalog Smart Queue Recommendations', () => {
    it('resolves exact artist ID, uses /artist/{id}/radio, caps seed artist, interleaves related artists, and caches in Redis', async () => {
      const redisStore = new Map<string, any>();
      const redisMock = {
        get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
        set: jest.fn(async (k: string, v: any) => {
          redisStore.set(k, v);
        }),
      } as any;
      const cfg = {
        get: jest.fn((key: string, def?: any) => (key === 'deezer.enabled' ? true : def)),
      } as unknown as ConfigService;
      const cachedProvider = new DeezerProvider(cfg, redisMock);

      const mockFetch = jest
        .fn()
        // 1. search/artist
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 27, name: 'Daft Punk' },
              { id: 999, name: 'Daft Punk Tribute' },
            ],
          }),
        })
        // 2. /artist/27/radio (3 seed artist tracks + 2 distinct artists)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 3135565, title: 'Face to Face', readable: true, artist: { id: 27, name: 'Daft Punk' } },
              { id: 3135566, title: 'One More Time', readable: true, artist: { id: 27, name: 'Daft Punk' } },
              { id: 3135567, title: 'Face to Face', readable: true, artist: { id: 27, name: 'Daft Punk' } },
              { id: 3135568, title: 'Digital Love', readable: true, artist: { id: 27, name: 'Daft Punk' } },
              { id: 4001, title: 'Nightcall', readable: true, artist: { id: 528, name: 'Kavinsky' } },
              { id: 4002, title: 'Odd Look', readable: true, artist: { id: 528, name: 'Kavinsky' } },
              { id: 4003, title: 'Roadgame', readable: true, artist: { id: 528, name: 'Kavinsky' } },
              { id: 5001, title: 'Midnight City', readable: true, artist: { id: 499, name: 'M83' } },
            ],
          }),
        })
        // 3. /artist/27/related (supplements because distinct non-seed artists < 3)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 6404, name: 'Justice' }],
          }),
        })
        // 4. /artist/6404/top
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 1001, title: 'D.A.N.C.E.', readable: true, artist: { id: 6404, name: 'Justice' } }],
          }),
        })
        // 5. /artist/27/top (seed-artist top-up since radio only had 2 distinct seed tracks)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 3135569, title: 'Instant Crush', readable: true, artist: { id: 27, name: 'Daft Punk' } },
              { id: 3135570, title: 'Digital Love (Live)', readable: true, artist: { id: 27, name: 'Daft Punk' } },
            ],
          }),
        });
      global.fetch = mockFetch as any;

      const first = await cachedProvider.getSimilarTrackRecommendations('Daft Punk', 'Digital Love', 8);
      expect(first.some((t) => t.trackName.toLowerCase().includes('digital love'))).toBe(false);
      // Distinct artists interleaved alongside distinct seed-artist tracks (up to 3)
      const artists = new Set(first.map((t) => t.artistName));
      expect(artists.has('Kavinsky')).toBe(true);
      expect(artists.has('M83')).toBe(true);
      expect(artists.has('Justice')).toBe(true);
      expect(artists.has('Daft Punk')).toBe(true);
      const kavinskyCount = first.filter((t) => t.artistName === 'Kavinsky').length;
      const daftPunkCount = first.filter((t) => t.artistName === 'Daft Punk').length;
      expect(kavinskyCount).toBeLessThanOrEqual(2);
      expect(daftPunkCount).toBeLessThanOrEqual(3);
      expect(redisMock.set).toHaveBeenCalledWith(
        'deezer:rec:v1:artist-id:daft punk',
        { artistId: '27' },
        86400,
      );
      expect(redisMock.set).toHaveBeenCalledWith(
        'deezer:rec:v1:radio:27',
        expect.any(Array),
        21600,
      );
      expect(redisMock.set).toHaveBeenCalledWith(
        'deezer:rec:v1:related:27',
        expect.any(Array),
        86400,
      );
      expect(redisMock.set).toHaveBeenCalledWith(
        'deezer:rec:v1:top:6404',
        expect.any(Array),
        43200,
      );
      expect(redisMock.set).toHaveBeenCalledWith(
        'smartqueue:v2:deezer:rec:27:digital love:s3:r2',
        expect.any(Array),
        21600,
      );

      // Cached on repeated call
      const callsBefore = mockFetch.mock.calls.length;
      const second = await cachedProvider.getSimilarTrackRecommendations('Daft Punk', 'Digital Love', 8);
      expect(second).toHaveLength(first.length);
      expect(mockFetch).toHaveBeenCalledTimes(callsBefore);
    });

    it('rejects unrelated or ambiguous artist lookup candidates instead of blindly taking artists[0]', async () => {
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 777, name: 'Completely Different Band', nb_fan: 50000 }],
        }),
      }) as any;
      expect(await provider.findArtistIdByName('Obscure Local Duo')).toBeNull();

      // Ambiguous homonyms with close fan counts must be rejected as null
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 101, name: 'Luna', nb_fan: 1200 },
            { id: 102, name: 'Luna', nb_fan: 950 },
          ],
        }),
      }) as any;
      expect(await provider.findArtistIdByName('Luna')).toBeNull();
    });

    it('falls back to /artist/{id}/related -> bounded /artist/{id}/top when /radio returns empty', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 27, name: 'Daft Punk' }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 404,
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 6404, name: 'Justice' },
              { id: 528, name: 'Kavinsky' },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 1001, title: 'D.A.N.C.E.', readable: true, artist: { id: 6404, name: 'Justice' } }],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 1002, title: 'Nightcall', readable: true, artist: { id: 528, name: 'Kavinsky' } }],
          }),
        });
      global.fetch = mockFetch as any;

      const recs = await provider.getSimilarTrackRecommendations('Daft Punk', 'Around the World', 8);
      expect(recs).toEqual([
        expect.objectContaining({ artistName: 'Justice', trackName: 'D.A.N.C.E.', deezerTrackId: '1001', source: 'deezer_related' }),
        expect.objectContaining({ artistName: 'Kavinsky', trackName: 'Nightcall', deezerTrackId: '1002', source: 'deezer_related' }),
      ]);
    });

    it('handles 403, 429 Retry-After cooldown, timeout, per-artist cooldown, and malformed JSON gracefully without throwing', async () => {
      const err403Fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 403,
      });
      global.fetch = err403Fetch as any;
      expect(await provider.getArtistRadio('27', 5)).toEqual([]);
      // Per-artist cooldown suppresses immediate retry for artist 27
      expect(await provider.getArtistRadio('27', 5)).toEqual([]);
      expect(err403Fetch).toHaveBeenCalledTimes(1);

      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      }) as any;
      expect(await provider.getRelatedArtists('28', 5)).toEqual([]);

      global.fetch = jest.fn().mockRejectedValueOnce(new Error('ETIMEDOUT')) as any;
      expect(await provider.getArtistTopTracksForRecommendations('29', 5)).toEqual([]);

      // 429 with Retry-After activates global cooldown and avoids subsequent requests
      const rateLimitFetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '30' : null) },
      });
      global.fetch = rateLimitFetch as any;
      expect(await provider.getArtistRadio('30', 5)).toEqual([]);
      expect(await provider.getRelatedArtists('31', 5)).toEqual([]);
      expect(rateLimitFetch).toHaveBeenCalledTimes(1);
    });

    it('V2 excludes alternate versions, fetches seed top-up up to 3 distinct tracks, avoids overflow padding, and single-flights', async () => {
      let resolveRadio!: (val: any) => void;
      const slowFetch = jest
        .fn()
        // 1. /artist/12246/radio (deferred to test concurrent single-flight)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveRadio = resolve;
            }),
        )
        // 2. /artist/12246/related -> []
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [] }) })
        // 3. /artist/12246/top -> adds You Belong With Me & White Horse & Fifteen
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 20, title: 'Love Story', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
              { id: 21, title: 'You Belong With Me', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
              { id: 22, title: 'White Horse', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
              { id: 23, title: 'Fifteen', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
            ],
          }),
        });
      global.fetch = slowFetch as any;

      const p1 = provider.getSimilarTrackRecommendations('Taylor Swift', 'Love Story', 8, {
        artistId: '12246',
      });
      const p2 = provider.getSimilarTrackRecommendations('Taylor Swift', 'Love Story', 8, {
        artistId: '12246',
      });

      // Wait microtasks for p1 & p2 to enter /radio fetch
      for (let i = 0; i < 10 && !resolveRadio; i++) {
        await Promise.resolve();
      }
      resolveRadio({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 1, title: "Love Story (Taylor's Version)", readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
            { id: 2, title: 'Love Story (Live)', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
            { id: 3, title: 'Speak Now', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
            { id: 4, title: 'Speak Now (Acoustic)', readable: true, artist: { id: 12246, name: 'Taylor Swift' } },
            { id: 10, title: 'Rel Track 1', readable: true, artist: { id: 500, name: 'Kacey Musgraves' } },
            { id: 11, title: 'Rel Track 2', readable: true, artist: { id: 500, name: 'Kacey Musgraves' } },
            { id: 12, title: 'Rel Track 3', readable: true, artist: { id: 500, name: 'Kacey Musgraves' } },
            { id: 13, title: 'Rel Track 4', readable: true, artist: { id: 500, name: 'Kacey Musgraves' } },
          ],
        }),
      });

      // Wait for microtasks to trigger remaining fetches cleanly
      const [recs1, recs2] = await Promise.all([p1, p2]);
      expect(recs1).toEqual(recs2);
      expect(slowFetch).toHaveBeenCalledTimes(3); // /radio, /related, /top (no duplicate concurrent fetch)

      const titles = recs1.map((r) => r.trackName.toLowerCase());
      expect(titles.some((t) => t.includes('love story'))).toBe(false);
      expect(titles.filter((t) => t.includes('speak now'))).toHaveLength(1);
      // Enforces max 2 per related artist (Rel Track 3 & 4 must NOT overflow pad into the list!)
      const kaceyCount = recs1.filter((r) => r.artistName === 'Kacey Musgraves').length;
      expect(kaceyCount).toBeLessThanOrEqual(2);
      // Up to 3 distinct Taylor Swift tracks
      const taylorCount = recs1.filter((r) => r.artistName === 'Taylor Swift').length;
      expect(taylorCount).toBeLessThanOrEqual(3);
    });
  });

  describe('Batch 1 Stage 2 — Metadata-Only Separation & Preview Playback Rejection', () => {
    it('exposes explicit metadataOnly/no-stream capabilities and marks search results non-playable with separate metadata flags', async () => {
      const caps = provider.getCapabilities();
      expect(caps.canSearchTracks).toBe(true);
      expect(caps.canStream).toBe(false);
      expect(caps.metadataOnly).toBe(true);
      expect(caps.supportsFullTrackPlayback).toBe(false);

      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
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
      }) as any;

      const tracks = await provider.searchTracks('Daft Punk Harder Better Faster Stronger', 5);
      expect(tracks).toHaveLength(1);
      expect(tracks[0]).toMatchObject({
        provider: 'deezer',
        metadataAvailable: true,
        hasFullTrackPlayback: false,
        hasPreviewOnlyPlayback: true,
        playbackVerified: false,
        isPlayable: false,
        isPreviewOnly: true,
        playbackCapabilities: { streamType: 'none', seekable: false },
      });
    });

    it('rejects resolvePlayback and downloadPreviewToFile without returning 30s preview URLs even when encrypted ARL is configured, without leaking ARL', async () => {
      const fs = await import('fs');
      const os = await import('os');
      const path = await import('path');
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dz-arl-test-'));
      try {
        const cfg = {
          get: jest.fn((key: string, def?: any) => {
            if (key === 'deezer.enabled') return true;
            if (key === 'storage.dataDir') return tmpDir;
            if (key === 'auth.jwtSecret') return 'test-secret-key-min-32-chars-padding!!';
            return def;
          }),
        } as unknown as ConfigService;

        const secretArl = 'supersecret_deezer_arl_token_1234567890';
        const arlProvider = new DeezerProvider(cfg);
        arlProvider.saveEncryptedArl(secretArl);

        global.fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            id: 3135556,
            title: 'Harder, Better, Faster, Stronger',
            preview: 'https://cdnt-preview.dzcdn.net/preview.mp3',
          }),
        }) as any;

        await expect(arlProvider.resolvePlayback('3135556')).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'NO_PLAYABLE_SOURCE',
            provider: 'deezer',
          }),
        });

        try {
          await arlProvider.resolvePlayback('3135556');
        } catch (err: any) {
          expect(JSON.stringify(err)).not.toContain(secretArl);
          expect(JSON.stringify(err)).not.toContain('cdnt-preview.dzcdn.net');
        }

        await expect(
          arlProvider.downloadPreviewToFile('3135556', path.join(tmpDir, 'out.mp3')),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'NO_PLAYABLE_SOURCE',
            provider: 'deezer',
          }),
        });
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
