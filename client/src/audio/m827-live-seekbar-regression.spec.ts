// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { MsePlayer } from './mse-player';
import { BufferManager } from './buffer-manager';
import { audioEngine } from './audio-engine';
import { playbackService } from '../services/playback.service';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { useQueueStore } from '../stores/queue.store';
import { useAuthStore } from '../stores/auth.store';
import { ProgressBar } from '../components/player/ProgressBar';
import { RootLayout } from '../components/layout/RootLayout';
import { personalPlaybackApi } from '../api/personal-playback.api';
import { roomSocket } from '../realtime/room-socket';
import { AudioFrameFlags, type DecodedAudioFrame } from '../types/ws.types';
import { WsEvent } from '../types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeInitFrame(streamGeneration: number, sequenceNumber = 0): DecodedAudioFrame {
  return {
    version: 1,
    opCode: 1,
    flags: AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
    isInitSegment: true,
    isMediaFragment: false,
    isDiscontinuity: true,
    roomId: 'personal:user-1',
    streamGeneration,
    sequenceNumber,
    payloadLength: 8,
    payload: new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]),
  };
}

function makeMediaFrame(streamGeneration: number, sequenceNumber = 1): DecodedAudioFrame {
  return {
    version: 1,
    opCode: 1,
    flags: AudioFrameFlags.IsMediaFragment,
    isInitSegment: false,
    isMediaFragment: true,
    isDiscontinuity: false,
    roomId: 'personal:user-1',
    streamGeneration,
    sequenceNumber,
    payloadLength: 16,
    payload: new Uint8Array(16).fill(1),
  };
}

/**
 * Chromium-faithful HTMLAudioElement + SourceBuffer simulator:
 * - Setting audio.currentTime when SourceBuffer.buffered has [start, end] clamps currentTime into [start, end]
 * - SourceBuffer.remove(start, end) sets updating=true and clears buffered asynchronously on finishRemove()
 * - SourceBuffer.appendBuffer() for media fragments appends [timestampOffset + cursor, timestampOffset + cursor + chunkDur]
 */
