import { ConfigService } from '@nestjs/config';
import { LastFmProvider, LastFmProviderError } from './lastfm.provider';

describe('LastFmProvider', () => {
  let provider: LastFmProvider;
  let configService: ConfigService;
  const originalFetch = global.fetch;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'lastfm.apiKey') return 'test-secret-lastfm-key';
        if (key === 'lastfm.userAgent') return 'AfterhoursTest/2.0';
        return undefined;
      }),
    } as any;
    provider = new LastFmProvider(configService);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('parses track.getSimilar sorted by match score and never returns image URLs', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        similartracks: {
          track: [
            {
              name: 'Robbers',
              artist: { name: 'The 1975' },
              url: 'https://www.last.fm/music/The+1975/_/Robbers',
              match: '0.72',
              image: [{ '#text': 'https://lastfm.freetls.fastly.net/i/u/300x300/bad.jpg' }],
            },
            {
              name: 'Somebody Else',
              artist: { name: 'The 1975' },
              url: 'https://www.last.fm/music/The+1975/_/Somebody+Else',
              match: '0.94',
              image: [{ '#text': 'https://lastfm.freetls.fastly.net/i/u/300x300/bad2.jpg' }],
            },
          ],
        },
      }),
    }) as any;

    const res = await provider.getSimilarTracks('The 1975', 'About You', 10);
    expect(res).toHaveLength(2);
    expect(res[0].trackName).toBe('Somebody Else');
    expect(res[0].matchScore).toBe(0.94);
    expect((res[0] as any).image).toBeUndefined();

    // Cached second call should not hit fetch again
    const cached = await provider.getSimilarTracks('The 1975', 'About You', 10);
    expect(cached).toHaveLength(2);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('parses global chart.getTopTracks, country geo.getTopTracks, and tag.getTopAlbums', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          tracks: {
            track: [
              {
                name: 'Espresso',
                artist: { name: 'Sabrina Carpenter' },
                url: 'https://www.last.fm/music/Sabrina+Carpenter/_/Espresso',
                listeners: '1200000',
                '@attr': { rank: '1' },
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          tracks: {
            track: [
              {
                name: 'BIRDS OF A FEATHER',
                artist: { name: 'Billie Eilish' },
                url: 'https://www.last.fm/music/Billie+Eilish/_/BIRDS+OF+A+FEATHER',
                listeners: '900000',
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          albums: {
            album: [
              {
                name: 'Being Funny in a Foreign Language',
                artist: { name: 'The 1975' },
                url: 'https://www.last.fm/music/The+1975/Being+Funny',
                mbid: 'mbid-1975',
                '@attr': { rank: '1' },
              },
            ],
          },
        }),
      }) as any;

    const globalTracks = await provider.getGlobalTopTracks(5);
    expect(globalTracks[0].trackName).toBe('Espresso');
    expect(globalTracks[0].listeners).toBe(1200000);

    const countryTracks = await provider.getCountryTopTracks('United Kingdom', 5);
    expect(countryTracks[0].artistName).toBe('Billie Eilish');

    const tagAlbums = await provider.getTagTopAlbums('indie', 5);
    expect(tagAlbums[0].albumName).toBe('Being Funny in a Foreign Language');
    expect(tagAlbums[0].tag).toBe('indie');
  });

  it('handles empty results, missing API key, invalid key, rate limits, and timeouts', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ similartracks: { track: [] } }),
    }) as any;
    expect(await provider.getSimilarTracks('Artist', 'Song', 5)).toEqual([]);

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ error: 10, message: 'Invalid API key' }),
    }) as any;
    await expect(provider.getGlobalTopTracks(5, { bypassCache: true })).rejects.toMatchObject({
      code: 'INVALID_KEY',
    });

    const freshProvider = new LastFmProvider(configService);

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({}),
    }) as any;
    await expect(freshProvider.getGlobalTopTracks(5, { bypassCache: true })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });

    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    global.fetch = jest.fn().mockRejectedValueOnce(abortErr) as any;
    await expect(freshProvider.getGlobalTopTracks(5, { bypassCache: true })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });

    const unconfigured = new LastFmProvider({ get: () => undefined } as any);
    expect(unconfigured.isConfigured()).toBe(false);
    await expect(unconfigured.getGlobalTopTracks(5)).rejects.toBeInstanceOf(LastFmProviderError);
  });
});
