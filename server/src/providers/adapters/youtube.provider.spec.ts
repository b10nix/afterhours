import { ConfigService } from '@nestjs/config';
import { YouTubeProvider } from './youtube.provider';
import { RedisCacheService } from '../cache/redis-cache.service';
import { YtdlpRunnerService } from '../youtube/ytdlp-runner.service';

describe('YouTubeProvider', () => {
  let provider: YouTubeProvider;
  let runner: jest.Mocked<YtdlpRunnerService>;
  let cache: jest.Mocked<RedisCacheService>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.enabled') return true;
        if (key === 'youtube.searchCacheTtlSec') return 300;
        if (key === 'youtube.metadataCacheTtlSec') return 900;
        if (key === 'youtube.resolvedUrlTtlMaxSec') return 120;
        return def;
      }),
    } as unknown as jest.Mocked<ConfigService>;

    runner = {
      execute: jest.fn(),
      sanitize: jest.fn((t) => t),
    } as unknown as jest.Mocked<YtdlpRunnerService>;

    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<RedisCacheService>;

    provider = new YouTubeProvider(configService, runner, cache);
  });

  it('should normalize search results from yt-dlp json stream', async () => {
    const mockJsonLines = [
      JSON.stringify({
        id: 'dQw4w9WgXcQ',
        title: 'Never Gonna Give You Up',
        uploader: 'Rick Astley',
        duration: 212,
      }),
      JSON.stringify({
        id: 'deleted_id',
        title: '[Deleted video]',
      }),
      JSON.stringify({
        id: 'jNQXAC9IVRw',
        title: 'Me at the zoo',
        uploader: 'jawed',
        duration: 19,
      }),
    ].join('\n');

    runner.execute.mockResolvedValueOnce(mockJsonLines);

    const tracks = await provider.searchTracks('Rick Astley', 10);

    expect(tracks.length).toBe(2);
    expect(tracks[0]).toEqual({
      id: 'youtube:dQw4w9WgXcQ',
      provider: 'youtube',
      externalId: 'dQw4w9WgXcQ',
      title: 'Never Gonna Give You Up',
      artistName: 'Rick Astley',
      durationMs: 212000,
      artworkUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      sourceAttribution: 'YouTube',
      isPlayable: true,
      isAvailable: true,
      playbackCapabilities: {
        streamType: 'direct_url',
        seekable: true,
      },
    });

    expect(cache.set).toHaveBeenCalled();
  });

  it('should return cached search results if present in Redis', async () => {
    const cachedTracks = [
      {
        id: 'youtube:cached1',
        provider: 'youtube',
        externalId: 'cached1',
        title: 'Cached Track',
        artistName: 'Cached Artist',
        durationMs: 180000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
        playbackCapabilities: { streamType: 'direct_url' as const, seekable: true },
      },
    ];

    cache.get.mockResolvedValueOnce(cachedTracks);

    const results = await provider.searchTracks('Cached Track', 10);
    expect(results).toEqual(cachedTracks);
    expect(runner.execute).not.toHaveBeenCalled();
  });

  it('should handle search errors gracefully by returning empty array', async () => {
    runner.execute.mockRejectedValueOnce(new Error('Process timeout'));

    const results = await provider.searchTracks('failing query', 10);
    expect(results).toEqual([]);
  });
});
