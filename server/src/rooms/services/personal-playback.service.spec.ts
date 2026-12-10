import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AudioService } from '../../audio/audio.service';
import { PersonalPlayback, Track } from '../../database/entities';
import { ActiveStreamRegistry } from '../../storage/active-stream.registry';
import { StorageService } from '../../storage/storage.service';
import { RoomsPlaybackService } from './rooms-playback.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { PersonalPlaybackService } from './personal-playback.service';

describe('PersonalPlaybackService (Direct Play)', () => {
  let service: PersonalPlaybackService;
  let playbackRepo: any;
  let trackRepo: any;
  let audioService: any;
  let wsBroadcaster: any;
  let roomsPlaybackService: any;
  let activeStreamRegistry: ActiveStreamRegistry;
  let storageService: any;
  let mockLocalProvider: any;

  const userId = 'user-uuid-1111';
  const trackId = 'track-uuid-2222';
  const hotEntryId = 'hc-entry-9999';

  const mockTrack: any = {
    id: trackId,
    title: 'Breakeven',
    artistName: 'The Script',
    durationMs: 261000,
  };

  beforeEach(async () => {
    playbackRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    trackRepo = {
      findOne: jest.fn(),
    };
    audioService = {
      startStream: jest.fn().mockResolvedValue(undefined),
      stopStream: jest.fn(),
      markSessionType: jest.fn(),
    };
    wsBroadcaster = {
      broadcastSystem: jest.fn(),
    };
    activeStreamRegistry = new ActiveStreamRegistry();
    mockLocalProvider = {
      backend: 'local_disk',
      headObject: jest.fn().mockResolvedValue({ sizeBytes: 4096 }),
      readStream: jest.fn(),
    };
    storageService = {
      getProvider: jest.fn().mockReturnValue(mockLocalProvider),
    };
    roomsPlaybackService = {
      resolveTrackForPersonalDirectPlay: jest.fn().mockResolvedValue({
        track: mockTrack,
        storageBackend: 'local_disk',
        storagePurpose: 'hot_cache',
        storageKey: 'hot-cache/audio/youtube/breakeven.m4a',
        mimeType: 'audio/mp4',
        sizeBytes: 4096,
        etag: '"etag-1"',
        hotCacheEntryId: hotEntryId,
        codec: 'aac',
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PersonalPlaybackService,
        {
          provide: getRepositoryToken(PersonalPlayback),
          useValue: playbackRepo,
        },
        {
          provide: getRepositoryToken(Track),
          useValue: trackRepo,
        },
        {
          provide: AudioService,
          useValue: audioService,
        },
        {
          provide: WsBroadcasterService,
          useValue: wsBroadcaster,
        },
        {
          provide: RoomsPlaybackService,
          useValue: roomsPlaybackService,
        },
        {
          provide: StorageService,
          useValue: storageService,
        },
        {
          provide: ActiveStreamRegistry,
          useValue: activeStreamRegistry,
        },
      ],
    }).compile();

    service = module.get<PersonalPlaybackService>(PersonalPlaybackService);
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  describe('startPlayback', () => {
    it('should throw BadRequestException if userId is empty', async () => {
      await expect(service.startPlayback('', trackId)).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if trackId is empty', async () => {
      await expect(service.startPlayback(userId, '')).rejects.toThrow(BadRequestException);
    });

    it('should resolve Direct Play asset without invoking FFmpeg and acquire eviction lease', async () => {
      playbackRepo.findOne.mockResolvedValue(null);

      const result = await service.startPlayback(userId, trackId);

      expect(audioService.stopStream).toHaveBeenCalledWith(userId);
      expect(audioService.startStream).not.toHaveBeenCalled();
      expect(roomsPlaybackService.resolveTrackForPersonalDirectPlay).toHaveBeenCalledWith(
        expect.objectContaining({ trackId }),
      );
      expect(playbackRepo.save).toHaveBeenCalled();
      expect(result.isPlaying).toBe(true);
      expect(result.trackId).toBe(trackId);
      expect(result.transportMode).toBe('direct');
      expect(result.streamUrl).toBe(`/api/me/playback/stream?trackId=${trackId}&gen=2`);
      expect(result.mimeType).toBe('audio/mp4');
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(true);
    });
  });

  describe('pausePlayback', () => {
    it('should pause active session, save explicit positionMs, and never spawn FFmpeg', async () => {
      const activePlayback: any = {
        userId,
        trackId,
        isPlaying: true,
        startedAt: new Date(Date.now() - 5000),
        basePositionMs: 0,
        streamGeneration: 2,
        track: mockTrack,
      };
      playbackRepo.findOne.mockResolvedValue(activePlayback);

      const result = await service.pausePlayback(userId, 42150);

      expect(result.isPlaying).toBe(false);
      expect(result.basePositionMs).toBe(42150);
      expect(audioService.startStream).not.toHaveBeenCalled();
      expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
    });
  });

  describe('resumePlayback & seekPlayback', () => {
    it('should resume and seek via Direct Play without invoking FFmpeg', async () => {
      const pausedPlayback: any = {
        userId,
        trackId,
        isPlaying: false,
        startedAt: null,
        basePositionMs: 12500,
        streamGeneration: 2,
        track: mockTrack,
      };
      playbackRepo.findOne.mockResolvedValue(pausedPlayback);

      const resumed = await service.resumePlayback(userId);
      expect(resumed.isPlaying).toBe(true);
      expect(resumed.streamGeneration).toBe(3);
      expect(resumed.transportMode).toBe('direct');
      expect(audioService.startStream).not.toHaveBeenCalled();

      const seeked = await service.seekPlayback(userId, 55000);
      expect(seeked.basePositionMs).toBe(55000);
      expect(seeked.transportMode).toBe('direct');
      expect(audioService.startStream).not.toHaveBeenCalled();
    });
  });

  describe('stopPlayback', () => {
    it('should stop active playback and release ActiveStreamRegistry lease', async () => {
      playbackRepo.findOne.mockResolvedValue(null);
      await service.startPlayback(userId, trackId);
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(true);

      const activePlayback: any = {
        userId,
        trackId,
        isPlaying: true,
        startedAt: new Date(),
        basePositionMs: 5000,
      };
      playbackRepo.findOne.mockResolvedValue(activePlayback);

      const result = await service.stopPlayback(userId);

      expect(result.isPlaying).toBe(false);
      expect(result.basePositionMs).toBe(0);
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(false);
    });
  });

  describe('openPersonalDirectStream', () => {
    it('acquires per-request ActiveStreamRegistry ref before headObject and releases cleanly', async () => {
      playbackRepo.findOne.mockResolvedValue({ userId, trackId, isPlaying: true });
      const opened = await service.openPersonalDirectStream(userId, trackId);
      expect(opened.sizeBytes).toBe(4096);
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(true);

      // Even after stopping session lease, active open stream keeps protection until releaseRef()
      await service.stopPlayback(userId);
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(true);

      opened.releaseRef();
      opened.releaseRef(); // idempotent
      expect(activeStreamRegistry.isProtected(hotEntryId)).toBe(false);
    });

    it('throws NotFoundException when no track is loaded', async () => {
      playbackRepo.findOne.mockResolvedValue(null);
      await expect(service.openPersonalDirectStream(userId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('isOwner', () => {
    it('should strictly allow owning user and reject others', async () => {
      expect(await service.isOwner(userId, userId)).toBe(true);
      expect(await service.isOwner(userId, 'other-user')).toBe(false);
    });
  });

  describe('Deezer preview fallback delegation', () => {
    it('delegates external deezer playback through resolveTrackForPersonalDirectPlay without FFmpeg', async () => {
      const resolvedTrack = {
        id: 't-tyb',
        title: 'Treat You Better',
        artistName: 'Shawn Mendes',
        durationMs: 187000,
      };
      roomsPlaybackService.resolveTrackForPersonalDirectPlay.mockResolvedValueOnce({
        track: resolvedTrack,
        storageBackend: 'cloudflare_r2',
        storagePurpose: 'hot_cache',
        storageKey: 'hot-cache/audio/youtube/tyb.m4a',
        mimeType: 'audio/mp4',
        sizeBytes: 512000,
        etag: '"r2-etag"',
        hotCacheEntryId: 'hc-tyb',
      });
      playbackRepo.findOne.mockResolvedValue(null);

      const result = await service.startPlayback(
        userId,
        undefined,
        'deezer',
        '351594981',
        0,
        'Treat You Better',
        'Shawn Mendes',
      );

      expect(roomsPlaybackService.resolveTrackForPersonalDirectPlay).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'deezer',
          externalId: '351594981',
        }),
      );
      expect(audioService.startStream).not.toHaveBeenCalled();
      expect(result.isPlaying).toBe(true);
      expect(result.transportMode).toBe('direct');
      expect(result.storageBackend).toBe('cloudflare_r2');
    });
  });
});