function createChromiumMseHarnesses(chunkDurSec = 2.0) {
  const listeners = new Map<string, Array<(e?: any) => void>>();
  const sbListeners = new Map<string, Array<(e?: any) => void>>();
  let _currentTime = 0;
  let _duration = NaN;
  let _bufferedRanges: Array<[number, number]> = [];
  let _mediaCursor = 0;
  let _pendingOp: 'none' | 'remove' | 'append' = 'none';

  const makeTimeRanges = () => ({
    get length() {
      return _bufferedRanges.length;
    },
    start(i: number) {
      return _bufferedRanges[i][0];
    },
    end(i: number) {
      return _bufferedRanges[i][1];
    },
  });

  const sb: any = {
    updating: false,
    timestampOffset: 0,
    buffered: makeTimeRanges(),
    abort: vi.fn(() => {
      sb.updating = false;
      _pendingOp = 'none';
    }),
    remove: vi.fn((start: number, end: number) => {
      sb.updating = true;
      _pendingOp = 'remove';
      const next: Array<[number, number]> = [];
      for (const [rStart, rEnd] of _bufferedRanges) {
        if (end <= rStart || start >= rEnd) {
          next.push([rStart, rEnd]);
        } else {
          if (start > rStart) next.push([rStart, start]);
          if (end < rEnd) next.push([end, rEnd]);
        }
      }
      // In Chromium, buffered empties asynchronously when updateend completes
      (sb as any)._nextRangesAfterRemove = next;
    }),
    appendBuffer: vi.fn((_buf: ArrayBuffer) => {
      sb.updating = true;
      _pendingOp = 'append';
    }),
    addEventListener: vi.fn((ev: string, cb: (e?: any) => void) => {
      const list = sbListeners.get(ev) ?? [];
      list.push(cb);
      sbListeners.set(ev, list);
    }),
    removeEventListener: vi.fn((ev: string, cb: (e?: any) => void) => {
      const list = sbListeners.get(ev) ?? [];
      sbListeners.set(
        ev,
        list.filter((fn) => fn !== cb),
      );
    }),
  };

  const audio: any = {
    id: 'afterhours-audio',
    paused: true,
    volume: 1,
    muted: false,
    readyState: 4,
    playbackRate: 1,
    autoplay: false,
    disableRemotePlayback: true,
    style: {},
    dataset: {},
    buffered: makeTimeRanges(),
    get currentTime() {
      return _currentTime;
    },
    set currentTime(val: number) {
      if (_bufferedRanges.length > 0) {
        const minStart = _bufferedRanges[0][0];
        const maxEnd = _bufferedRanges[_bufferedRanges.length - 1][1];
        _currentTime = Math.max(minStart, Math.min(maxEnd, val));
      } else {
        _currentTime = Math.max(0, val);
      }
    },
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
    addEventListener: vi.fn((ev: string, cb: (e?: any) => void) => {
      const list = listeners.get(ev) ?? [];
      list.push(cb);
      listeners.set(ev, list);
    }),
    removeEventListener: vi.fn(),
    dispatch(ev: string) {
      for (const cb of listeners.get(ev) ?? []) {
        cb();
      }
    },
  };

  const emitSbUpdateEnd = (isInitAppend = false) => {
    if (_pendingOp === 'remove') {
      _bufferedRanges = (sb as any)._nextRangesAfterRemove ?? [];
      delete (sb as any)._nextRangesAfterRemove;
    } else if (_pendingOp === 'append') {
      if (isInitAppend) {
        _mediaCursor = 0;
      } else {
        const segStart = sb.timestampOffset + _mediaCursor;
        const segEnd = segStart + chunkDurSec;
        _mediaCursor += chunkDurSec;
        if (
          _bufferedRanges.length > 0 &&
          Math.abs(_bufferedRanges[_bufferedRanges.length - 1][1] - segStart) < 0.05
        ) {
          _bufferedRanges[_bufferedRanges.length - 1][1] = segEnd;
        } else {
          _bufferedRanges.push([segStart, segEnd]);
        }
        _duration = Math.max(Number.isFinite(_duration) ? _duration : 0, segEnd);
      }
    }
    _pendingOp = 'none';
    sb.updating = false;
    for (const cb of sbListeners.get('updateend') ?? []) {
      cb();
    }
  };

  const setEvictedTrackARanges = (startSec: number, endSec: number, playheadSec: number) => {
    _bufferedRanges = [[startSec, endSec]];
    _currentTime = playheadSec;
    _duration = endSec;
  };

  const getRawRanges = () => _bufferedRanges.map((r) => [...r]);

  return {
    audio,
    sb,
    emitSbUpdateEnd,
    setEvictedTrackARanges,
    getRawRanges,
  };
}

