// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playbackService, resetHistoryConfirmationCacheForTests } from '../playback.service';
import { audioEngine } from '../../audio';
import { personalPlaybackApi } from '../../api/personal-playback.api';
import { roomsApi } from '../../api/rooms.api';
import { historyApi } from '../../api/history.api';
import { useAuthStore } from '../../stores/auth.store';
import { useHistoryStore } from '../../stores/history.store';
import { usePlayerStore } from '../../stores/player.store';
import { useQueueStore } from '../../stores/queue.store';
import { useRoomStore } from '../../stores/room.store';
import { roomSocket } from '../../realtime/room-socket';

vi.mock('../../api/personal-playback.api', () => ({
  personalPlaybackApi: {
    startPlayback: vi.fn(),
    pausePlayback: vi.fn(),
    resumePlayback: vi.fn(),
    seekPlayback: vi.fn(),
    stopPlayback: vi.fn(),
    getPlayback: vi.fn(),
  },
}));

vi.mock('../../api/rooms.api', () => ({
  roomsApi: {
    startPlayback: vi.fn(),
    getJamState: vi.fn(),
    getQueue: vi.fn(),
    addQueueItem: vi.fn(),
  },
}));

vi.mock('../../api/history.api', () => ({
  historyApi: {
    getRecentlyPlayed: vi.fn(),
    confirmPlaybackStart: vi.fn(),
  },
}));

vi.mock('../../api/queue.api', () => ({
  queueApi: {
    getSmartSuggestions: vi.fn().mockResolvedValue({ items: [] }),
  },
}));

vi.mock('../../realtime/room-socket', () => ({
  roomSocket: {
    isConnected: vi.fn().mockReturnValue(false),
    isPersonal: vi.fn().mockReturnValue(true),
    getRoomId: vi.fn().mockReturnValue(null),
    getCurrentRoomId: vi.fn().mockReturnValue(null),
    leaveRoom: vi.fn(),
    joinPersonalSession: vi.fn().mockResolvedValue(undefined),
    sendStreamReady: vi.fn(),
    requestResync: vi.fn(),
    onSystemEvent: vi.fn().mockReturnValue(() => {}),
  },
}));

const TRACK_A = {
  id: '11111111-1111-4111-8111-111111111111',
  canonicalTrackId: 'aaaa1111-1111-4111-8111-111111111111',
  title: 'Nightwalk',
  artistName: 'Timecop1983',
  albumTitle: 'Night Drive',
  coverUrl: 'https://cdn.example/nightwalk.jpg',
  durationMs: 210000,
  provider: 'soundcloud',
  externalId: 'sc-111',
};

