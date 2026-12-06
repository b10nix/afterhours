import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_JAM_DRIFT_CONFIG,
  evaluateJamDriftCorrection,
} from './jam-sync-controller';
import { MsePlayer } from './mse-player';
import { AudioFrameFlags } from '../types/ws.types';

describe('M8.3 Twin/Jam Playback Stability — Stutter Root-Cause Regressions', () => {
  it('requires >= 0.35s pre-roll buffer before reporting stream ready (never fires on a single 0.2s fragment)', () => {
    expect(DEFAULT_JAM_DRIFT_CONFIG.minReadyBufferedSec).toBeGreaterThanOrEqual(0.35);

    const onTransitionReady = vi.fn();
    const player = new MsePlayer({ onTransitionReady });
    const listeners: Record<string, Function[]> = {};
    let bufferedEnd = 0;
    let bufferedLen = 0;

    const mockAudio = {
      paused: true,
      currentTime: 0,
      playbackRate: 1,
      disableRemotePlayback: false,
      autoplay: false,
      pause: vi.fn(),
      play: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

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

    return (async () => {
      await player.initialize(mockAudio);
      player.prepareJamTransition({
        transitionId: 'tr-frag-check',
        generation: 2,
        basePositionSec: 0,
      });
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
        roomId: 'r-frag',
        streamGeneration: 2,
        sequenceNumber: 0,
        payloadLength: 4,
        payload: new Uint8Array([1, 2, 3, 4]),
      });
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());

      // Fragment 1 arrives (only 0.20s buffered) -> must wait for second fragment cushion
      bufferedEnd = 0.2;
      player.pushAudioFrame({
        version: 1,
        opCode: 1,
        flags: AudioFrameFlags.IsMediaFragment,
        isInitSegment: false,
        isMediaFragment: true,
        isDiscontinuity: false,
        roomId: 'r-frag',
        streamGeneration: 2,
        sequenceNumber: 1,
        payloadLength: 4,
        payload: new Uint8Array([5, 6, 7, 8]),
      });
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());
      expect(onTransitionReady).not.toHaveBeenCalled();

      // Fragment 2 arrives (0.40s buffered >= 0.35s) -> ready!
      bufferedEnd = 0.4;
      player.pushAudioFrame({
        version: 1,
        opCode: 1,
        flags: AudioFrameFlags.IsMediaFragment,
        isInitSegment: false,
        isMediaFragment: true,
        isDiscontinuity: false,
        roomId: 'r-frag',
        streamGeneration: 2,
        sequenceNumber: 2,
        payloadLength: 4,
        payload: new Uint8Array([9, 10, 11, 12]),
      });
      (mockSb as any).updating = false;
      listeners['updateend']?.forEach((cb) => cb());
      expect(onTransitionReady).toHaveBeenCalledTimes(1);

      player.destroy();
    })();
  });

  it('prevents razor-edge seeks that would leave < 0.55s buffer headroom ahead', () => {
    const razorEdge = evaluateJamDriftCorrection({
      expectedPosSec: 100.85,
      localPosSec: 100.0,
      bufferedRanges: [[95.0, 100.95]], // only 0.10s ahead of targetSeekSec!
      lastSeekAtMs: 0,
      nowMs: 10_000,
    });

    expect(razorEdge.action).not.toBe('seek');
    expect(razorEdge.targetRate).toBeLessThanOrEqual(1.03);

    const healthyHeadroom = evaluateJamDriftCorrection({
      expectedPosSec: 100.85,
      localPosSec: 99.8,
      bufferedRanges: [[95.0, 102.2]], // 1.35s ahead of targetSeekSec
      lastSeekAtMs: 0,
      nowMs: 10_000,
    });
    expect(healthyHeadroom.action).toBe('seek');
    expect(healthyHeadroom.targetSeekSec).toBeCloseTo(100.85, 2);
  });

  it('prevents speeding up inside seek cooldown when buffered ahead is thin', () => {
    const duringCooldownThin = evaluateJamDriftCorrection({
      expectedPosSec: 51.0,
      localPosSec: 50.1,
      bufferedRanges: [[48.0, 50.35]], // only 0.25s ahead of localPosSec
      lastSeekAtMs: 9000,
      nowMs: 10_000,
    });
    expect(duringCooldownThin.action).toBe('none');
    expect(duringCooldownThin.targetRate).toBe(1.0);
  });

  it('applies hysteresis on playbackRate nudging so minor clock jitter near deadband does not flip rate every tick', () => {
    // At baseline 1.0x, small jitter below enter threshold (~130ms) stays at 1.0x
    const borderline = evaluateJamDriftCorrection({
      expectedPosSec: 20.13,
      localPosSec: 20.0,
      bufferedRanges: [[10, 25]],
      lastSeekAtMs: 0,
      nowMs: 5000,
      currentRate: 1.0,
    });
    expect(borderline.action).toBe('none');
    expect(borderline.targetRate).toBe(1.0);

    // Once nudging (1.02x), drifting down to +100ms stays smoothly nudging instead of snapping off prematurely
    const keepNudging = evaluateJamDriftCorrection({
      expectedPosSec: 20.1,
      localPosSec: 20.0,
      bufferedRanges: [[10, 25]],
      lastSeekAtMs: 0,
      nowMs: 5500,
      currentRate: 1.02,
    });
    expect(keepNudging.action).toBe('rate_nudge');
    expect(keepNudging.targetRate).toBeGreaterThan(1.0);

    // Once settled within exit deadband (<= 60ms), restores 1.0x cleanly
    const settled = evaluateJamDriftCorrection({
      expectedPosSec: 20.05,
      localPosSec: 20.0,
      bufferedRanges: [[10, 25]],
      lastSeekAtMs: 0,
      nowMs: 6000,
      currentRate: 1.02,
    });
    expect(settled.action).toBe('none');
    expect(settled.targetRate).toBe(1.0);
  });

  it('does not force hard audio.currentTime seek on active playback during duplicate/sync PlaybackState snapshots within drift tolerance', async () => {
    const player = new MsePlayer();
    let currentTimeVal = 15.22;
    const setCurrentTimeSpy = vi.fn((val: number) => {
      currentTimeVal = val;
    });
    const mockAudio = {
      paused: false,
      playbackRate: 1,
      disableRemotePlayback: false,
      autoplay: false,
      pause: vi.fn(),
      play: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      get currentTime() {
        return currentTimeVal;
      },
      set currentTime(val: number) {
        setCurrentTimeSpy(val);
      },
    } as unknown as HTMLAudioElement;

    const mockSb = {
      updating: false,
      timestampOffset: 0,
      buffered: {
        length: 1,
        start: () => 10,
        end: () => 20,
      },
      appendBuffer: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as SourceBuffer;

    (player as any).engineType = 'mse';
    vi.spyOn(player as any, 'setupMediaSource').mockImplementation(async () => {
      (player as any).sb = mockSb;
      (player as any).bufferManager.setSourceBuffer(mockSb);
    });
    await player.initialize(mockAudio);

    (player as any).activeGeneration = 5;
    (player as any).minAcceptedGeneration = 5;
    (player as any).hasInitSegment = true;
    (player as any).hasAppendedMedia = true;
    (player as any).wantPlay = true;

    // Duplicate PlaybackState arrives while already actively playing, 180ms different from currentTime
    const ok = player.scheduleJamStart({
      transitionId: 'tr-dup',
      generation: 5,
      basePositionSec: 0,
      expectedPositionSec: 15.04,
      startAtServerMs: 1000,
      getServerNowMs: () => 16040,
    });
    expect(ok).toBe(true);
    // Must NOT force currentTime seek while already playing smoothly inside tolerance
    expect(setCurrentTimeSpy).not.toHaveBeenCalled();

    player.destroy();
  });

  it('maintains smooth zero-underrun sync over a simulated 100s two-participant session with jitter', () => {
    const stepMs = 500;
    const totalTicks = 200; // 100 seconds

    let serverStartMs = 10_000;
    let hostPosSec = 0;
    let guestPosSec = 0;
    let hostRate = 1.0;
    let guestRate = 1.0;
    let hostLastSeekAt = -10_000;
    let guestLastSeekAt = -10_000;
    // Server starts with ~1.0s pre-roll buffer (e.g. 0.4s ready + 0.45s lead + ~0.15s)
    let serverProducedSec = 1.0;

    let hostUnderruns = 0;
    let guestUnderruns = 0;
    let hostRateFlips = 0;
    let guestRateFlips = 0;
    let seekCount = 0;
    let maxInterClientSkewMs = 0;

    for (let i = 1; i <= totalTicks; i++) {
      const nowMs = serverStartMs + i * stepMs;
      // Inject realistic +/-120ms burst jitter on FFmpeg/network delivery for guest
      const netJitterSec = i % 11 === 0 ? -0.18 : i % 11 === 1 ? 0.18 : 0;
      serverProducedSec += stepMs / 1000;

      const hostBufEnd = Math.max(hostPosSec, serverProducedSec);
      const guestBufEnd = Math.max(guestPosSec, serverProducedSec + netJitterSec);

      hostPosSec += (stepMs / 1000) * hostRate;
      guestPosSec += (stepMs / 1000) * guestRate;

      // Occasional 20ms OS scheduling wobble on guest
      if (i === 40 || i === 120) {
        guestPosSec -= 0.04;
      }

      if (hostPosSec > hostBufEnd - 0.02) hostUnderruns += 1;
      if (guestPosSec > guestBufEnd - 0.02) guestUnderruns += 1;

      const expectedSec = (nowMs - serverStartMs) / 1000;
      const hostClockNoise = (i % 3 === 0 ? 15 : -15) / 1000;
      const guestClockNoise = (i % 4 === 0 ? -25 : 20) / 1000;

      const evalHost = evaluateJamDriftCorrection({
        expectedPosSec: expectedSec + hostClockNoise,
        localPosSec: hostPosSec,
        bufferedRanges: [[Math.max(0, hostPosSec - 10), hostBufEnd]],
        lastSeekAtMs: hostLastSeekAt,
        nowMs,
        currentRate: hostRate,
      });
      if (evalHost.action === 'seek' && evalHost.targetSeekSec !== undefined) {
        hostPosSec = evalHost.targetSeekSec;
        hostRate = 1.0;
        hostLastSeekAt = nowMs;
        seekCount += 1;
      } else {
        if (Math.abs(evalHost.targetRate - hostRate) > 0.005) hostRateFlips += 1;
        hostRate = evalHost.targetRate;
      }

      const evalGuest = evaluateJamDriftCorrection({
        expectedPosSec: expectedSec + guestClockNoise,
        localPosSec: guestPosSec,
        bufferedRanges: [[Math.max(0, guestPosSec - 10), guestBufEnd]],
        lastSeekAtMs: guestLastSeekAt,
        nowMs,
        currentRate: guestRate,
      });
      if (evalGuest.action === 'seek' && evalGuest.targetSeekSec !== undefined) {
        guestPosSec = evalGuest.targetSeekSec;
        guestRate = 1.0;
        guestLastSeekAt = nowMs;
        seekCount += 1;
      } else {
        if (Math.abs(evalGuest.targetRate - guestRate) > 0.005) guestRateFlips += 1;
        guestRate = evalGuest.targetRate;
      }

      maxInterClientSkewMs = Math.max(maxInterClientSkewMs, Math.abs(hostPosSec - guestPosSec) * 1000);
    }

    expect(hostUnderruns).toBe(0);
    expect(guestUnderruns).toBe(0);
    expect(seekCount).toBe(0);
    expect(hostRateFlips).toBeLessThanOrEqual(4);
    expect(guestRateFlips).toBeLessThanOrEqual(4);
    expect(maxInterClientSkewMs).toBeLessThan(200);
  });
});
