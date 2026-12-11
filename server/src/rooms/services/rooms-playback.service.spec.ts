import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AudioService } from '../../audio/audio.service';
import { Room, RoomPlayback, RoomStatus, Track, TrackSource } from '../../database/entities';
import { ProviderManagerService } from '../../providers/provider-manager.service';
import { QueueService } from '../../queue/queue.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import {
  ALLOWED_PLAYBACK_SOURCES,
  RoomsPlaybackService,
} from './rooms-playback.service';

describe('RoomsPlaybackService', () => {
  let service: RoomsPlaybackService;
  let roomRepo: any;
  let playbackRepo: any;
  let trackRepo: any;
  let trackSourceRepo: any;
  let audioService: any;
  let queueService: any;
  let wsBroadcaster: any;

  const roomId = '11111111-1111-4111-a111-111111111111';
  const ownerId = 'owner-uuid';
  const hostId = 'host-uuid';
  const strangerId = 'stranger-uuid';

  beforeEach(async () => {
    roomRepo = {
      findOne: jest.fn(),
    };
    playbackRepo = {
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    trackRepo = {
      findOne: jest.fn(),
    };
    trackSourceRepo = {
      findOne: jest.fn(),
    };
    audioService = {
      startStream: jest.fn().mockResolvedValue(undefined),
      stopStream: jest.fn(),
    };
    queueService = {
      dequeueNext: jest.fn().mockResolvedValue(null),
    };
    wsBroadcaster = {
      broadcastSystem: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RoomsPlaybackService,
        { provide: getRepositoryToken(Room), useValue: roomRepo },
        { provide: getRepositoryToken(RoomPlayback), useValue: playbackRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: AudioService, useValue: audioService },
        { provide: QueueService, useValue: queueService },
        { provide: WsBroadcasterService, useValue: wsBroadcaster },
        {
          provide: ProviderManagerService,
          useValue: {
            getProvider: jest.fn().mockReturnValue({
              getCapabilities: () => ({ canStream: true }),
            }),
            getTrackDetails: jest.fn(),
            resolvePlayback: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<RoomsPlaybackService>(RoomsPlaybackService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should reject playback if room not found', async () => {
    jest.spyOn(require('fs'), 'existsSync').mockReturnValue(false);
    roomRepo.findOne.mockResolvedValue(null);
    await expect(
      service.startPlayback(roomId, hostId, { sourceId: 'development-sine' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('should reject playback if room is closed', async () => {
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Closed,
      hostId,
      ownerId,
    });
    await expect(
      service.startPlayback(roomId, hostId, { sourceId: 'development-sine' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should reject playback if user is neither active host nor owner', async () => {
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
    });
    await expect(
      service.startPlayback(roomId, strangerId, { sourceId: 'development-sine' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should reject unallowlisted sourceId', async () => {
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
      playback: { streamGeneration: 1, isPlaying: false },
    });
    await expect(
      service.startPlayback(roomId, hostId, { sourceId: 'arbitrary-audio.mp3' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should allow active host to start allowlisted playback and broadcast', async () => {
    jest.spyOn(require('fs'), 'existsSync').mockImplementation((targetPath) =>
      String(targetPath).endsWith('sine.wav') ? true : false,
    );
    const existingPlayback = {
      roomId,
      streamGeneration: 1,
      isPlaying: false,
    };
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
      playback: existingPlayback,
    });

    const res = await service.startPlayback(roomId, hostId, {
      sourceId: 'development-sine',
    });

    expect(res.streamGeneration).toBe(2);
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();

    await service.waitForPreparation(roomId);
    expect(existingPlayback.isPlaying).toBe(true);
    expect(audioService.startStream).toHaveBeenCalled();
  });

  it('should stop playback cleanly', async () => {
    const playback = {
      roomId,
      streamGeneration: 2,
      isPlaying: true,
      startedAt: new Date(),
    };
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
      playback,
    });

    const res = await service.stopPlayback(roomId, hostId);
    expect(res.isPlaying).toBe(false);
    expect(audioService.stopStream).toHaveBeenCalledWith(roomId);
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
  });

  it('should pause playback cleanly', async () => {
    const started = new Date(Date.now() - 5000);
    const playback = {
      roomId,
      streamGeneration: 2,
      isPlaying: true,
      startedAt: started,
      basePositionMs: 0,
      currentTrackId: 'track-1',
    };
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
      playback,
    });

    const res = await service.pausePlayback(roomId, hostId);
    expect(res.isPlaying).toBe(false);
    expect(res.basePositionMs).toBeGreaterThanOrEqual(4000);
    expect(audioService.stopStream).toHaveBeenCalledWith(roomId);
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
  });

  it('should resume playback with seek offset', async () => {
    const playback = {
      roomId,
      streamGeneration: 2,
      isPlaying: false,
      basePositionMs: 15000,
      currentTrackId: 'track-1',
    };
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      status: RoomStatus.Active,
      hostId,
      ownerId,
      playback,
    });
    trackRepo.findOne.mockResolvedValue({
      id: 'track-1',
      title: 'Love Me Not',
      filePath: 'test.mp3',
    });

    // Mock fs existsSync
    jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);

    const res = await service.resumePlayback(roomId, hostId);
    expect(res.streamGeneration).toBe(3);

    await service.waitForPreparation(roomId);
    expect(playback.isPlaying).toBe(true);
    expect(audioService.startStream).toHaveBeenCalled();
  });

  it('should prioritize Vault media asset over external provider resolution', async () => {
    const existingTrack = {
      id: 'vault-track-id',
      title: 'Vault Track',
      sources: [
        {
          sourceType: 'local_flac',
          mediaAsset: { storageKey: '/app/data/vault/vault-track.flac' },
        },
      ],
    };

    trackSourceRepo.findOne.mockResolvedValueOnce({
      track: existingTrack,
    });
    trackRepo.findOne.mockResolvedValueOnce(existingTrack);

    jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);

    const result = await service.resolveTrackAudioSource({
      provider: 'youtube',
      externalId: 'test_vid',
    });

    expect(result.source.sourceType).toBe('file');
    expect(result.source.uri).toBe('/app/data/vault/vault-track.flac');
  });

  describe('J2 Authoritative Jam State & Collaborative Controls', () => {
    it('allows active Guest member to pause, resume, seek, skip, previous, and play queued item with monotonic revision', async () => {
      const guestId = 'guest-member-uuid';
      const trackAId = 'aaaaaaaa-1111-4111-a111-111111111111';
      const trackBId = 'bbbbbbbb-2222-4222-a222-222222222222';
      const trackCId = 'cccccccc-3333-4333-a333-333333333333';
      const localRoomRepo: any = { findOne: jest.fn() };
      const state: any = {
        roomId,
        trackId: trackAId,
        isPlaying: true,
        status: 'playing',
        basePositionMs: 1000,
        startedAt: new Date(Date.now() - 2000),
        playbackRate: 1.0,
        streamGeneration: 4,
        revision: 1,
        previousTrackIds: [],
        updatedByUserId: ownerId,
      };
      const localPlaybackRepo: any = {
        findOne: jest.fn().mockImplementation(async () => state),
        create: jest.fn().mockImplementation((d) => ({ ...d })),
        save: jest.fn().mockImplementation(async (d) => Object.assign(state, d)),
        update: jest.fn(),
      };
      const localTrackRepo: any = {
        findOne: jest.fn().mockImplementation(async ({ where }: any) => ({
          id: where.id,
          title: `Title-${where.id}`,
          artistName: 'Artist',
          durationMs: 180000,
          sources: [
            {
              sourceType: 'local_flac',
              mediaAsset: { storageKey: '/app/test-data/sine.wav' },
            },
          ],
        })),
      };
      const localTrackSourceRepo: any = { findOne: jest.fn().mockResolvedValue(null) };
      const localAudio: any = {
        startStream: jest.fn().mockResolvedValue(undefined),
        stopStream: jest.fn(),
      };
      const localQueue: any = {
        getQueue: jest.fn().mockResolvedValue([]),
        dequeueNext: jest.fn().mockResolvedValue({
          id: trackBId,
          title: `Title-${trackBId}`,
          artistName: 'Artist',
          durationMs: 180000,
        }),
        dequeueItem: jest.fn().mockResolvedValue({
          id: trackCId,
          title: `Title-${trackCId}`,
          artistName: 'Artist',
          durationMs: 180000,
        }),
        broadcastQueueUpdated: jest.fn(),
      };
      const localBroadcaster: any = { broadcastSystem: jest.fn() };
      const localMemberRepo: any = {
        findOne: jest.fn().mockImplementation(async ({ where }: any) =>
          where.userId === guestId ? { roomId, userId: guestId, role: 'member' } : null,
        ),
      };

      localRoomRepo.findOne.mockImplementation(async () => ({
        id: roomId,
        status: RoomStatus.Active,
        hostId: ownerId,
        ownerId,
        playback: { ...state, track: { id: state.trackId, title: 'Title', durationMs: 180000 } },
      }));

      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);

      const j2Service = new RoomsPlaybackService(
        localRoomRepo,
        localPlaybackRepo,
        localTrackRepo,
        localTrackSourceRepo,
        localAudio,
        localBroadcaster,
        {
          getProvider: jest.fn(),
          getTrackDetails: jest.fn(),
          resolvePlayback: jest.fn(),
        } as any,
        localQueue,
        localMemberRepo,
      );

      // Non-member rejected even if not host/owner
      await expect(j2Service.pausePlayback(roomId, strangerId)).rejects.toThrow(
        ForbiddenException,
      );

      // Guest pauses -> revision 2
      const paused = await j2Service.pausePlayback(roomId, guestId, 1);
      expect(paused.revision).toBe(2);
      expect(paused.status).toBe('paused');
      expect(localBroadcaster.broadcastSystem).toHaveBeenLastCalledWith(
        roomId,
        'room:playback_state',
        expect.objectContaining({
          jamId: roomId,
          revision: 2,
          status: 'paused',
          serverTimestampMs: expect.any(Number),
        }),
      );

      // Stale expectedRevision rejected with ConflictException (409)
      await expect(j2Service.resumePlayback(roomId, guestId, 1)).rejects.toThrow(
        'Jam state has changed',
      );

      // Guest seeks -> Stage A immediately announces revision 3 & generation 5, Stage B finishes playing
      const seeked = await j2Service.seekPlayback(roomId, guestId, 30000, 2);
      expect(seeked.revision).toBe(3);
      expect(seeked.streamGeneration).toBe(5);
      await j2Service.waitForPreparation(roomId);
      expect(localAudio.startStream).toHaveBeenLastCalledWith(
        roomId,
        expect.any(Object),
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
        5,
      );

      // Atomic skip -> trackB announced & queue updated, previousTrackIds has trackA
      const skipped = await j2Service.skipPlayback(roomId, guestId, state.revision);
      expect(skipped.trackId).toBe(trackBId);
      expect(skipped.previousTrackIds).toContain(trackAId);
      expect(localQueue.broadcastQueueUpdated).toHaveBeenCalledWith(roomId, skipped.revision);
      await j2Service.waitForPreparation(roomId);

      // Atomic previous -> pops back to trackA
      const prev = await j2Service.previousPlayback(roomId, guestId, state.revision);
      expect(prev.trackId).toBe(trackAId);
      expect(prev.previousTrackIds).toEqual([]);
      await j2Service.waitForPreparation(roomId);

      // Atomic playQueueItem -> trackC announced & queue updated
      const qPlayed = await j2Service.playQueueItem(roomId, guestId, 'queue-item-1', state.revision);
      expect(qPlayed.trackId).toBe(trackCId);
      expect(localQueue.broadcastQueueUpdated).toHaveBeenCalledWith(roomId, qPlayed.revision);
      await j2Service.waitForPreparation(roomId);
    });

    it('serializes concurrent commands and discards superseded slow track resolutions', async () => {
      const slowTrackId = 'dddddddd-4444-4444-a444-444444444444';
      const fastTrackId = 'eeeeeeee-5555-4555-a555-555555555555';
      const state: any = {
        roomId,
        trackId: null,
        isPlaying: false,
        status: 'idle',
        basePositionMs: 0,
        startedAt: null,
        playbackRate: 1.0,
        streamGeneration: 1,
        revision: 1,
        previousTrackIds: [],
      };
      const localRoomRepo: any = {
        findOne: jest.fn().mockImplementation(async () => ({
          id: roomId,
          status: RoomStatus.Active,
          hostId,
          ownerId,
          playback: { ...state },
        })),
        save: jest.fn(),
      };
      const localPlaybackRepo: any = {
        findOne: jest.fn().mockImplementation(async () => state),
        create: jest.fn().mockImplementation((d) => ({ ...d })),
        save: jest.fn().mockImplementation(async (d) => Object.assign(state, d)),
      };
      let releaseFirstTrack!: (val: any) => void;
      const firstTrackPromise = new Promise((r) => {
        releaseFirstTrack = r;
      });
      const localTrackRepo: any = {
        findOne: jest.fn().mockImplementation(async ({ where }: any) => {
          if (where.id === slowTrackId) {
            return firstTrackPromise;
          }
          return {
            id: where.id,
            title: 'Fast Track',
            artistName: 'Artist',
            durationMs: 120000,
            sources: [
              {
                sourceType: 'local_flac',
                mediaAsset: { storageKey: '/app/test-data/sine.wav' },
              },
            ],
          };
        }),
      };
      const localAudio: any = {
        startStream: jest.fn().mockResolvedValue(undefined),
        stopStream: jest.fn(),
      };
      const localBroadcaster: any = { broadcastSystem: jest.fn() };
      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);

      const j2Service = new RoomsPlaybackService(
        localRoomRepo,
        localPlaybackRepo,
        localTrackRepo,
        { findOne: jest.fn().mockResolvedValue(null) } as any,
        localAudio,
        localBroadcaster,
        {
          getProvider: jest.fn(),
          getTrackDetails: jest.fn(),
          resolvePlayback: jest.fn(),
        } as any,
      );

      // Start slow track, then immediately supersede with fast track
      const pSlow = j2Service.startPlayback(roomId, hostId, { trackId: slowTrackId });
      await new Promise((r) => setTimeout(r, 15));
      const pFast = j2Service.startPlayback(roomId, hostId, { trackId: fastTrackId });

      const fastResult = await pFast;
      expect(fastResult.trackId).toBe(fastTrackId);

      // Now let slow track resolution complete late — it must be discarded!
      releaseFirstTrack({
        id: slowTrackId,
        title: 'Slow Track',
        artistName: 'Artist',
        durationMs: 120000,
        sources: [
          {
            sourceType: 'local_flac',
            mediaAsset: { storageKey: '/app/test-data/sine.wav' },
          },
        ],
      });
      await pSlow;
      await j2Service.waitForPreparation(roomId);

      expect(state.trackId).toBe(fastTrackId);
      expect(localAudio.startStream).toHaveBeenCalledTimes(1);
    });
  });

  describe('J3 Synchronized Audio Startup & Fast Track Transitions', () => {
    const hostUserId = 'host-j3-uuid';
    const guestUserId = 'guest-j3-uuid';

    function createJ3Harness(options?: {
      connectedUsers?: string[];
      resolveDelayMs?: number;
      resolveError?: Error;
      ffmpegError?: Error;
      readyTimeoutMs?: number;
    }) {
      const state: any = {
        roomId,
        trackId: null,
        isPlaying: false,
        status: 'idle',
        basePositionMs: 0,
        startedAt: null,
        playbackRate: 1.0,
        streamGeneration: 1,
        revision: 1,
        previousTrackIds: [],
        updatedByUserId: hostUserId,
      };
      const localRoomRepo: any = {
        findOne: jest.fn().mockImplementation(async () => ({
          id: roomId,
          status: RoomStatus.Active,
          hostId: hostUserId,
          ownerId: hostUserId,
          playback: { ...state },
        })),
        save: jest.fn().mockImplementation(async (r) => r),
      };
      const localPlaybackRepo: any = {
        findOne: jest.fn().mockImplementation(async () => state),
        create: jest.fn().mockImplementation((d) => ({ ...d })),
        save: jest.fn().mockImplementation(async (d) => Object.assign(state, d)),
      };
      const localTrackRepo: any = {
        findOne: jest.fn().mockImplementation(async ({ where }: any) => ({
          id: where?.id || 'aaaaaaaa-1111-4111-a111-111111111111',
          title: `Track-${(where?.id || 't').slice(0, 6)}`,
          artistName: 'Afterhours Artist',
          durationMs: 200000,
          sources: [
            {
              sourceType: 'external',
              provider: 'youtube',
              externalId: 'yt-123456789',
              status: 'active',
            },
          ],
        })),
      };
      const localTrackSourceRepo: any = { findOne: jest.fn().mockResolvedValue(null) };
      const localAudio: any = {
        startStream: jest.fn().mockImplementation(async () => {
          if (options?.ffmpegError) throw options.ffmpegError;
        }),
        stopStream: jest.fn(),
        getStreamDiagnostics: jest.fn().mockReturnValue({
          roomId,
          streamGeneration: state.streamGeneration,
          startedAt: Date.now() - 40,
          initSegmentAtMs: Date.now() - 20,
          firstMediaFragmentAtMs: Date.now() - 5,
          ffmpegStartupMs: 20,
          firstFrameMs: 35,
        }),
      };
      const localBroadcaster: any = { broadcastSystem: jest.fn() };
      const connected = [...(options?.connectedUsers ?? [hostUserId, guestUserId])];
      const localPresence: any = {
        getConnectedUserIds: jest.fn().mockImplementation(() => [...connected]),
      };
      const localMemberRepo: any = {
        findOne: jest.fn().mockImplementation(async ({ where }: any) =>
          where?.userId === guestUserId ? { roomId, userId: guestUserId, role: 'member' } : null,
        ),
      };

      let releaseResolve!: () => void;
      const providerMock: any = {
        getProvider: jest.fn().mockReturnValue({ getCapabilities: () => ({ canStream: true }) }),
        getTrackDetails: jest.fn(),
        resolvePlayback: jest.fn().mockImplementation(async () => {
          if (options?.resolveError) throw options.resolveError;
          if (options?.resolveDelayMs) {
            await new Promise((r) => setTimeout(r, options.resolveDelayMs));
          }
          if (releaseResolve) {
            await new Promise<void>((r) => {
              releaseResolve = r;
            });
          }
          return {
            sourceType: 'url',
            uri: 'https://audio.example.com/stream.m4a',
            bitrateKbps: 128,
          };
        }),
      };
      const localConfig: any = {
        get: jest.fn().mockImplementation((key: string) => {
          if (key === 'JAM_READY_TIMEOUT_MS') return options?.readyTimeoutMs ?? 4500;
          if (key === 'JAM_SCHEDULED_START_LEAD_MS') return 180;
          if (key === 'JAM_SOURCE_RESOLUTION_TIMEOUT_MS') return 5000;
          return undefined;
        }),
      };
      const localQueue: any = {
        dequeueNext: jest.fn().mockResolvedValue({
          id: 'bbbbbbbb-2222-4222-a222-222222222222',
          title: 'Next Up Track',
          artistName: 'Artist Two',
          durationMs: 210000,
        }),
        dequeueItem: jest.fn(),
        broadcastQueueUpdated: jest.fn(),
      };

      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(false);

      const j3Service = new RoomsPlaybackService(
        localRoomRepo,
        localPlaybackRepo,
        localTrackRepo,
        localTrackSourceRepo,
        localAudio,
        localBroadcaster,
        providerMock,
        localQueue,
        localMemberRepo,
        undefined,
        localPresence,
        localConfig,
      );

      return {
        j3Service,
        state,
        localAudio,
        localBroadcaster,
        localQueue,
        localTrackRepo,
        providerMock,
        connected,
        enableManualResolveHold: () => {
          let trigger!: () => void;
          const gate = new Promise<void>((r) => {
            trigger = r;
          });
          providerMock.resolvePlayback.mockImplementationOnce(async () => {
            await gate;
            return {
              sourceType: 'url',
              uri: 'https://audio.example.com/slow.m4a',
              bitrateKbps: 128,
            };
          });
          return trigger;
        },
      };
    }

    it('announces Stage A transition metadata BEFORE slow external resolution and requires both participants ready before scheduled start', async () => {
      const h = createJ3Harness();
      const releaseSlowSource = h.enableManualResolveHold();

      // Host skips to queued track while slow source extraction has not resolved yet
      const stageA = await h.j3Service.skipPlayback(roomId, hostUserId, 1);

      expect(stageA.status).toBe('loading');
      expect(stageA.isPlaying).toBe(false);
      expect(stageA.streamGeneration).toBe(2);
      // Broadcast MUST have occurred BEFORE source resolution completed
      expect(h.localBroadcaster.broadcastSystem).toHaveBeenCalledWith(
        roomId,
        'room:playback_state',
        expect.objectContaining({
          status: 'loading',
          transitionPhase: 'resolving',
          transitionId: expect.any(String),
          streamGeneration: 2,
          title: 'Next Up Track',
          requiredUserIds: [hostUserId, guestUserId],
          readyUserIds: [],
        }),
      );
      expect(h.localQueue.broadcastQueueUpdated).toHaveBeenCalledWith(roomId, stageA.revision);
      expect(h.localAudio.startStream).not.toHaveBeenCalled();

      // Now complete Stage B resolution
      releaseSlowSource();
      await h.j3Service.waitForPreparation(roomId);
      expect(h.localAudio.startStream).toHaveBeenCalledTimes(1);

      const transitionId = (stageA as any).transitionId;

      // Reject stale generation readiness
      const stale = await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId,
        generation: 1,
      });
      expect(stale.accepted).toBe(false);
      expect(stale.scheduled).toBe(false);

      // Host reports ready -> waits for Guest, does NOT schedule playback yet
      const hostReady = await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId,
        generation: 2,
      });
      expect(hostReady.accepted).toBe(true);
      expect(hostReady.scheduled).toBe(false);
      expect(h.state.isPlaying).toBe(false);

      // Guest reports ready -> BOTH ready -> schedules startAtServerMs (~+180ms)
      const guestReady = await h.j3Service.reportClientReady(roomId, guestUserId, {
        transitionId,
        generation: 2,
      });
      expect(guestReady.accepted).toBe(true);
      expect(guestReady.scheduled).toBe(true);
      expect(typeof guestReady.startAtServerMs).toBe('number');
      expect(guestReady.startAtServerMs!).toBeGreaterThan(Date.now());
      expect(h.state.isPlaying).toBe(true);
      expect(h.localBroadcaster.broadcastSystem).toHaveBeenLastCalledWith(
        roomId,
        'room:playback_state',
        expect.objectContaining({
          status: 'playing',
          transitionPhase: 'scheduled',
          transitionId,
          streamGeneration: 2,
          startAtServerMs: guestReady.startAtServerMs,
          readyUserIds: [hostUserId, guestUserId],
        }),
      );
    });

    it('recovers cleanly on readiness timeout without silently starting a single client', async () => {
      const h = createJ3Harness({ readyTimeoutMs: 60 });
      const stageA = await h.j3Service.skipPlayback(roomId, hostUserId, 1);
      await h.j3Service.waitForPreparation(roomId);

      // Host reports ready, Guest never reports ready
      await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId: (stageA as any).transitionId,
        generation: 2,
      });

      await new Promise((r) => setTimeout(r, 120));

      expect(h.state.status).toBe('error');
      expect(h.state.isPlaying).toBe(false);
      expect(h.localAudio.stopStream).toHaveBeenCalledWith(roomId);
      expect(h.localBroadcaster.broadcastSystem).toHaveBeenLastCalledWith(
        roomId,
        'room:playback_state',
        expect.objectContaining({
          status: 'error',
          transitionPhase: 'failed',
          timedOutUserIds: [guestUserId],
        }),
      );
    });

    it('cancels superseded slow Stage B source resolution on rapid Next/Seek and transitions FFmpeg failures cleanly', async () => {
      const h = createJ3Harness();
      const releaseSlow = h.enableManualResolveHold();

      const first = await h.j3Service.skipPlayback(roomId, hostUserId, 1);
      // Immediately seek before slow track resolves
      const second = await h.j3Service.seekPlayback(
        roomId,
        guestUserId,
        42000,
        first.revision,
      );
      expect(second.streamGeneration).toBe(3);

      // Release first slow resolution — must be completely ignored
      releaseSlow();
      await h.j3Service.waitForPreparation(roomId);
      expect(h.localAudio.startStream).toHaveBeenCalledTimes(1);
      expect(h.localAudio.startStream).toHaveBeenCalledWith(
        roomId,
        expect.objectContaining({ seekPositionMs: 42000 }),
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
        3,
      );

      // Verify pause while loading cancels preparation cleanly & resume requires readiness
      const paused = await h.j3Service.pausePlayback(roomId, hostUserId);
      expect(paused.status).toBe('paused');
      const resumed = await h.j3Service.resumePlayback(roomId, guestUserId);
      expect(resumed.status).toBe('loading');
      await h.j3Service.waitForPreparation(roomId);
      const r1 = await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId: (resumed as any).transitionId,
        generation: resumed.streamGeneration,
      });
      const r2 = await h.j3Service.reportClientReady(roomId, guestUserId, {
        transitionId: (resumed as any).transitionId,
        generation: resumed.streamGeneration,
      });
      expect(r1.scheduled).toBe(false);
      expect(r2.scheduled).toBe(true);

      // Verify FFmpeg startup error transitions safely to error state
      const errHarness = createJ3Harness({ ffmpegError: new Error('FFmpeg exited 234') });
      await errHarness.j3Service.skipPlayback(roomId, hostUserId, 1);
      await errHarness.j3Service.waitForPreparation(roomId);
      expect(errHarness.state.status).toBe('error');
    });

    it('recovers cleanly when Guest disconnects during preparation', async () => {
      const h = createJ3Harness();
      const stageA = await h.j3Service.skipPlayback(roomId, hostUserId, 1);
      await h.j3Service.waitForPreparation(roomId);

      // Host becomes ready while Guest drops offline
      await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId: (stageA as any).transitionId,
        generation: 2,
      });
      expect(h.state.isPlaying).toBe(false);

      // Simulate Guest WS disconnect
      const idx = h.connected.indexOf(guestUserId);
      if (idx >= 0) h.connected.splice(idx, 1);
      await h.j3Service.handleParticipantDisconnected(roomId, guestUserId);

      // Remaining connected ready participant (Host) proceeds cleanly instead of stalling in loading
      expect(h.state.isPlaying).toBe(true);
      expect(h.state.status).toBe('playing');
    });

    it('clears stale readiness on disconnect so a reconnecting Guest must re-buffer before scheduled start', async () => {
      const h = createJ3Harness();
      const stageA = await h.j3Service.skipPlayback(roomId, hostUserId, 1);
      await h.j3Service.waitForPreparation(roomId);
      const transitionId = (stageA as any).transitionId;

      // Guest reports ready first, then drops offline before Host is ready
      const rGuest = await h.j3Service.reportClientReady(roomId, guestUserId, {
        transitionId,
        generation: 2,
      });
      expect(rGuest.accepted).toBe(true);
      expect(rGuest.scheduled).toBe(false);

      const idx = h.connected.indexOf(guestUserId);
      if (idx >= 0) h.connected.splice(idx, 1);
      // Host NOT ready yet -> still preparing
      await h.j3Service.handleParticipantDisconnected(roomId, guestUserId);
      expect(h.state.isPlaying).toBe(false);

      // Guest reconnects with fresh empty buffer before Host reports ready
      h.connected.push(guestUserId);
      await h.j3Service.handleParticipantConnected(roomId, guestUserId);

      // Now Host reports ready -> must still wait for reconnected Guest's fresh StreamReady!
      const rHost = await h.j3Service.reportClientReady(roomId, hostUserId, {
        transitionId,
        generation: 2,
      });
      expect(rHost.scheduled).toBe(false);
      expect(h.state.isPlaying).toBe(false);

      // Fresh Guest StreamReady triggers scheduled start
      const rGuestFresh = await h.j3Service.reportClientReady(roomId, guestUserId, {
        transitionId,
        generation: 2,
      });
      expect(rGuestFresh.scheduled).toBe(true);
      expect(h.state.isPlaying).toBe(true);
    });

    it('enforces feature flag, participant check, and Vault-only restriction on resolveVaultAudioFileForRoom', async () => {
      const h = createJ3Harness();
      const prevFlag = process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO;
      try {
        // 1. Disabled by default -> 404
        delete process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO;
        await expect(
          h.j3Service.resolveVaultAudioFileForRoom(roomId, hostUserId),
        ).rejects.toThrow(/disabled/i);

        // 2. Enabled -> outsider rejected 403
        process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO = 'true';
        await expect(
          h.j3Service.resolveVaultAudioFileForRoom(roomId, 'outsider-user-id'),
        ).rejects.toThrow(/Only participants/i);

        // 3. Enabled -> external/non-Vault track rejected 400
        h.state.trackId = 'track-vault-check';
        jest.spyOn(require('fs'), 'existsSync').mockReturnValue(false);
        await expect(
          h.j3Service.resolveVaultAudioFileForRoom(roomId, hostUserId),
        ).rejects.toThrow(/Vault-hosted files only/i);

        // 4. Enabled + valid Vault track file -> returns mimeType and sizeBytes
        h.localTrackRepo.findOne.mockResolvedValueOnce({
          id: 'track-vault-check',
          title: 'Vault FLAC',
          sources: [
            {
              sourceType: 'local_flac',
              status: 'active',
              mediaAsset: { storageKey: '/app/data/vault/test-vault.flac' },
            },
          ],
        });
        jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);
        jest.spyOn(require('fs'), 'statSync').mockReturnValue({ size: 123456 } as any);
        const resolved = await h.j3Service.resolveVaultAudioFileForRoom(roomId, hostUserId);
        expect(resolved.sizeBytes).toBe(123456);
        expect(resolved.mimeType).toBe('audio/flac');
      } finally {
        if (prevFlag === undefined) {
          delete process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO;
        } else {
          process.env.JAM_EXPERIMENTAL_NATIVE_AUDIO = prevFlag;
        }
      }
    });

    it('M6.9D/E: enforces bounded queue pre-warm, skips disabled providers, and respects music source policy during playback resolution', async () => {
      const mockHotCache: any = {
        isEnabled: jest.fn(() => true),
        getReadyEntry: jest.fn().mockResolvedValue(null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
        cacheTrackSingleFlight: jest.fn(async (meta: any) => ({ id: `hc-${meta.externalId}` })),
      };
      const mockSourceCfg: any = {
        getPolicy: jest.fn(async () => ({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        })),
        isVaultEnabled: jest.fn(async () => true),
      };
      const mockProviderMgr: any = {
        getProvider: jest.fn(() => ({
          id: 'youtube',
          getCapabilities: () => ({ canStream: true }),
        })),
        getTrackDetails: jest.fn().mockResolvedValue({
          id: 'yt-1',
          provider: 'youtube',
          externalId: 'yt-1',
          title: 'YT Track',
          artistName: 'Artist',
          durationMs: 180000,
          isPlayable: true,
        }),
        resolvePlaybackWithFallback: jest.fn(),
      };

      const prewarmService = new RoomsPlaybackService(
        {} as any,
        {} as any,
        { findOne: jest.fn().mockResolvedValue(null), create: jest.fn((x) => x), save: jest.fn(async (x) => ({ id: 't-1', ...x })) } as any,
        { findOne: jest.fn().mockResolvedValue(null), create: jest.fn((x) => x), save: jest.fn(async (x) => x) } as any,
        audioService,
        wsBroadcaster,
        mockProviderMgr,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockHotCache,
        undefined,
        undefined,
        { isVaultOnlyMode: jest.fn().mockResolvedValue(false) } as any,
        mockSourceCfg,
      );

      // Bounded to 2 items & skips youtube (off) and deezer (disabled)
      const prewarmRes = await prewarmService.scheduleQueuePrewarm('room-pw', [
        { provider: 'soundcloud', externalId: 'sc-1', title: 'SC 1' },
        { provider: 'youtube', externalId: 'yt-1', title: 'YT 1' },
        { provider: 'deezer', externalId: 'dz-1', title: 'DZ 1' },
        { provider: 'soundcloud', externalId: 'sc-2', title: 'SC 2' },
      ]);
      expect(prewarmRes.warmed).toBe(1);
      expect(prewarmRes.skipped).toBe(1);
      expect(mockHotCache.cacheTrackSingleFlight).toHaveBeenCalledTimes(1);

      // Resolving disabled YouTube track rejects cleanly without invoking providerManager
      await expect(
        prewarmService.resolveTrackAudioSource({
          provider: 'youtube',
          externalId: 'yt-1',
          title: 'YT Track',
          artistName: 'Artist',
        }),
      ).rejects.toThrow(/disabled by administrator policy/i);
      expect(mockProviderMgr.resolvePlaybackWithFallback).not.toHaveBeenCalled();
    });

    it('rejects 30s preview-only streams for full-track playback and never prewarms/caches them', async () => {
      const mockHotCache: any = {
        isEnabled: jest.fn(() => true),
        getReadyEntry: jest.fn().mockResolvedValue(null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
        cacheTrackSingleFlight: jest.fn().mockResolvedValue(null),
      };
      const mockSourceCfg: any = {
        getPolicy: jest.fn(async () => ({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        })),
        isVaultEnabled: jest.fn(async () => true),
      };
      const mockProviderMgr: any = {
        getProvider: jest.fn(() => ({
          id: 'deezer',
          getCapabilities: () => ({ canStream: true }),
        })),
        getTrackDetails: jest.fn().mockResolvedValue({
          id: 'dz-3135556',
          provider: 'deezer',
          externalId: '3135556',
          title: 'Harder, Better, Faster, Stronger',
          artistName: 'Daft Punk',
          durationMs: 226000,
          isPlayable: true,
          isPreviewOnly: true,
        }),
        resolvePlaybackWithFallback: jest.fn().mockResolvedValue({
          actualProvider: 'deezer',
          actualExternalId: '3135556',
          fellBack: false,
          resolved: {
            provider: 'deezer',
            externalId: '3135556',
            sourceType: 'url',
            uri: 'https://cdnt-preview.dzcdn.net/example.mp3',
            durationMs: 30000,
            isPreviewOnly: true,
          },
        }),
      };

      const previewSafeService = new RoomsPlaybackService(
        {} as any,
        {} as any,
        {
          findOne: jest.fn().mockResolvedValue(null),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => ({ id: 't-dz', ...x })),
        } as any,
        {
          findOne: jest.fn().mockResolvedValue(null),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => x),
        } as any,
        audioService,
        wsBroadcaster,
        mockProviderMgr,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockHotCache,
        undefined,
        undefined,
        { isVaultOnlyMode: jest.fn().mockResolvedValue(false) } as any,
        mockSourceCfg,
      );

      await expect(
        previewSafeService.resolveTrackAudioSource({
          provider: 'deezer',
          externalId: '3135556',
          title: 'Harder, Better, Faster, Stronger',
          artistName: 'Daft Punk',
        }),
      ).rejects.toThrow(/30-second preview/i);
      expect(mockHotCache.cacheTrackSingleFlight).not.toHaveBeenCalled();

      const prewarmDz = await previewSafeService.scheduleQueuePrewarm('room-dz-pw', [
        { provider: 'deezer', externalId: '3135556', title: 'HBFS' },
      ]);
      expect(prewarmDz).toEqual({ warmed: 0, skipped: 1 });
      expect(mockHotCache.cacheTrackSingleFlight).not.toHaveBeenCalled();
    });

    it('falls back via fullTrackResolver when Deezer returns preview-only, and plays valid Deezer full tracks', async () => {
      const mockHotCache: any = {
        isEnabled: jest.fn(() => true),
        getReadyEntry: jest.fn().mockResolvedValue(null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
        cacheTrackSingleFlight: jest.fn().mockResolvedValue(null),
      };
      const mockSourceCfg: any = {
        getPolicy: jest.fn(async () => ({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        })),
        isVaultEnabled: jest.fn(async () => true),
      };
      const mockProviderMgr: any = {
        getProvider: jest.fn((p: string) => ({
          id: p,
          getCapabilities: () => ({ canStream: true }),
        })),
        getTrackDetails: jest.fn().mockResolvedValue({
          id: 'dz-351594981',
          provider: 'deezer',
          externalId: '351594981',
          title: 'Treat You Better',
          artistName: 'Shawn Mendes',
          durationMs: 187000,
          isPlayable: true,
          isPreviewOnly: true,
        }),
        resolvePlaybackWithFallback: jest
          .fn()
          .mockResolvedValueOnce({
            actualProvider: 'deezer',
            actualExternalId: '351594981',
            fellBack: false,
            resolved: {
              sourceType: 'url',
              uri: 'https://cdnt-preview.dzcdn.net/example.mp3',
              durationMs: 30000,
              isPreviewOnly: true,
            },
          })
          .mockResolvedValueOnce({
            actualProvider: 'youtube',
            actualExternalId: 'yt-treat-you-better',
            fellBack: false,
            resolved: {
              sourceType: 'url',
              uri: 'https://rr1.googlevideo.com/videoplayback?full=1',
              bitrateKbps: 128,
              durationMs: 187000,
              isPreviewOnly: false,
            },
          })
          .mockResolvedValueOnce({
            actualProvider: 'deezer',
            actualExternalId: '999999',
            fellBack: false,
            resolved: {
              sourceType: 'url',
              uri: 'https://e-cdns-proxy.dzcdn.net/full_track.mp3',
              bitrateKbps: 320,
              durationMs: 200000,
              isPreviewOnly: false,
            },
          }),
      };
      const mockCanonicalCatalog: any = {
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'ct-tyb-1' },
          asset: { id: 'ta-dz-1' },
        }),
        getAssetsForCanonical: jest.fn().mockResolvedValue([]),
      };
      const mockFullTrackResolver: any = {
        resolveCanonicalTrack: jest.fn().mockResolvedValue({
          canonicalTrackId: 'ct-tyb-1',
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: null,
          preferredProvider: 'youtube',
          preferredExternalId: 'yt-treat-you-better',
          sourceKind: 'youtube',
          reason: 'Resolved via YouTube fallback',
          cached: false,
          providerStatuses: { deezer: 'preview_only', youtube: 'available' },
        }),
      };

      const fallbackService = new RoomsPlaybackService(
        {} as any,
        {} as any,
        {
          findOne: jest.fn().mockResolvedValue(null),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => ({ id: 't-dz-fb', ...x })),
        } as any,
        {
          findOne: jest.fn().mockResolvedValue(null),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => x),
        } as any,
        audioService,
        wsBroadcaster,
        mockProviderMgr,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockHotCache,
        undefined,
        undefined,
        { isVaultOnlyMode: jest.fn().mockResolvedValue(false) } as any,
        mockSourceCfg,
        undefined,
        mockCanonicalCatalog,
        undefined,
        mockFullTrackResolver,
      );

      const fallbackResult = await fallbackService.resolveTrackAudioSource({
        provider: 'deezer',
        externalId: '351594981',
        title: 'Treat You Better',
        artistName: 'Shawn Mendes',
      });
      expect(mockFullTrackResolver.resolveCanonicalTrack).toHaveBeenCalledWith('ct-tyb-1');
      expect(fallbackResult.source.uri).toBe('https://rr1.googlevideo.com/videoplayback?full=1');

      const validDeezerResult = await fallbackService.resolveTrackAudioSource({
        provider: 'deezer',
        externalId: '999999',
        title: 'Valid Full Track',
        artistName: 'Artist',
      });
      expect(validDeezerResult.source.uri).toBe('https://e-cdns-proxy.dzcdn.net/full_track.mp3');
    });

    it('falls back via fullTrackResolver for local Deezer-backed track UUIDs even when deezerEnabled policy is false or Deezer throws preview error', async () => {
      const mockHotCache: any = {
        isEnabled: jest.fn(() => true),
        getReadyEntry: jest.fn().mockResolvedValue(null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
        cacheTrackSingleFlight: jest.fn().mockResolvedValue(null),
      };
      const mockSourceCfg: any = {
        getPolicy: jest.fn(async () => ({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        })),
        isVaultEnabled: jest.fn(async () => true),
      };
      const mockProviderMgr: any = {
        getProvider: jest.fn((p: string) => ({
          id: p,
          getCapabilities: () => ({ canStream: p !== 'deezer' ? true : false }),
        })),
        resolvePlaybackWithFallback: jest.fn().mockResolvedValue({
          actualProvider: 'youtube',
          actualExternalId: 'yt-treat-you-better',
          fellBack: false,
          resolved: {
            sourceType: 'url',
            uri: 'https://rr1.googlevideo.com/videoplayback?full=1',
            bitrateKbps: 128,
            durationMs: 189000,
            isPreviewOnly: false,
          },
        }),
      };
      const mockCanonicalCatalog: any = {
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'ct-tyb-disabled' },
          asset: { id: 'ta-dz-disabled' },
        }),
        getAssetsForCanonical: jest.fn().mockResolvedValue([]),
      };
      const mockFullTrackResolver: any = {
        resolveCanonicalTrack: jest.fn().mockResolvedValue({
          canonicalTrackId: 'ct-tyb-disabled',
          status: 'resolved',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: null,
          preferredProvider: 'youtube',
          preferredExternalId: 'yt-treat-you-better',
          sourceKind: 'provider',
          reason: 'Resolved via YouTube fallback',
          cached: false,
          providerStatuses: { deezer: 'disabled', youtube: 'available' },
        }),
      };

      const disabledDzService = new RoomsPlaybackService(
        {} as any,
        {} as any,
        {
          findOne: jest.fn().mockResolvedValue({
            id: '2f89d51f-206d-4b18-a605-bc0c7467051f',
            title: 'Treat You Better',
            artistName: 'Shawn Mendes',
            canonicalTrackId: 'ct-tyb-disabled',
            sources: [
              {
                sourceType: 'external',
                status: 'active',
                provider: 'deezer',
                externalId: '351594981',
              },
            ],
          }),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => ({ id: 't-yt-fb', ...x })),
        } as any,
        {
          findOne: jest.fn().mockResolvedValue(null),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => x),
        } as any,
        audioService,
        wsBroadcaster,
        mockProviderMgr,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockHotCache,
        undefined,
        undefined,
        { isVaultOnlyMode: jest.fn().mockResolvedValue(false) } as any,
        mockSourceCfg,
        undefined,
        mockCanonicalCatalog,
        undefined,
        mockFullTrackResolver,
      );

      const res = await disabledDzService.resolveTrackAudioSource({
        trackId: '2f89d51f-206d-4b18-a605-bc0c7467051f',
      });
      expect(mockFullTrackResolver.resolveCanonicalTrack).toHaveBeenCalledWith('ct-tyb-disabled');
      expect(res.source.uri).toBe('https://rr1.googlevideo.com/videoplayback?full=1');
    });
  });

  describe('Personal Direct Play Reuse + Non-Blocking Twin Smart Queue Sync', () => {
    it('forwards pre-resolved SoundCloud source into downloadAudioToFile without extra yt-dlp spawn and attaches sanitized timing telemetry', async () => {
      const preResolved = {
        sourceType: 'url' as const,
        uri: 'https://cf-media.sndcdn.com/full.m4a?Policy=SECRET_TOKEN',
        ext: 'm4a',
        codec: 'mp4a.40.2',
        isHls: false,
        seekable: true,
      };
      const tmpDir = await require('fs').promises.mkdtemp(
        require('path').join(require('os').tmpdir(), 'direct-reuse-'),
      );
      const fakeM4a = Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x61,
      ]);

      const soundcloudDownloadMock = jest.fn().mockImplementation(async (_extId: string, partPath: string) => {
        await require('fs').promises.writeFile(partPath, fakeM4a);
        return { ext: '.m4a', codec: 'mp4a.40.2', bitrateKbps: 160, durationMs: 200000 };
      });
      const localProvider = {
        backend: 'local_disk',
        headObject: jest.fn().mockResolvedValue({ sizeBytes: fakeM4a.length, etag: '"e1"' }),
        getReadableInput: jest.fn().mockImplementation(async (key: string) => ({
          type: 'path',
          target: require('path').join(tmpDir, key),
        })),
      };
      const hotCacheSvc: any = {
        isEnabled: () => true,
        getMaxTrackSizeBytes: () => 50 * 1024 * 1024,
        getReadyEntry: jest.fn().mockResolvedValue(null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
        cacheTrackSingleFlight: jest.fn().mockImplementation(async (_meta: any, dl: (p: string) => Promise<any>) => {
          const partPath = require('path').join(tmpDir, 'hot-cache.m4a.part');
          await dl(partPath);
          const finalKey = 'hot-cache.m4a';
          await require('fs').promises.rename(partPath, require('path').join(tmpDir, finalKey));
          return {
            id: 'hc-1',
            storageBackend: 'local_disk',
            storageKey: finalKey,
            codec: 'mp4a.40.2',
            container: 'mp4',
          };
        }),
      };

      const directSvc = new RoomsPlaybackService(
        {} as any,
        {} as any,
        {
          findOne: jest.fn().mockResolvedValue({
            id: 'aaaaaaaa-0000-4000-8000-000000000001',
            title: 'Midnight Drift',
            artistName: 'Daft Punk',
            canonicalTrackId: 'ct-sc-1',
            sources: [],
          }),
        } as any,
        { findOne: jest.fn().mockResolvedValue(null) } as any,
        audioService,
        wsBroadcaster,
        {
          getProvider: jest.fn((p: string) => (p === 'soundcloud' ? { getCapabilities: () => ({ canStream: true }), isEnabled: () => true } : null)),
        } as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { getProvider: jest.fn().mockReturnValue(localProvider), getLocalDiskProvider: jest.fn().mockReturnValue({ getRootDir: () => tmpDir }) } as any,
        hotCacheSvc,
        { downloadAudioToFile: soundcloudDownloadMock } as any,
        undefined,
        { isVaultOnlyMode: jest.fn().mockResolvedValue(false) } as any,
        { getPolicy: jest.fn().mockResolvedValue({ vaultEnabled: false, deezerEnabled: false, soundcloudEnabled: true, youtubeMode: 'off' }) } as any,
        undefined,
        undefined,
        undefined,
        {
          resolveCanonicalTrack: jest.fn().mockResolvedValue({
            canonicalTrackId: 'ct-sc-1',
            playable: true,
            preferredProvider: 'soundcloud',
            preferredExternalId: 'daftpunk/midnight-drift',
            resolvedSource: preResolved,
          }),
        } as any,
      );

      const resolved = await directSvc.resolveTrackForPersonalDirectPlay({
        trackId: 'aaaaaaaa-0000-4000-8000-000000000001',
      });

      expect(soundcloudDownloadMock).toHaveBeenCalledWith(
        'daftpunk/midnight-drift',
        expect.any(String),
        expect.objectContaining({
          preResolved,
          maxBytes: 50 * 1024 * 1024,
        }),
      );
      expect(resolved.timing).toMatchObject({
        cacheHit: false,
        provider: 'soundcloud',
        storageBackend: 'local_disk',
        sizeBytes: fakeM4a.length,
      });
      expect(JSON.stringify(resolved.timing)).not.toContain('SECRET_TOKEN');

      await require('fs').promises.rm(tmpDir, { recursive: true, force: true });
    });

    it('runs Twin syncSmartQueueBuffer asynchronously without blocking Stage B startup and catches async sync errors cleanly', async () => {
      let resolveSlowSync!: () => void;
      const slowSyncStarted = new Promise<void>((res) => {
        resolveSlowSync = res;
      });
      let releaseSync!: () => void;
      const syncBlocker = new Promise<void>((res) => {
        releaseSync = res;
      });

      const mockQueueService: any = {
        syncSmartQueueBuffer: jest.fn().mockImplementation(async () => {
          resolveSlowSync();
          await syncBlocker;
          throw new Error('Transient Deezer timeout');
        }),
        broadcastQueueUpdated: jest.fn(),
      };

      const playbackState: any = {
        roomId,
        trackId: null,
        isPlaying: false,
        status: 'idle',
        basePositionMs: 0,
        streamGeneration: 1,
        revision: 1,
      };
      roomRepo.findOne.mockResolvedValue({
        id: roomId,
        status: RoomStatus.Active,
        hostId,
        ownerId,
        playback: playbackState,
      });
      trackRepo.findOne.mockResolvedValue({
        id: '11111111-2222-4333-8444-555555555555',
        title: 'Fast Twin Track',
        artistName: 'Test Artist',
        durationMs: 180000,
        sources: [{ sourceType: 'local_flac', mediaAsset: { storageKey: '/app/test-data/sine.wav' } }],
      });
      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);

      const nonBlockingSvc = new RoomsPlaybackService(
        roomRepo,
        {
          findOne: jest.fn().mockResolvedValue(playbackState),
          create: jest.fn((x) => x),
          save: jest.fn(async (x) => Object.assign(playbackState, x)),
          update: jest.fn(),
        } as any,
        trackRepo,
        trackSourceRepo,
        audioService,
        wsBroadcaster,
        {
          getProvider: jest.fn().mockReturnValue({
            getCapabilities: () => ({ canStream: true }),
          }),
          getTrackDetails: jest.fn(),
          resolvePlayback: jest.fn(),
        } as any,
        mockQueueService,
      );

      // Must return promptly BEFORE slow sync finishes!
      const result = await nonBlockingSvc.startPlayback(roomId, hostId, {
        trackId: '11111111-2222-4333-8444-555555555555',
        seekPositionMs: 0,
      });
      expect(result.trackId).toBe('11111111-2222-4333-8444-555555555555');
      await slowSyncStarted;
      expect(mockQueueService.syncSmartQueueBuffer).toHaveBeenCalledTimes(1);

      releaseSync();
      await nonBlockingSvc.waitForPreparation(roomId);
      await new Promise((r) => setTimeout(r, 20));
    });
  });
});
