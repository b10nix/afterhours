import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { playbackService } from '../services/playback.service';
import { audioEngine } from './audio-engine';
import { MsePlayer } from './mse-player';
import { personalPlaybackApi } from '../api/personal-playback.api';
import { roomsApi } from '../api/rooms.api';
import { queueApi } from '../api/queue.api';
import { roomSocket } from '../realtime/room-socket';
import { useAuthStore } from '../stores/auth.store';
import { useRoomStore } from '../stores/room.store';
import { usePlayerStore } from '../stores/player.store';
import { useQueueStore } from '../stores/queue.store';
import { AudioFrameFlags } from '../types/ws.types';

function createMockAudioElement() {
  const listeners: Record<string, Array<(ev?: any) => void>> = {};
  const audio: any = {
    id: '',
    src: '',
    preload: 'auto',
    autoplay: false,
    paused: true,
    muted: false,
    volume: 1,
    currentTime: 0,
    duration: 180,
    readyState: 4,
    playbackRate: 1,
    disableRemotePlayback: false,
    style: {},
    buffered: {
      length: 1,
      start: () => 0,
      end: () => 30,
    },
    load: vi.fn(),
    pause: vi.fn(() => {
      audio.paused = true;
    }),
    play: vi.fn(async () => {
      audio.paused = false;
      listeners['playing']?.forEach((cb) => cb());
    }),
    removeAttribute: vi.fn((attr: string) => {
      if (attr === 'src') audio.src = '';
    }),
    addEventListener: vi.fn((ev: string, cb: (ev?: any) => void) => {
      listeners[ev] = listeners[ev] || [];
      listeners[ev].push(cb);
    }),
    removeEventListener: vi.fn((ev: string, cb: (ev?: any) => void) => {
      if (listeners[ev]) {
        listeners[ev] = listeners[ev].filter((fn) => fn !== cb);
      }
    }),
    emit: (ev: string, payload?: any) => {
      listeners[ev]?.forEach((cb) => cb(payload));
    },
  };
  return audio;
}

