import { describe, it, expect, beforeEach, vi } from 'vitest';
import { usePlayerStore } from '../stores/player.store';
import { useQueueStore } from '../stores/queue.store';
import { BufferManager } from './buffer-manager';
import { audioEffects } from './audio-effects';
import { MsePlayer } from './mse-player';
import { EQ_BAND_FREQUENCIES, EQ_PRESETS } from '../types/eq.types';
import { AudioFrameFlags, type DecodedAudioFrame } from '../types/ws.types';

describe('Player Store', () => {
  beforeEach(() => {
    usePlayerStore.getState().reset();
  });

  it('initializes with default idle state and zero drift', () => {
    const state = usePlayerStore.getState();
    expect(state.playbackState).toBe('idle');
    expect(state.volume).toBe(1.0);
    expect(state.isMuted).toBe(false);
    expect(state.hasDriftWarning).toBe(false);
    expect(state.telemetry.driftSec).toBe(0);
  });

  it('clamps volume to [0, 1] and updates mute state on 0 volume', () => {
    const store = usePlayerStore.getState();
    store.setVolume(1.5);
    expect(usePlayerStore.getState().volume).toBe(1.0);

    store.setVolume(-0.5);
    expect(usePlayerStore.getState().volume).toBe(0);
    expect(usePlayerStore.getState().isMuted).toBe(true);
  });

  it('triggers drift warning when drift exceeds 5.0 seconds', () => {
    const store = usePlayerStore.getState();
    store.setDrift(3.2);
    expect(usePlayerStore.getState().hasDriftWarning).toBe(false);

    store.setDrift(5.1);
    expect(usePlayerStore.getState().hasDriftWarning).toBe(true);

    store.setDrift(4.9);
    expect(usePlayerStore.getState().hasDriftWarning).toBe(false);
  });

  it('updates telemetry correctly', () => {
    const store = usePlayerStore.getState();
    store.updateTelemetry({
      bufferedEndSec: 12.5,
      currentPlayheadSec: 10.0,
      driftSec: 2.5,
      activeGeneration: 3,
      engineType: 'mse',
    });

    const state = usePlayerStore.getState();
    expect(state.telemetry.bufferedEndSec).toBe(12.5);
    expect(state.telemetry.currentPlayheadSec).toBe(10.0);
    expect(state.telemetry.driftSec).toBe(2.5);
    expect(state.telemetry.activeGeneration).toBe(3);
    expect(state.telemetry.engineType).toBe('mse');
    expect(state.hasDriftWarning).toBe(false);
  });
});

describe('Queue Store', () => {
  beforeEach(() => {
    useQueueStore.getState().clearQueue();
  });

  it('manages queue items and sequential navigation', () => {
    const queue = useQueueStore.getState();
    queue.addItem({ id: '1', title: 'Track 1', artist: 'Artist A' });
    queue.addItem({ id: '2', title: 'Track 2', artist: 'Artist B' });

    expect(useQueueStore.getState().items.length).toBe(2);
    expect(useQueueStore.getState().getCurrentItem()?.id).toBe('1');

    const next = useQueueStore.getState().nextTrack();
    expect(next?.id).toBe('2');
    expect(useQueueStore.getState().currentIndex).toBe(1);

    const prev = useQueueStore.getState().prevTrack();
    expect(prev?.id).toBe('1');
    expect(useQueueStore.getState().currentIndex).toBe(0);
  });
});

describe('Buffer Manager', () => {
  it('instantiates and handles queue serialization', () => {
    const onDriftUpdate = vi.fn();
    const bm = new BufferManager({ onDriftUpdate });

    expect(bm.getQueueLength()).toBe(0);

    const mockBuffer = new ArrayBuffer(128);
    bm.enqueue(mockBuffer);

    // Without an attached open SourceBuffer, the queue holds the fragment
    expect(bm.getQueueLength()).toBe(1);

    bm.clearQueue();
    expect(bm.getQueueLength()).toBe(0);
    bm.destroy();
  });
});

