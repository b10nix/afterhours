import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MsePlayer } from './mse-player';
import { BufferManager } from './buffer-manager';
import {
  computeExpectedJamPositionSec,
  evaluateJamDriftCorrection,
} from './jam-sync-controller';
import { AudioFrameFlags, type DecodedAudioFrame } from '../types/ws.types';

describe('MsePlayer Dedicated Unit Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('configures audio element with disableRemotePlayback and autoplay false on initialize', async () => {
    const player = new MsePlayer();
    const mockAudio = {
      disableRemotePlayback: false,
      autoplay: true,
      pause: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    // Mock engineType and setupMediaSource to prevent browser MediaSource requirement in node test env
    (player as any).engineType = 'mse';
    vi.spyOn(player as any, 'setupMediaSource').mockResolvedValue(undefined);

    await player.initialize(mockAudio);

    expect(mockAudio.disableRemotePlayback).toBe(true);
    expect(mockAudio.autoplay).toBe(false);
    player.destroy();
  });

  it('enforces that MediaFragments are dropped until InitSegment is received', () => {
    const player = new MsePlayer();

    const mediaFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'test-room',
      streamGeneration: 1,
      sequenceNumber: 1,
      payloadLength: 8,
      payload: new Uint8Array([0, 0, 0, 8, 109, 111, 111, 102]), // dummy moof
    };

    const initFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      roomId: 'test-room',
      streamGeneration: 1,
      sequenceNumber: 0,
      payloadLength: 8,
      payload: new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]), // dummy ftyp
    };

    // Pre-condition: hasInitSegment is false
    expect((player as any).hasInitSegment).toBe(false);

    // Push media fragment first -> must be dropped
    player.pushAudioFrame(mediaFrame);
    expect((player as any).hasInitSegment).toBe(false);

    // Push init segment -> accepted
    player.pushAudioFrame(initFrame);
    expect((player as any).hasInitSegment).toBe(true);

    player.destroy();
  });

  it('rejects stale frames from previous stream generations', () => {
    const player = new MsePlayer();
    const enqueueSpy = vi.spyOn((player as any).bufferManager, 'enqueue');

    // First frame generation 2
    const gen2Frame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      roomId: 'test-room',
      streamGeneration: 2,
      sequenceNumber: 0,
      payloadLength: 4,
      payload: new Uint8Array([1, 2, 3, 4]),
    };

    player.pushAudioFrame(gen2Frame);
    expect((player as any).activeGeneration).toBe(2);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);

    // Stale frame generation 1 arrives -> must be discarded
    const gen1Frame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'test-room',
      streamGeneration: 1,
      sequenceNumber: 5,
      payloadLength: 4,
      payload: new Uint8Array([5, 6, 7, 8]),
    };

    player.pushAudioFrame(gen1Frame);
    // Queue should not have received the stale frame
    expect(enqueueSpy).toHaveBeenCalledTimes(1);

    player.destroy();
  });

  it('resets stream state and invokes abortAndClear on discontinuity', () => {
    const onPlaybackStateChange = vi.fn();
    const player = new MsePlayer({ onPlaybackStateChange });

    const abortSpy = vi.spyOn((player as any).bufferManager, 'abortAndClear').mockResolvedValue(undefined);

    player.handleDiscontinuity(5);

    expect(onPlaybackStateChange).toHaveBeenCalledWith('resynchronizing');
    expect(abortSpy).toHaveBeenCalled();

    player.destroy();
  });
});

