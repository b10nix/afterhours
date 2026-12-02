import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Track, TrackSource } from '../database/entities';
import { LastFmProvider, LastFmProviderError } from '../providers/adapters/lastfm.provider';
import { ProviderManagerService } from '../providers/provider-manager.service';
import {
  buildQueuePrewarmHints,
  SmartQueueService,
} from './smart-queue.service';

describe('SmartQueueService (M6.11 Last.fm Similarity)', () => {
  let service: SmartQueueService;
  let trackRepo: any;
  let trackSourceRepo: any;
  let lastFmProvider: any;
  let providerManager: any;

  const seedTrack = {
    id: 'track-about-you',
    title: 'About You',
    artistName: 'The 1975',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };

  beforeEach(async () => {
    trackRepo = {
      findOne: jest.fn().mockResolvedValue(seedTrack),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => ({
        id: `uuid-${d.title.toLowerCase().replace(/\s+/g, '-')}`,
        ...d,
      })),
    };

    trackSourceRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
    };

    lastFmProvider = {
      isConfigured: jest.fn().mockReturnValue(true),
      getSimilarTracks: jest.fn().mockResolvedValue([
        {
          artistName: 'The 1975',
          trackName: 'Robbers',
          url: 'https://www.last.fm/music/The+1975/_/Robbers',
          matchScore: 0.92,
          mbid: null,
        },
        {
          artistName: 'Cigarettes After Sex',
          trackName: 'Apocalypse',
          url: 'https://www.last.fm/music/Cigarettes+After+Sex/_/Apocalypse',
          matchScore: 0.81,
          mbid: null,
        },
        {
          artistName: 'Weak Artist',
          trackName: 'Unresolvable Track',
          url: 'https://www.last.fm/music/Weak+Artist/_/Unresolvable+Track',
          matchScore: 0.75,
          mbid: null,
        },
      ]),
    };

    providerManager = {
      searchTracks: jest.fn().mockImplementation(async (query: string) => {
        if (query.includes('Robbers')) {
          return [
            {
              id: 'youtube:robbers-karaoke',
              provider: 'youtube',
              externalId: 'robbers-karaoke',
              title: 'The 1975 - Robbers (Karaoke Version)',
              artistName: 'Karaoke Channel',
              durationMs: 250000,
              isPlayable: true,
            },
            {
              id: 'youtube:yt-robbers-123',
              provider: 'youtube',
              externalId: 'yt-robbers-123',
              title: 'Robbers (Official Video)',
              artistName: 'The 1975',
              durationMs: 254000,
              isPlayable: true,
            },
          ];
        }
        if (query.includes('Apocalypse')) {
          return [
            {
              id: 'youtube:yt-apoc-456',
              provider: 'youtube',
              externalId: 'yt-apoc-456',
              title: 'Apocalypse - Cigarettes After Sex',
              artistName: 'Cigarettes After Sex',
              durationMs: 290000,
              isPlayable: true,
            },
          ];
        }
        // Weak/unrelated result should be rejected
        return [
          {
            id: 'youtube:unrelated-999',
            provider: 'youtube',
            externalId: 'unrelated-999',
            title: 'Random Lo-Fi Mix',
            artistName: 'Someone Else',
            durationMs: 200000,
            isPlayable: true,
          },
        ];
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SmartQueueService,
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: LastFmProvider, useValue: lastFmProvider },
        { provide: ProviderManagerService, useValue: providerManager },
      ],
    }).compile();

    service = module.get<SmartQueueService>(SmartQueueService);
  });

  it('discovers new tracks via Last.fm, rejects weak/karaoke YouTube matches, and preserves exact YouTube IDs', async () => {
    const candidates = await service.generateCandidates({
      seedTrackId: 'track-about-you',
      limit: 4,
    });

    expect(candidates).toHaveLength(2);
    expect(candidates[0].track.title).toBe('Robbers');
    expect(candidates[0].youtubeVideoId).toBe('yt-robbers-123');
    expect(candidates[0].reason).toContain('92%');
    expect(candidates[1].track.title).toBe('Apocalypse');
    expect(candidates[1].youtubeVideoId).toBe('yt-apoc-456');
  });

  it('normalizes noisy YouTube titles like "The 1975 - About You | Glastonbury 2025" before querying Last.fm', async () => {
    trackRepo.findOne.mockResolvedValue({
      id: 'track-yt-noisy',
      title: 'The 1975 - About You | Glastonbury 2025',
      artistName: 'BBC Music',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-yt-noisy',
      limit: 2,
    });

    expect(lastFmProvider.getSimilarTracks).toHaveBeenCalledWith(
      'The 1975',
      'About You',
      expect.any(Number),
    );
    expect(candidates.length).toBeGreaterThan(0);
  });

  it('returns empty array gracefully on Last.fm failure without throwing', async () => {
    lastFmProvider.getSimilarTracks.mockRejectedValue(
      new LastFmProviderError('Timeout', 'TIMEOUT'),
    );
    const candidates = await service.generateCandidates({
      seedTrackId: 'track-about-you',
      limit: 4,
    });
    expect(candidates).toEqual([]);
  });

  it('builds pre-warm metadata hints identifying current, next manual, second manual, and smart tracks', () => {
    const hints = buildQueuePrewarmHints(
      'track-current',
      [
        { trackId: 'manual-1', origin: 'manual' },
        { trackId: 'manual-2', origin: 'manual' },
        { trackId: 'smart-1', origin: 'smart' },
      ],
      14,
    );

    expect(hints).toEqual({
      currentTrackId: 'track-current',
      nextManualTrackId: 'manual-1',
      secondManualTrackId: 'manual-2',
      smartTrackIds: ['smart-1'],
      queueRevision: 14,
    });
  });
});
