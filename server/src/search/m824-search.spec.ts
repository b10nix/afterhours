import { SearchService } from './search.service';
import { SoundCloudProvider } from '../providers/adapters/soundcloud.provider';

describe('M8.2.4 Search Deduplication, Progressive Mode & SoundCloud Ranking', () => {
  it('deduplicates concurrent identical searches and caches results in Redis', async () => {
    let resolveSearch!: (val: any) => void;
    const deferredDiscovery = new Promise((resolve) => {
      resolveSearch = resolve;
    });

    const trackRepo = { find: jest.fn().mockResolvedValue([]) } as any;
    const emptyRepo = { find: jest.fn().mockResolvedValue([]) } as any;
    const providerManager = {
      searchDiscovery: jest.fn().mockReturnValue(deferredDiscovery),
    } as any;
    const cacheStore = new Map<string, any>();
    const cache = {
      get: jest.fn(async (key: string) => cacheStore.get(key) ?? null),
      set: jest.fn(async (key: string, val: any) => {
        cacheStore.set(key, val);
      }),
    } as any;

    const service = new SearchService(
      trackRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      providerManager,
      undefined,
      undefined,
      cache,
    );

    const p1 = service.search('treat you better', 'tracks', 20, undefined, 1, 'full');
    const p2 = service.search('  Treat   You Better ', 'tracks', 20, undefined, 1, 'full');

    // Wait a tick for async cache check
    await new Promise((r) => setTimeout(r, 10));
    expect(providerManager.searchDiscovery).toHaveBeenCalledTimes(1);

    resolveSearch({
      tracks: [
        {
          id: 'sc:1',
          provider: 'soundcloud',
          externalId: '1',
          title: 'Treat You Better',
          artistName: 'Shawn Mendes',
          durationMs: 187000,
          isPlayable: true,
          isAvailable: true,
          sourceAttribution: 'soundcloud',
          playbackCapabilities: { streamType: 'stream', seekable: true },
        },
      ],
      playlists: [],
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.externalTracks).toHaveLength(1);
    expect(r2.externalTracks).toHaveLength(1);
    expect(cache.set).toHaveBeenCalledTimes(1);

    // Subsequent call hits Redis cache without calling providerManager again
    const r3 = await service.search('treat you better', 'tracks', 20, undefined, 1, 'full');
    expect(r3.externalTracks).toHaveLength(1);
    expect(providerManager.searchDiscovery).toHaveBeenCalledTimes(1);
  });

  it('passes mode=fast through SearchService to ProviderManager.searchDiscovery', async () => {
    const emptyRepo = { find: jest.fn().mockResolvedValue([]) } as any;
    const providerManager = {
      searchDiscovery: jest.fn().mockResolvedValue({ tracks: [], playlists: [] }),
    } as any;

    const service = new SearchService(
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      providerManager,
    );

    await service.search('olivia rodrigo', 'tracks', 20, undefined, 1, 'fast');
    expect(providerManager.searchDiscovery).toHaveBeenCalledWith(
      'olivia rodrigo',
      20,
      undefined,
      { mode: 'fast' },
    );
  });

  it('ranks exact SoundCloud matches ahead of remixes while preserving fan remixes/covers', () => {
    const sc = new SoundCloudProvider();
    const candidates: any[] = [
      {
        id: 'sc:remix',
        provider: 'soundcloud',
        externalId: 'remix',
        title: 'Treat You Better (Nightcore Remix)',
        artistName: 'Fan Uploader',
        durationMs: 160000,
        isPlayable: true,
        isAvailable: true,
        sourceAttribution: 'soundcloud',
        playbackCapabilities: { streamType: 'stream', seekable: true },
      },
      {
        id: 'sc:exact',
        provider: 'soundcloud',
        externalId: 'exact',
        title: 'Treat You Better',
        artistName: 'Shawn Mendes',
        durationMs: 187000,
        isPlayable: true,
        isAvailable: true,
        sourceAttribution: 'soundcloud',
        playbackCapabilities: { streamType: 'stream', seekable: true },
      },
    ];

    const ranked = (sc as any).rankSearchResults(candidates, 'shawn mendes treat you better');
    expect(ranked).toHaveLength(2);
    expect(ranked[0].externalId).toBe('exact');
    expect(ranked[1].externalId).toBe('remix');
  });

  it('returns local tracks when Deezer/SoundCloud report auth_error on provider=all without caching partial result in Redis', async () => {
    const localTrack = {
      id: 'local-1',
      title: 'Midnight Signal',
      artistName: 'Afterhours Artist',
      sources: [],
    };
    const trackRepo = { find: jest.fn().mockResolvedValue([localTrack]) } as any;
    const emptyRepo = { find: jest.fn().mockResolvedValue([]) } as any;
    const providerManager = {
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [],
        playlists: [],
        providerTelemetry: [
          {
            provider: 'deezer',
            enabled: true,
            status: 'auth_error',
            durationMs: 12,
            rawCount: 0,
            normalizedCount: 0,
            deduplicatedCount: 0,
            finalCount: 0,
            omittedReason: 'Deezer ARL rejected (401)',
          },
        ],
      }),
    } as any;
    const cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    } as any;

    const service = new SearchService(
      trackRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      providerManager,
      undefined,
      undefined,
      cache,
    );

    const res = await service.search('midnight', 'tracks', 20, undefined, 1, 'full', 'all');
    expect(res.tracks).toHaveLength(1);
    expect(res.tracks[0].id).toBe('local-1');
    expect(cache.set).not.toHaveBeenCalled();
  });
});
