/**
 * Master Audio Engine
 * Coordinates MSE / MMS playback, Web Audio DSP effects, Media Session API,
 * and Authoritative Zustand Store synchronization.
 */

import { usePlayerStore } from '../stores/player.store';
import type { AudioEngineType, AudioMetadata, PlaybackState } from '../types/player.types';
import type { DecodedAudioFrame, IAudioFrameConsumer } from '../types/ws.types';
import { audioEffects } from './audio-effects';
import { MediaSessionManager } from './media-session';
import { MsePlayer } from './mse-player';
import { isExperimentalNativeAudioEnabled, NativeJamAudioPlayer } from './native-jam-audio';

class AudioEngine implements IAudioFrameConsumer {
  private msePlayer: MsePlayer;
  private nativeJamPlayer: NativeJamAudioPlayer;
  private useNativeJam = false;
  private mediaSession: MediaSessionManager;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;
  private transitionReadyListeners = new Set<
    (info: { transitionId: string; generation: number; bufferedSec: number }) => void
  >();
  private fallbackListeners = new Set<(reason: string) => void>();

  constructor() {
    this.msePlayer = new MsePlayer({
      onPlaybackStateChange: (state: PlaybackState) => {
        usePlayerStore.getState().setPlaybackState(state);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
      },
      onDriftUpdate: (driftSec, bufferedEnd, currentTime) => {
        usePlayerStore.getState().updateTelemetry({
          driftSec,
          bufferedEndSec: bufferedEnd,
          currentPlayheadSec: currentTime,
          bufferHealthRatio: Math.min(1, Math.max(0, (bufferedEnd - currentTime) / 5.0)),
        });
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (currentTrack?.durationSec && currentTrack.durationSec > 0) {
          this.mediaSession.updatePositionState(currentTrack.durationSec, currentTime);
        }
      },
      onError: () => {
        usePlayerStore.getState().setAutoplayBlocked(false);
        usePlayerStore.getState().setPlaybackState('error');
      },
      onAutoplayBlocked: () => {
        usePlayerStore.getState().setAutoplayBlocked(true);
        usePlayerStore.getState().setPlaybackState('paused');
      },
      onAutoplayUnlocked: () => {
        usePlayerStore.getState().setAutoplayBlocked(false);
      },
      onTransitionReady: (info) => {
        for (const listener of this.transitionReadyListeners) {
          try {
            listener(info);
          } catch {
            // Ignored
          }
        }
      },
      onScheduledStartExecuted: (info) => {
        if (!this.useNativeJam) {
          usePlayerStore.getState().updateTelemetry({
            startupSkewMs: info.skewMs,
          });
        }
      },
    });

    this.nativeJamPlayer = new NativeJamAudioPlayer({
      onPlaybackStateChange: (state: PlaybackState) => {
        if (!this.useNativeJam) return;
        usePlayerStore.getState().setPlaybackState(state);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
      },
      onDriftUpdate: (bufferedEnd, currentTime) => {
        if (!this.useNativeJam) return;
        usePlayerStore.getState().updateTelemetry({
          driftSec: Math.max(0, bufferedEnd - currentTime),
          bufferedEndSec: bufferedEnd,
          currentPlayheadSec: currentTime,
          bufferHealthRatio: Math.min(1, Math.max(0, (bufferedEnd - currentTime) / 5.0)),
        });
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (currentTrack?.durationSec && currentTrack.durationSec > 0) {
          this.mediaSession.updatePositionState(currentTrack.durationSec, currentTime);
        }
      },
      onAutoplayBlocked: () => {
        if (!this.useNativeJam) return;
        usePlayerStore.getState().setAutoplayBlocked(true);
        usePlayerStore.getState().setPlaybackState('paused');
      },
      onAutoplayUnlocked: () => {
        if (!this.useNativeJam) return;
        usePlayerStore.getState().setAutoplayBlocked(false);
      },
      onTransitionReady: (info) => {
        if (!this.useNativeJam) return;
        for (const listener of this.transitionReadyListeners) {
          try {
            listener(info);
          } catch {
            // Ignored
          }
        }
      },
      onFallbackRequired: (reason) => {
        console.warn(`[AudioEngine] Experimental native Jam transport failed (${reason}); falling back to MSE`);
        const prevGen = this.nativeJamPlayer.getActiveGeneration();
        this.deactivateNativeJamMode();
        if (prevGen > 0) {
          void this.msePlayer.prepareJamTransition({
            transitionId: `fallback-${prevGen}`,
            generation: prevGen,
            basePositionSec: 0,
          });
        }
        for (const listener of this.fallbackListeners) {
          try {
            listener(reason);
          } catch {
            // Ignored
          }
        }
      },
      onScheduledStartExecuted: (info) => {
        if (!this.useNativeJam) return;
        usePlayerStore.getState().updateTelemetry({
          startupSkewMs: info.skewMs,
        });
      },
    });

    this.mediaSession = new MediaSessionManager({
      onPlay: () => {
        this.play();
      },
      onPause: () => {
        // Contract: Pause on room stream behaves as local mute
        this.setMuted(true);
      },
      onStop: () => {
        this.stop();
      },
    });

    // Sync initial engine type into store
    usePlayerStore.getState().updateTelemetry({
      engineType: this.msePlayer.getEngineType(),
    });
  }

