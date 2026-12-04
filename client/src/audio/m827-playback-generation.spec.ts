// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { useQueueStore } from '../stores/queue.store';
import { useAuthStore } from '../stores/auth.store';
import { MsePlayer } from './mse-player';
import { NativeJamAudioPlayer } from './native-jam-audio';
import { audioEngine } from './audio-engine';
import { playbackService } from '../services/playback.service';
import { ProgressBar } from '../components/player/ProgressBar';
import { personalPlaybackApi } from '../api/personal-playback.api';
import { roomsApi } from '../api/rooms.api';
import { catalogApi } from '../api/catalog.api';
import { roomSocket } from '../realtime/room-socket';
import { RootLayout } from '../components/layout/RootLayout';
import { MemoryRouter } from 'react-router-dom';
import { WsEvent } from '../types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function createMockAudioElement() {
  const listeners = new Map<string, Array<(e?: any) => void>>();
  let _duration = NaN;
  const audio: any = {
    id: 'afterhours-audio',
    currentTime: 0,
    paused: true,
    volume: 1,
    muted: false,
    readyState: 4,
    playbackRate: 1,
    autoplay: false,
    disableRemotePlayback: true,
    style: {},
    dataset: {},
    buffered: { length: 0, start: () => 0, end: () => 0 },
    get duration() {
      return _duration;
    },
    set duration(val: number) {
      _duration = val;
    },
    pause: vi.fn(() => {
      audio.paused = true;
    }),
    play: vi.fn(() => {
      audio.paused = false;
      return Promise.resolve();
    }),
    addEventListener: vi.fn((event: string, cb: (e?: any) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    }),
    removeEventListener: vi.fn(),
    dispatch(event: string) {
      for (const cb of listeners.get(event) ?? []) {
        cb({ type: event });
      }
    },
  };
  return audio;
}

