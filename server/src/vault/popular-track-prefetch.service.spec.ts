import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { Track, TrackSource, TrackSourceType } from '../database/entities';
import { PopularTrackPrefetchService } from './popular-track-prefetch.service';

describe('PopularTrackPrefetchService', () => {
  let service: PopularTrackPrefetchService;
  let trackRepo: jest.Mocked<Repository<Track>>;
  let trackSourceRepo: jest.Mocked<Repository<TrackSource>>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.prefetchEnabled') return false; // Disabled by default
        if (key === 'youtube.prefetchMaxConcurrent') return 1;
        return def;
      }),
    } as unknown as jest.Mocked<ConfigService>;

    trackRepo = {
      findOne: jest.fn(),
    } as unknown as jest.Mocked<Repository<Track>>;

    trackSourceRepo = {
      findOne: jest.fn(),
    } as unknown as jest.Mocked<Repository<TrackSource>>;

    service = new PopularTrackPrefetchService(configService, trackRepo, trackSourceRepo);
  });

  it('should be disabled by default', () => {
    expect(service.isPrefetchEnabled()).toBe(false);
  });

  it('should reject prefetch when rights are not verified', async () => {
    // Re-instantiate with enabled = true
    configService.get.mockImplementation((key: string, def?: any) => {
      if (key === 'youtube.prefetchEnabled') return true;
      return def;
    });
    service = new PopularTrackPrefetchService(configService, trackRepo, trackSourceRepo);

    const enqueued = await service.enqueue('youtube', 'unauth_video_id', 'Copyrighted Track', 'Artist', 'unverified');
    expect(enqueued).toBe(false);
    expect(service.getQueueLength()).toBe(0);
  });

  it('should accept prefetch when track is Creative Commons or admin-approved', async () => {
    configService.get.mockImplementation((key: string, def?: any) => {
      if (key === 'youtube.prefetchEnabled') return true;
      return def;
    });
    service = new PopularTrackPrefetchService(configService, trackRepo, trackSourceRepo);
    trackSourceRepo.findOne.mockResolvedValueOnce(null);

    const enqueued = await service.enqueue(
      'youtube',
      'cc_video_id',
      'Open Music Track',
      'Open Artist',
      'creative_commons',
    );
    expect(enqueued).toBe(true);
    expect(service.getQueueLength()).toBeGreaterThanOrEqual(0);
  });

  it('should skip prefetch if track already exists in Vault', async () => {
    configService.get.mockImplementation((key: string, def?: any) => {
      if (key === 'youtube.prefetchEnabled') return true;
      return def;
    });
    service = new PopularTrackPrefetchService(configService, trackRepo, trackSourceRepo);

    // Mock existing Vault source
    trackSourceRepo.findOne.mockResolvedValueOnce({
      track: {
        sources: [
          {
            sourceType: TrackSourceType.LocalFlac,
            mediaAssetId: 'asset-1',
          },
        ],
      },
    } as any);

    const enqueued = await service.enqueue(
      'youtube',
      'vault_already_id',
      'Existing Track',
      'Artist',
      'creative_commons',
    );
    expect(enqueued).toBe(false);
  });
});
