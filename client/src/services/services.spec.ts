import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { overlayHistory } from './overlay-history';
import { playbackService } from './playback.service';
import { useRoomStore } from '../stores/room.store';
import { useAuthStore } from '../stores/auth.store';
import { usePlayerStore } from '../stores/player.store';
import { computeKeyboardOpenState } from '../hooks/use-mobile-keyboard';
import { personalPlaybackApi } from '../api/personal-playback.api';
import { roomsApi } from '../api/rooms.api';
import { queueApi } from '../api/queue.api';
import { roomSocket } from '../realtime/room-socket';
import { useQueueStore } from '../stores/queue.store';
import { audioEngine } from '../audio';

describe('OverlayHistoryManager', () => {
  beforeEach(() => {
    overlayHistory.dismissPlayerOverlays();
    while (overlayHistory.dismissTopOverlay()) {
      // clear any leftover stack
    }
  });

  it('pushes and dismisses overlays', () => {
    overlayHistory.pushOverlay('test-modal');
    expect(overlayHistory.hasOverlay('test-modal')).toBe(true);
    expect(overlayHistory.getTopOverlay()).toBe('test-modal');

    overlayHistory.closeOverlay('test-modal');
    expect(overlayHistory.hasOverlay('test-modal')).toBe(false);
  });

  it('dismissPlayerOverlays removes fullplayer, equalizer, and lyrics without removing other overlays', () => {
    overlayHistory.pushOverlay('custom-dialog');
    overlayHistory.pushOverlay('fullplayer');
    overlayHistory.pushOverlay('equalizer');

    expect(overlayHistory.hasOverlay('fullplayer')).toBe(true);
    expect(overlayHistory.hasOverlay('equalizer')).toBe(true);
    expect(overlayHistory.hasOverlay('custom-dialog')).toBe(true);

    overlayHistory.dismissPlayerOverlays();

    expect(overlayHistory.hasOverlay('fullplayer')).toBe(false);
    expect(overlayHistory.hasOverlay('equalizer')).toBe(false);
    expect(overlayHistory.hasOverlay('custom-dialog')).toBe(true);
    expect(overlayHistory.getTopOverlay()).toBe('custom-dialog');
  });

  it('notifies subscribers when player overlays are dismissed', () => {
    const listener = vi.fn();
    const unsubscribe = overlayHistory.subscribe(listener);

    overlayHistory.pushOverlay('fullplayer');
    listener.mockClear();

    overlayHistory.dismissPlayerOverlays();
    expect(listener).toHaveBeenCalledWith(null, []);

    unsubscribe();
  });

  it('skips window.history.back() when closeOverlay is called with skipHistoryBack: true', () => {
    const prevWindow = (globalThis as any).window;
    const backMock = vi.fn();
    (globalThis as any).window = {
      history: { pushState: vi.fn(), back: backMock },
    };
    try {
      overlayHistory.pushOverlay('modal:create-room');
      overlayHistory.closeOverlay('modal:create-room', { skipHistoryBack: true });
      expect(overlayHistory.hasOverlay('modal:create-room')).toBe(false);
      expect(backMock).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });
});

describe('PlaybackContext & Membership Verification', () => {
  const dummyUser: any = {
    id: 'user-alice-1234',
    globalRole: 'user',
    status: 'active',
    profile: { username: 'alice', displayName: 'Alice' },
  };

  const dummyTrack = {
    id: 'track-uuid-5678',
    title: 'Breakeven',
    artistName: 'The Script',
    durationMs: 260000,
  };

  const originalWindow = (globalThis as any).window;

  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: true, user: dummyUser });
    useRoomStore.getState().reset();
    usePlayerStore.getState().reset();
    useQueueStore.getState().clearQueue();
    vi.restoreAllMocks();

    (globalThis as any).window = {
      location: { pathname: '/discover' },
      history: { pushState: vi.fn(), back: vi.fn() },
    };
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  it('defaults to Personal Listening when user is on Discover/Search/Library', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);

    (globalThis as any).window.location.pathname = '/discover';

    const result = await playbackService.playTrack(dummyTrack);
    expect(result).toBe(true);
    expect(startPersonalSpy).toHaveBeenCalledWith(dummyTrack.id);
    expect(startRoomSpy).not.toHaveBeenCalled();
  });

  it('defaults to Personal Listening even if on /rooms/:id when user has NOT confirmed room membership (isJoined: false)', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);

    const testRoomId = 'room-uuid-9999';
    useRoomStore.getState().setRoom({
      id: testRoomId,
      title: 'Cool Room',
      hostId: dummyUser.id,
      ownerId: dummyUser.id,
      status: 'active',
      maxMembers: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    // Route is room URL, but isJoined remains false (unjoined visitor or pending socket)
    (globalThis as any).window.location.pathname = `/rooms/${testRoomId}`;
    expect(useRoomStore.getState().isJoined).toBe(false);

    const result = await playbackService.playTrack(dummyTrack);
    expect(result).toBe(true);
    // Unjoined user must use Personal Listening!
    expect(startPersonalSpy).toHaveBeenCalledWith(dummyTrack.id);
    expect(startRoomSpy).not.toHaveBeenCalled();
  });

  it('activates collaborative Room playback when user is on /rooms/:id and is explicitly joined as Host', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);

    const testRoomId = 'room-uuid-9999';
    useRoomStore.getState().setRoom({
      id: testRoomId,
      title: 'Cool Room',
      hostId: dummyUser.id,
      ownerId: dummyUser.id,
      status: 'active',
      maxMembers: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    // Confirm joined state & socket in room
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(testRoomId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);

    (globalThis as any).window.location.pathname = `/rooms/${testRoomId}`;

    const result = await playbackService.playTrack(dummyTrack);
    expect(result).toBe(true);
    expect(startRoomSpy).toHaveBeenCalledWith(testRoomId, {
      trackId: dummyTrack.id,
      seekPositionMs: 0,
    });
    expect(startPersonalSpy).not.toHaveBeenCalled();
  });

  it('submits external provider playback payload when playing an external track', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    (globalThis as any).window.location.pathname = '/search';

    const externalTrack = {
      id: 'audius:ZlwB7',
      title: 'Instrumental chill',
      artistName: 'iconoschill',
      provider: 'audius',
      externalId: 'ZlwB7',
      durationMs: 138000,
      isPlayable: true,
    };

    const result = await playbackService.playTrack(externalTrack);
    expect(result).toBe(true);
    expect(startPersonalSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'audius',
        externalId: 'ZlwB7',
      }),
    );
  });

  it('rejects unplayable metadata-only external track and shows info toast', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);

    const unplayableTrack = {
      id: 'musicbrainz:rec-001',
      title: 'Metadata Only Track',
      artistName: 'Unknown Band',
      provider: 'musicbrainz',
      externalId: 'rec-001',
      durationMs: 200000,
      isPlayable: false,
    };

    const result = await playbackService.playTrack(unplayableTrack);
    expect(result).toBe(false);
    expect(startPersonalSpy).not.toHaveBeenCalled();
  });

  it('keeps collaborative Room playback active across /discover, /search, and /library until Leave Room', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);
    const addToQueueSpy = vi.spyOn(queueApi, 'addToQueue').mockResolvedValue({ id: 'q-item-1' } as any);
    const leaveRoomApiSpy = vi.spyOn(roomsApi, 'leaveRoom').mockResolvedValue({ left: true, roomId: 'room-uuid-9999' });

    const testRoomId = 'room-uuid-9999';
    useRoomStore.getState().setRoom({
      id: testRoomId,
      title: 'Persistent Room',
      hostId: dummyUser.id,
      ownerId: dummyUser.id,
      status: 'active',
      maxMembers: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(testRoomId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);

    vi.spyOn(audioEngine, 'prepareTransition').mockImplementation(async (_pos, shouldPlay) => {
      usePlayerStore.getState().setPlaybackState(shouldPlay ? 'buffering' : 'paused');
    });

    // First track starts playback immediately at 0 when room is idle
    (globalThis as any).window.location.pathname = '/discover';
    const firstOk = await playbackService.playTrack(dummyTrack);
    expect(firstOk).toBe(true);
    expect(startRoomSpy).toHaveBeenCalledWith(testRoomId, {
      trackId: dummyTrack.id,
      seekPositionMs: 0,
    });
    expect(startPersonalSpy).not.toHaveBeenCalled();

    // Selecting tracks from Search/Library in Twin mode immediately replaces the current track
    for (const route of ['/search', '/library']) {
      (globalThis as any).window.location.pathname = route;
      startRoomSpy.mockClear();
      const playNowOk = await playbackService.playTrack(dummyTrack);
      expect(playNowOk).toBe(true);
      expect(startRoomSpy).toHaveBeenCalledWith(testRoomId, {
        trackId: dummyTrack.id,
        seekPositionMs: 0,
      });
      expect(addToQueueSpy).not.toHaveBeenCalled();
      expect(startPersonalSpy).not.toHaveBeenCalled();
    }

    // Explicit Add to Queue still appends to the room queue without replacing current track
    const explicitQueueOk = await playbackService.addToQueue(dummyTrack, testRoomId);
    expect(explicitQueueOk).toBe(true);
    expect(addToQueueSpy).toHaveBeenCalledWith(
      testRoomId,
      expect.objectContaining({ trackId: dummyTrack.id }),
    );

    // Leave Room cleanly restores Solo Mode
    await playbackService.leaveRoom();
    expect(leaveRoomApiSpy).toHaveBeenCalledWith(testRoomId);
    expect(useRoomStore.getState().room).toBeNull();
    expect(useRoomStore.getState().isJoined).toBe(false);

    (globalThis as any).window.location.pathname = '/discover';
    const soloOk = await playbackService.playTrack(dummyTrack);
    expect(soloOk).toBe(true);
    expect(startPersonalSpy).toHaveBeenCalledWith(dummyTrack.id);
  });

  it('does NOT silently fall back to Solo Mode when Room playback fails and lets listener queue external tracks', async () => {
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    vi.spyOn(roomsApi, 'startPlayback').mockRejectedValue(new Error('YouTube bot verification required'));
    const addToQueueSpy = vi.spyOn(queueApi, 'addToQueue').mockResolvedValue({ id: 'q-ext-1' } as any);

    const testRoomId = 'room-uuid-fail';
    useRoomStore.getState().setRoom({
      id: testRoomId,
      title: 'Host Room',
      hostId: dummyUser.id,
      ownerId: dummyUser.id,
      status: 'active',
      maxMembers: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(testRoomId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);

    (globalThis as any).window.location.pathname = '/search';
    const hostResult = await playbackService.playTrack(dummyTrack);
    expect(hostResult).toBe(false);
    expect(startPersonalSpy).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().playbackState).toBe('error');
    expect(usePlayerStore.getState().playbackError).toContain('YouTube bot verification required');

    // Participant adds external track to queue while Jam has an active track (no Solo fallback)
    useRoomStore.getState().setRoom({
      id: testRoomId,
      title: 'Someone Elses Room',
      hostId: 'other-host-id',
      ownerId: 'other-host-id',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    usePlayerStore.setState({
      currentTrack: { id: dummyTrack.id, trackId: dummyTrack.id, title: dummyTrack.title, artist: 'Artist' },
      playbackState: 'playing',
    });

    const startRoomSpy = vi.spyOn(roomsApi, 'startPlayback').mockResolvedValue({} as any);
    const listenerResult = await playbackService.playTrack({
      id: 'youtube:abc12345678',
      title: 'External Track',
      provider: 'youtube',
      externalId: 'abc12345678',
      isPlayable: true,
    });
    expect(listenerResult).toBe(true);
    expect(startRoomSpy).toHaveBeenCalledWith(
      testRoomId,
      expect.objectContaining({
        provider: 'youtube',
        externalId: 'abc12345678',
        title: 'External Track',
        seekPositionMs: 0,
      }),
    );
    expect(addToQueueSpy).not.toHaveBeenCalled();
    expect(startPersonalSpy).not.toHaveBeenCalled();

    // Explicit addToQueue remains available for Twin listeners
    await playbackService.addToQueue(
      {
        id: 'youtube:abc12345678',
        title: 'External Track',
        provider: 'youtube',
        externalId: 'abc12345678',
        isPlayable: true,
      },
      testRoomId,
    );
    expect(addToQueueSpy).toHaveBeenCalledWith(
      testRoomId,
      expect.objectContaining({
        provider: 'youtube',
        externalId: 'abc12345678',
        title: 'External Track',
      }),
    );

    // When Jam is idle, Guest CAN start playing a track directly
    usePlayerStore.setState({ currentTrack: null, playbackState: 'idle' });
    startRoomSpy.mockClear();
    const guestStartResult = await playbackService.playTrack(dummyTrack);
    expect(guestStartResult).toBe(true);
    expect(startRoomSpy).toHaveBeenCalledWith(testRoomId, {
      trackId: dummyTrack.id,
      seekPositionMs: 0,
    });
    expect(startPersonalSpy).not.toHaveBeenCalled();
  });

  it('createRoomWithHandoff transfers Personal playback, position, and queue cleanly without buffering loop', async () => {
    const prepareSpy = vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined as any);
    const resetSpy = vi.spyOn(audioEngine, 'resetSession').mockImplementation(() => {});
    const joinRoomSpy = vi.spyOn(roomSocket, 'joinRoom').mockResolvedValue(undefined);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([
      {
        id: 'rq-1',
        roomId: 'room-handed-off',
        trackId: 't-next',
        position: 0,
        addedById: dummyUser.id,
        createdAt: new Date().toISOString(),
        track: { id: 't-next', title: 'Next Track', artistName: 'Artist B', durationMs: 180000 } as any,
        addedBy: dummyUser,
      },
    ]);

    usePlayerStore.setState({
      playbackState: 'playing',
      currentTrack: {
        id: 'yt-playing',
        trackId: 'yt-playing',
        title: 'Blank Space',
        artist: 'Taylor Swift',
        durationSec: 231,
        provider: 'youtube',
        externalId: 'e-ORhEE9VVg',
      },
      telemetry: {
        bufferedEndSec: 50,
        currentPlayheadSec: 42.4,
        driftSec: 0,
        bufferHealthRatio: 1,
        activeGeneration: 1,
        engineType: 'mse',
      },
    });
    useQueueStore.getState().setQueue([
      { id: 'yt-playing', title: 'Blank Space', artist: 'Taylor Swift' },
      { id: 't-next', title: 'Next Track', artist: 'Artist B', durationMs: 180000 },
    ], 0);

    const createSpy = vi.spyOn(roomsApi, 'createRoom').mockResolvedValue({
      id: 'room-handed-off',
      title: 'Midnight Jam',
      inviteCode: 'JAM123',
      ownerId: dummyUser.id,
      hostId: dummyUser.id,
      isPrivate: false,
      maxMembers: 20,
      status: 'active',
      emptyTimeoutSec: 300,
      hostGraceSec: 90,
      hostDisconnectedAt: null,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      handoffResult: { status: 'playing', basePositionMs: 42400 },
      playback: {
        roomId: 'room-handed-off',
        trackId: 'db-uuid-blank',
        isPlaying: true,
        basePositionMs: 42400,
        startedAt: new Date().toISOString(),
        playbackRate: 1,
        streamGeneration: 2,
        version: 1,
        updatedAt: new Date().toISOString(),
        track: { id: 'db-uuid-blank', title: 'Blank Space', artistName: 'Taylor Swift', durationMs: 231000 } as any,
      },
    });

    const created = await playbackService.createRoomWithHandoff({ title: 'Midnight Jam' });
    expect(created.id).toBe('room-handed-off');
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Midnight Jam',
        handoff: expect.objectContaining({
          provider: 'youtube',
          externalId: 'e-ORhEE9VVg',
          positionMs: 42400,
          isPlaying: true,
          queue: [expect.objectContaining({ title: 'Next Track' })],
        }),
      }),
    );
    expect(prepareSpy).toHaveBeenCalledWith(42.4, true);
    expect(resetSpy).not.toHaveBeenCalled();
    expect(joinRoomSpy).toHaveBeenCalledWith('room-handed-off', { autoPlay: true, preserveTransition: true });
    expect(useQueueStore.getState().items.some((q) => q.addedByName === 'Alice')).toBe(true);
  });

  it('createRoomWithHandoff handles paused handoff and failed handoff cleanly without leaving buffering state', async () => {
    const resetSpy = vi.spyOn(audioEngine, 'resetSession').mockImplementation(() => {});
    const joinRoomSpy = vi.spyOn(roomSocket, 'joinRoom').mockResolvedValue(undefined);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    usePlayerStore.setState({
      playbackState: 'paused',
      currentTrack: { id: 't-paused', trackId: 't-paused', title: 'Paused Song', artist: 'Artist P' },
      telemetry: {
        bufferedEndSec: 20,
        currentPlayheadSec: 15,
        driftSec: 0,
        bufferHealthRatio: 1,
        activeGeneration: 1,
        engineType: 'mse',
      },
    });

    vi.spyOn(roomsApi, 'createRoom').mockResolvedValueOnce({
      id: 'room-paused',
      title: 'Paused Room',
      handoffResult: { status: 'paused', basePositionMs: 15000 },
    } as any);

    await playbackService.createRoomWithHandoff({ title: 'Paused Room' });
    expect(resetSpy).toHaveBeenCalledWith(false);
    expect(usePlayerStore.getState().playbackState).toBe('paused');
    expect(joinRoomSpy).toHaveBeenCalledWith('room-paused', { autoPlay: false, preserveTransition: true });

    vi.spyOn(roomsApi, 'createRoom').mockResolvedValueOnce({
      id: 'room-err',
      title: 'Err Room',
      handoffResult: { status: 'failed', error: 'Stream error' },
    } as any);
    await playbackService.createRoomWithHandoff({ title: 'Err Room' });
    expect(usePlayerStore.getState().playbackState).toBe('idle');
    expect(joinRoomSpy).toHaveBeenCalledWith('room-err', { autoPlay: false, preserveTransition: true });
  });

  it('enforces private 2-person Jam defaults and cleans up on handleJamTerminated', async () => {
    const createSpy = vi.spyOn(roomsApi, 'createRoom').mockResolvedValueOnce({
      id: 'jam-priv-1',
      title: 'Twin Session',
      isPrivate: true,
      maxMembers: 2,
      handoffResult: { status: 'idle' },
    } as any);
    vi.spyOn(roomSocket, 'joinRoom').mockResolvedValue(undefined);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    await playbackService.createRoomWithHandoff({ isPrivate: false, maxMembers: 20 });
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Twin Session',
        isPrivate: true,
        maxMembers: 2,
      }),
    );

    const stopAudioSpy = vi.spyOn(audioEngine, 'stop').mockImplementation(() => {});
    const leaveSocketSpy = vi.spyOn(roomSocket, 'leaveRoom').mockImplementation(() => {});

    playbackService.handleJamTerminated('Host ended the Jam.');
    expect(leaveSocketSpy).toHaveBeenCalled();
    expect(stopAudioSpy).toHaveBeenCalled();
    expect(useRoomStore.getState().room).toBeNull();
    expect(useRoomStore.getState().isJoined).toBe(false);
  });

  it('rejects stale/duplicate revisions and reconciles REST vs WS snapshots monotonically', async () => {
    const jamId = 'jam-rev-1';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'Sync Jam',
      hostId: 'host-1',
      ownerId: 'host-1',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(audioEngine, 'setTrackMetadata').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'setBasePosition').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'play').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'pause').mockImplementation(() => {});
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    // Revision 5 applied
    const applied5 = playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 5,
      streamGeneration: 3,
      status: 'playing',
      isPlaying: true,
      trackId: 'track-5',
      title: 'Track 5',
      artist: 'Artist 5',
      basePositionMs: 5000,
    });
    expect(applied5).toBe(true);
    expect(useRoomStore.getState().lastRevision).toBe(5);
    expect(useRoomStore.getState().playbackState?.trackId).toBe('track-5');

    // Stale REST/WS snapshot (revision 3) must be rejected without reverting Track 5
    const applied3 = playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 3,
      streamGeneration: 2,
      status: 'paused',
      isPlaying: false,
      trackId: 'track-3',
      title: 'Stale Track 3',
      basePositionMs: 1000,
    });
    expect(applied3).toBe(false);
    expect(useRoomStore.getState().lastRevision).toBe(5);
    expect(useRoomStore.getState().playbackState?.trackId).toBe('track-5');
    expect(usePlayerStore.getState().playbackState).toBe('playing');

    // Stale queue revision 4 ignored; revision 6 accepted
    playbackService.syncRoomQueue({
      roomId: jamId,
      revision: 6,
      queue: [{ id: 'qi-6', roomId: jamId, trackId: 't-6', position: 0, track: { id: 't-6', title: 'Track 6' } as any } as any],
    });
    expect(useRoomStore.getState().lastQueueRevision).toBe(6);
    playbackService.syncRoomQueue({
      roomId: jamId,
      revision: 4,
      queue: [],
    });
    expect(useQueueStore.getState().items.some((i) => i.queueItemId === 'qi-6')).toBe(true);

    // Event for another room is ignored
    const appliedOther = playbackService.applyAuthoritativeJamState({
      jamId: 'other-jam',
      roomId: 'other-jam',
      revision: 99,
      streamGeneration: 9,
      status: 'playing',
      isPlaying: true,
      trackId: 'track-other',
      title: 'Intruder Track',
    });
    expect(appliedOther).toBe(false);
  });

  it('allows Jam Guest to execute Play/Pause, Seek, Next, Previous, and Play-Queued-Item atomically and recovers from 409', async () => {
    const jamId = 'jam-collab-1';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'Collab Jam',
      hostId: 'another-host-user',
      ownerId: 'another-host-user',
      status: 'active',
      maxMembers: 2,
      playback: {
        roomId: jamId,
        trackId: 't-now',
        isPlaying: true,
        status: 'playing',
        basePositionMs: 1000,
        startedAt: new Date().toISOString(),
        playbackRate: 1,
        streamGeneration: 2,
        revision: 4,
        version: 1,
        updatedAt: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    usePlayerStore.setState({
      playbackState: 'playing',
      currentTrack: { id: 't-now', trackId: 't-now', title: 'Now Playing', artist: 'Artist', durationSec: 180 },
    });
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(jamId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);
    vi.spyOn(audioEngine, 'pause').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'setTrackMetadata').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'setBasePosition').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'play').mockResolvedValue(undefined);

    const pauseSpy = vi.spyOn(roomsApi, 'pausePlayback').mockResolvedValue({} as any);
    const seekSpy = vi.spyOn(roomsApi, 'seekPlayback').mockResolvedValue({} as any);
    const skipSpy = vi.spyOn(roomsApi, 'skipPlayback').mockResolvedValue({} as any);
    const prevSpy = vi.spyOn(roomsApi, 'previousPlayback').mockResolvedValue({} as any);
    const playItemSpy = vi.spyOn(roomsApi, 'playQueueItem').mockResolvedValue({} as any);

    await playbackService.togglePlayPause();
    expect(pauseSpy).toHaveBeenCalledWith(jamId, 4);

    expect(await playbackService.seekTo(45)).toBe(true);
    expect(seekSpy).toHaveBeenCalledWith(jamId, 45000, 4);

    expect(await playbackService.playNext()).toBe(true);
    expect(skipSpy).toHaveBeenCalledWith(jamId, 4);

    expect(await playbackService.playPrevious()).toBe(true);
    expect(prevSpy).toHaveBeenCalledWith(jamId, 4);

    expect(
      await playbackService.playRoomQueueItem({
        id: 't-queued',
        queueItemId: 'q-item-99',
        title: 'Queued',
        artist: 'Artist',
      }),
    ).toBe(true);
    expect(playItemSpy).toHaveBeenCalledWith(jamId, 'q-item-99', 4);

    // 409 Conflict resyncs state from GET /rooms/:id/state
    skipSpy.mockRejectedValueOnce({ statusCode: 409, message: 'Stale revision' });
    const getStateSpy = vi.spyOn(roomsApi, 'getJamState').mockResolvedValueOnce({
      jamId,
      roomId: jamId,
      sessionId: jamId,
      revision: 8,
      streamGeneration: 5,
      status: 'paused',
      isPlaying: false,
      trackId: 't-resynced',
      track: { id: 't-resynced', title: 'Resynced Track', artistName: 'Artist R' },
      basePositionMs: 22000,
      positionMs: 22000,
      startedAt: null,
      playbackRate: 1,
      updatedByUserId: 'another-host-user',
      previousTrackCount: 1,
      serverTimestampMs: Date.now(),
      queue: [],
    });

    expect(await playbackService.playNext()).toBe(false);
    expect(getStateSpy).toHaveBeenCalledWith(jamId);
    expect(useRoomStore.getState().lastRevision).toBe(8);
  });

  it('handles two-stage Stage A/B Jam transitions, schedules synchronized start, rejects stale transitions, and keeps Personal playback isolated', async () => {
    const jamId = 'jam-j3-sync-1';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'J3 Jam',
      hostId: 'host-1',
      ownerId: 'host-1',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);
    vi.spyOn(roomSocket, 'getServerNowMs').mockReturnValue(20000);
    vi.spyOn(audioEngine, 'setTrackMetadata');
    const prepJamSpy = vi.spyOn(audioEngine, 'prepareJamTransition').mockResolvedValue(true);
    const scheduleSpy = vi.spyOn(audioEngine, 'scheduleJamStart').mockResolvedValue(true);
    const jamSyncActiveSpy = vi.spyOn(audioEngine, 'setJamModeSyncActive').mockImplementation(() => {});
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    // 1. Stage A announcement ('loading') immediately updates track metadata and prepares MSE cleanly
    const stageAApplied = playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 10,
      streamGeneration: 4,
      transitionId: 'tr-10',
      transitionPhase: 'resolving',
      status: 'loading',
      isPlaying: false,
      trackId: 't-j3',
      title: 'Fast Track',
      artist: 'Artist J3',
      basePositionMs: 0,
      requiredUserIds: ['host-1', 'guest-1'],
      readyUserIds: [],
    });
    expect(stageAApplied).toBe(true);
    expect(usePlayerStore.getState().playbackState).toBe('loading');
    expect(usePlayerStore.getState().currentTrack?.title).toBe('Fast Track');
    expect(prepJamSpy).toHaveBeenCalledWith({
      transitionId: 'tr-10',
      generation: 4,
      basePositionSec: 0,
    });
    expect(scheduleSpy).not.toHaveBeenCalled();

    // 2. Coordinated scheduled start triggers scheduleJamStart with server startAtServerMs
    const playingApplied = playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 12,
      streamGeneration: 4,
      transitionId: 'tr-10',
      transitionPhase: 'scheduled',
      status: 'playing',
      isPlaying: true,
      trackId: 't-j3',
      title: 'Fast Track',
      artist: 'Artist J3',
      basePositionMs: 0,
      startAtServerMs: 20180,
      startedAt: new Date(20180).toISOString(),
    });
    expect(playingApplied).toBe(true);
    expect(scheduleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        transitionId: 'tr-10',
        generation: 4,
        basePositionSec: 0,
        startAtServerMs: 20180,
      }),
    );

    // 3. Stale lower revision/transition is ignored cleanly
    const staleApplied = playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 9,
      streamGeneration: 3,
      transitionId: 'tr-old',
      status: 'playing',
      isPlaying: true,
      trackId: 't-old',
      title: 'Old Track',
      basePositionMs: 0,
    });
    expect(staleApplied).toBe(false);
    expect(usePlayerStore.getState().currentTrack?.title).toBe('Fast Track');

    // 4. Switching to Personal playback disables Jam sync mode cleanly
    await playbackService.leaveRoom();
    const startPersonalSpy = vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined);
    await playbackService.playTrack(dummyTrack);
    expect(startPersonalSpy).toHaveBeenCalled();
    expect(jamSyncActiveSpy).toHaveBeenLastCalledWith(false);
  });

  it('keeps UI paused with isAutoplayBlocked on Guest join/reload NotAllowedError and recovers via resumeBlockedAudio without mutating Host server state', async () => {
    const jamId = 'jam-autoplay-1';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'Mobile Jam',
      hostId: 'host-1',
      ownerId: 'host-1',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(jamId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);
    vi.spyOn(roomSocket, 'getServerNowMs').mockReturnValue(15000);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);
    vi.spyOn(audioEngine, 'setTrackMetadata').mockImplementation(() => {});

    const serverPauseSpy = vi.spyOn(roomsApi, 'pausePlayback').mockResolvedValue({} as any);
    const serverResumeSpy = vi.spyOn(roomsApi, 'resumePlayback').mockResolvedValue({} as any);

    // Simulate NotAllowedError during scheduleJamStart when Guest joins an already-playing Jam
    vi.spyOn(audioEngine, 'scheduleJamStart').mockImplementation(async () => {
      usePlayerStore.getState().setAutoplayBlocked(true);
      usePlayerStore.getState().setPlaybackState('paused');
      return true;
    });
    vi.spyOn(audioEngine, 'isAutoplayBlocked').mockReturnValue(true);
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({ paused: true } as any);

    playbackService.applyAuthoritativeJamState({
      jamId,
      roomId: jamId,
      revision: 15,
      streamGeneration: 3,
      transitionId: 'tr-live-15',
      transitionPhase: 'scheduled',
      status: 'playing',
      isPlaying: true,
      trackId: 'track-live',
      title: 'Live Track',
      artist: 'Artist',
      durationMs: 180000,
      basePositionMs: 2000,
      startAtServerMs: 10000,
      startedAt: new Date(10000).toISOString(),
    });
    await Promise.resolve();

    // Must NEVER show 'playing' or 'error' when blocked
    expect(usePlayerStore.getState().isAutoplayBlocked).toBe(true);
    expect(usePlayerStore.getState().playbackState).toBe('paused');

    // Tapping Play or "Tap to Resume Audio" unlocks locally at computed authoritative position (2 + 5 = 7.0s)
    const unlockSpy = vi.spyOn(audioEngine, 'unlockPlayback').mockImplementation(async () => {
      usePlayerStore.getState().setAutoplayBlocked(false);
      usePlayerStore.getState().setPlaybackState('playing');
      return true;
    });

    await playbackService.togglePlayPause();
    expect(unlockSpy).toHaveBeenCalledWith(7);
    expect(serverPauseSpy).not.toHaveBeenCalled();
    expect(serverResumeSpy).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().isAutoplayBlocked).toBe(false);
    expect(usePlayerStore.getState().playbackState).toBe('playing');
  });

  it('keeps experimental native Jam audio disabled by default and falls back to MSE for external sources', () => {
    const prevLS = (globalThis as any).window.localStorage;
    const store: Record<string, string> = {};
    (globalThis as any).window.localStorage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    };
    try {
      // Disabled by default
      expect(
        audioEngine.tryPrepareNativeJamTransition({
          roomId: 'r-1',
          trackId: 't-1',
          transitionId: 'tr-1',
          generation: 2,
          basePositionSec: 0,
          isExternalSource: false,
        }),
      ).toBe(false);

      // Even when enabled, external/YouTube tracks must fall back to MSE
      store['afterhours_jam_transport'] = 'native-experimental';
      expect(
        audioEngine.tryPrepareNativeJamTransition({
          roomId: 'r-1',
          trackId: 't-yt',
          transitionId: 'tr-2',
          generation: 3,
          basePositionSec: 0,
          isExternalSource: true,
        }),
      ).toBe(false);
    } finally {
      (globalThis as any).window.localStorage = prevLS;
    }
  });

  it('hydrateJoinedJam hydrates active track metadata & duration (no Jam Session fallback) and preserves position across WS join', async () => {
    const jamId = 'jam-hydrate-1';
    const joinSpy = vi.spyOn(roomSocket, 'joinRoom').mockResolvedValue(undefined);
    const setMetaSpy = vi.spyOn(audioEngine, 'setTrackMetadata');
    const clearGateSpy = vi.spyOn(audioEngine, 'clearGenerationGate').mockImplementation(() => {});
    vi.spyOn(audioEngine, 'scheduleJamStart').mockResolvedValue(true);
    vi.spyOn(audioEngine, 'isAutoplayBlocked').mockReturnValue(false);
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({ paused: false } as any);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    vi.spyOn(roomsApi, 'getJamState').mockResolvedValueOnce({
      jamId,
      roomId: jamId,
      sessionId: jamId,
      revision: 4,
      streamGeneration: 2,
      status: 'playing',
      isPlaying: true,
      trackId: 'track-real-1',
      title: 'Midnight City',
      artist: 'M83',
      coverUrl: 'https://cdn.example.com/m83.jpg',
      durationMs: 243000,
      basePositionMs: 18500,
      positionMs: 18500,
      startedAt: new Date().toISOString(),
      startAtServerMs: Date.now(),
      playbackRate: 1,
      updatedByUserId: 'host-1',
      previousTrackCount: 0,
      serverTimestampMs: Date.now(),
      track: {
        id: 'track-real-1',
        title: 'Midnight City',
        artist: 'M83',
        artistName: 'M83',
        coverUrl: 'https://cdn.example.com/m83.jpg',
        durationMs: 243000,
      },
    });

    await playbackService.hydrateJoinedJam({
      id: jamId,
      title: 'Jam Session',
      ownerId: 'host-1',
      hostId: 'host-1',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      playback: {
        roomId: jamId,
        trackId: 'track-real-1',
        isPlaying: true,
        basePositionMs: 18500,
        startedAt: new Date().toISOString(),
        playbackRate: 1,
        streamGeneration: 2,
        version: 1,
        updatedAt: new Date().toISOString(),
      },
    } as any);

    expect(clearGateSpy).toHaveBeenCalled();
    expect(setMetaSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        trackId: 'track-real-1',
        title: 'Midnight City',
        artist: 'M83',
        durationSec: 243,
        isLiveStream: false,
      }),
    );
    expect(usePlayerStore.getState().currentTrack?.title).toBe('Midnight City');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(243);
    expect(usePlayerStore.getState().currentTrack?.isLiveStream).toBe(false);
    expect(joinSpy).toHaveBeenCalledWith(jamId, {
      autoPlay: true,
      preserveTransition: true,
    });
  });

  it('retryJamPlayback recovers locally without restarting Host playback when server Jam is healthy', async () => {
    const jamId = 'jam-retry-1';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'Retry Jam',
      hostId: 'host-1',
      ownerId: 'host-1',
      status: 'active',
      maxMembers: 2,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);
    useRoomStore.getState().setJoined(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(jamId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);
    const resyncSpy = vi.spyOn(roomSocket, 'requestResync').mockReturnValue(true);
    const startPlaybackSpy = vi.spyOn(roomsApi, 'startPlayback');

    usePlayerStore.setState({
      playbackState: 'error',
      playbackError: 'Stream error',
      currentTrack: {
        id: 't-retry',
        trackId: 't-retry',
        title: 'Running Track',
        artist: 'Artist R',
        durationSec: 200,
        isLiveStream: false,
      },
    });

    vi.spyOn(roomsApi, 'getJamState').mockResolvedValueOnce({
      jamId,
      roomId: jamId,
      sessionId: jamId,
      revision: 8,
      streamGeneration: 3,
      status: 'playing',
      isPlaying: true,
      trackId: 't-retry',
      track: {
        id: 't-retry',
        title: 'Running Track',
        artist: 'Artist R',
        artistName: 'Artist R',
        durationMs: 200000,
      },
      title: 'Running Track',
      artist: 'Artist R',
      durationMs: 200000,
      basePositionMs: 40000,
      positionMs: 42000,
      startedAt: new Date().toISOString(),
      startAtServerMs: Date.now() - 2000,
      playbackRate: 1,
      updatedByUserId: 'host-1',
      previousTrackCount: 0,
      serverTimestampMs: Date.now(),
    });
    vi.spyOn(audioEngine, 'scheduleJamStart').mockResolvedValue(true);
    vi.spyOn(audioEngine, 'isAutoplayBlocked').mockReturnValue(false);
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({ paused: false } as any);
    vi.spyOn(queueApi, 'getQueue').mockResolvedValue([]);

    const ok = await playbackService.retryJamPlayback();
    expect(ok).toBe(true);
    expect(resyncSpy).toHaveBeenCalled();
    expect(startPlaybackSpy).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().playbackState).toBe('playing');
  });

  it('keeps Personal queue isolated when Jam addToQueue fails and preserves former-contributor attribution', async () => {
    const jamId = 'jam-j5-iso';
    useRoomStore.getState().setRoom({
      id: jamId,
      title: 'J5 Jam',
      ownerId: 'host-1',
      hostId: 'host-1',
      status: 'active',
      members: [
        { userId: 'host-1', role: 'host', user: { id: 'host-1', profile: { displayName: 'Ben Tennyson', username: 'ben' } } },
        { userId: 'guest-1', role: 'member', user: { id: 'guest-1', profile: { displayName: 'Nobi', username: 'nobi' } } },
      ],
    } as any);
    useRoomStore.getState().setJoined(true);
    useRoomStore.getState().setPlaybackState({
      roomId: jamId,
      revision: 3,
      streamGeneration: 2,
      trackId: 't-cur',
      isPlaying: true,
      status: 'playing',
      title: 'Current Song',
      basePositionMs: 0,
      playbackRate: 1,
      updatedByUserId: 'guest-1',
      previousTrackCount: 0,
      serverTimestampMs: Date.now(),
    });
    useQueueStore.getState().clearQueue();

    const addSpy = vi.spyOn(queueApi, 'addToQueue').mockRejectedValueOnce(new Error('Network offline'));
    const failedOk = await playbackService.addToQueue({ id: 't-x', title: 'Track X' } as any);
    expect(failedOk).toBe(false);
    expect(addSpy).toHaveBeenCalledWith(jamId, expect.objectContaining({ trackId: 't-x' }));
    // Must NEVER leak into Personal queue on failure while joined in a Jam
    expect(useQueueStore.getState().items).toHaveLength(0);

    // Syncing queue attributes current track to updatedByUserId ('Nobi') and preserves former contributor fallback
    usePlayerStore.getState().setCurrentTrack({ id: 't-cur', trackId: 't-cur', title: 'Current Song', artist: 'Artist' });
    playbackService.syncRoomQueue({
      roomId: jamId,
      revision: 4,
      queue: [
        { id: 'qi-1', roomId: jamId, trackId: 't-1', position: 0, addedById: null, addedBy: null, track: { id: 't-1', title: 'Legacy Song' } as any } as any,
        { id: 'qi-2', roomId: jamId, trackId: 't-2', position: 1, addedById: 'guest-1', addedBy: { id: 'guest-1', profile: { displayName: 'Nobi', username: 'nobi' } } as any, track: { id: 't-2', title: 'Nobi Song' } as any } as any,
      ],
    });
    const synced = useQueueStore.getState().items;
    expect(synced[0].addedByName).toBe('Nobi');
    expect(synced[1].addedByName).toBe('Former participant');
    expect(synced[2].addedByName).toBe('Nobi');
  });

  it('recovers from 409 Conflict during reorderRoomQueueItem and ignores stale unrevisioned REST reorder responses', async () => {
    const jamId = 'jam-j5-reorder';
    useRoomStore.getState().setRoom({ id: jamId, title: 'J5', ownerId: 'host-1', hostId: 'host-1', status: 'active', members: [] } as any);
    useRoomStore.getState().setJoined(true);
    useRoomStore.getState().acceptQueueRevision(5, true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'getCurrentRoomId').mockReturnValue(jamId);
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(false);

    // Case 1: WS advances revision to 6 while REST reorder is in flight -> REST result must NOT overwrite newer state
    vi.spyOn(queueApi, 'reorderQueue').mockImplementationOnce(async () => {
      useRoomStore.getState().acceptQueueRevision(6, true);
      playbackService.syncRoomQueue({
        roomId: jamId,
        revision: 6,
        queue: [{ id: 'qi-ws', roomId: jamId, trackId: 't-ws', position: 0, track: { id: 't-ws', title: 'Newer WS' } as any } as any],
      });
      return [{ id: 'qi-stale', roomId: jamId, trackId: 't-stale', position: 0, track: { id: 't-stale', title: 'Stale REST' } as any } as any];
    });
    const ok1 = await playbackService.reorderRoomQueueItem({ id: 't-1', queueItemId: 'qi-1', title: 'T1', artist: 'A' }, 0);
    expect(ok1).toBe(true);
    expect(useQueueStore.getState().items.some((q) => q.queueItemId === 'qi-ws')).toBe(true);
    expect(useQueueStore.getState().items.some((q) => q.queueItemId === 'qi-stale')).toBe(false);

    // Case 2: 409 Conflict triggers getJamState resync
    vi.spyOn(queueApi, 'reorderQueue').mockRejectedValueOnce({ statusCode: 409 });
    const stateSpy = vi.spyOn(roomsApi, 'getJamState').mockResolvedValueOnce({
      roomId: jamId, jamId, revision: 7, streamGeneration: 2, trackId: null, isPlaying: false, status: 'idle',
      basePositionMs: 0, startedAt: null, playbackRate: 1, updatedByUserId: 'host-1', previousTrackCount: 0,
      serverTimestampMs: Date.now(), queue: [],
    } as any);
    const ok2 = await playbackService.reorderRoomQueueItem({ id: 't-1', queueItemId: 'qi-1', title: 'T1', artist: 'A' }, 1);
    expect(ok2).toBe(false);
    expect(stateSpy).toHaveBeenCalledWith(jamId);
  });
});

describe('Mobile Keyboard Detection', () => {
  it('opens on mobile visualViewport shrink or focused input and restores on close or desktop', () => {
    expect(
      computeKeyboardOpenState({
        innerWidth: 390,
        baselineHeight: 844,
        visualHeight: 520,
        hasFocusedInput: true,
      }),
    ).toBe(true);

    expect(
      computeKeyboardOpenState({
        innerWidth: 390,
        baselineHeight: 844,
        visualHeight: 844,
        hasFocusedInput: false,
      }),
    ).toBe(false);

    expect(
      computeKeyboardOpenState({
        innerWidth: 1280,
        baselineHeight: 800,
        visualHeight: 500,
        hasFocusedInput: true,
      }),
    ).toBe(false);
  });
});
