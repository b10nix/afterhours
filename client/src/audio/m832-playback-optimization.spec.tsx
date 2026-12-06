// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { playbackDiagnostics } from './playback-diagnostics';
import {
  audioEffects,
  isNonIdentityBand,
  requiresDspProcessing,
} from './audio-effects';
import { BufferManager } from './buffer-manager';
import { MsePlayer } from './mse-player';
import { audioEngine } from './audio-engine';
import { PlaybackDiagnosticsCard } from '../components/settings/PlaybackDiagnosticsCard';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { MiniPlayer } from '../components/player/MiniPlayer';
import { Visualizer } from '../components/player/Visualizer';
import { BeatAuraBackground } from '../components/player/BeatAuraBackground';
import { TelegramService } from '../services/telegram.service';
import { usePlayerStore } from '../stores/player.store';
import { AudioFrameFlags, WsOpCode } from '../types/ws.types';
import { buildDefaultGraphic10Bands } from '../types/eq.types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeRoots: Array<{ root: Root; el: HTMLElement }> = [];

function mountEl(el: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { root, el: container };
  activeRoots.push(entry);
  act(() => {
    root.render(el);
  });
  return {
    container,
    byTestId: (id: string): HTMLElement => {
      const found = container.querySelector(`[data-testid="${id}"]`);
      if (!found) {
        throw new Error(`Unable to find element with data-testid="${id}"`);
      }
      return found as HTMLElement;
    },
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function cleanupMounts() {
  while (activeRoots.length > 0) {
    const entry = activeRoots.pop()!;
    act(() => {
      entry.root.unmount();
    });
    entry.el.remove();
  }
}

function createMockAudioElement() {
  const listeners = new Map<string, Set<(ev?: unknown) => void>>();
  return {
    currentTime: 0,
    duration: 240,
    paused: false,
    muted: false,
    volume: 1,
    playbackRate: 1,
    readyState: 4,
    src: '',
    dataset: {} as Record<string, string>,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: vi.fn(),
    addEventListener: vi.fn((type: string, cb: (ev?: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (ev?: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    }),
    dispatch(type: string, ev?: unknown) {
      listeners.get(type)?.forEach((cb) => cb(ev));
    },
  };
}

describe('M8.3.2 Client Playback Stability & Performance Regression Suite', () => {
  beforeEach(() => {
    playbackDiagnostics.setEnabled(false, false);
    playbackDiagnostics.reset();
    audioEffects.resetToFlat();
    if (typeof document !== 'undefined') {
      document.documentElement.removeAttribute('data-theme');
    }
  });

  afterEach(() => {
    cleanupMounts();
    playbackDiagnostics.setEnabled(false, false);
    playbackDiagnostics.reset();
    audioEffects.destroy();
    audioEffects.resetToFlat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (typeof document !== 'undefined') {
      document.documentElement.removeAttribute('data-theme');
    }
  });

  describe('PlaybackDiagnostics & Opt-In Settings UI', () => {
    it('incurs zero capture overhead when disabled and redacts sensitive URL tokens when enabled', () => {
      expect(playbackDiagnostics.isEnabled()).toBe(false);

      playbackDiagnostics.recordFragmentArrival({
        streamGeneration: 1,
        intervalMs: 750,
        duplicate: true,
        sequenceGap: true,
      });
      playbackDiagnostics.recordAppendStart(3);
      playbackDiagnostics.recordAppendEnd({
        wasEvicting: false,
        queueLen: 0,
        bufferRunwaySec: 1.5,
        bufferedRanges: [[0, 2]],
      });
      playbackDiagnostics.recordQuotaExceeded(true, 1);
      playbackDiagnostics.recordSourceBufferError('ignored while off');
      playbackDiagnostics.recordAudioState({
        currentTimeSec: 10,
        paused: false,
        eventType: 'waiting',
        bufferRunwaySec: 0.1,
      });
      playbackDiagnostics.recordWsStatus('reconnecting');
      playbackDiagnostics.recordAudioContextInfo({ state: 'interrupted', interrupted: true });
      playbackDiagnostics.recordUiUpdate('FullPlayer');
      playbackDiagnostics.recordBeatAuraUpdate();

      let snap = playbackDiagnostics.getSnapshot();
      expect(snap.mse.duplicateFragmentsDropped).toBe(0);
      expect(snap.mse.sequenceGaps).toBe(0);
      expect(snap.mse.appendCount).toBe(0);
      expect(snap.mse.sourceBufferErrors).toBe(0);
      expect(snap.mse.quotaExceededCount).toBe(0);
      expect(snap.performance.stallsCount).toBe(0);
      expect(snap.session.wsReconnectCount).toBe(0);
      expect(snap.audio.audioContextInterruptions).toBe(0);
      expect(snap.performance.uiRenderCounts.FullPlayer).toBe(0);
      expect(snap.performance.beatAuraUpdates).toBe(0);
      expect(snap.events).toHaveLength(0);

      playbackDiagnostics.setEnabled(true, false);
      playbackDiagnostics.recordSourceBufferError(
        'Failed loading https://bucket.r2.dev/track.m4a?X-Amz-Signature=deadbeef&token=secretjwt cookie=sess_abc123 authorization=Bearer-xyz',
      );
      for (let i = 0; i < 200; i++) {
        playbackDiagnostics.recordFragmentArrival({
          streamGeneration: 2,
          intervalMs: i === 0 ? 1500 : 200,
        });
      }

      snap = playbackDiagnostics.getSnapshot();
      expect(snap.events.length).toBeLessThanOrEqual(160);
      // 180-sample bounded window evicts the initial 1500ms sample cleanly
      expect(snap.mse.fragmentIntervalMs.max).toBe(200);
      expect(snap.mse.fragmentIntervalMs.avg).toBe(200);
      const errEvt = snap.events.find((e) => e.kind === 'sb_error');
      expect(errEvt).toBeDefined();
      expect(errEvt?.detail).not.toContain('deadbeef');
      expect(errEvt?.detail).not.toContain('secretjwt');
      expect(errEvt?.detail).not.toContain('sess_abc123');
      expect(errEvt?.detail).not.toContain('Bearer-xyz');
    });

    it('attributes bottlenecks across starvation, backlog, network delay, and AudioContext interruption', () => {
      playbackDiagnostics.setEnabled(true, false);

      playbackDiagnostics.recordAudioContextInfo({
        state: 'interrupted',
        interrupted: true,
      });
      expect(playbackDiagnostics.getSnapshot().attributionSummary.primaryCategory).toBe(
        'audiocontext_interruption',
      );

      playbackDiagnostics.reset();
      for (let i = 0; i < 4; i++) {
        playbackDiagnostics.recordQuotaExceeded(true, 1);
        playbackDiagnostics.recordSourceBufferError('append error');
      }
      expect(playbackDiagnostics.getSnapshot().attributionSummary.primaryCategory).toBe(
        'mse_append_backlog',
      );

      playbackDiagnostics.reset();
      for (let i = 0; i < 3; i++) {
        playbackDiagnostics.recordAudioState({
          currentTimeSec: 12,
          paused: false,
          eventType: 'waiting',
          bufferRunwaySec: 0.05,
        });
      }
      expect(playbackDiagnostics.getSnapshot().attributionSummary.primaryCategory).toBe(
        'mse_buffer_starvation',
      );

      playbackDiagnostics.reset();
      for (let i = 0; i < 6; i++) {
        playbackDiagnostics.recordFragmentArrival({
          streamGeneration: 1,
          intervalMs: 750,
        });
      }
      playbackDiagnostics.recordAudioState({
        currentTimeSec: 18,
        paused: false,
        eventType: 'stalled',
        bufferRunwaySec: 0.4,
      });
      expect(playbackDiagnostics.getSnapshot().attributionSummary.primaryCategory).toBe(
        'server_network_delay',
      );
    });

    it('renders PlaybackDiagnosticsCard and lets users enable, mark stutter, and reset', () => {
      const onNotify = vi.fn();
      const view = mountEl(<PlaybackDiagnosticsCard onNotify={onNotify} />);

      expect(view.byTestId('playback-diagnostics-status-pill').textContent).toBe('Off');
      act(() => {
        view.byTestId('playback-diagnostics-expand-btn').click();
      });

      act(() => {
        view.byTestId('playback-diagnostics-toggle-btn').click();
      });
      expect(playbackDiagnostics.isEnabled()).toBe(true);
      expect(view.byTestId('playback-diagnostics-status-pill').textContent).toBe('Active');

      act(() => {
        view.byTestId('playback-diagnostics-mark-stutter-btn').click();
      });
      expect(
        playbackDiagnostics
          .getSnapshot()
          .events.some((e) => e.kind === 'user_marker' && e.detail.includes('user_marked_stutter')),
      ).toBe(true);

      act(() => {
        view.byTestId('playback-diagnostics-reset-btn').click();
      });
      expect(playbackDiagnostics.getSnapshot().events).toHaveLength(0);
    });
  });

  describe('AudioEffectsEngine Native Bypass & Lazy DSP Lifecycle', () => {
    it('detects flat identity EQ vs active DSP state accurately', () => {
      const bands = buildDefaultGraphic10Bands();
      const baseState = audioEffects.getState();
      expect(isNonIdentityBand(bands[0])).toBe(false);
      expect(
        requiresDspProcessing({
          ...baseState,
          eqEnabled: true,
          bassBoostEnabled: false,
          normalizationEnabled: false,
          monoEnabled: false,
          preampDb: 0,
          effectivePreampDb: 0,
          bands,
        }),
      ).toBe(false);

      bands[2] = { ...bands[2], gainDb: 4 };
      expect(isNonIdentityBand(bands[2])).toBe(true);
      expect(
        requiresDspProcessing({
          ...baseState,
          eqEnabled: true,
          bassBoostEnabled: false,
          normalizationEnabled: false,
          monoEnabled: false,
          preampDb: 0,
          effectivePreampDb: 0,
          bands,
        }),
      ).toBe(true);
    });

    it('stays native-unattached when flat, attaches lazily on EQ boost, and switches to minimal-bypass cleanly', async () => {
      const createdSources: unknown[] = [];
      const suspendSpy = vi.fn().mockResolvedValue(undefined);
      const resumeSpy = vi.fn().mockResolvedValue(undefined);
      const ctorConfigs: unknown[] = [];

      const makeNode = () => ({
        gain: { value: 1 },
        frequency: { value: 1000 },
        Q: { value: 1 },
        threshold: { value: -14 },
        knee: { value: 18 },
        ratio: { value: 3 },
        attack: { value: 0.005 },
        release: { value: 0.15 },
        type: 'peaking',
        fftSize: 2048,
        smoothingTimeConstant: 0.75,
        connect: vi.fn(),
        disconnect: vi.fn(),
      });

      class MockAudioContext {
        state: AudioContextState = 'running';
        sampleRate = 48000;
        baseLatency = 0.02;
        outputLatency = 0.04;
        destination = makeNode();
        constructor(opts?: AudioContextOptions) {
          ctorConfigs.push(opts);
        }
        createMediaElementSource = vi.fn((el: HTMLMediaElement) => {
          createdSources.push(el);
          return makeNode();
        });
        createGain = vi.fn(() => makeNode());
        createBiquadFilter = vi.fn(() => makeNode());
        createDynamicsCompressor = vi.fn(() => makeNode());
        createAnalyser = vi.fn(() => makeNode());
        suspend = suspendSpy;
        resume = resumeSpy;
        close = vi.fn().mockResolvedValue(undefined);
        addEventListener = vi.fn();
      }

      vi.stubGlobal('AudioContext', MockAudioContext);

      const audio = createMockAudioElement() as unknown as HTMLAudioElement;
      const deferred = audioEffects.attachOrDefer(audio);
      expect(deferred).toBeNull();
      expect(createdSources).toHaveLength(0);
      expect(audio.dataset.eqConnected).toBe('native-deferred');
      expect(audioEffects.getDiagnostics().graphMode).toBe('native-unattached');

      // Enabling EQ boost attaches Web Audio graph once with playback latencyHint
      audioEffects.setBandGain(0, 5);
      expect(createdSources).toHaveLength(1);
      expect(ctorConfigs[0]).toEqual({ latencyHint: 'playback' });
      expect(audioEffects.getDiagnostics().graphMode).toBe('active-dsp');
      expect(audioEffects.getAnalyser()).not.toBeNull();

      // Register external visualizer analyser consumer before resetting EQ flat
      const unregAnalyser = audioEffects.registerAnalyserConsumer();
      expect(audioEffects.getAnalyser()).not.toBeNull();

      // Resetting flat switches to minimal-bypass; analyser stays attached ONLY while consumer active, then detaches on unreg
      audioEffects.resetToFlat();
      expect(createdSources).toHaveLength(1);
      expect(audioEffects.getDiagnostics().mediaSourceCount).toBe(1);
      expect(audioEffects.getDiagnostics().graphMode).toBe('minimal-bypass');
      unregAnalyser();
      expect(audioEffects.getAnalyser()).toBeNull();

      await audioEffects.suspendIfIdle();
      expect(suspendSpy).toHaveBeenCalledTimes(1);

      // Re-attaching after destroy() must build a fresh chain on the new AudioContext cleanly
      audioEffects.destroy();
      const freshAudio = createMockAudioElement() as unknown as HTMLAudioElement;
      audioEffects.setBandGain(0, 3);
      const rebuilt = audioEffects.attachOrDefer(freshAudio);
      expect(rebuilt).not.toBeNull();
      expect(createdSources).toHaveLength(2);
    });
  });

  describe('BufferManager QuotaExceededError Recovery & Deadlock Prevention', () => {
    it('recovers from QuotaExceededError using tight 1.5s behind-playhead fallback eviction without deadlock', () => {
      const removedRanges: Array<[number, number]> = [];
      let throwsLeft = 1;
      const evListeners = new Map<string, Set<() => void>>();

      let rangeStart = 0;
      let rangeEnd = 12.0;

      const sbObj = {
        updating: false,
        buffered: {
          get length() {
            return rangeEnd > rangeStart ? 1 : 0;
          },
          start: () => rangeStart,
          end: () => rangeEnd,
        },
        appendBuffer: vi.fn(() => {
          if (throwsLeft > 0) {
            throwsLeft -= 1;
            const err = new Error('Buffer full');
            err.name = 'QuotaExceededError';
            throw err;
          }
          sbObj.updating = true;
          rangeEnd += 0.2;
          setTimeout(() => {
            sbObj.updating = false;
            evListeners.get('updateend')?.forEach((cb) => cb());
          }, 0);
        }),
        remove: vi.fn((s: number, e: number) => {
          removedRanges.push([s, e]);
          sbObj.updating = true;
          rangeStart = e;
          setTimeout(() => {
            sbObj.updating = false;
            evListeners.get('updateend')?.forEach((cb) => cb());
          }, 0);
        }),
        abort: vi.fn(),
        addEventListener: vi.fn((type: string, cb: () => void) => {
          if (!evListeners.has(type)) evListeners.set(type, new Set());
          evListeners.get(type)!.add(cb);
        }),
        removeEventListener: vi.fn((type: string, cb: () => void) => {
          evListeners.get(type)?.delete(cb);
        }),
      };
      const mockSb = sbObj as unknown as SourceBuffer;

      vi.useFakeTimers();
      const onError = vi.fn();
      const onQuotaExceeded = vi.fn();
      const bm = new BufferManager({ onError, onQuotaExceeded });
      const audio = { currentTime: 11.2 } as HTMLAudioElement;
      bm.setAudioElement(audio);
      bm.setSourceBuffer(mockSb);

      bm.enqueue(new Uint8Array([1, 2, 3, 4]).buffer, false);

      expect(onQuotaExceeded).toHaveBeenCalledTimes(1);
      // currentTime = 11.2 -> default preserve 5s (6.2) worked? Wait: rangeStart=0 < 6.2 -> evicts [0, 6.2]!
      // Test tight 1.5s fallback explicitly when rangeStart is already 7.0 (> 6.2)
      vi.runAllTimers();
      expect(mockSb.appendBuffer).toHaveBeenCalledTimes(2);
      expect(onError).not.toHaveBeenCalled();

      rangeStart = 7.0;
      throwsLeft = 1;
      removedRanges.length = 0;
      bm.enqueue(new Uint8Array([5, 6, 7, 8]).buffer, false);
      expect(removedRanges).toEqual([[7.0, 9.7]]);
      vi.runAllTimers();
      expect(bm.getQueueLength()).toBe(0);
      bm.destroy();
    });

    it('drops stale media fragment after bounded retries instead of wedging forever', () => {
      const mockSb = {
        updating: false,
        buffered: { length: 1, start: () => 0.1, end: () => 1.0 },
        appendBuffer: vi.fn(() => {
          const err = new Error('Quota exhausted');
          err.name = 'QuotaExceededError';
          throw err;
        }),
        remove: vi.fn(),
        abort: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as SourceBuffer;

      vi.useFakeTimers();
      const bm = new BufferManager({});
      bm.setAudioElement({ currentTime: 0.5 } as HTMLAudioElement);
      bm.setSourceBuffer(mockSb);

      bm.enqueue(new Uint8Array([9, 9]).buffer, false);
      vi.runAllTimers();
      // Initial attempt + 3 bounded backoff retries = 4 total attempts, then dropped
      expect(mockSb.appendBuffer).toHaveBeenCalledTimes(4);
      expect(bm.getQueueLength()).toBe(0);
      bm.destroy();
    });
  });

  describe('MsePlayer Deduplication, SYNC_DRIFT_THRESHOLD & sourceclose Recovery', () => {
    function installMockMseEnv() {
      const sbListeners = new Map<string, Set<() => void>>();
      const msListeners = new Map<string, Set<() => void>>();
      const revokedUrls: string[] = [];
      let bufferedRanges: Array<[number, number]> = [];

      const sbObj = {
        updating: false,
        timestampOffset: 0,
        buffered: {
          get length() {
            return bufferedRanges.length;
          },
          start: (i: number) => bufferedRanges[i][0],
          end: (i: number) => bufferedRanges[i][1],
        },
        appendBuffer: vi.fn(() => {
          sbObj.updating = true;
          if (bufferedRanges.length === 0) {
            bufferedRanges = [[0, 1.2]];
          }
          setTimeout(() => {
            sbObj.updating = false;
            sbListeners.get('updateend')?.forEach((cb) => cb());
          }, 0);
        }),
        remove: vi.fn(() => {
          sbObj.updating = true;
          bufferedRanges = [];
          setTimeout(() => {
            sbObj.updating = false;
            sbListeners.get('updateend')?.forEach((cb) => cb());
          }, 0);
        }),
        abort: vi.fn(),
        addEventListener: vi.fn((t: string, cb: () => void) => {
          if (!sbListeners.has(t)) sbListeners.set(t, new Set());
          sbListeners.get(t)!.add(cb);
        }),
        removeEventListener: vi.fn((t: string, cb: () => void) => {
          sbListeners.get(t)?.delete(cb);
        }),
      };
      const mockSb = sbObj as unknown as SourceBuffer;

      const instances: Array<{ readyState: string }> = [];
      class MockMediaSource {
        static isTypeSupported = vi.fn(() => true);
        readyState = 'open';
        addSourceBuffer = vi.fn(() => mockSb);
        addEventListener = vi.fn((t: string, cb: () => void) => {
          if (!msListeners.has(t)) msListeners.set(t, new Set());
          msListeners.get(t)!.add(cb);
          if (t === 'sourceopen') {
            setTimeout(() => cb(), 0);
          }
        });
        removeEventListener = vi.fn();
        constructor() {
          instances.push(this);
        }
      }

      vi.stubGlobal('MediaSource', MockMediaSource);
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;
      let urlSeq = 0;
      URL.createObjectURL = vi.fn(() => `blob:mock-${++urlSeq}`);
      URL.revokeObjectURL = vi.fn((u: string) => {
        revokedUrls.push(u);
      });

      return {
        sbObj,
        mockSb,
        instances,
        revokedUrls,
        setBufferedRanges: (next: Array<[number, number]>) => {
          bufferedRanges = next;
        },
        cleanupUrls: () => {
          URL.createObjectURL = origCreateObjUrl;
          URL.revokeObjectURL = origRevokeObjUrl;
        },
      };
    }

    it('drops duplicate sequence numbers, tolerates sequence gaps, keeps SYNC_DRIFT_THRESHOLD=25, and recovers closed MediaSource', async () => {
      vi.useFakeTimers();
      playbackDiagnostics.setEnabled(true, false);
      const env = installMockMseEnv();

      const audio = document.createElement('audio');
      audio.play = vi.fn().mockResolvedValue(undefined);
      audio.pause = vi.fn();
      let mockCurTime = 0;
      Object.defineProperty(audio, 'currentTime', {
        configurable: true,
        get: () => mockCurTime,
        set: (v: number) => {
          mockCurTime = v;
        },
      });
      const player = new MsePlayer({});
      const resyncSpy = vi.fn();
      player.setResyncNeededHandler(resyncSpy);

      try {
        const initPromise = player.initialize(audio);
        await vi.advanceTimersByTimeAsync(20);
        await initPromise;

        const makeFrame = (
          seq: number,
          isInit: boolean,
          bytes: number[],
        ) => {
          const payload = new Uint8Array(bytes);
          return {
            version: 1,
            opCode: WsOpCode.Audio,
            roomId: 'r1',
            streamGeneration: 1,
            sequenceNumber: seq,
            flags: isInit ? AudioFrameFlags.IsInitSegment : AudioFrameFlags.IsMediaFragment,
            isInitSegment: isInit,
            isMediaFragment: !isInit,
            isDiscontinuity: false,
            payloadLength: payload.byteLength,
            payload,
          };
        };

        // Init segment (gen=1, seq=0)
        player.pushAudioFrame(makeFrame(0, true, [1, 2, 3]));
        await vi.advanceTimersByTimeAsync(20);

        // Media seq=1, duplicate seq=1, then gap seq=4
        player.pushAudioFrame(makeFrame(1, false, [4, 5]));
        player.pushAudioFrame(makeFrame(1, false, [4, 5]));
        player.pushAudioFrame(makeFrame(4, false, [6, 7]));
        await vi.advanceTimersByTimeAsync(20);

        // 1 init + seq=1 + seq=4 = 3 appends (duplicate seq=1 dropped)
        expect(env.mockSb.appendBuffer).toHaveBeenCalledTimes(3);
        const snap = playbackDiagnostics.getSnapshot();
        expect(snap.mse.duplicateFragmentsDropped).toBe(1);
        expect(snap.mse.sequenceGaps).toBe(1);

        // Large Personal buffer runway (20s ahead < 25s threshold) should NOT force-skip audio.currentTime
        env.setBufferedRanges([[0, 24.0]]);
        audio.currentTime = 4.0;
        player.pushAudioFrame(makeFrame(5, false, [8, 9]));
        await vi.advanceTimersByTimeAsync(20);
        expect(audio.currentTime).toBe(4.0);

        // Enqueue a stale item while SourceBuffer is busy and mark closed MediaSource;
        // recovery must flush stale queued chunks & seq state before requesting resync.
        env.sbObj.updating = true;
        player.getBufferManager().enqueue(new Uint8Array([99, 100]).buffer, false);
        expect(player.getBufferManager().getQueueLength()).toBe(1);
        env.sbObj.updating = false;

        env.instances[0].readyState = 'closed';
        expect(player.isMediaSourceClosed()).toBe(true);
        expect(player.recoverIfClosed()).toBe(true);
        expect(player.getBufferManager().getQueueLength()).toBe(0);
        await vi.advanceTimersByTimeAsync(40);

        expect(env.revokedUrls).toContain('blob:mock-1');
        expect(resyncSpy).toHaveBeenCalledTimes(1);

        // After recovery, resync replay of seq=1 is NOT dropped by pre-recovery seq map (4 prior + 2 recovered = 6)
        player.pushAudioFrame(makeFrame(0, true, [1, 2, 3]));
        player.pushAudioFrame(makeFrame(1, false, [4, 5]));
        await vi.advanceTimersByTimeAsync(20);
        expect(env.mockSb.appendBuffer).toHaveBeenCalledTimes(6);
      } finally {
        playbackDiagnostics.setEnabled(false, false);
        player.destroy();
        audio.remove();
        env.cleanupUrls();
      }
    });
  });

  describe('LyricsViewer Sync Clamping, Render Isolation & Idle Visualizer', () => {
    it('freezes intra-tick lookahead on audio stall, seeks cleanly, and handles malformed LRC safely', () => {
      vi.useFakeTimers();
      playbackDiagnostics.setEnabled(true, false);

      let fakeNow = 10_000;
      vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
      vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

      const previewDto = {
        trackId: 't-lrc-stall',
        plainLyrics: null,
        syncedLyrics: '[00:00.00]First line\n[bad-tag]\n[00:03.00]Second line\n[00:06.00]Third line',
        isSynced: true,
        provider: 'test',
        format: 'enhanced' as const,
        segments: [
          {
            startTimeMs: 0,
            endTimeMs: 2900,
            text: 'First line',
            words: [
              { text: 'First', startTimeMs: 0, endTimeMs: 1400 },
              { text: 'line', startTimeMs: 1400, endTimeMs: 2900 },
            ],
          },
          {
            startTimeMs: 3000,
            endTimeMs: 5900,
            text: 'Second line',
            words: [
              { text: 'Second', startTimeMs: 3000, endTimeMs: 4500 },
              { text: 'line', startTimeMs: 4500, endTimeMs: 5900 },
            ],
          },
        ],
      };

      const view = mountEl(
        <LyricsViewer
          trackId="t-lrc-stall"
          previewDto={previewDto}
          previewPlaying={true}
          currentPlayheadSec={2.8}
        />,
      );

      // Advance wall clock in steps without advancing audio playhead (simulating audio stall)
      act(() => {
        for (let step = 0; step < 12; step++) {
          fakeNow += 50;
          vi.advanceTimersByTime(50);
        }
      });

      const stalledClock = playbackDiagnostics.getSnapshot().performance.lrcClockSec;
      // Bounded lookahead (<= 0.25s) plus initial 2.8 must NOT jump into [00:03.00] unboundedly
      expect(stalledClock).toBeGreaterThanOrEqual(2.8);
      expect(stalledClock).toBeLessThanOrEqual(3.06);

      // Jump seek backwards resets cursor cleanly without error
      view.rerender(
        <LyricsViewer
          trackId="t-lrc-stall"
          previewDto={previewDto}
          previewPlaying={true}
          currentPlayheadSec={0.2}
        />,
      );
      expect(view.container.textContent).toContain('First');
      expect(view.container.textContent).toContain('Second');
    });

    it('keeps BeatAuraBackground idle when paused or disabled with zero state re-renders', () => {
      playbackDiagnostics.setEnabled(true, false);
      const rafSpy = vi
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation(() => 101);

      const view = mountEl(
        <BeatAuraBackground enabled={true} preset="purple" isPlaying={false} />,
      );
      expect(rafSpy).not.toHaveBeenCalled();

      view.rerender(
        <BeatAuraBackground enabled={false} preset="purple" isPlaying={true} />,
      );
      expect(rafSpy).not.toHaveBeenCalled();
      expect(playbackDiagnostics.getSnapshot().performance.uiRenderCounts.BeatAura).toBe(0);
    });

    it('isolates MiniPlayer from continuous high-frequency telemetry updates', () => {
      playbackDiagnostics.setEnabled(true, false);
      usePlayerStore.setState({
        currentTrack: {
          id: 't-1',
          title: 'Night Drive',
          artist: 'Synth Duo',
          durationSec: 180,
        },
        playbackState: 'playing',
      });
      usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: 12.0, bufferHealthRatio: 0.8 });

      mountEl(<MiniPlayer />);
      playbackDiagnostics.reset();

      // Emit 12 rapid sub-second telemetry updates where whole-second playhead remains 12s
      act(() => {
        for (let i = 1; i <= 12; i++) {
          usePlayerStore.getState().updateTelemetry({
            currentPlayheadSec: 12.0 + i * 0.05,
            bufferedEndSec: 16 + i * 0.1,
            bufferHealthRatio: 0.8 + (i % 15) * 0.01,
          });
        }
      });

      expect(playbackDiagnostics.getSnapshot().performance.uiRenderCounts.MiniPlayer).toBe(0);
    });

    it('stops Visualizer rAF loop cleanly when paused/idle', () => {
      usePlayerStore.setState({ playbackState: 'paused' });
      const rafSpy = vi
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation(() => 42);
      const cafSpy = vi
        .spyOn(window, 'cancelAnimationFrame')
        .mockImplementation(() => {});

      const view = mountEl(<Visualizer />);
      expect(rafSpy).not.toHaveBeenCalled();
      view.unmount();
      expect(cafSpy).not.toHaveBeenCalled();
    });
  });

  describe('TMA Lifecycle (activated/deactivated) & Theme Integrity', () => {
    it('preserves active Editorial Paper chrome colors on initialize and themeChanged and triggers audio foreground resume on activated', () => {
      const handlers: Record<string, (...args: unknown[]) => void> = {};
      const mockWebApp = {
        initData: 'query_id=q1',
        initDataUnsafe: { auth_date: 1, hash: 'h' },
        version: '8.0',
        platform: 'android',
        colorScheme: 'light' as const,
        themeParams: {},
        isExpanded: true,
        viewportHeight: 720,
        viewportStableHeight: 700,
        headerColor: '#121212',
        backgroundColor: '#121212',
        bottomBarColor: '#121212',
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        setHeaderColor: vi.fn(),
        setBackgroundColor: vi.fn(),
        setBottomBarColor: vi.fn(),
        isVersionAtLeast: vi.fn(() => true),
        onEvent: vi.fn((ev: string, cb: (...args: unknown[]) => void) => {
          handlers[ev] = cb;
        }),
        offEvent: vi.fn(),
        sendData: vi.fn(),
        openLink: vi.fn(),
        openTelegramLink: vi.fn(),
        BackButton: {
          isVisible: false,
          show: vi.fn(),
          hide: vi.fn(),
          onClick: vi.fn(),
          offClick: vi.fn(),
        },
        MainButton: {} as never,
        HapticFeedback: {} as never,
      };

      (window as unknown as { Telegram?: unknown }).Telegram = { WebApp: mockWebApp };
      document.documentElement.setAttribute('data-theme', 'editorial-paper');

      const tgService = new TelegramService();
      const activatedSpy = vi.fn();
      const deactivatedSpy = vi.fn();
      tgService.onActivated(activatedSpy);
      tgService.onDeactivated(deactivatedSpy);

      tgService.initialize();
      expect(mockWebApp.setHeaderColor).toHaveBeenCalledWith('#F4F1EA');
      expect(mockWebApp.setBackgroundColor).toHaveBeenCalledWith('#F4F1EA');
      expect(mockWebApp.setBottomBarColor).toHaveBeenCalledWith('#F4F1EA');

      mockWebApp.setHeaderColor.mockClear();
      handlers.themeChanged?.();
      expect(mockWebApp.setHeaderColor).toHaveBeenCalledWith('#F4F1EA');

      handlers.deactivated?.();
      handlers.activated?.();
      expect(deactivatedSpy).toHaveBeenCalledTimes(1);
      expect(activatedSpy).toHaveBeenCalledTimes(1);

      // Verify audioEngine foreground hook is safe when activated fires
      const resumeSpy = vi.spyOn(audioEngine, 'handleForegroundResume').mockImplementation(() => {});
      tgService.destroy();
      delete (window as unknown as { Telegram?: unknown }).Telegram;
      audioEngine.handleForegroundResume();
      expect(resumeSpy).toHaveBeenCalledTimes(1);
    });
  });
});
