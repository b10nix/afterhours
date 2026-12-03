import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AudioService } from '../../audio/audio.service';
import { PersonalPlayback, Track } from '../../database/entities';
import { RoomsPlaybackService } from './rooms-playback.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { PersonalPlaybackService } from './personal-playback.service';

describe('PersonalPlaybackService', () => {
  let service: PersonalPlaybackService;
  let playbackRepo: any;
  let trackRepo: any;
  let audioService: any;
  let wsBroadcaster: any;
  let roomsPlaybackService: any;

  const userId = 'user-uuid-1111';
  const trackId = 'track-uuid-2222';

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
    };
    trackRepo = {
      findOne: jest.fn(),
    };
    audioService = {
      startStream: jest.fn().mockResolvedValue(undefined),
      stopStream: jest.fn(),
    };
    wsBroadcaster = {
      broadcastSystem: jest.fn(),
    };
    roomsPlaybackService = {
      resolveTrackFilePath: jest.fn().mockResolvedValue({
        track: mockTrack,
        filePath: '/mock/path/audio.m4a',
      }),
      resolveTrackAudioSource: jest.fn().mockImplementation((params: any) =>
        Promise.resolve({
          track: mockTrack,
          source: {
            sourceType: 'file',
            uri: '/mock/path/audio.m4a',
            seekPositionMs: params.seekPositionMs,
          },
        }),
      ),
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
      ],
    }).compile();

    service = module.get<PersonalPlaybackService>(PersonalPlaybackService);
  });

  describe('startPlayback', () => {
    it('should throw BadRequestException if userId is empty', async () => {
      await expect(service.startPlayback('', trackId)).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException if trackId is empty', async () => {
      await expect(service.startPlayback(userId, '')).rejects.toThrow(BadRequestException);
    });

    it('should start personal stream, update playback, and broadcast state', async () => {
      playbackRepo.findOne.mockResolvedValue(null);

      const result = await service.startPlayback(userId, trackId);

      expect(audioService.stopStream).toHaveBeenCalledWith(userId);
      expect(roomsPlaybackService.resolveTrackAudioSource).toHaveBeenCalledWith(
        expect.objectContaining({ trackId }),
      );
      expect(playbackRepo.save).toHaveBeenCalled();
      expect(audioService.startStream).toHaveBeenCalledWith(
        userId,
        { uri: '/mock/path/audio.m4a', sourceType: 'file' },
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
      expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
      expect(result.isPlaying).toBe(true);
      expect(result.trackId).toBe(trackId);
    });
  });

  describe('pausePlayback', () => {
    it('should pause active stream, calculate basePositionMs, and stop FFmpeg', async () => {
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

      const result = await service.pausePlayback(userId);

      expect(result.isPlaying).toBe(false);
      expect(result.basePositionMs).toBeGreaterThanOrEqual(4900);
      expect(audioService.stopStream).toHaveBeenCalledWith(userId);
      expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
    });
  });

  describe('resumePlayback', () => {
    it('should resume paused stream with seekPositionMs and increment generation', async () => {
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

      const result = await service.resumePlayback(userId);

      expect(result.isPlaying).toBe(true);
      expect(result.streamGeneration).toBe(3);
      expect(audioService.startStream).toHaveBeenCalledWith(
        userId,
        {
          uri: '/mock/path/audio.m4a',
          sourceType: 'file',
          seekPositionMs: 12500,
        },
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
    });
  });

  describe('stopPlayback', () => {
    it('should stop active playback and halt audio stream', async () => {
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
      expect(audioService.stopStream).toHaveBeenCalledWith(userId);
    });
  });

  describe('isOwner', () => {
    it('should strictly allow owning user and reject others', async () => {
      expect(await service.isOwner(userId, userId)).toBe(true);
      expect(await service.isOwner(userId, 'other-user')).toBe(false);
    });
  });

  describe('Deezer preview fallback delegation', () => {
    it('delegates external deezer playback through RoomsPlaybackService.resolveTrackAudioSource so canonical fallback plays without 400', async () => {
      const resolvedTrack = {
        id: 't-tyb',
        title: 'Treat You Better',
        artistName: 'Shawn Mendes',
        durationMs: 187000,
      };
      const resolvedSource = {
        sourceType: 'url',
        uri: 'https://rr1.googlevideo.com/videoplayback?full=1',
        bitrateKbps: 128,
        seekPositionMs: 0,
      };
      roomsPlaybackService.resolveTrackAudioSource.mockResolvedValueOnce({
        track: resolvedTrack,
        source: resolvedSource,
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

      expect(roomsPlaybackService.resolveTrackAudioSource).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'deezer',
          externalId: '351594981',
          seekPositionMs: 0,
        }),
      );
      expect(audioService.startStream).toHaveBeenCalledWith(
        userId,
        resolvedSource,
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
      expect(result.isPlaying).toBe(true);
    });
  });
});
