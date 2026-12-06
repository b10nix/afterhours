import { LastFmProvider, LastFmProviderError } from './adapters/lastfm.provider';
import { ProviderManagerService } from './provider-manager.service';

describe('M8.2.3 Provider & Search Hotfix Regression Tests', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('suppresses repeated Last.fm API calls for 1 hour after INVALID_KEY (error 10/26 or 401/403)', async () => {
    const configService = {
      get: jest.fn((key: string) => (key === 'lastfm.apiKey' ? 'bad-key-123' : undefined)),
    } as any;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: 10, message: 'Invalid API key' }),
    } as any);

    const provider = new LastFmProvider(configService);

    await expect(provider.getSimilarTracks('Artist', 'Track')).rejects.toThrow(
      LastFmProviderError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second call must be suppressed by circuit breaker without calling fetch again
    await expect(provider.getSimilarTracks('Artist', 'Track 2')).rejects.toThrow(
      LastFmProviderError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not block searchDiscovery on a slow/hanging SoundCloud provider', async () => {
    const neverResolving = new Promise<any[]>(() => {});
    const soundcloud = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockReturnValue(neverResolving),
    } as any;
    const youtube = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [
          {
            id: 'youtube:yt1',
            provider: 'youtube',
            externalId: 'yt1',
            title: 'Fast Song',
            artistName: 'Fast Artist',
            durationMs: 200_000,
            isPlayable: true,
            isAvailable: true,
            sourceAttribution: 'youtube',
            playbackCapabilities: { streamType: 'stream', seekable: true },
          },
        ],
        playlists: [],
      }),
    } as any;

    const makeDisabled = (id: string) =>
      ({
        id,
        name: id,
        isEnabled: () => false,
        getCapabilities: () => ({ canSearchTracks: false, canStream: false }),
      }) as any;
    const manager = new ProviderManagerService(
      makeDisabled('audius'),
      makeDisabled('musicbrainz'),
      makeDisabled('jamendo'),
      youtube,
      undefined,
      soundcloud,
      undefined,
      undefined,
      makeDisabled('deezer'),
    );

    const result = await manager.searchDiscovery('fast song', 10);
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].externalId).toBe('yt1');
  }, 20_000);

  it('never writes preview-only results to Redis stream cache and ignores stale cached previews', async () => {
    const makeDisabled = (id: string) =>
      ({
        id,
        name: id,
        isEnabled: () => false,
        getCapabilities: () => ({ canSearchTracks: false, canStream: false }),
      }) as any;

    const previewResponse = {
      sourceType: 'url' as const,
      uri: 'https://cdnt-preview.dzcdn.net/preview.mp3',
      durationMs: 30_000,
      isPreviewOnly: true,
    };
    const fullResponse = {
      sourceType: 'url' as const,
      uri: 'https://e-cdns-proxy.dzcdn.net/full.mp3',
      durationMs: 210_000,
      isPreviewOnly: false,
    };

    const deezer = {
      id: 'deezer',
      name: 'Deezer',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      resolvePlayback: jest
        .fn()
        .mockResolvedValueOnce(previewResponse)
        .mockResolvedValueOnce(fullResponse),
    } as any;

    const cache = {
      get: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(previewResponse), // stale preview in cache must be ignored
      set: jest.fn().mockResolvedValue(undefined),
    } as any;

    const manager = new ProviderManagerService(
      makeDisabled('audius'),
      makeDisabled('musicbrainz'),
      makeDisabled('jamendo'),
      undefined,
      cache,
      undefined,
      undefined,
      undefined,
      deezer,
    );

    const first = await manager.resolvePlayback('deezer', '351594981');
    expect(first.isPreviewOnly).toBe(true);
    expect(cache.set).not.toHaveBeenCalled();

    const second = await manager.resolvePlayback('deezer', '351594981');
    expect(second.isPreviewOnly).toBe(false);
    expect(second.uri).toBe(fullResponse.uri);
    expect(deezer.resolvePlayback).toHaveBeenCalledTimes(2);
    expect(cache.set).toHaveBeenCalledTimes(1);
  });
});