  /**
   * Initializes the audio subsystem and attaches Web Audio effects (single-flight safe).
   */
  public async initialize(existingAudio?: HTMLAudioElement): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const audio = await this.msePlayer.initialize(existingAudio);

        // Attach Web Audio effects graph memoized to this audio element
        audioEffects.attach(audio);

        // Set initial volume & mute from store
        const { volume, isMuted } = usePlayerStore.getState();
        this.msePlayer.setVolume(volume);
        this.msePlayer.setMuted(isMuted);

        this.isInitialized = true;
      } catch (err) {
        usePlayerStore.getState().setPlaybackState('error');
        throw err;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  /**
   * Resumes AudioContext inside a user-gesture handler without altering stream state.
   */
  public unlockAudioContext(): void {
    void audioEffects.unlock().catch(() => {});
  }

  public clearGenerationGate(): void {
    this.msePlayer.clearGenerationGate();
  }

  public async play(): Promise<void> {
    if (!this.isInitialized) {
      await this.initialize();
    }
    // Never await AudioContext.resume() before play() — browsers keep resume() pending
    // until user gesture, which would stall HTMLAudioElement.play() -> NotAllowedError detection.
    void audioEffects.unlock().catch(() => {});
    await this.msePlayer.play();
  }

  /**
   * Unlocks Web Audio & HTMLAudioElement inside a user gesture without resetting stream/socket.
   */
  public async unlockPlayback(targetPositionSec?: number): Promise<boolean> {
    void audioEffects.unlock();
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      const unlocked = await this.nativeJamPlayer.unlockPlayback(targetPositionSec);
      if (unlocked) {
        usePlayerStore.getState().setAutoplayBlocked(false);
      }
      return unlocked;
    }
    if (!this.isInitialized) {
      await this.initialize();
    }
    const unlocked = await this.msePlayer.unlockPlayback(targetPositionSec);
    if (unlocked) {
      usePlayerStore.getState().setAutoplayBlocked(false);
    }
    return unlocked;
  }

  public isAutoplayBlocked(): boolean {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return this.nativeJamPlayer.isAutoplayBlockedState();
    }
    return this.msePlayer.isAutoplayBlockedState();
  }

  public pause(): void {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      this.nativeJamPlayer.pause();
      return;
    }
    this.msePlayer.pause();
  }

  public stop(): void {
    this.deactivateNativeJamMode();
    this.msePlayer.stop();
  }

  public setVolume(volume: number): void {
    usePlayerStore.getState().setVolume(volume);
    this.msePlayer.setVolume(volume);
    this.nativeJamPlayer.setVolume(volume);
  }

  public setMuted(isMuted: boolean): void {
    usePlayerStore.getState().setMuted(isMuted);
    this.msePlayer.setMuted(isMuted);
    this.nativeJamPlayer.setMuted(isMuted);
  }

  public toggleMute(): void {
    const nextMuted = !usePlayerStore.getState().isMuted;
    this.setMuted(nextMuted);
  }

  public setTrackMetadata(metadata: AudioMetadata | null): void {
    usePlayerStore.getState().setCurrentTrack(metadata);
    this.mediaSession.updateMetadata(metadata);
  }

  public setMediaSessionHandlers(handlers: { onPlay?: () => void; onPause?: () => void; onStop?: () => void }): void {
    this.mediaSession.setHandlers({
      onPlay: handlers.onPlay || (() => this.play()),
      onPause: handlers.onPause || (() => this.setMuted(true)),
      onStop: handlers.onStop || (() => this.stop()),
    });
  }

  public setIsDevStream(isDev: boolean): void {
    usePlayerStore.getState().setIsDevStream(isDev);
  }

  // -------------------------------------------------------------
  // IAudioFrameConsumer Implementation
  // -------------------------------------------------------------

  public pushAudioFrame(frame: DecodedAudioFrame): void {
    if (this.useNativeJam) {
      return;
    }
    if (!this.isInitialized) {
      this.initialize().catch(() => {});
    }

    usePlayerStore.getState().updateTelemetry({
      activeGeneration: frame.streamGeneration,
    });

    this.msePlayer.pushAudioFrame(frame);
  }

  private deactivateNativeJamMode(): void {
    if (!this.useNativeJam && !this.nativeJamPlayer.isActive()) {
      return;
    }
    this.useNativeJam = false;
    this.nativeJamPlayer.deactivate();
    const mseAudio = this.msePlayer.getAudioElement();
    if (mseAudio) {
      audioEffects.attach(mseAudio);
    }
    usePlayerStore.getState().updateTelemetry({
      engineType: this.msePlayer.getEngineType(),
    });
  }

  public isUsingNativeJamTransport(): boolean {
    return this.useNativeJam && this.nativeJamPlayer.isActive();
  }

  public getNativeJamBufferedRanges(): Array<[number, number]> {
    return this.nativeJamPlayer.getBufferedRanges();
  }

  public getNativeJamGeneration(): number {
    return this.nativeJamPlayer.getActiveGeneration();
  }

  /**
   * Attempts experimental Jam-only native HTML5 Audio transport for Vault tracks
   * when feature flag is enabled. Returns false to use standard MSE transport.
   */
  public tryPrepareNativeJamTransition(options: {
    roomId: string;
    trackId: string | null | undefined;
    transitionId: string;
    generation: number;
    basePositionSec: number;
    isExternalSource: boolean;
  }): boolean {
    if (
      !isExperimentalNativeAudioEnabled() ||
      options.isExternalSource ||
      !options.trackId
    ) {
      this.deactivateNativeJamMode();
      return false;
    }

    this.msePlayer.setJamModeSyncActive(true);
    this.msePlayer.clearScheduledStart();
    const mseAudio = this.msePlayer.getAudioElement();
    if (mseAudio && !mseAudio.paused) {
      mseAudio.pause();
    }

    this.useNativeJam = true;
    const nativeAudio = this.nativeJamPlayer.prepareTransition({
      roomId: options.roomId,
      trackId: options.trackId,
      transitionId: options.transitionId,
      generation: options.generation,
      basePositionSec: options.basePositionSec,
    });
    const { volume, isMuted } = usePlayerStore.getState();
    this.nativeJamPlayer.setVolume(volume);
    this.nativeJamPlayer.setMuted(isMuted);
    audioEffects.attach(nativeAudio);
    void audioEffects.unlock().catch(() => {});
    usePlayerStore.getState().updateTelemetry({
      engineType: 'native-experimental',
      activeGeneration: options.generation,
    });
    return true;
  }

  public setBasePosition(basePositionSec: number): void {
    this.msePlayer.setBasePosition(basePositionSec);
  }

  public async prepareTransition(targetPositionSec = 0, shouldPlay = true): Promise<void> {
    this.msePlayer.prepareTransition(targetPositionSec, shouldPlay);
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
      this.msePlayer.setBasePosition(targetPositionSec);
    }
    if (shouldPlay) {
      void audioEffects.unlock().catch(() => {});
    }
  }

  public async prepareJamTransition(options: {
    transitionId: string;
    generation: number;
    basePositionSec: number;
  }): Promise<boolean> {
    this.deactivateNativeJamMode();
    const accepted = this.msePlayer.prepareJamTransition(options);
    if (!accepted) return false;
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
      this.msePlayer.setBasePosition(options.basePositionSec);
    }
    void audioEffects.unlock().catch(() => {});
    return true;
  }

  public async scheduleJamStart(params: {
    transitionId?: string | null;
    generation: number;
    basePositionSec: number;
    expectedPositionSec?: number;
    startAtServerMs: number;
    getServerNowMs: () => number;
  }): Promise<boolean> {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      void audioEffects.unlock().catch(() => {});
      return this.nativeJamPlayer.scheduleStart(params);
    }
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
    }
    // Fire-and-forget AudioContext unlock so a browser-suspended AudioContext
    // never blocks scheduleJamStart() from setting wantPlay and triggering play() -> NotAllowedError.
    void audioEffects.unlock().catch(() => {});
    return this.msePlayer.scheduleJamStart(params);
  }

  public onTransitionReady(
    handler: (info: { transitionId: string; generation: number; bufferedSec: number }) => void,
  ): () => void {
    this.transitionReadyListeners.add(handler);
    return () => this.transitionReadyListeners.delete(handler);
  }

  public onNativeFallback(handler: (reason: string) => void): () => void {
    this.fallbackListeners.add(handler);
    return () => this.fallbackListeners.delete(handler);
  }

  public setJamModeSyncActive(enabled: boolean): void {
    if (!enabled) {
      this.deactivateNativeJamMode();
    }
    this.msePlayer.setJamModeSyncActive(enabled);
  }

  public applyJamPlaybackAdjustment(params: {
    targetRate: number;
    targetSeekSec?: number;
  }): boolean {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return this.nativeJamPlayer.applyAdjustment(params);
    }
    return this.msePlayer.applyJamPlaybackAdjustment(params);
  }

  public resetPlaybackRate(): void {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      this.nativeJamPlayer.resetPlaybackRate();
    }
    this.msePlayer.resetPlaybackRate();
  }

  public clearScheduledStart(): void {
    this.nativeJamPlayer.clearScheduledStart();
    this.msePlayer.clearScheduledStart();
  }

  public resetSession(shouldPlay = false): void {
    this.deactivateNativeJamMode();
    this.msePlayer.resetSession(shouldPlay);
  }

  public handleDiscontinuity(streamGeneration: number, basePositionSec?: number): void {
    usePlayerStore.getState().updateTelemetry({
      activeGeneration: streamGeneration,
    });
    this.msePlayer.handleDiscontinuity(streamGeneration, basePositionSec);
  }

  public resetStream(streamGeneration: number, basePositionSec?: number): void {
    usePlayerStore.getState().updateTelemetry({
      activeGeneration: streamGeneration,
    });
    this.msePlayer.resetStream(streamGeneration, basePositionSec);
  }

  public getDiagnostics() {
    const mse = this.msePlayer.getDiagnostics();
    const fx = audioEffects.getDiagnostics();
    const nativeActive = this.useNativeJam && this.nativeJamPlayer.isActive();
    const nativeAudio = this.nativeJamPlayer.getAudioElement();
    const audioElementCount =
      typeof document !== 'undefined' ? document.querySelectorAll('audio').length : 0;
    return {
      audioElementCount,
      ...fx,
      ...mse,
      nativeJamActive: nativeActive,
      ...(nativeActive && nativeAudio
        ? {
            activeGeneration: this.nativeJamPlayer.getActiveGeneration(),
            autoplayBlocked: this.nativeJamPlayer.isAutoplayBlockedState(),
            bufferedRanges: this.nativeJamPlayer.getBufferedRanges(),
            currentTime: nativeAudio.currentTime,
            paused: nativeAudio.paused,
            readyState: nativeAudio.readyState,
          }
        : {}),
    };
  }

  // -------------------------------------------------------------
  // Visualizer & Graph Accessors
  // -------------------------------------------------------------

  public getAnalyserNode(): AnalyserNode | null {
    return audioEffects.getAnalyser();
  }

  public getAudioElement(): HTMLAudioElement | null {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return this.nativeJamPlayer.getAudioElement();
    }
    return this.msePlayer.getAudioElement();
  }

  public getEngineType(): AudioEngineType {
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return 'native-experimental';
    }
    return this.msePlayer.getEngineType();
  }

  public getMsePlayer(): MsePlayer {
    return this.msePlayer;
  }

  public getAudioEffects(): typeof audioEffects {
    return audioEffects;
  }

  public destroy(): void {
    this.msePlayer.destroy();
    this.mediaSession.destroy();
    this.isInitialized = false;
  }
}

export const audioEngine = new AudioEngine();