describe('M8.2.7 Objective A — Single Source of Truth & Client Playback Generation ID', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    useQueueStore.getState().clearQueue();
    useAuthStore.setState({
      isAuthenticated: true,
      initCompleted: true,
      user: { id: 'user-1', username: 'listener' } as any,
    });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('1. creates a new client playbackGeneration on new track switch, clears position/buffered/duration/seeking immediately, and preserves ProgressBar reset', async () => {
    const store = usePlayerStore.getState() as any;
    expect(typeof store.playbackGeneration).toBe('number');
    expect(typeof store.beginTrackSelection).toBe('function');

    act(() => {
      root.render(React.createElement(ProgressBar));
    });

    // Track A active at 01:20 / 03:40 with 95s buffered and isSeeking=true
    let genA = 0;
    act(() => {
      genA = store.beginTrackSelection(
        { id: 'track-a', trackId: 'track-a', title: 'Track A', artist: 'Artist A', durationSec: 220 },
        { playbackState: 'playing' },
      );
      (usePlayerStore.getState() as any).setSeeking?.(true, genA);
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 80,
        bufferedEndSec: 95,
        bufferedRanges: [[0, 95]],
        driftSec: 0.2,
        bufferHealthRatio: 1,
      } as any);
    });

    expect(container.textContent).toContain('01:20');
    expect(container.textContent).toContain('03:40');

    // Switch to Track B whose duration is NOT yet known
    let genB = 0;
    act(() => {
      genB = (usePlayerStore.getState() as any).beginTrackSelection(
        { id: 'track-b', trackId: 'track-b', title: 'Track B', artist: 'Artist B', durationSec: undefined },
        { playbackState: 'loading' },
      );
    });

    expect(genB).toBeGreaterThan(genA);
    const afterB = usePlayerStore.getState() as any;
    expect(afterB.currentTrack?.id).toBe('track-b');
    expect(afterB.currentTrack?.durationSec).toBeUndefined();
    expect(afterB.telemetry.currentPlayheadSec).toBe(0);
    expect(afterB.telemetry.bufferedEndSec).toBe(0);
    expect(afterB.telemetry.bufferedRanges).toEqual([]);
    expect(afterB.isSeeking).toBe(false);

    expect(container.textContent).toContain('00:00');
    expect(container.textContent).toContain('--:--');
    expect(container.textContent).not.toContain('01:20');
    expect(container.textContent).not.toContain('03:40');
    expect((container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width).toBe('0%');
    expect(container.querySelector('[data-testid="progress-buffered-bar"]')).toBeNull();
  });

  it('2. keeps same playbackGeneration on pause, resume, seek, and background canonical fallback, while incrementing on intentional new track', async () => {
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    vi.spyOn(personalPlaybackApi, 'pausePlayback').mockResolvedValue({} as any);
    vi.spyOn(personalPlaybackApi, 'resumePlayback').mockResolvedValue({} as any);
    vi.spyOn(personalPlaybackApi, 'seekPlayback').mockResolvedValue({} as any);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    await playbackService.playTrack({
      id: 'track-1',
      canonicalTrackId: 'canon-1',
      title: 'Song One',
      artistName: 'Artist',
      durationSec: 200,
    });
    const gen1 = (usePlayerStore.getState() as any).playbackGeneration as number;
    expect(gen1).toBeGreaterThan(0);

    // Pause keeps same generation
    usePlayerStore.getState().setPlaybackState('playing');
    await playbackService.togglePlayPause();
    expect((usePlayerStore.getState() as any).playbackGeneration).toBe(gen1);

    // Resume keeps same generation
    await playbackService.togglePlayPause();
    expect((usePlayerStore.getState() as any).playbackGeneration).toBe(gen1);

    // Seek keeps same generation
    await playbackService.seekTo(45);
    expect((usePlayerStore.getState() as any).playbackGeneration).toBe(gen1);

    // Background fallback resolution for the SAME canonical track keeps same generation
    (usePlayerStore.getState() as any).beginTrackSelection(
      {
        id: 'yt:abc123',
        trackId: 'yt:abc123',
        canonicalTrackId: 'canon-1',
        title: 'Song One',
        artist: 'Artist',
      },
      { canonicalFallback: true },
    );
    expect((usePlayerStore.getState() as any).playbackGeneration).toBe(gen1);

    // Selecting a new track increments generation
    await playbackService.playTrack({
      id: 'track-2',
      canonicalTrackId: 'canon-2',
      title: 'Song Two',
      artistName: 'Artist',
      durationSec: 210,
    });
    expect((usePlayerStore.getState() as any).playbackGeneration).toBeGreaterThan(gen1);
  });

  it('3-6. rejects stale HTMLMediaElement timeupdate, durationchange, progress, loadedmetadata, canplay, and seeked from prior generation', () => {
    const mockAudio = createMockAudioElement();
    const onDriftUpdate = vi.fn();
    const onDurationChange = vi.fn();
    const onSeeked = vi.fn();
    const onCanPlay = vi.fn();
    const mse = new MsePlayer({
      onDriftUpdate,
      onDurationChange,
      onSeeked,
      onCanPlay,
    } as any);

    (mse as any).audio = mockAudio;
    (mse as any).bindAudioEvents(mockAudio);
    (mse as any).sb = {
      buffered: { length: 1, start: () => 0, end: () => 90 },
      updating: false,
      abort: vi.fn(),
      remove: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (mse as any).bufferManager.setAudioElement(mockAudio);
    (mse as any).bufferManager.setSourceBuffer((mse as any).sb);

    // Active Track A at gen=1
    (mse as any).setClientGeneration?.(1);
    (mse as any).activeGeneration = 1;
    (mse as any).hasInitSegment = true;
    (mse as any).hasAppendedMedia = true;
    mockAudio.currentTime = 75;
    mockAudio.duration = 240;

    // Switch to Track B (gen=2) before media for Track B arrives
    (mse as any).prepareTransition(0, true, 2);

    // Stale events from Track A / resetting audio element must be ignored
    mockAudio.currentTime = 76;
    mockAudio.duration = 240;
    mockAudio.dispatch('timeupdate');
    mockAudio.dispatch('progress');
    mockAudio.dispatch('durationchange');
    mockAudio.dispatch('loadedmetadata');
    mockAudio.dispatch('canplay');
    mockAudio.dispatch('seeked');

    expect(onDriftUpdate).not.toHaveBeenCalled();
    expect(onDurationChange).not.toHaveBeenCalled();
    expect(onCanPlay).not.toHaveBeenCalled();
    expect(onSeeked).not.toHaveBeenCalled();

    // NativeJamAudioPlayer deactivated on track switch also ignores trailing events
    const nativeCallbacks = {
      onDriftUpdate: vi.fn(),
      onDurationChange: vi.fn(),
      onSeeked: vi.fn(),
    };
    const nativeDomAudio = document.createElement('audio');
    Object.defineProperty(nativeDomAudio, 'duration', { configurable: true, value: 190 });
    Object.defineProperty(nativeDomAudio, 'readyState', { configurable: true, value: 4 });
    nativeDomAudio.pause = vi.fn();
    nativeDomAudio.load = vi.fn();
    const OrigAudio = globalThis.Audio;
    (globalThis as any).Audio = function () {
      return nativeDomAudio;
    } as any;
    const nativeWithListeners = new NativeJamAudioPlayer(nativeCallbacks);
    nativeWithListeners.prepareTransition({
      roomId: 'r-1',
      trackId: 't-a',
      transitionId: 'tr-1',
      generation: 1,
      basePositionSec: 0,
      clientGeneration: 1,
    });
    nativeDomAudio.currentTime = 45;
    nativeWithListeners.deactivate();
    nativeDomAudio.dispatchEvent(new Event('timeupdate'));
    nativeDomAudio.dispatchEvent(new Event('progress'));
    nativeDomAudio.dispatchEvent(new Event('durationchange'));
    nativeDomAudio.dispatchEvent(new Event('loadedmetadata'));
    nativeDomAudio.dispatchEvent(new Event('seeked'));
    (globalThis as any).Audio = OrigAudio;
    nativeDomAudio.remove();

    expect(nativeCallbacks.onDriftUpdate).not.toHaveBeenCalled();
    expect(nativeCallbacks.onDurationChange).not.toHaveBeenCalled();
    expect(nativeCallbacks.onSeeked).not.toHaveBeenCalled();

    // Direct store telemetry guard also drops callbacks tagged with old gen=1
    const storeGen2 = (usePlayerStore.getState() as any).beginTrackSelection(
      { id: 'track-b', trackId: 'track-b', title: 'Track B', artist: 'Artist B' },
      { playbackState: 'loading' },
    );
    usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: 76, bufferedEndSec: 90 } as any, storeGen2 - 1);
    (usePlayerStore.getState() as any).updateTrackDuration?.(240, storeGen2 - 1);
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
    expect(usePlayerStore.getState().telemetry.bufferedEndSec).toBe(0);
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();
  });

  it('7. delayed async provider resolution for Track A is ignored after user selects Track B', async () => {
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockImplementation(
      (payload: any) =>
        new Promise((resolve) => {
          const delay = payload === 'slow-track-a' ? 50 : 5;
          setTimeout(() => resolve({ id: payload } as any), delay);
        }),
    );
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    const playA = playbackService.playTrack({
      id: 'slow-track-a',
      title: 'Slow Track A',
      artistName: 'Artist A',
      durationSec: 180,
    });

    const playB = playbackService.playTrack({
      id: 'fast-track-b',
      title: 'Fast Track B',
      artistName: 'Artist B',
      durationSec: 210,
    });

    const [resA, resB] = await Promise.all([playA, playB]);
    expect(resA).toBe(false);
    expect(resB).toBe(true);
    expect(usePlayerStore.getState().currentTrack?.id).toBe('fast-track-b');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(210);

    // Delayed canonical selection intent check
    vi.spyOn(catalogApi, 'resolveCanonicalTrack').mockResolvedValue({
      canonicalTrackId: 'canon-a',
      playable: false,
      status: 'unavailable',
      isPreviewOnly: false,
    } as any);
    const intentA = (playbackService as any).beginSelectionIntent?.();
    const resolveA = catalogApi.resolveCanonicalTrack('canon-a');
    void resolveA;
    const intentB = (playbackService as any).beginSelectionIntent?.();
    expect((playbackService as any).isSelectionIntentCurrent?.(intentA)).toBe(false);
    expect((playbackService as any).isSelectionIntentCurrent?.(intentB)).toBe(true);
  });

  it('8. delayed WebSocket PlaybackState for Track A is rejected after switching to Track B and does not carry duration across tracks', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    vi.spyOn(roomsApi, 'getJamState').mockResolvedValue(null as any);
    let wsHandler: ((event: string, data: any) => void) | null = null;
    vi.spyOn(roomSocket, 'onSystemEvent').mockImplementation((cb) => {
      wsHandler = cb;
      return () => {};
    });
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({} as any), 40)),
    );
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(RootLayout, null, React.createElement('div')),
        ),
      );
    });

    expect(wsHandler).not.toBeNull();

    // Start Track A -> played to 40s on streamGeneration=10
    await act(async () => {
      await playbackService.playTrack({
        id: 'track-a',
        title: 'Track A',
        artistName: 'Artist A',
        durationSec: 200,
      });
    });
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({
      activeGeneration: 10,
      wantPlay: true,
    } as any);
    act(() => {
      usePlayerStore.getState().updateTelemetry({
        activeGeneration: 10,
        currentPlayheadSec: 40,
        bufferedEndSec: 55,
      });
    });

    // Switch to Track B (HTTP in flight)
    let playBPromise!: Promise<boolean>;
    act(() => {
      playBPromise = playbackService.playTrack({
        id: 'track-b',
        title: 'Track B',
        artistName: 'Artist B',
        durationSec: undefined,
      });

      // Delayed WS snapshot from Track A (still streamGeneration=10) arrives before Track B settles
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        isPlaying: true,
        state: 'playing',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Artist A',
        durationMs: 200000,
        basePositionMs: 42000,
        streamGeneration: 10,
      });
    });

    expect(usePlayerStore.getState().currentTrack?.id).toBe('track-b');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);

    await act(async () => {
      await playBPromise;
    });

    // Post-HTTP / pre-WS delayed snapshot from Track A (still streamGeneration=10) must ALSO be rejected!
    act(() => {
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        isPlaying: true,
        state: 'playing',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Artist A',
        durationMs: 200000,
        basePositionMs: 44000,
        streamGeneration: 10,
      });
    });
    expect(usePlayerStore.getState().currentTrack?.id).toBe('track-b');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);

    // Also test Jam applyAuthoritativeJamState when switching tracks without durationMs
    await act(async () => {
      useRoomStore.getState().setRoom({ id: 'room-1', title: 'Jam' } as any);
      useRoomStore.getState().setJoined(true);
      playbackService.applyAuthoritativeJamState({
        roomId: 'room-1',
        revision: 1,
        streamGeneration: 11,
        isPlaying: true,
        status: 'playing',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Artist A',
        durationMs: 200000,
        basePositionMs: 10000,
      } as any);
    });
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(200);

    await act(async () => {
      playbackService.applyAuthoritativeJamState({
        roomId: 'room-1',
        revision: 2,
        streamGeneration: 12,
        isPlaying: false,
        status: 'loading',
        trackId: 'track-c',
        title: 'Track C',
        artist: 'Artist C',
        durationMs: undefined,
        basePositionMs: 0,
      } as any);
    });
    expect(usePlayerStore.getState().currentTrack?.trackId).toBe('track-c');
    // Track C must NOT inherit Track A's 200s duration!
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
  });

  it('9-12. rapid A->B->C switching leaves only C active with 3-layer ProgressBar fidelity', async () => {
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({} as any);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined as any);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    act(() => {
      root.render(React.createElement(ProgressBar));
    });

    await act(async () => {
      void playbackService.playTrack({ id: 't-a', title: 'A', artistName: 'Art', durationSec: 100 });
      void playbackService.playTrack({ id: 't-b', title: 'B', artistName: 'Art', durationSec: 150 });
      await playbackService.playTrack({ id: 't-c', title: 'C', artistName: 'Art', durationSec: 200 });
    });

    const genC = (usePlayerStore.getState() as any).playbackGeneration;
    expect(usePlayerStore.getState().currentTrack?.id).toBe('t-c');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(200);
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
    expect(container.querySelector('[data-testid="progress-indeterminate-sweep"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width).toBe('0%');

    // Track C appends buffer [0..30s] and plays at 10s
    act(() => {
      usePlayerStore.getState().setPlaybackState('playing', genC);
      usePlayerStore.getState().updateTelemetry(
        { currentPlayheadSec: 10, bufferedEndSec: 30, bufferedRanges: [[0, 30]] } as any,
        genC,
      );
    });

    expect((container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width).toBe('5%');
    expect((container.querySelector('[data-testid="progress-buffered-bar"]') as HTMLElement).style.width).toBe('15%');
    expect(container.textContent).toContain('00:10');
    expect(container.textContent).toContain('03:20');
  });

  it('13. failed seekTo() recovers cleanly without sticking in buffering and async pause on stop() does not overwrite idle', async () => {
    vi.spyOn(personalPlaybackApi, 'seekPlayback').mockRejectedValue(new Error('Network seek failure'));
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    usePlayerStore.getState().beginTrackSelection(
      { id: 't-seek', trackId: 't-seek', title: 'Seek Song', artist: 'Art', durationSec: 200 },
      { playbackState: 'playing' },
    );

    const ok = await playbackService.seekTo(50);
    expect(ok).toBe(false);
    expect(usePlayerStore.getState().isSeeking).toBe(false);
    expect(usePlayerStore.getState().playbackState).toBe('error');

    // Queued browser 'pause' event after MsePlayer.stop() must NOT overwrite 'idle' with 'paused'
    const mockAudio = createMockAudioElement();
    const onPlaybackStateChange = vi.fn();
    const mse = new MsePlayer({ onPlaybackStateChange });
    (mse as any).audio = mockAudio;
    (mse as any).bindAudioEvents(mockAudio);
    (mse as any).hasInitSegment = true;
    (mse as any).hasAppendedMedia = true;
    mse.stop();
    expect(onPlaybackStateChange).toHaveBeenLastCalledWith('idle');

    mockAudio.dispatch('pause');
    expect(onPlaybackStateChange).toHaveBeenLastCalledWith('idle');
  });

  it('14. full Track A -> Track B race: rejects delayed Track A timeupdate/durationchange/progress/WS/async resolution while accepting valid Track B events', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    let wsHandler: ((event: string, data: any) => void) | null = null;
    vi.spyOn(roomSocket, 'onSystemEvent').mockImplementation((cb) => {
      wsHandler = cb;
      return () => {};
    });
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined as any);
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockImplementation(
      (payload: any) =>
        new Promise((resolve) => {
          const delay = payload === 'track-a' ? 35 : 5;
          setTimeout(() => resolve({ id: payload } as any), delay);
        }),
    );

    const mse = audioEngine.getMsePlayer();
    const raceAudio = createMockAudioElement();
    let bufLen = 1;
    let bufEnd = 95;
    const mockSb: any = {
      buffered: {
        get length() {
          return bufLen;
        },
        start: () => 0,
        end: () => bufEnd,
      },
      updating: false,
      timestampOffset: 0,
      abort: vi.fn(),
      remove: vi.fn(() => {
        bufLen = 0;
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (mse as any).audio = raceAudio;
    (mse as any).eventsBound = true;
    (mse as any).bindAudioEvents(raceAudio);
    (mse as any).sb = mockSb;
    (mse as any).bufferManager.setAudioElement(raceAudio);
    (mse as any).bufferManager.setSourceBuffer(mockSb);
    (audioEngine as any).isInitialized = true;

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(RootLayout, null, React.createElement(ProgressBar)),
        ),
      );
    });

    // 1. Track A resolves slowly while playing at 80s / 220s
    const slowTrackAResolution = (async () => {
      const intent = playbackService.beginSelectionIntent();
      const resolved = await catalogApi.resolveCanonicalTrack('canon-slow-a').catch(() => ({
        playable: true,
        preferredTrackId: 'track-a',
      }));
      if (playbackService.isSelectionIntentCurrent(intent) && resolved) {
        await playbackService.playTrack({ id: 'track-a', title: 'Track A', artistName: 'Art A', durationSec: 220 });
      }
    })();

    vi.spyOn(catalogApi, 'resolveCanonicalTrack').mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ canonicalTrackId: 'canon-slow-a', playable: true, preferredTrackId: 'track-a', status: 'resolved', isPreviewOnly: false } as any),
            45,
          ),
        ),
    );

    // Seed active Track A playing state before selecting Track B
    await act(async () => {
      await playbackService.playTrack({
        id: 'track-a',
        title: 'Track A',
        artistName: 'Art A',
        durationSec: 220,
      });
    });
    const genA = usePlayerStore.getState().playbackGeneration;
    (mse as any).activeGeneration = 20;
    (mse as any).hasInitSegment = true;
    (mse as any).hasAppendedMedia = true;
    raceAudio.currentTime = 80;
    raceAudio.duration = 220;
    act(() => {
      usePlayerStore.getState().setPlaybackState('playing', genA);
      usePlayerStore.getState().updateTelemetry(
        { currentPlayheadSec: 80, bufferedEndSec: 95, bufferedRanges: [[0, 95]], activeGeneration: 20 },
        genA,
      );
    });
    expect(container.textContent).toContain('01:20');
    expect(container.textContent).toContain('03:40');

    // 2. Select Track B (unknown duration initially)
    bufLen = 0;
    await act(async () => {
      await playbackService.playTrack({
        id: 'track-b',
        title: 'Track B',
        artistName: 'Art B',
        durationSec: undefined,
      });
    });

    const genB = usePlayerStore.getState().playbackGeneration;
    expect(genB).toBeGreaterThan(genA);
    expect(container.textContent).toContain('00:00');
    expect(container.textContent).toContain('--:--');
    expect(usePlayerStore.getState().telemetry.bufferedRanges).toEqual([]);

    // 3. Fire delayed Track A events: timeupdate, durationchange, progress/buffered, WS snapshot, and delayed async resolution
    act(() => {
      raceAudio.currentTime = 82;
      raceAudio.duration = 220;
      bufLen = 1;
      bufEnd = 95;
      raceAudio.dispatch('timeupdate');
      raceAudio.dispatch('durationchange');
      raceAudio.dispatch('loadedmetadata');
      raceAudio.dispatch('progress');
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        isPlaying: true,
        state: 'playing',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Art A',
        durationMs: 220000,
        basePositionMs: 82000,
        streamGeneration: 20,
      });
    });

    await act(async () => {
      await slowTrackAResolution;
    });

    expect(usePlayerStore.getState().currentTrack?.id).toBe('track-b');
    expect(usePlayerStore.getState().playbackGeneration).toBe(genB);
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
    expect(container.textContent).toContain('00:00');
    expect(container.textContent).toContain('--:--');

    // 4. Fire VALID Track B events -> must be accepted cleanly!
    act(() => {
      (mse as any).hasInitSegment = true;
      (mse as any).hasAppendedMedia = true;
      raceAudio.currentTime = 12;
      raceAudio.duration = 185;
      bufLen = 1;
      bufEnd = 40;
      raceAudio.dispatch('loadedmetadata');
      raceAudio.dispatch('durationchange');
      raceAudio.dispatch('progress');
      raceAudio.dispatch('timeupdate');
    });

    expect(usePlayerStore.getState().currentTrack?.id).toBe('track-b');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(185);
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(12);
    expect(usePlayerStore.getState().telemetry.bufferedEndSec).toBe(40);
    expect(container.textContent).toContain('00:12');
    expect(container.textContent).toContain('03:05');
  });
});