describe('M8.4 Playback Architecture — Personal Direct Play, Seamless Twin Cutover & Immediate Twin Play', () => {
  const originalAudio = (globalThis as any).Audio;
  const originalWindow = (globalThis as any).window;

  const testUser: any = {
    id: 'user-m84-1',
    globalRole: 'user',
    status: 'active',
    profile: { username: 'm84user', displayName: 'M84 User' },
  };

  const trackOne = {
    id: 'track-m84-1',
    title: 'Direct Horizon',
    artistName: 'Afterhours Artist',
    durationMs: 210000,
  };

  const trackTwo = {
    id: 'track-m84-2',
    title: 'Immediate Twin Switch',
    artistName: 'Afterhours Artist',
    durationMs: 195000,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({ isAuthenticated: true, user: testUser });
    useRoomStore.getState().reset();
    usePlayerStore.getState().reset();
    useQueueStore.getState().clearQueue();
    (globalThis as any).Audio = vi.fn(() => createMockAudioElement());
    (globalThis as any).window = {
      location: { pathname: '/discover' },
    };
  });

  afterEach(() => {
    audioEngine.abortSeamlessTwinStaging('test_cleanup');
    audioEngine.stopDirectPlayback();
    (globalThis as any).Audio = originalAudio;
    (globalThis as any).window = originalWindow;
  });

  it('uses DirectAudioPlayer for Personal Playback without opening a Personal WebSocket stream, and seeks natively via seekDirect', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({
      userId: testUser.id,
      trackId: trackOne.id,
      trackTitle: trackOne.title,
      trackArtist: trackOne.artistName,
      durationMs: trackOne.durationMs,
      streamGeneration: 1,
      isPlaying: true,
      basePositionMs: 0,
      transportMode: 'direct',
      streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=1',
      mimeType: 'audio/mp4',
      fileSizeBytes: 3_500_000,
      storageBackend: 'r2',
    } as any);
    const joinPersonalWsSpy = vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue();
    const seekApiSpy = vi.spyOn(personalPlaybackApi, 'seekPlayback').mockResolvedValue({} as any);
    const seekDirectSpy = vi.spyOn(audioEngine, 'seekDirect');

    const ok = await playbackService.playTrack(trackOne);
    expect(ok).toBe(true);
    expect(startPersonalSpy).toHaveBeenCalledTimes(1);
    expect(joinPersonalWsSpy).not.toHaveBeenCalled();
    expect(audioEngine.isUsingDirectPersonalTransport()).toBe(true);
    expect(usePlayerStore.getState().telemetry.engineType).toBe('direct');

    const seekOk = await playbackService.seekTo(45);
    expect(seekOk).toBe(true);
    expect(seekDirectSpy).toHaveBeenCalledWith(45);
    expect(seekApiSpy).toHaveBeenCalledWith(45000);
    expect(joinPersonalWsSpy).not.toHaveBeenCalled();
  });

  it('keeps Personal Direct Play audible while Twin prepares, commits cutover only on playable media readiness, and aborts cleanly on failure', async () => {
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({
      userId: testUser.id,
      trackId: trackOne.id,
      trackTitle: trackOne.title,
      trackArtist: trackOne.artistName,
      durationMs: trackOne.durationMs,
      streamGeneration: 1,
      isPlaying: true,
      basePositionMs: 12000,
      transportMode: 'direct',
      streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=1',
      mimeType: 'audio/mp4',
      fileSizeBytes: 3_500_000,
      storageBackend: 'r2',
    } as any);

    await playbackService.playTrack(trackOne);
    expect(audioEngine.isUsingDirectPersonalTransport()).toBe(true);

    const stopDirectSpy = vi.spyOn(audioEngine, 'stopDirectPlayback');
    const stopPersonalApiSpy = vi.spyOn(personalPlaybackApi, 'stopPlayback').mockResolvedValue({} as any);
    const initializeSpy = vi.spyOn(audioEngine, 'initialize').mockResolvedValue(undefined);
    const mseMuteSpy = vi.spyOn((audioEngine as any).msePlayer, 'setMuted');

    // Mock createRoom failing -> Personal playback remains active and is never stopped
    const createRoomSpy = vi
      .spyOn(roomsApi, 'createRoom')
      .mockRejectedValueOnce(new Error('Room server unreachable'));

    await expect(playbackService.createRoomWithHandoff({ title: 'Late Night Twin' })).rejects.toThrow(
      'Room server unreachable',
    );
    expect(createRoomSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        handoff: expect.objectContaining({
          deferPersonalStop: true,
        }),
      }),
    );
    expect(audioEngine.isStagingTwinFromPersonal()).toBe(false);
    expect(audioEngine.isUsingDirectPersonalTransport()).toBe(true);
    expect(stopDirectSpy).not.toHaveBeenCalled();
    expect(stopPersonalApiSpy).not.toHaveBeenCalled();

    // Now test successful cutover via onBeforeScheduledStart
    const msePlayer = (audioEngine as any).msePlayer as MsePlayer;
    const onCommitted = vi.fn();
    const started = audioEngine.beginSeamlessTwinStaging({ onCommitted });
    expect(started).toBe(true);
    expect(audioEngine.isStagingTwinFromPersonal()).toBe(true);
    expect(mseMuteSpy).toHaveBeenCalledWith(true);

    // Before scheduled start executes, Personal Direct Play is still running
    expect(audioEngine.isUsingDirectPersonalTransport()).toBe(true);
    expect(onCommitted).not.toHaveBeenCalled();

    // Simulate MSE reaching playable media and triggering onBeforeScheduledStart right inside safePlayAudio
    const mockMseAudio = createMockAudioElement();
    (msePlayer as any).audio = mockMseAudio;
    (msePlayer as any).hasInitSegment = true;
    (msePlayer as any).hasAppendedMedia = true;
    const mockSb: any = {
      updating: false,
      buffered: { length: 1, start: () => 12, end: () => 13.0 },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (msePlayer as any).sb = mockSb;
    (msePlayer as any).bufferManager.setSourceBuffer(mockSb);
    await (msePlayer as any).safePlayAudio(1);

    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(audioEngine.isStagingTwinFromPersonal()).toBe(false);
    expect(audioEngine.isUsingDirectPersonalTransport()).toBe(false);
    // Unmutes MSE synchronously on cutover
    expect(mseMuteSpy).toHaveBeenCalledWith(false);
    initializeSpy.mockRestore();
  });

  it('delays MsePlayer scheduled playback and onBeforeScheduledStart until buffered runway satisfies playable readiness', async () => {
    const onBeforeScheduledStart = vi.fn();
    const player = new MsePlayer({ onBeforeScheduledStart });
    const listeners: Record<string, Function[]> = {};
    let bufferedEnd = 0;
    let bufferedLen = 0;

    const mockAudio = createMockAudioElement();
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: {
        get length() {
          return bufferedLen;
        },
        start: () => 0,
        end: () => bufferedEnd,
      },
      abort: vi.fn(),
      remove: vi.fn(() => {
        bufferedLen = 0;
        (mockSb as any).updating = true;
      }),
      appendBuffer: vi.fn(() => {
        bufferedLen = 1;
        (mockSb as any).updating = true;
      }),
      addEventListener: vi.fn((ev: string, cb: Function) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    (player as any).engineType = 'mse';
    vi.spyOn(player as any, 'setupMediaSource').mockImplementation(async () => {
      (player as any).sb = mockSb;
      (player as any).bufferManager.setSourceBuffer(mockSb);
    });

    await player.initialize(mockAudio);
    player.prepareJamTransition({ transitionId: 'tr-cutover', generation: 3, basePositionSec: 0 });
    (mockSb as any).updating = false;
    listeners['updateend']?.forEach((cb) => cb());
    await Promise.resolve();

    player.pushAudioFrame({
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      roomId: 'room-cutover',
      streamGeneration: 3,
      sequenceNumber: 0,
      payloadLength: 4,
      payload: new Uint8Array([1, 2, 3, 4]),
    });
    (mockSb as any).updating = false;
    listeners['updateend']?.forEach((cb) => cb());

    // Push 1 tiny fragment -> still below min ready threshold, cutover must NOT commit yet
    bufferedEnd = 0.2;
    player.pushAudioFrame({
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'room-cutover',
      streamGeneration: 3,
      sequenceNumber: 1,
      payloadLength: 4,
      payload: new Uint8Array([5, 6, 7, 8]),
    });
    (mockSb as any).updating = false;
    listeners['updateend']?.forEach((cb) => cb());
    expect(onBeforeScheduledStart).not.toHaveBeenCalled();

    // Push enough playable media and commit scheduled start directly -> onBeforeScheduledStart fires cleanly once
    bufferedEnd = 0.8;
    await (player as any).safePlayAudio(3);
    expect(onBeforeScheduledStart).toHaveBeenCalledTimes(1);
    expect(mockAudio.play).toHaveBeenCalledTimes(1);
  });

  it('plays clicked tracks immediately at position 0 in Twin mode instead of queueing, and resyncs on 409 Conflict', async () => {
    const roomId = 'room-twin-playnow';
    useRoomStore.setState({
      room: { id: roomId, title: 'Twin Room', ownerId: testUser.id, hostId: testUser.id } as any,
      members: [{ id: 'm-1', roomId, userId: testUser.id, role: 'owner', status: 'active' } as any],
      isJoined: true,
    });
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(roomId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);
    usePlayerStore.setState({
      currentTrack: trackOne as any,
      playbackState: 'playing',
      playbackGeneration: 1,
    });
    useQueueStore.getState().setQueue([
      { id: 'q-1', position: 0, title: 'Queued Track', artistName: 'Q', durationMs: 180000 } as any,
    ]);

    const addToQueueSpy = vi.spyOn(queueApi, 'addToQueue').mockResolvedValue({} as any);
    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({
      roomId,
      trackId: trackTwo.id,
      trackTitle: trackTwo.title,
      trackArtist: trackTwo.artistName,
      durationMs: trackTwo.durationMs,
      isPlaying: true,
      basePositionMs: 0,
      streamGeneration: 2,
      track: {
        id: trackTwo.id,
        title: trackTwo.title,
        artistName: trackTwo.artistName,
        durationMs: trackTwo.durationMs,
        provider: 'youtube',
        externalId: 'yt-immediate-2',
      },
    } as any);

    const ok = await playbackService.playTrack(trackTwo);
    expect(ok).toBe(true);
    expect(startRoomSpy).toHaveBeenCalledWith(roomId, {
      trackId: trackTwo.id,
      seekPositionMs: 0,
    });
    expect(addToQueueSpy).not.toHaveBeenCalled();
    // Queue remains intact until explicit add/consume
    expect(useQueueStore.getState().items).toHaveLength(1);

    // Verify 409 Conflict triggers state resync
    vi.spyOn(audioEngine, 'play').mockResolvedValue(undefined);
    const conflictErr: any = new Error('Playback conflict');
    conflictErr.statusCode = 409;
    startRoomSpy.mockRejectedValueOnce(conflictErr);
    const getJamStateSpy = vi.spyOn(roomsApi, 'getJamState').mockResolvedValue({
      roomId,
      trackId: trackTwo.id,
      isPlaying: true,
      basePositionMs: 1500,
      streamGeneration: 3,
      revision: 4,
    } as any);

    const conflictResult = await playbackService.playTrack(trackTwo);
    expect(conflictResult).toBe(false);
    expect(getJamStateSpy).toHaveBeenCalledWith(roomId);
  });

  it('uses DirectAudioPlayer for cold Personal resume and cold seek when backend returns transportMode=direct (zero WS)', async () => {
    useRoomStore.getState().reset();
    usePlayerStore.setState({
      currentTrack: {
        id: trackOne.id,
        trackId: trackOne.id,
        title: trackOne.title,
        artist: trackOne.artistName,
        durationSec: 210,
      },
      playbackState: 'paused',
      playbackGeneration: 4,
    });

    const joinPersonalWsSpy = vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue();
    const prepareTransitionSpy = vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);
    const startDirectSpy = vi.spyOn(audioEngine, 'startDirectPlayback');

    vi.spyOn(personalPlaybackApi, 'resumePlayback').mockResolvedValueOnce({
      userId: testUser.id,
      trackId: trackOne.id,
      trackTitle: trackOne.title,
      trackArtist: trackOne.artistName,
      durationMs: trackOne.durationMs,
      streamGeneration: 7,
      isPlaying: true,
      basePositionMs: 42_000,
      transportMode: 'direct',
      streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=7',
    } as any);

    await playbackService.togglePlayPause();
    expect(joinPersonalWsSpy).not.toHaveBeenCalled();
    expect(prepareTransitionSpy).not.toHaveBeenCalled();
    expect(startDirectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=7',
        startPositionSec: 42,
      }),
    );

    // Cold seek before direct flag is set also switches cleanly to DirectAudioPlayer without MSE/WS
    audioEngine.stopDirectPlayback();
    vi.spyOn(personalPlaybackApi, 'seekPlayback').mockResolvedValueOnce({
      userId: testUser.id,
      trackId: trackOne.id,
      streamGeneration: 8,
      isPlaying: true,
      basePositionMs: 85_000,
      transportMode: 'direct',
      streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=8',
    } as any);

    const seekOk = await playbackService.seekTo(85);
    expect(seekOk).toBe(true);
    expect(joinPersonalWsSpy).not.toHaveBeenCalled();
    expect(startDirectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        streamUrl: '/api/me/playback/stream?trackId=track-m84-1&gen=8',
        startPositionSec: 85,
      }),
    );
  });

  it('propagates server-returned canonical track UUID in Personal Direct Play BEFORE invoking refreshPersonalSmartQueue', async () => {
    const extTrack = {
      id: 'deezer:3135556',
      provider: 'deezer',
      externalId: '3135556',
      title: 'Harder Better Faster Stronger',
      artistName: 'Daft Punk',
      durationMs: 224000,
    };
    const canonicalUuid = '550e8400-e29b-41d4-a716-446655440099';
    let capturedStoreIdAtSmartCall: string | undefined;

    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValueOnce({
      userId: testUser.id,
      trackId: canonicalUuid,
      track: {
        id: canonicalUuid,
        title: extTrack.title,
        artistName: extTrack.artistName,
        durationMs: extTrack.durationMs,
      },
      streamGeneration: 2,
      isPlaying: true,
      basePositionMs: 0,
      transportMode: 'direct',
      streamUrl: `/api/me/playback/stream?trackId=${canonicalUuid}&gen=2`,
    } as any);

    const smartSpy = vi.spyOn(queueApi, 'getPersonalSmartSuggestions').mockImplementation(async () => {
      capturedStoreIdAtSmartCall = usePlayerStore.getState().currentTrack?.id;
      return {
        candidates: [
          {
            track: {
              id: '660e8400-e29b-41d4-a716-446655440001',
              title: 'Digital Love',
              artistName: 'Daft Punk',
              durationMs: 301000,
            } as any,
            reason: 'Recommended · Artist radio',
          },
        ],
      };
    });

    const ok = await playbackService.playTrack(extTrack as any);
    expect(ok).toBe(true);
    await new Promise((r) => setTimeout(r, 15));

    expect(smartSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        currentTrackId: canonicalUuid,
        seedArtist: 'Daft Punk',
        seedTitle: 'Harder Better Faster Stronger',
      }),
    );
    expect(capturedStoreIdAtSmartCall).toBe(canonicalUuid);
    expect(useQueueStore.getState().items.some((i) => i.origin === 'smart' && i.title === 'Digital Love')).toBe(true);
  });

  it('in Twin Mode executes Play Now (roomsApi.startPlayback seek=0) for Search/Album/Artist/Discover/Library tracks while keeping Add to Queue and Play Queue Item separate', async () => {
    const roomId = 'room-twin-playnow';
    useRoomStore.setState({
      room: {
        id: roomId,
        title: 'Night Drive Twin',
        inviteCode: 'TEST-TWIN',
        status: 'active',
        hostId: testUser.id,
        ownerId: testUser.id,
        playback: {
          roomId,
          trackId: trackOne.id,
          isPlaying: true,
          basePositionMs: 12000,
          streamGeneration: 2,
          revision: 5,
        },
      } as any,
      members: [{ id: 'm-1', roomId, userId: testUser.id, role: 'owner', status: 'active' } as any],
      isJoined: true,
    });
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(roomId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);

    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);
    const addQueueSpy = vi.spyOn(queueApi, 'addToQueue').mockResolvedValue({} as any);
    const playQueueItemSpy = vi.spyOn(roomsApi, 'playQueueItem').mockResolvedValue({} as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    const sources = [
      { id: 'soundcloud:sc-1', provider: 'soundcloud', externalId: 'sc-1', title: 'Search Track', artistName: 'A1', durationMs: 200000 },
      { id: 'deezer:100', provider: 'deezer', externalId: '100', title: 'Album Track', artistName: 'A2', durationMs: 210000 },
      { id: 'deezer:101', provider: 'deezer', externalId: '101', title: 'Artist Top Track', artistName: 'A3', durationMs: 195000 },
      { id: 'discover-uuid-1', title: 'Discover Track', artistName: 'A4', durationMs: 185000 },
      { id: 'lib-uuid-1', title: 'Playlist Track', artistName: 'A5', durationMs: 225000 },
    ];

    for (const src of sources) {
      const ok = await playbackService.playTrack(src as any);
      expect(ok).toBe(true);
    }

    expect(startRoomSpy).toHaveBeenCalledTimes(sources.length);
    for (const call of startRoomSpy.mock.calls) {
      expect(call[0]).toBe(roomId);
      expect(call[1]).toEqual(expect.objectContaining({ seekPositionMs: 0 }));
    }
    expect(addQueueSpy).not.toHaveBeenCalled();

    // Explicit Add to Queue stays separate
    await playbackService.addToQueue(trackTwo as any);
    expect(addQueueSpy).toHaveBeenCalledTimes(1);

    // Queue item click uses playQueueItem
    await playbackService.playRoomQueueItem({
      id: 'q-track-1',
      queueItemId: 'qi-1',
      title: 'Queued Song',
      artist: 'A6',
    });
    expect(playQueueItemSpy).toHaveBeenCalledWith(roomId, 'qi-1', undefined);
  });
});