describe('BufferManager Dedicated Unit Suite', () => {
  it('serializes appendBuffer calls and prevents InvalidStateError', () => {
    const mockSb = {
      updating: false,
      appendBuffer: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    const bm = new BufferManager();
    bm.setSourceBuffer(mockSb);

    const chunk1 = new ArrayBuffer(10);
    const chunk2 = new ArrayBuffer(20);

    // Enqueue first chunk: appendBuffer should be called immediately
    bm.enqueue(chunk1);
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(1);
    expect(mockSb.appendBuffer).toHaveBeenCalledWith(chunk1);

    // While updating is true, second chunk must remain queued
    (mockSb as any).updating = true;
    bm.enqueue(chunk2);
    // Still called only once, preventing InvalidStateError
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(1);
    expect(bm.getQueueLength()).toBe(1);

    // When updateend fires, updating becomes false, chunk2 is processed
    (mockSb as any).updating = false;
    (bm as any).handleUpdateEnd();
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(2);
    expect(mockSb.appendBuffer).toHaveBeenCalledWith(chunk2);
    expect(bm.getQueueLength()).toBe(0);

    bm.destroy();
  });

  it('handles QuotaExceededError by re-inserting chunk and triggering eviction', () => {
    const onQuotaExceeded = vi.fn();
    const mockSb = {
      updating: false,
      appendBuffer: vi.fn().mockImplementation(() => {
        const err = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      buffered: {
        length: 1,
        start: () => 0,
        end: () => 30,
      },
      remove: vi.fn(),
    } as unknown as SourceBuffer;

    const mockAudio = { currentTime: 20 } as HTMLAudioElement;

    const bm = new BufferManager({ onQuotaExceeded });
    bm.setSourceBuffer(mockSb);
    bm.setAudioElement(mockAudio);

    const chunk = new ArrayBuffer(100);
    bm.enqueue(chunk);

    // QuotaExceededError callback must be triggered
    expect(onQuotaExceeded).toHaveBeenCalledTimes(1);
    // Segment should be re-inserted at front of queue for retry after eviction
    expect(bm.getQueueLength()).toBe(1);
    // SourceBuffer.remove must be called to evict old audio
    expect(mockSb.remove).toHaveBeenCalled();

    bm.destroy();
  });

  it('evicts ranges strictly older than 10 seconds behind playhead', () => {
    const mockSb = {
      updating: false,
      buffered: {
        length: 1,
        start: vi.fn().mockReturnValue(0),
        end: vi.fn().mockReturnValue(50),
      },
      remove: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    const mockAudio = { currentTime: 30 } as HTMLAudioElement;

    const bm = new BufferManager();
    bm.setSourceBuffer(mockSb);
    bm.setAudioElement(mockAudio);

    // currentTime = 30. Threshold = 30 - 10 = 20.
    // Buffered start = 0 < 20. Must evict [0, 20).
    const evicted = bm.evictStaleRanges();
    expect(evicted).toBe(true);
    expect(mockSb.remove).toHaveBeenCalledWith(0, 20);

    bm.destroy();
  });

  it('correctly accepts and enqueues InitSegment even when combined with Discontinuity flag', () => {
    const player = new MsePlayer();
    const enqueueSpy = vi.spyOn((player as any).bufferManager, 'enqueue');

    const combinedInitFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: true,
      roomId: 'test-room',
      streamGeneration: 1,
      sequenceNumber: 0,
      payloadLength: 8,
      payload: new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]),
    };

    const subsequentMediaFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'test-room',
      streamGeneration: 1,
      sequenceNumber: 1,
      payloadLength: 8,
      payload: new Uint8Array([0, 0, 0, 8, 109, 111, 111, 102]),
    };

    expect((player as any).hasInitSegment).toBe(false);

    // Push combined init + discontinuity frame
    player.pushAudioFrame(combinedInitFrame);

    // Must NOT drop init segment!
    expect((player as any).hasInitSegment).toBe(true);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledWith(expect.any(ArrayBuffer), true);

    // Subsequent media fragment must be accepted
    player.pushAudioFrame(subsequentMediaFrame);
    expect(enqueueSpy).toHaveBeenCalledTimes(2);
    expect(enqueueSpy).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), false);

    player.destroy();
  });

  it('preserves basePositionSec when a newer generation InitSegment arrives after prepareTransition', () => {
    const player = new MsePlayer();
    const bm = (player as any).bufferManager as BufferManager;
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: { length: 0 },
      appendBuffer: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;
    bm.setSourceBuffer(mockSb);

    // Simulate active generation 2 playing
    player.pushAudioFrame({
      version: 1, opCode: 1, flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true, isMediaFragment: false, isDiscontinuity: false,
      roomId: 'r', streamGeneration: 2, sequenceNumber: 0,
      payloadLength: 4, payload: new Uint8Array([0, 0, 0, 4]),
    });

    // Seek to 60s
    player.prepareTransition(60, true);
    expect(player.getBasePosition()).toBe(60);

    // Late stale frame from gen 2 must be rejected
    player.pushAudioFrame({
      version: 1, opCode: 1, flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false, isMediaFragment: true, isDiscontinuity: false,
      roomId: 'r', streamGeneration: 2, sequenceNumber: 9,
      payloadLength: 4, payload: new Uint8Array([1, 2, 3, 4]),
    });
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(1); // Only gen 2 init was appended

    // New gen 3 init arrives: must preserve basePositionSec=60 and apply timestampOffset=60
    player.pushAudioFrame({
      version: 1, opCode: 1, flags: AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
      isInitSegment: true, isMediaFragment: false, isDiscontinuity: true,
      roomId: 'r', streamGeneration: 3, sequenceNumber: 0,
      payloadLength: 4, payload: new Uint8Array([0, 0, 0, 4]),
    });
    expect(player.getBasePosition()).toBe(60);
    expect(mockSb.timestampOffset).toBe(60);
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(2);

    player.destroy();
  });

  it('serializes BufferManager eviction before locking timestampOffset and appending queued chunks', async () => {
    let bufferedCount = 1;
    const listeners: Record<string, Function[]> = {};
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: {
        get length() { return bufferedCount; },
        start: () => 0,
        end: () => 15,
      },
      remove: vi.fn().mockImplementation(() => {
        (mockSb as any).updating = true;
      }),
      abort: vi.fn(),
      appendBuffer: vi.fn(),
      addEventListener: vi.fn((ev: string, cb: Function) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    const bm = new BufferManager();
    bm.setSourceBuffer(mockSb);

    const clearPromise = bm.abortAndClear(42.5);
    expect(bm.isResetting()).toBe(true);
    expect(mockSb.remove).toHaveBeenCalledWith(0, 15);

    // Enqueue init + frag while removal is still in-flight
    const initBuf = new ArrayBuffer(8);
    const fragBuf = new ArrayBuffer(16);
    bm.enqueue(initBuf, true);
    bm.enqueue(fragBuf, false);

    // Must NOT append while eviction is running
    expect(mockSb.appendBuffer).not.toHaveBeenCalled();

    // Complete eviction
    bufferedCount = 0;
    (mockSb as any).updating = false;
    (bm as any).handleUpdateEnd();
    await clearPromise;

    expect(bm.isResetting()).toBe(false);
    expect(mockSb.timestampOffset).toBe(42.5);
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(1);
    expect(mockSb.appendBuffer).toHaveBeenCalledWith(initBuf);

    // Complete init append -> frag appends
    (bm as any).handleUpdateEnd();
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(2);
    expect(mockSb.appendBuffer).toHaveBeenLastCalledWith(fragBuf);

    bm.destroy();
  });
});

