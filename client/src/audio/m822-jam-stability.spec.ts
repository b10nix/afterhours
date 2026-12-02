import { describe, it, expect, beforeEach, vi } from 'vitest';
import { evaluateJamDriftCorrection } from './jam-sync-controller';
import { useRoomStore } from '../stores/room.store';
import { MsePlayer } from './mse-player';

describe('M8.2.2 Jam Playback Stability & Timeline Integrity', () => {
  beforeEach(() => {
    useRoomStore.getState().reset();
  });

  it('rejects stale 03:21 backward position snapshot when playback is at 04:00, then accepts 04:01', () => {
    const now = Date.now();
    const roomBase = {
      roomId: 'room-jam-1',
      sessionId: 'room-jam-1',
      trackId: 'track-1',
      streamGeneration: 2,
      isPlaying: true,
      status: 'playing' as const,
      state: 'playing' as const,
    };

    // Current position = 04:00 (240,000 ms)
    const accepted240 = useRoomStore.getState().setPlaybackState({
      ...roomBase,
      revision: 10,
      basePositionMs: 240_000,
      startAtServerMs: now,
    });
    expect(accepted240).toBe(true);

    // Stale position update = 03:21 (201,000 ms) on same generation without seek reason
    const rejected201 = useRoomStore.getState().setPlaybackState({
      ...roomBase,
      revision: 10,
      basePositionMs: 201_000,
      startAtServerMs: now,
    });
    expect(rejected201).toBe(false);
    expect(useRoomStore.getState().playbackState?.basePositionMs).toBe(240_000);

    // Older revision is also rejected
    const rejectedOldRev = useRoomStore.getState().setPlaybackState({
      ...roomBase,
      revision: 9,
      basePositionMs: 201_000,
      startAtServerMs: now,
    });
    expect(rejectedOldRev).toBe(false);

    // Older streamGeneration is rejected
    const rejectedOldGen = useRoomStore.getState().setPlaybackState({
      ...roomBase,
      streamGeneration: 1,
      revision: 11,
      basePositionMs: 201_000,
      startAtServerMs: now,
    });
    expect(rejectedOldGen).toBe(false);

    // New current position = 04:01 (241,000 ms) is accepted
    const accepted241 = useRoomStore.getState().setPlaybackState({
      ...roomBase,
      revision: 11,
      basePositionMs: 241_000,
      startAtServerMs: now,
    });
    expect(accepted241).toBe(true);
    expect(useRoomStore.getState().playbackState?.basePositionMs).toBe(241_000);
  });

  it('allows intentional backward seek when reason is seek', () => {
    const now = Date.now();
    useRoomStore.getState().setPlaybackState({
      roomId: 'room-jam-1',
      sessionId: 'room-jam-1',
      trackId: 'track-1',
      streamGeneration: 2,
      revision: 10,
      isPlaying: true,
      status: 'playing',
      state: 'playing',
      basePositionMs: 240_000,
      startAtServerMs: now,
    });

    const acceptedSeek = useRoomStore.getState().setPlaybackState({
      roomId: 'room-jam-1',
      sessionId: 'room-jam-1',
      trackId: 'track-1',
      streamGeneration: 3,
      revision: 11,
      reason: 'seek',
      isPlaying: true,
      status: 'playing',
      state: 'playing',
      basePositionMs: 201_000,
      startAtServerMs: now,
    });
    expect(acceptedSeek).toBe(true);
    expect(useRoomStore.getState().playbackState?.basePositionMs).toBe(201_000);
  });

  it('prevents playbackRate speed-up when MSE buffered ahead is thin (< 0.8s)', () => {
    const thinEval = evaluateJamDriftCorrection({
      expectedPosSec: 100.3,
      localPosSec: 100.0,
      bufferedRanges: [[95.0, 100.25]], // only 0.25s ahead
      lastSeekAtMs: 0,
      nowMs: 5000,
    });
    expect(thinEval.action).toBe('none');
    expect(thinEval.targetRate).toBe(1.0);

    const healthyEval = evaluateJamDriftCorrection({
      expectedPosSec: 100.3,
      localPosSec: 100.0,
      bufferedRanges: [[95.0, 102.0]], // 2.0s ahead
      lastSeekAtMs: 0,
      nowMs: 5000,
    });
    expect(healthyEval.action).toBe('rate_nudge');
    expect(healthyEval.targetRate).toBeGreaterThan(1.0);
  });

  it('preserves live currentTime instead of snapping backward during generation transition', () => {
    const player = new MsePlayer();
    const fakeAudio = {
      currentTime: 240,
      paused: true,
      pause: vi.fn(),
      dataset: {},
    } as unknown as HTMLAudioElement;
    (player as any).audio = fakeAudio;
    (player as any).activeGeneration = 1;
    (player as any).minAcceptedGeneration = 1;
    (player as any).basePositionSec = 10;
    (player as any).bufferManager = {
      abortAndClear: vi.fn().mockResolvedValue(undefined),
      setTimestampOffset: vi.fn(),
      enqueue: vi.fn(),
      isResetting: () => false,
    };

    player.pushAudioFrame({
      version: 1,
      opCode: 0x01,
      roomId: 'room-1',
      streamGeneration: 2,
      sequenceNumber: 0,
      flags: 0x01,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      payloadLength: 4,
      payload: new Uint8Array([0, 0, 0, 8]),
    });

    expect((player as any).basePositionSec).toBe(240);
  });
});
