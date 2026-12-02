import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Track, TrackLyrics } from '../database/entities';
import { LrclibLyricsProvider } from './lrclib.provider';
import { LyricsService } from './lyrics.service';

describe('LyricsService', () => {
  let service: LyricsService;
  let lyricsRepo: any;
  let trackRepo: any;
  let lrclibProvider: jest.Mocked<LrclibLyricsProvider>;

  const trackId = '11111111-1111-4111-8111-111111111111';

  beforeEach(async () => {
    lyricsRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    trackRepo = {
      findOne: jest.fn(),
    };
    lrclibProvider = {
      id: 'lrclib',
      lookup: jest.fn(),
    } as unknown as jest.Mocked<LrclibLyricsProvider>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LyricsService,
        { provide: getRepositoryToken(TrackLyrics), useValue: lyricsRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: LrclibLyricsProvider, useValue: lrclibProvider },
      ],
    }).compile();

    service = module.get<LyricsService>(LyricsService);
  });

  it('should return cached lyrics if present with parsed standard format', async () => {
    lyricsRepo.findOne.mockResolvedValue({
      trackId,
      plainLyrics: 'Cached lyrics text',
      syncedLyrics: '[00:10.00] Cached lyrics text',
      isSynced: true,
      provider: 'lrclib',
    });

    const res = await service.getLyrics(trackId);
    expect(res.format).toBe('standard');
    expect(res.status).toBe('found');
    expect(res.plainLyrics).toBe('Cached lyrics text');
    expect(res.isSynced).toBe(true);
    expect(res.segments).toHaveLength(1);
    expect(lrclibProvider.lookup).not.toHaveBeenCalled();
  });

  it('should reject if non-UUID track has no metadata hints', async () => {
    lyricsRepo.findOne.mockResolvedValue(null);
    trackRepo.findOne.mockResolvedValue(null);

    await expect(service.getLyrics('unknown-id')).rejects.toThrow(NotFoundException);
  });

  it('supports external track lookup by metadata, caches Enhanced LRC, and deduplicates concurrent requests', async () => {
    let resolveLookup!: (val: any) => void;
    lrclibProvider.lookup.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const p1 = service.getLyrics('youtube:kXYiU_JCYtU', {
      title: 'Numb (Official Music Video)',
      artist: 'Linkin Park',
      durationSec: 185,
    });
    const p2 = service.getLyrics('youtube:kXYiU_JCYtU', {
      title: 'Numb (Official Music Video)',
      artist: 'Linkin Park',
      durationSec: 185,
    });

    await new Promise((r) => setImmediate(r));
    resolveLookup({
      status: 'ok',
      matchSource: 'metadata_duration',
      exactCandidate: {
        id: 777,
        trackName: 'Numb',
        artistName: 'Linkin Park',
        duration: 185,
        syncedLyrics: '[00:15.00]I\'ve <00:15.40>become <00:15.80>so <00:16.10>numb',
        plainLyrics: "I've become so numb",
      },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(lrclibProvider.lookup).toHaveBeenCalledTimes(1);
    expect(r1.format).toBe('enhanced');
    expect(r1.segments[0].words).toHaveLength(4);
    expect(r2.format).toBe('enhanced');
  });

  it('falls back from unavailable synced to plain lyrics and handles transient errors without caching them', async () => {
    trackRepo.findOne.mockResolvedValue({
      id: trackId,
      title: 'Acoustic Piece',
      artistName: 'Indie Artist',
      durationMs: 210000,
    });

    // 1. Transient error is NOT cached
    lrclibProvider.lookup.mockResolvedValueOnce({
      status: 'error',
      errorMessage: 'Timeout',
    });
    const errRes = await service.getLyrics(trackId);
    expect(errRes.status).toBe('error');

    // 2. Retry succeeds with Plain Lyrics only
    lrclibProvider.lookup.mockResolvedValueOnce({
      status: 'ok',
      matchSource: 'metadata_search',
      searchCandidates: [
        {
          id: 888,
          trackName: 'Acoustic Piece',
          artistName: 'Indie Artist',
          duration: 210,
          plainLyrics: 'Verse one\nVerse two',
          syncedLyrics: null,
        },
      ],
    });
    const plainRes = await service.getLyrics(trackId);
    expect(lrclibProvider.lookup).toHaveBeenCalledTimes(2);
    expect(plainRes.status).toBe('found');
    expect(plainRes.format).toBe('plain');
    expect(plainRes.isSynced).toBe(false);
    expect(plainRes.segments).toHaveLength(2);
  });

  it('caches unavailable responses briefly and allows explicit retry=true bypass', async () => {
    lrclibProvider.lookup.mockResolvedValue({ status: 'not_found' });

    const first = await service.getLyrics('youtube:missing123', {
      title: 'Rare Demo',
      artist: 'Obscure',
      durationSec: 120,
    });
    expect(first.status).toBe('unavailable');
    expect(first.format).toBe('unavailable');

    const second = await service.getLyrics('youtube:missing123', {
      title: 'Rare Demo',
      artist: 'Obscure',
      durationSec: 120,
    });
    expect(lrclibProvider.lookup).toHaveBeenCalledTimes(1);
    expect(second.cache?.hit).toBe(true);

    await service.getLyrics('youtube:missing123', {
      title: 'Rare Demo',
      artist: 'Obscure',
      durationSec: 120,
      retry: true,
    });
    expect(lrclibProvider.lookup).toHaveBeenCalledTimes(2);
  });

  it('returns cached availability without calling external provider', async () => {
    lyricsRepo.find.mockResolvedValue([
      {
        trackId,
        syncedLyrics: '[00:05.00]Hello <00:05.30>world',
        plainLyrics: 'Hello world',
      },
    ]);

    const res = await service.getCachedAvailability([trackId, 'youtube:uncached']);
    expect(lrclibProvider.lookup).not.toHaveBeenCalled();
    expect(res).toEqual([
      { trackId, format: 'enhanced', available: true, cached: true },
      { trackId: 'youtube:uncached', format: 'unavailable', available: false, cached: false },
    ]);
  });
});