describe('J3 Synchronized Jam Startup, Readiness & Drift Correction', () => {
  it('prepares transition, ignores older generation frames, emits readiness once buffered, and schedules start at server offset time', async () => {
    vi.useFakeTimers();
    try {
      const onTransitionReady = vi.fn();
      const onScheduledStartExecuted = vi.fn();
      const player = new MsePlayer({ onTransitionReady, onScheduledStartExecuted });

      const listeners: Record<string, Function[]> = {};
      const playMock = vi.fn().mockResolvedValue(undefined);
      const mockAudio = {
        paused: true,
        currentTime: 0,
        playbackRate: 1,
        disableRemotePlayback: false,
        autoplay: false,
        pause: vi.fn(),
        play: playMock,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as HTMLAudioElement;

      let bufferedLen = 1;
      const mockSb = {
        updating: false,
        timestampOffset: 0,
        buffered: {
          get length() {
            return bufferedLen;
          },
          start: () => 0,
          end: () => 0.4,
        },
        abort: vi.fn(),
        remove: vi.fn(() => {
          bufferedLen = 0;
          (mockSb as any).updating = true;
        }),
        appendBuffer: vi.fn(() => {
          (mockSb as any).updating = true;
          bufferedLen = 1;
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

      // Prepare transition for generation 3
      const accepted = player.prepareJamTransition({
        transitionId: 'tr-j3-1',
        generation: 3,
        basePositionSec: 0,
      });
      expect(accepted).toBe(true);

      // Complete abortAndClear microtasks
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());
      await Promise.resolve();

      // Old generation 2 binary frames must be ignored cleanly
      const enqueueSpy = vi.spyOn((player as any).bufferManager, 'enqueue');
      player.pushAudioFrame({
        version: 1,
        opCode: 1,
        flags: AudioFrameFlags.IsMediaFragment,
        isInitSegment: false,
        isMediaFragment: true,
        isDiscontinuity: false,
        roomId: 'r1',
        streamGeneration: 2,
        sequenceNumber: 1,
        payloadLength: 4,
        payload: new Uint8Array([1, 2, 3, 4]),
      });
      expect(enqueueSpy).not.toHaveBeenCalled();

      // Push generation 3 init + media fragment
      player.pushAudioFrame({
        version: 1,
        opCode: 1,
        flags: AudioFrameFlags.IsInitSegment,
        isInitSegment: true,
        isMediaFragment: false,
        isDiscontinuity: false,
        roomId: 'r1',
        streamGeneration: 3,
        sequenceNumber: 0,
        payloadLength: 4,
        payload: new Uint8Array([1, 2, 3, 4]),
      });
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());
      expect(onTransitionReady).not.toHaveBeenCalled(); // Not ready until media fragment arrives

      player.pushAudioFrame({
        version: 1,
        opCode: 1,
        flags: AudioFrameFlags.IsMediaFragment,
        isInitSegment: false,
        isMediaFragment: true,
        isDiscontinuity: false,
        roomId: 'r1',
        streamGeneration: 3,
        sequenceNumber: 1,
        payloadLength: 4,
        payload: new Uint8Array([5, 6, 7, 8]),
      });
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());

      // Ready emitted once buffered span >= 0.15s, but audio STILL paused waiting for startAtServerMs
      expect(onTransitionReady).toHaveBeenCalledTimes(1);
      expect(onTransitionReady).toHaveBeenCalledWith({
        transitionId: 'tr-j3-1',
        generation: 3,
        bufferedSec: 0.4,
      });
      expect(playMock).not.toHaveBeenCalled();

      // Stale generation scheduled start rejected
      expect(
        player.scheduleJamStart({
          transitionId: 'old',
          generation: 2,
          basePositionSec: 0,
          startAtServerMs: 10200,
          getServerNowMs: () => 10000,
        }),
      ).toBe(false);

      // Schedule synchronized start 180ms in future according to server clock offset (+5000ms)
      let serverNowMs = 10000;
      const scheduled = player.scheduleJamStart({
        transitionId: 'tr-j3-1',
        generation: 3,
        basePositionSec: 0,
        startAtServerMs: 10180,
        getServerNowMs: () => serverNowMs,
      });
      expect(scheduled).toBe(true);
      expect(playMock).not.toHaveBeenCalled();

      serverNowMs = 10180;
      vi.advanceTimersByTime(180);

      expect(playMock).toHaveBeenCalledTimes(1);
      expect(onScheduledStartExecuted).toHaveBeenCalledWith(
        expect.objectContaining({
          transitionId: 'tr-j3-1',
          generation: 3,
          startAtServerMs: 10180,
          skewMs: 0,
        }),
      );

      player.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('computes expected Jam position and applies deadband, smooth rate nudge, and cooldown-protected controlled seek', () => {
    const expected = computeExpectedJamPositionSec({
      basePositionMs: 10000,
      startAtServerMs: 5000,
      serverNowMs: 8500,
      playbackRate: 1.0,
      durationSec: 200,
    });
    expect(expected).toBeCloseTo(13.5, 3);

    // 1. Within deadband (50ms) -> none, rate 1.0
    const deadband = evaluateJamDriftCorrection({
      expectedPosSec: 13.5,
      localPosSec: 13.45,
      bufferedRanges: [[10, 20]],
      lastSeekAtMs: 0,
      nowMs: 10000,
    });
    expect(deadband.action).toBe('none');
    expect(deadband.targetRate).toBe(1.0);

    // 2. Small drift (+180ms behind) -> smooth rate nudge up (1.03)
    const nudgeBehind = evaluateJamDriftCorrection({
      expectedPosSec: 13.5,
      localPosSec: 13.32,
      bufferedRanges: [[10, 20]],
      lastSeekAtMs: 0,
      nowMs: 10000,
    });
    expect(nudgeBehind.action).toBe('rate_nudge');
    expect(nudgeBehind.targetRate).toBeGreaterThan(1.0);
    expect(nudgeBehind.targetRate).toBeLessThanOrEqual(1.05);

    // 3. Large drift (+900ms) inside buffer after cooldown -> controlled seek
    const seek = evaluateJamDriftCorrection({
      expectedPosSec: 13.5,
      localPosSec: 12.6,
      bufferedRanges: [[10, 20]],
      lastSeekAtMs: 0,
      nowMs: 10000,
    });
    expect(seek.action).toBe('seek');
    expect(seek.targetSeekSec).toBeCloseTo(13.5, 2);

    // 4. Inside seek cooldown (only 1000ms later) -> smooth nudge instead of thrashing seeks
    const duringCooldown = evaluateJamDriftCorrection({
      expectedPosSec: 14.5,
      localPosSec: 13.7,
      bufferedRanges: [[10, 20]],
      lastSeekAtMs: 10000,
      nowMs: 11000,
    });
    expect(duringCooldown.action).toBe('rate_nudge');
  });
});

describe('J4 Mobile Autoplay Rejection & Gesture Unlock', () => {
  it('detects NotAllowedError on scheduled start/autoplay without emitting error, blocks retry spam, and unlocks cleanly on gesture', async () => {
    const onPlaybackStateChange = vi.fn();
    const onError = vi.fn();
    const onAutoplayBlocked = vi.fn();
    const onAutoplayUnlocked = vi.fn();

    const player = new MsePlayer({
      onPlaybackStateChange,
      onError,
      onAutoplayBlocked,
      onAutoplayUnlocked,
    });

    const listeners: Record<string, Function[]> = {};
    const notAllowedErr = Object.assign(
      new Error("play() failed because the user didn't interact with the document first."),
      { name: 'NotAllowedError' },
    );
    const playMock = vi.fn().mockRejectedValueOnce(notAllowedErr).mockResolvedValueOnce(undefined);

    const mockAudio = {
      paused: true,
      currentTime: 0,
      playbackRate: 1,
      disableRemotePlayback: false,
      autoplay: false,
      pause: vi.fn(),
      play: playMock,
      addEventListener: vi.fn((ev: string, cb: Function) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    let bufferedLen = 1;
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: {
        get length() {
          return bufferedLen;
        },
        start: () => 0,
        end: () => 12.0,
      },
      abort: vi.fn(),
      remove: vi.fn(() => {
        bufferedLen = 0;
        (mockSb as any).updating = true;
      }),
      appendBuffer: vi.fn(() => {
        (mockSb as any).updating = true;
        bufferedLen = 1;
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

    player.pushAudioFrame({
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      roomId: 'r-autoplay',
      streamGeneration: 2,
      sequenceNumber: 0,
      payloadLength: 4,
      payload: new Uint8Array([1, 2, 3, 4]),
    });
    (mockSb as any).updating = false;
    listeners['updateend']?.forEach((cb) => cb());

    // Simulate Guest joining an already-playing Jam (startAtServerMs already elapsed)
    const scheduled = player.scheduleJamStart({
      transitionId: 'tr-join-live',
      generation: 2,
      basePositionSec: 0,
      expectedPositionSec: 4.5,
      startAtServerMs: 5500,
      getServerNowMs: () => 10000,
    });
    expect(scheduled).toBe(true);

    // Flush play() rejection microtask
    await Promise.resolve();
    await Promise.resolve();

    expect(playMock).toHaveBeenCalledTimes(1);
    expect(player.isAutoplayBlockedState()).toBe(true);
    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(onPlaybackStateChange).toHaveBeenLastCalledWith('paused');

    // Subsequent incoming media fragments must NOT spam audio.play() while blocked
    player.pushAudioFrame({
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'r-autoplay',
      streamGeneration: 2,
      sequenceNumber: 2,
      payloadLength: 4,
      payload: new Uint8Array([5, 6, 7, 8]),
    });
    (mockSb as any).updating = false;
    listeners['updateend']?.forEach((cb) => cb());
    expect(playMock).toHaveBeenCalledTimes(1);

    // Explicit user gesture unlock retries playback at authoritative Jam position
    const unlocked = await player.unlockPlayback(6.2);
    expect(unlocked).toBe(true);
    expect(playMock).toHaveBeenCalledTimes(2);
    expect(mockAudio.currentTime).toBeCloseTo(6.2, 2);
    expect(player.isAutoplayBlockedState()).toBe(false);
    expect(onAutoplayUnlocked).toHaveBeenCalledTimes(1);
    expect(onPlaybackStateChange).toHaveBeenLastCalledWith('playing');

    player.destroy();
  });

  it('distinguishes NotSupportedError decoding failures from NotAllowedError autoplay blocks', async () => {
    const onError = vi.fn();
    const onAutoplayBlocked = vi.fn();
    const onPlaybackStateChange = vi.fn();
    const player = new MsePlayer({ onError, onAutoplayBlocked, onPlaybackStateChange });

    const notSupportedErr = Object.assign(new Error('Failed to load because no supported source was found.'), {
      name: 'NotSupportedError',
    });
    const mockAudio = {
      paused: true,
      currentTime: 0,
      disableRemotePlayback: false,
      autoplay: false,
      pause: vi.fn(),
      play: vi.fn().mockRejectedValueOnce(notSupportedErr),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    (player as any).engineType = 'mse';
    vi.spyOn(player as any, 'setupMediaSource').mockResolvedValue(undefined);
    await player.initialize(mockAudio);

    await (player as any).unlockPlayback();
    expect(player.isAutoplayBlockedState()).toBe(false);
    expect(onAutoplayBlocked).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onPlaybackStateChange).toHaveBeenLastCalledWith('error');

    player.destroy();
  });

  it('recovers from buffered gap after packet loss or WS drop via forward-range seek without spamming resync', () => {
    const gapRecovery = evaluateJamDriftCorrection({
      expectedPosSec: 11.7,
      localPosSec: 5.0,
      bufferedRanges: [
        [0, 5.05],
        [12.0, 14.2],
      ],
      lastSeekAtMs: 0,
      nowMs: 10000,
    });
    expect(gapRecovery.action).toBe('seek');
    expect(gapRecovery.targetSeekSec).toBeCloseTo(12.0, 2);
  });

  it('deduplicates concurrent initialize() calls via single-flight mutex (prevents duplicate MediaSource crash)', async () => {
    const player = new MsePlayer();
    const mockAudio = {
      id: 'afterhours-audio',
      style: { display: '' },
      paused: true,
      currentTime: 0,
      readyState: 0,
      disableRemotePlayback: false,
      autoplay: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn(),
    } as unknown as HTMLAudioElement;

    (player as any).engineType = 'mse';
    let resolveSetup!: () => void;
    const setupSpy = vi.spyOn(player as any, 'setupMediaSource').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSetup = resolve;
        }),
    );

    const p1 = player.initialize(mockAudio);
    const p2 = player.initialize(mockAudio);
    expect(setupSpy).toHaveBeenCalledTimes(1);

    resolveSetup();
    const [a1, a2] = await Promise.all([p1, p2]);
    expect(a1).toBe(mockAudio);
    expect(a2).toBe(mockAudio);

    player.destroy();
  });

  it('clears minAcceptedGeneration via clearGenerationGate() so Personal gen>=3 -> Jam gen=2 handoff accepts frames', () => {
    const player = new MsePlayer();
    const bm = (player as any).bufferManager as BufferManager;
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: { length: 0 },
      appendBuffer: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;
    bm.setSourceBuffer(mockSb);

    // Simulate Solo gen 3 active
    player.pushAudioFrame({
      version: 1, opCode: 1, flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true, isMediaFragment: false, isDiscontinuity: false,
      roomId: 'user-1', streamGeneration: 3, sequenceNumber: 0,
      payloadLength: 4, payload: new Uint8Array([0, 0, 0, 4]),
    });

    // Switching Personal -> new Jam clears generation gate cleanly before prepareTransition
    player.clearGenerationGate();
    player.prepareTransition(12.5, true);
    expect((player as any).minAcceptedGeneration).toBe(0);

    // New Jam starts at streamGeneration = 2 and must be accepted cleanly
    player.pushAudioFrame({
      version: 1, opCode: 1, flags: AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
      isInitSegment: true, isMediaFragment: false, isDiscontinuity: true,
      roomId: 'jam-1', streamGeneration: 2, sequenceNumber: 0,
      payloadLength: 4, payload: new Uint8Array([0, 0, 0, 4]),
    });
    expect(player.getActiveGeneration()).toBe(2);
    expect(mockSb.appendBuffer).toHaveBeenCalledTimes(2);

    player.destroy();
  });

  it('does not re-trigger audio.play() on repeated scheduleJamStart snapshots while autoplayBlocked is true', async () => {
    const onPlaybackStateChange = vi.fn();
    const player = new MsePlayer({ onPlaybackStateChange });
    const notAllowed = Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' });
    const playMock = vi.fn().mockRejectedValue(notAllowed);
    const mockAudio = {
      paused: true,
      currentTime: 5,
      disableRemotePlayback: false,
      autoplay: false,
      pause: vi.fn(),
      play: playMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;
    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: {
        length: 1,
        start: () => 5,
        end: () => 12,
      },
      appendBuffer: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    (player as any).engineType = 'mse';
    vi.spyOn(player as any, 'setupMediaSource').mockImplementation(async () => {
      (player as any).sb = mockSb;
      (player as any).bufferManager.setSourceBuffer(mockSb);
      (player as any).hasInitSegment = true;
      (player as any).hasAppendedMedia = true;
    });
    await player.initialize(mockAudio);

    player.scheduleJamStart({
      transitionId: 'tr-1',
      generation: 2,
      basePositionSec: 5,
      startAtServerMs: 1000,
      getServerNowMs: () => 5000,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(playMock).toHaveBeenCalledTimes(1);
    expect(player.isAutoplayBlockedState()).toBe(true);

    // Repeated authoritative snapshots must NOT retry play() while blocked
    player.scheduleJamStart({
      transitionId: 'tr-1',
      generation: 2,
      basePositionSec: 5,
      startAtServerMs: 1000,
      getServerNowMs: () => 6500,
    });
    await Promise.resolve();
    expect(playMock).toHaveBeenCalledTimes(1);

    player.destroy();
  });
});