describe('M8.2.7 Critical Live Seekbar Regression (MSE + Track Switch)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    useQueueStore.getState().clearQueue();
    playbackService.resetPersonalServerGeneration();
    audioEngine.getMsePlayer().clearGenerationGate();
    useAuthStore.setState({
      isAuthenticated: true,
      user: { id: 'user-1', username: 'listener', displayName: 'Listener' } as any,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('resets seekbar to 00:00 and keeps Track B at 0s even when Track A had evicted buffered [80, 105] clamping audio.currentTime to 80', async () => {
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const driftUpdates: Array<{ bufferedEnd: number; currentTime: number }> = [];

    const player = new MsePlayer({
      onDriftUpdate: (_drift, bufferedEnd, currentTime) => {
        driftUpdates.push({ bufferedEnd, currentTime });
        const store = usePlayerStore.getState();
        store.updateTelemetry(
          {
            currentPlayheadSec: currentTime,
            bufferedEndSec: bufferedEnd,
            bufferedRanges: player.getBufferedRanges(),
          },
          store.playbackGeneration,
        );
      },
    });

    (player as any).audio = audio;
    (player as any).sb = sb;
    (player as any).ms = { readyState: 'open' };
    (player as any).bindAudioEvents(audio);
    const bm = (player as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    // 1. Track A is actively playing at 90s with evicted buffer [80, 105]
    player.pushAudioFrame(makeInitFrame(2, 0));
    emitSbUpdateEnd(true);
    player.pushAudioFrame(makeMediaFrame(2, 1));
    emitSbUpdateEnd(false);
    setEvictedTrackARanges(80, 105, 90);

    act(() => {
      usePlayerStore.getState().beginTrackSelection({
        id: 'track-a',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Artist A',
        durationSec: 220,
      });
      audio.dispatch('timeupdate');
    });

    await act(async () => {
      root.render(React.createElement(ProgressBar));
    });
    expect(container.textContent).toContain('01:30');
    expect(container.textContent).toContain('03:40');

    // 2. User selects Track B (unknown duration initially)
    act(() => {
      usePlayerStore.getState().beginTrackSelection(
        {
          id: 'track-b',
          trackId: 'track-b',
          title: 'Track B',
          artist: 'Artist B',
        },
        { playbackState: 'loading' },
      );
      const playbackGenB = usePlayerStore.getState().playbackGeneration;
      player.prepareTransition(0, true, playbackGenB);
    });

    // UI immediately shows 00:00 and --:--
    await act(async () => {
      root.render(React.createElement(ProgressBar));
    });
    expect(container.textContent).toContain('00:00');
    expect(container.textContent).toContain('--:--');

    // Delayed Track A event fires while remove(80, 105) is still completing
    audio.dispatch('timeupdate');
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);

    // 3. Track B WS audio stream starts (server personal playback: gen 4) BEFORE or AFTER remove completes
    player.pushAudioFrame(makeInitFrame(4, 0));
    player.pushAudioFrame(makeMediaFrame(4, 1));

    // Complete pending sb.remove(80, 105), then queued InitSegment append, then MediaFragment append
    await act(async () => {
      emitSbUpdateEnd(false); // completes remove(80, 105)
      await Promise.resolve();
      emitSbUpdateEnd(true); // completes Track B InitSegment append
      emitSbUpdateEnd(false); // completes Track B MediaFragment #1 append -> buffered [0, 2]
    });

    expect(player.getBasePosition()).toBe(0);
    expect(sb.timestampOffset).toBe(0);
    expect(audio.currentTime).toBeLessThan(5);

    audio.dispatch('playing');
    audio.dispatch('timeupdate');

    await act(async () => {
      root.render(React.createElement(ProgressBar));
    });

    // Must remain at Track B's 00:00..00:02 and NEVER jump to 80s (01:20) or 90s (01:30)!
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBeLessThan(5);
    expect(container.textContent).not.toContain('01:20');
    expect(container.textContent).not.toContain('01:30');
    expect(container.textContent).toContain('00:00');
    expect(driftUpdates[driftUpdates.length - 1]?.currentTime ?? 0).toBeLessThan(5);

    player.destroy();
  });

  it('prevents Track B from jumping to 01:20 through real playbackService.playTrack -> audioEngine -> MsePlayer -> ProgressBar pipeline', async () => {
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const mse = audioEngine.getMsePlayer();
    (mse as any).audio = audio;
    (mse as any).sb = sb;
    (mse as any).ms = { readyState: 'open' };
    (mse as any).initPromise = null;
    (mse as any).bindAudioEvents(audio);
    (audioEngine as any).isInitialized = true;

    const bm = (mse as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({
      trackId: 'track-b',
      streamGeneration: 3,
      isPlaying: true,
    } as any);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined);

    // Track A plays at 90s with evicted buffered [80, 105]
    let genA = 0;
    act(() => {
      genA = usePlayerStore.getState().beginTrackSelection({
        id: 'track-a',
        trackId: 'track-a',
        title: 'Track A',
        artist: 'Artist A',
        durationSec: 210,
      });
      audioEngine.setClientPlaybackGeneration(genA);
      mse.pushAudioFrame(makeInitFrame(2, 0));
      emitSbUpdateEnd(true);
      mse.pushAudioFrame(makeMediaFrame(2, 1));
      emitSbUpdateEnd(false);
      setEvictedTrackARanges(80, 105, 90);
      audio.dispatch('timeupdate');
    });

    await act(async () => {
      root.render(React.createElement(ProgressBar));
    });
    expect(container.textContent).toContain('01:30');

    // User clicks Track B via real playbackService.playTrack (do NOT mock audioEngine.prepareTransition!)
    await act(async () => {
      await playbackService.playTrack({
        id: 'track-b',
        title: 'Track B',
        artistName: 'Artist B',
        isPlayable: true,
      });
    });

    // Server sends Track B InitSegment + MediaFragment (gen=4 while remove(80,105) is completing)
    mse.pushAudioFrame(makeInitFrame(4, 0));
    mse.pushAudioFrame(makeMediaFrame(4, 1));

    await act(async () => {
      emitSbUpdateEnd(false); // finish remove(80, 105)
      await Promise.resolve();
      emitSbUpdateEnd(true); // finish Track B init
      emitSbUpdateEnd(false); // finish Track B media chunk 0..2s
    });

    audio.dispatch('playing');
    audio.dispatch('timeupdate');

    await act(async () => {
      root.render(React.createElement(ProgressBar));
    });

    expect(mse.getBasePosition()).toBe(0);
    expect(sb.timestampOffset).toBe(0);
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
    expect(container.textContent).toContain('00:00');
    expect(container.textContent).not.toContain('01:20');
    expect(container.textContent).not.toContain('01:30');
  });

  it('allows backward seek from 90s (evicted [80, 105]) to 10s without clamping back to 80s', async () => {
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const player = new MsePlayer();
    (player as any).audio = audio;
    (player as any).sb = sb;
    (player as any).ms = { readyState: 'open' };
    const bm = (player as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    player.pushAudioFrame(makeInitFrame(2, 0));
    emitSbUpdateEnd(true);
    setEvictedTrackARanges(80, 105, 90);

    // Seek backward to 10s while [80, 105] is still in sb.buffered
    player.prepareTransition(10, true, 1);
    player.pushAudioFrame(makeInitFrame(3, 0));
    player.pushAudioFrame(makeMediaFrame(3, 1));

    emitSbUpdateEnd(false); // remove(80, 105) finishes
    await Promise.resolve();
    emitSbUpdateEnd(true); // init
    emitSbUpdateEnd(false); // frag appended at 10..12

    expect(player.getBasePosition()).toBe(10);
    expect(sb.timestampOffset).toBe(10);
    expect(audio.currentTime).toBe(10);

    player.destroy();
  });

  it('still preserves live playhead when an unplanned server discontinuity stream restarts mid-track without prepareTransition', () => {
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const player = new MsePlayer();
    (player as any).audio = audio;
    (player as any).sb = sb;
    (player as any).ms = { readyState: 'open' };
    const bm = (player as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    player.pushAudioFrame(makeInitFrame(2, 0));
    emitSbUpdateEnd(true);
    setEvictedTrackARanges(35, 60, 45);

    // Same-track stream generation bump WITHOUT prepareTransition must keep 45s
    player.pushAudioFrame(makeInitFrame(3, 0));
    expect(player.getBasePosition()).toBe(45);

    player.destroy();
  });

  it('resets Jam host audio to 0s even if Track B binary InitSegment arrives right after prepareTransition before Stage A', async () => {
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const player = new MsePlayer();
    (player as any).audio = audio;
    (player as any).sb = sb;
    (player as any).ms = { readyState: 'open' };
    const bm = (player as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    player.pushAudioFrame(makeInitFrame(2, 0));
    emitSbUpdateEnd(true);
    setEvictedTrackARanges(80, 105, 90);

    // Host clicks Track B in Jam -> prepareTransition(0, false) runs first
    player.prepareTransition(0, false, 2);

    // Track B's InitSegment (gen=3) + MediaFragment arrive before Stage A prepareJamTransition
    player.pushAudioFrame(makeInitFrame(3, 0));
    player.pushAudioFrame(makeMediaFrame(3, 1));

    emitSbUpdateEnd(false); // remove [80, 105] finishes
    await Promise.resolve();
    emitSbUpdateEnd(true); // init
    emitSbUpdateEnd(false); // frag appended at 0..2

    expect(player.getBasePosition()).toBe(0);
    expect(sb.timestampOffset).toBe(0);
    expect(audio.currentTime).toBe(0);

    player.destroy();
  });

  it('updates Track B duration in RootLayout even when InitSegment (gen+2) arrives before Personal PlaybackState WS (gen+1)', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    let wsHandler: ((event: string, data: any) => void) | null = null;
    vi.spyOn(roomSocket, 'onSystemEvent').mockImplementation((fn: any) => {
      wsHandler = fn;
      return () => {
        wsHandler = null;
      };
    });
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(true);

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(RootLayout, null, React.createElement('div', null, 'test')),
        ),
      );
    });

    expect(wsHandler).not.toBeNull();

    // User switches to Track B (no initial duration)
    const genB = usePlayerStore.getState().beginTrackSelection({
      id: 'track-b',
      trackId: 'track-b',
      title: 'Track B',
      artist: 'Artist B',
    });
    const realDiag = audioEngine.getDiagnostics();
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({
      ...realDiag,
      activeGeneration: 4, // audioService emitted binary frames at gen+2 = 4
    });

    // WS PlaybackState for Track B arrives with Personal DB streamGeneration = 3 (gen+1)
    await act(async () => {
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        trackId: 'track-b',
        title: 'Track B',
        artist: 'Artist B',
        durationMs: 195_000,
        streamGeneration: 3,
        isPlaying: true,
        state: 'playing',
      });
    });

    expect(usePlayerStore.getState().playbackGeneration).toBe(genB);
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(195);
  });

  it('handles multi-transition Personal DB/AudioService generation skew (dbGen=5 vs audioGen=10) without dropping Track B WS metadata', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    let wsHandler: ((event: string, data: any) => void) | null = null;
    vi.spyOn(roomSocket, 'onSystemEvent').mockImplementation((fn: any) => {
      wsHandler = fn;
      return () => {
        wsHandler = null;
      };
    });
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(RootLayout, null, React.createElement('div', null, 'test')),
        ),
      );
    });

    // Previous session reached dbGen = 4 while audioService binary counter reached 8
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValueOnce({
      trackId: 'track-b',
      streamGeneration: 5,
      isPlaying: true,
    } as any);
    playbackService.recordPersonalServerGeneration(4, { syncFloor: true });

    let played = false;
    await act(async () => {
      played = await playbackService.playTrack({
        id: 'track-b',
        title: 'Track B',
        artistName: 'Artist B',
      });
    });
    expect(played).toBe(true);

    const realDiag = audioEngine.getDiagnostics();
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({
      ...realDiag,
      activeGeneration: 10, // Skew = 5 (> 1!) ahead of DB generation 5
    });

    // Delayed prior-gen snapshot (dbGen=4) MUST be rejected
    await act(async () => {
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        trackId: 'track-a',
        title: 'Track A',
        durationMs: 220_000,
        streamGeneration: 4,
        isPlaying: true,
        state: 'playing',
      });
    });
    expect(usePlayerStore.getState().currentTrack?.id).toBe('track-b');
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBeUndefined();

    // Valid Track B snapshot at dbGen=5 (behind audioGen=10 by 5!) MUST be accepted
    await act(async () => {
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        trackId: 'track-b',
        title: 'Track B',
        artist: 'Artist B',
        durationMs: 205_000,
        streamGeneration: 5,
        isPlaying: true,
        state: 'playing',
      });
    });
    expect(usePlayerStore.getState().currentTrack?.durationSec).toBe(205);
  });

  it('rejects delayed same-track pre-seek (dbGen=2) and pre-resume (dbGen=2) WS events even when new audioGen is only +1 ahead (audioGen=3)', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    let wsHandler: ((event: string, data: any) => void) | null = null;
    vi.spyOn(roomSocket, 'onSystemEvent').mockImplementation((fn: any) => {
      wsHandler = fn;
      return () => {
        wsHandler = null;
      };
    });
    vi.spyOn(roomSocket, 'isPersonal').mockReturnValue(true);
    vi.spyOn(roomSocket, 'isConnected').mockReturnValue(true);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined);
    vi.spyOn(audioEngine, 'prepareTransition').mockResolvedValue(undefined);
    const setBaseSpy = vi.spyOn(audioEngine, 'setBasePosition');

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(RootLayout, null, React.createElement('div', null, 'test')),
        ),
      );
    });

    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValueOnce({
      trackId: 'track-a',
      streamGeneration: 2,
      isPlaying: true,
    } as any);
    vi.spyOn(personalPlaybackApi, 'seekPlayback').mockResolvedValueOnce({
      trackId: 'track-a',
      streamGeneration: 3,
      basePositionMs: 90_000,
      isPlaying: true,
    } as any);

    let played = false;
    await act(async () => {
      played = await playbackService.playTrack({
        id: 'track-a',
        title: 'Track A',
        artistName: 'Artist A',
        durationSec: 220,
      });
    });
    expect(played).toBe(true);

    // Trigger same-track seek to 90s while audioService binary stream bumps only +1 (activeGen = 3)
    const realDiag = audioEngine.getDiagnostics();
    vi.spyOn(audioEngine, 'getDiagnostics').mockReturnValue({
      ...realDiag,
      activeGeneration: 3,
      wantPlay: true,
    });

    let seeked = false;
    await act(async () => {
      seeked = await playbackService.seekTo(90);
    });
    expect(seeked).toBe(true);
    setBaseSpy.mockClear();

    // Delayed pre-seek WS PlaybackState on SAME track (dbGen=2, basePositionMs=10_000) arrives after seek!
    // Under naive activeGen - 1 (3 - 1 = 2), dbGen=2 would leak through and overwrite basePositionSec back to 10s!
    await act(async () => {
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        trackId: 'track-a',
        title: 'Track A',
        durationMs: 220_000,
        basePositionMs: 10_000,
        streamGeneration: 2,
        isPlaying: true,
        state: 'playing',
      });
      // Delayed pre-resume/pause event on SAME track (dbGen=2) also arrives!
      wsHandler!(WsEvent.PlaybackState, {
        isPersonal: true,
        trackId: 'track-a',
        streamGeneration: 2,
        isPlaying: false,
        state: 'paused',
        reason: 'paused',
      });
    });

    expect(setBaseSpy).not.toHaveBeenCalledWith(10);
    expect(usePlayerStore.getState().playbackState).not.toBe('paused');
  });

  it('handles sequential backward/forward seeks (120s -> 40s -> 100s), seek->pause/resume, and seek<->track-switch with immediate ProgressBar sync', async () => {
    vi.spyOn(useAuthStore.getState(), 'initializeAuth').mockResolvedValue(undefined);
    const { audio, sb, emitSbUpdateEnd, setEvictedTrackARanges } = createChromiumMseHarnesses(2.0);
    const mse = audioEngine.getMsePlayer();
    (mse as any).audio = audio;
    (mse as any).sb = sb;
    (mse as any).ms = { readyState: 'open' };
    (mse as any).initPromise = null;
    (mse as any).bindAudioEvents(audio);
    (audioEngine as any).isInitialized = true;

    const bm = (mse as any).bufferManager as BufferManager;
    bm.setAudioElement(audio);
    bm.setSourceBuffer(sb);

    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({
      trackId: 'track-a',
      streamGeneration: 2,
      isPlaying: true,
    } as any);
    vi.spyOn(personalPlaybackApi, 'seekPlayback')
      .mockResolvedValueOnce({ trackId: 'track-a', streamGeneration: 3, basePositionMs: 40_000, isPlaying: true } as any)
      .mockResolvedValueOnce({ trackId: 'track-a', streamGeneration: 4, basePositionMs: 100_000, isPlaying: true } as any);
    vi.spyOn(personalPlaybackApi, 'pausePlayback').mockResolvedValue({ trackId: 'track-a', streamGeneration: 4, isPlaying: false } as any);
    vi.spyOn(personalPlaybackApi, 'resumePlayback').mockResolvedValue({ trackId: 'track-a', streamGeneration: 5, basePositionMs: 100_000, isPlaying: true } as any);
    vi.spyOn(roomSocket, 'joinPersonalSession').mockResolvedValue(undefined);

    await act(async () => {
      await playbackService.playTrack({ id: 'track-a', title: 'Track A', artistName: 'Art A', durationSec: 220 });
    });

    // Simulate playing at 120s with evicted buffer [110, 135]
    act(() => {
      mse.pushAudioFrame(makeInitFrame(2, 0));
      emitSbUpdateEnd(true);
      mse.pushAudioFrame(makeMediaFrame(2, 1));
      emitSbUpdateEnd(false);
      setEvictedTrackARanges(110, 135, 120);
      audio.dispatch('timeupdate');
      root.render(React.createElement(ProgressBar));
    });
    expect(container.textContent).toContain('02:00');

    // 1. Seek backward 120s -> 40s: UI updates immediately to 00:40 before audio finishes clearing
    await act(async () => {
      await playbackService.seekTo(40);
      root.render(React.createElement(ProgressBar));
    });
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(40);
    expect(container.textContent).toContain('00:40');

    // Deliver seeked stream gen=4 at 40s after remove(110,135) completes
    await act(async () => {
      mse.pushAudioFrame(makeInitFrame(4, 0));
      mse.pushAudioFrame(makeMediaFrame(4, 1));
      emitSbUpdateEnd(false);
      await Promise.resolve();
      emitSbUpdateEnd(true);
      emitSbUpdateEnd(false);
      audio.dispatch('playing');
      audio.dispatch('timeupdate');
      root.render(React.createElement(ProgressBar));
    });
    expect(mse.getBasePosition()).toBe(40);
    expect(sb.timestampOffset).toBe(40);
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(40);

    // 2. Seek forward 40s -> 100s
    await act(async () => {
      await playbackService.seekTo(100);
      mse.pushAudioFrame(makeInitFrame(6, 0));
      mse.pushAudioFrame(makeMediaFrame(6, 1));
      emitSbUpdateEnd(false);
      await Promise.resolve();
      emitSbUpdateEnd(true);
      emitSbUpdateEnd(false);
      audio.dispatch('playing');
      audio.dispatch('timeupdate');
      root.render(React.createElement(ProgressBar));
    });
    expect(mse.getBasePosition()).toBe(100);
    expect(sb.timestampOffset).toBe(100);
    expect(container.textContent).toContain('01:40');

    // 3. Seek -> Pause -> Resume keeps 100s timeline
    await act(async () => {
      await playbackService.togglePlayPause();
    });
    expect(usePlayerStore.getState().playbackState).toBe('paused');
    await act(async () => {
      await playbackService.togglePlayPause();
      mse.pushAudioFrame(makeInitFrame(8, 0));
      mse.pushAudioFrame(makeMediaFrame(8, 1));
      emitSbUpdateEnd(false);
      await Promise.resolve();
      emitSbUpdateEnd(true);
      emitSbUpdateEnd(false);
      audio.dispatch('playing');
      audio.dispatch('timeupdate');
    });
    expect(mse.getBasePosition()).toBe(100);

    // 4. Seek -> Track Switch resets cleanly to 00:00
    await act(async () => {
      await playbackService.playTrack({ id: 'track-b', title: 'Track B', artistName: 'Art B', durationSec: 180 });
      root.render(React.createElement(ProgressBar));
    });
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(0);
    expect(container.textContent).toContain('00:00');
  });
});