describe('Web Audio DSP Equalizer', () => {
  it('supports the 14 canonical Rheoson + Editorial EQ presets', () => {
    expect(EQ_PRESETS.length).toBe(14);
    const presetIds = EQ_PRESETS.map((p) => p.id);
    expect(presetIds).toContain('flat');
    expect(presetIds).toContain('warm');
    expect(presetIds).toContain('bass');
    expect(presetIds).toContain('treble');
    expect(presetIds).toContain('vocal');
    expect(presetIds).toContain('electronic');
    expect(presetIds).toContain('hiphop');
    expect(presetIds).toContain('rock');
    expect(presetIds).toContain('jazz');
    expect(presetIds).toContain('classical');
    expect(presetIds).toContain('podcast');
    expect(presetIds).toContain('acoustic');
    expect(presetIds).toContain('loudness');
    expect(presetIds).toContain('night');
  });

  it('has correct 5 band frequencies [60, 230, 910, 3600, 14000]', () => {
    expect(EQ_BAND_FREQUENCIES).toEqual([60, 230, 910, 3600, 14000]);
  });

  it('updates state when switching presets', () => {
    audioEffects.setPreset('rock');
    let state = audioEffects.getState();
    expect(state.activePresetId).toBe('rock');
    expect(state.customGains).toEqual([5, 3, 4, 5, 4]);

    audioEffects.setPreset('flat');
    state = audioEffects.getState();
    expect(state.activePresetId).toBe('flat');
    expect(state.customGains).toEqual([0, 0, 0, 0, 0]);
  });

  it('clamps custom band gains to [-12, +12] dB', () => {
    audioEffects.setBandGain(0, 20); // Frequency 60Hz
    expect(audioEffects.getState().customGains[0]).toBe(12);

    audioEffects.setBandGain(0, -18);
    expect(audioEffects.getState().customGains[0]).toBe(-12);

    audioEffects.resetToFlat();
    expect(audioEffects.getState().customGains[0]).toBe(0);
  });

  it('toggles Bass Boost (+6dB @ 120Hz), Normalization, and Mono downmix', () => {
    audioEffects.setBassBoost(true);
    expect(audioEffects.getState().bassBoostEnabled).toBe(true);

    audioEffects.setNormalization(true);
    expect(audioEffects.getState().normalizationEnabled).toBe(true);

    audioEffects.setMono(true);
    expect(audioEffects.getState().monoEnabled).toBe(true);

    audioEffects.setBassBoost(false);
    expect(audioEffects.getState().bassBoostEnabled).toBe(false);
  });
});

describe('MSE / MMS Engine & Frame Consumer Contract', () => {
  it('detects engine capability gracefully in test environment', () => {
    const engineType = MsePlayer.detectEngineType();
    expect(['mse', 'mms', 'unsupported']).toContain(engineType);
  });

  it('implements IAudioFrameConsumer contract and drops media fragments before InitSegment', () => {
    const player = new MsePlayer();

    // Media fragment arriving before InitSegment
    const mediaFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsMediaFragment,
      isInitSegment: false,
      isMediaFragment: true,
      isDiscontinuity: false,
      roomId: 'room-1',
      streamGeneration: 1,
      sequenceNumber: 1,
      payloadLength: 10,
      payload: new Uint8Array([1, 2, 3, 4, 5]),
    };

    // Should not throw and should drop without throwing error
    expect(() => player.pushAudioFrame(mediaFrame)).not.toThrow();

    // Init segment arriving
    const initFrame: DecodedAudioFrame = {
      version: 1,
      opCode: 1,
      flags: AudioFrameFlags.IsInitSegment,
      isInitSegment: true,
      isMediaFragment: false,
      isDiscontinuity: false,
      roomId: 'room-1',
      streamGeneration: 1,
      sequenceNumber: 0,
      payloadLength: 10,
      payload: new Uint8Array([0x66, 0x74, 0x79, 0x70]),
    };

    expect(() => player.pushAudioFrame(initFrame)).not.toThrow();

    // Now media fragment is accepted
    expect(() => player.pushAudioFrame(mediaFrame)).not.toThrow();

    // Discontinuity reset
    expect(() => player.handleDiscontinuity(2)).not.toThrow();
    expect(() => player.resetStream(3)).not.toThrow();

    player.destroy();
  });

  it('AudioEngine.scheduleJamStart proceeds even when AudioContext.resume() stays pending on reload', async () => {
    const { audioEngine } = await import('./audio-engine');
    const unlockSpy = vi.spyOn(audioEffects, 'unlock').mockImplementation(() => new Promise(() => {}));
    const msePlayer = audioEngine.getMsePlayer();
    const schedSpy = vi.spyOn(msePlayer, 'scheduleJamStart').mockReturnValue(true);
    (audioEngine as any).isInitialized = true;

    const scheduled = await audioEngine.scheduleJamStart({
      transitionId: 'tr-pending-ctx',
      generation: 2,
      basePositionSec: 0,
      startAtServerMs: 1000,
      getServerNowMs: () => 5000,
    });

    expect(scheduled).toBe(true);
    expect(schedSpy).toHaveBeenCalledTimes(1);

    schedSpy.mockRestore();
    unlockSpy.mockRestore();
  });
});