const TRACK_B = {
  id: '22222222-2222-4222-8222-222222222222',
  canonicalTrackId: 'bbbb2222-2222-4222-8222-222222222222',
  title: 'Daybreak',
  artistName: 'The Midnight',
  albumTitle: 'Days of Thunder',
  coverUrl: 'https://cdn.example/daybreak.jpg',
  durationMs: 185000,
  provider: 'youtube',
  externalId: 'yt-222',
};

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('Recently Played End-to-End Recording & Deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHistoryConfirmationCacheForTests();
    useAuthStore.setState({
      isAuthenticated: true,
      initCompleted: true,
      user: { id: 'user-1', globalRole: 'user', status: 'active' } as any,
    });
    useHistoryStore.getState().reset();
    useQueueStore.getState().clearQueue();
    useQueueStore.setState({ recentlyPlayedIds: [] });
    useRoomStore.setState({ room: null, isJoined: false, playbackState: null } as any);
    usePlayerStore.setState({
      currentTrack: null,
      playbackState: 'idle',
      playbackGeneration: 0,
    });
    vi.spyOn(audioEngine, 'startDirectPlayback').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'stop').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does NOT record history on Play click alone until audio playback actually starts, and updates live without reload', async () => {
    (personalPlaybackApi.startPlayback as any).mockResolvedValue({
      trackId: TRACK_A.id,
      streamGeneration: 4,
      transportMode: 'direct',
      streamUrl: `/api/me/playback/stream?trackId=${TRACK_A.id}&gen=4`,
      track: TRACK_A,
    });
    (historyApi.confirmPlaybackStart as any).mockResolvedValue({
      recorded: true,
      item: {
        id: 'hist-1',
        trackId: TRACK_A.id,
        canonicalTrackId: TRACK_A.canonicalTrackId,
        title: TRACK_A.title,
        artistName: TRACK_A.artistName,
        albumTitle: TRACK_A.albumTitle,
        coverUrl: TRACK_A.coverUrl,
        durationMs: TRACK_A.durationMs,
        provider: TRACK_A.provider,
        externalId: TRACK_A.externalId,
        sourceMode: 'personal',
        roomId: null,
        playedAt: '2026-12-12T12:00:00.000Z',
        isPlayable: true,
      },
    });

    await playbackService.playTrack(TRACK_A);

    // Play click + server stream setup alone must NOT record history prematurely
    expect(historyApi.confirmPlaybackStart).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().items).toHaveLength(0);
    expect(useQueueStore.getState().recentlyPlayedIds).toHaveLength(0);

    // Genuine HTMLAudioElement 'playing' transition occurs
    const clientGen = usePlayerStore.getState().playbackGeneration;
    (audioEngine as any).notifyPlaybackStarted('direct', clientGen);
    await flushMicrotasks();

    expect(historyApi.confirmPlaybackStart).toHaveBeenCalledTimes(1);
    expect(historyApi.confirmPlaybackStart).toHaveBeenCalledWith({
      mode: 'personal',
      streamGeneration: 4,
      trackId: TRACK_A.id,
    });
    expect(useHistoryStore.getState().items).toHaveLength(1);
    expect(useHistoryStore.getState().items[0].title).toBe('Nightwalk');

    // Repeated 'playing' events for the same session must be deduplicated
    (audioEngine as any).notifyPlaybackStarted('direct', clientGen);
    (audioEngine as any).notifyPlaybackStarted('direct', clientGen);
    await flushMicrotasks();

    expect(historyApi.confirmPlaybackStart).toHaveBeenCalledTimes(1);
    expect(useHistoryStore.getState().items).toHaveLength(1);
  });

  it('does NOT record failed playback attempts or manual Add to Queue actions', async () => {
    (personalPlaybackApi.startPlayback as any).mockRejectedValue(
      new Error('Upstream source unavailable'),
    );

    const played = await playbackService.playTrack(TRACK_A);
    expect(played).toBe(false);
    expect(historyApi.confirmPlaybackStart).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().items).toHaveLength(0);

    await playbackService.addToQueue(TRACK_B);
    await flushMicrotasks();

    expect(historyApi.confirmPlaybackStart).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().items).toHaveLength(0);
  });

  it('orders a new playback session newest-first and restores persisted history on reload', async () => {
    useHistoryStore.getState().recordConfirmedItem({
      id: 'hist-b',
      trackId: TRACK_B.id,
      canonicalTrackId: TRACK_B.canonicalTrackId,
      title: TRACK_B.title,
      artistName: TRACK_B.artistName,
      albumTitle: TRACK_B.albumTitle,
      coverUrl: TRACK_B.coverUrl,
      durationMs: TRACK_B.durationMs,
      sourceMode: 'personal',
      playedAt: '2026-12-12T11:55:00.000Z',
    });

    (personalPlaybackApi.startPlayback as any).mockResolvedValue({
      trackId: TRACK_A.id,
      streamGeneration: 7,
      transportMode: 'direct',
      streamUrl: `/api/me/playback/stream?trackId=${TRACK_A.id}&gen=7`,
      track: TRACK_A,
    });
    (historyApi.confirmPlaybackStart as any).mockResolvedValue({
      recorded: true,
      item: {
        id: 'hist-a',
        trackId: TRACK_A.id,
        canonicalTrackId: TRACK_A.canonicalTrackId,
        title: TRACK_A.title,
        artistName: TRACK_A.artistName,
        albumTitle: TRACK_A.albumTitle,
        coverUrl: TRACK_A.coverUrl,
        durationMs: TRACK_A.durationMs,
        sourceMode: 'personal',
        playedAt: '2026-12-12T12:05:00.000Z',
      },
    });

    await playbackService.playTrack(TRACK_A);
    (audioEngine as any).notifyPlaybackStarted(
      'direct',
      usePlayerStore.getState().playbackGeneration,
    );
    await flushMicrotasks();

    expect(useHistoryStore.getState().items.map((i) => i.title)).toEqual([
      'Nightwalk',
      'Daybreak',
    ]);

    // Simulate reload: reset local store and hydrate from GET /api/me/history
    useHistoryStore.getState().reset();
    (historyApi.getRecentlyPlayed as any).mockResolvedValue({
      items: [
        {
          id: 'hist-a',
          trackId: TRACK_A.id,
          canonicalTrackId: TRACK_A.canonicalTrackId,
          title: TRACK_A.title,
          artistName: TRACK_A.artistName,
          albumTitle: TRACK_A.albumTitle,
          coverUrl: TRACK_A.coverUrl,
          durationMs: TRACK_A.durationMs,
          sourceMode: 'personal',
          playedAt: '2026-12-12T12:05:00.000Z',
        },
        {
          id: 'hist-b',
          trackId: TRACK_B.id,
          canonicalTrackId: TRACK_B.canonicalTrackId,
          title: TRACK_B.title,
          artistName: TRACK_B.artistName,
          albumTitle: TRACK_B.albumTitle,
          coverUrl: TRACK_B.coverUrl,
          durationMs: TRACK_B.durationMs,
          sourceMode: 'personal',
          playedAt: '2026-12-12T11:55:00.000Z',
        },
      ],
      total: 2,
    });

    await useHistoryStore.getState().fetchHistory();
    expect(useHistoryStore.getState().items.map((i) => i.title)).toEqual([
      'Nightwalk',
      'Daybreak',
    ]);
  });

  it('records Twin mode playback confirmation and updates live history store', async () => {
    (roomSocket.isConnected as any).mockReturnValue(true);
    (roomSocket.isPersonal as any).mockReturnValue(false);
    (roomSocket.getCurrentRoomId as any).mockReturnValue('room-42');
    (roomsApi.startPlayback as any).mockResolvedValue({});
    useRoomStore.setState({
      room: { id: 'room-42', title: 'Midnight Twin', status: 'active' } as any,
      isJoined: true,
      playbackState: {
        roomId: 'room-42',
        trackId: TRACK_B.id,
        streamGeneration: 14,
        isPlaying: true,
        status: 'playing',
      } as any,
    });
    (historyApi.confirmPlaybackStart as any).mockResolvedValue({
      recorded: true,
      item: {
        id: 'hist-twin-1',
        trackId: TRACK_B.id,
        canonicalTrackId: TRACK_B.canonicalTrackId,
        title: TRACK_B.title,
        artistName: TRACK_B.artistName,
        albumTitle: TRACK_B.albumTitle,
        coverUrl: TRACK_B.coverUrl,
        durationMs: TRACK_B.durationMs,
        sourceMode: 'twin',
        roomId: 'room-42',
        playedAt: '2026-12-12T12:15:00.000Z',
      },
    });

    await playbackService.playTrack(TRACK_B);
    (audioEngine as any).notifyPlaybackStarted(
      'mse',
      usePlayerStore.getState().playbackGeneration,
    );
    await flushMicrotasks();

    expect(historyApi.confirmPlaybackStart).toHaveBeenCalledWith({
      mode: 'twin',
      roomId: 'room-42',
      streamGeneration: 14,
      trackId: TRACK_B.id,
    });
    expect(useHistoryStore.getState().items[0].sourceMode).toBe('twin');
    expect(useHistoryStore.getState().items[0].title).toBe('Daybreak');
  });
});
