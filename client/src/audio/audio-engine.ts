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
import { playbackDiagnostics } from './playback-diagnostics';
import { telegramService } from '../services/telegram.service';

class AudioEngine implements IAudioFrameConsumer {
  private msePlayer: MsePlayer;
  private nativeJamPlayer: NativeJamAudioPlayer;
  private useNativeJam = false;
  private clientPlaybackGeneration = 0;
  private mediaSession: MediaSessionManager;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;
  private lifecycleBound = false;
  private boundVisibilityHandler: (() => void) | null = null;
  private unsubTmaActivated: (() => void) | null = null;
  private unsubTmaDeactivated: (() => void) | null = null;
  private transitionReadyListeners = new Set<
    (info: { transitionId: string; generation: number; bufferedSec: number }) => void
  >();
  private fallbackListeners = new Set<(reason: string) => void>();

  private resolveActiveClientGeneration(clientGen?: number): number | null {
    const storeGen = usePlayerStore.getState().playbackGeneration;
    if (typeof clientGen === 'number') {
      if (clientGen !== this.clientPlaybackGeneration || clientGen !== storeGen) {
        return null;
      }
      return clientGen;
    }
    if (this.clientPlaybackGeneration !== storeGen) {
      return null;
    }
    return this.clientPlaybackGeneration;
  }

  constructor() {
    this.msePlayer = new MsePlayer({
      onPlaybackStateChange: (state: PlaybackState) => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setPlaybackState(state, activeGen);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
        playbackDiagnostics.recordSessionContext({ playbackState: state });
      },
      onDriftUpdate: (driftSec, bufferedEnd, currentTime) => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().updateTelemetry(
          {
            driftSec,
            bufferedEndSec: bufferedEnd,
            bufferedRanges: this.msePlayer.getBufferedRanges(),
            currentPlayheadSec: currentTime,
            bufferHealthRatio: Math.min(1, Math.max(0, (bufferedEnd - currentTime) / 5.0)),
          },
          activeGen,
        );
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (currentTrack?.durationSec && currentTrack.durationSec > 0) {
          this.mediaSession.updatePositionState(currentTrack.durationSec, currentTime);
        }
      },
      onDurationChange: (durationSec, clientGen) => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        const currentTrack = usePlayerStore.getState().currentTrack;
        // Never overwrite known authoritative catalog duration with progressive MSE appended span
        if (!currentTrack?.durationSec || currentTrack.durationSec <= 0) {
          usePlayerStore.getState().updateTrackDuration(durationSec, activeGen);
        }
      },
      onSeeked: (clientGen) => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setSeeking(false, activeGen);
      },
      onError: () => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(false, activeGen);
        usePlayerStore.getState().setSeeking(false, activeGen);
        usePlayerStore.getState().setPlaybackState('error', activeGen);
      },
      onAutoplayBlocked: () => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(true, activeGen);
        usePlayerStore.getState().setPlaybackState('paused', activeGen);
      },
      onAutoplayUnlocked: () => {
        if (this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(false, activeGen);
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
          const activeGen = this.resolveActiveClientGeneration();
          if (activeGen === null) return;
          usePlayerStore.getState().updateTelemetry(
            {
              startupSkewMs: info.skewMs,
            },
            activeGen,
          );
        }
      },
    });

    this.nativeJamPlayer = new NativeJamAudioPlayer({
      onPlaybackStateChange: (state: PlaybackState, clientGen?: number) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setPlaybackState(state, activeGen);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
        playbackDiagnostics.recordSessionContext({ playbackState: state });
      },
      onDriftUpdate: (bufferedEnd, currentTime, clientGen, bufferedRanges) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().updateTelemetry(
          {
            driftSec: Math.max(0, bufferedEnd - currentTime),
            bufferedEndSec: bufferedEnd,
            ...(bufferedRanges ? { bufferedRanges } : {}),
            currentPlayheadSec: currentTime,
            bufferHealthRatio: Math.min(1, Math.max(0, (bufferedEnd - currentTime) / 5.0)),
          },
          activeGen,
        );
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (currentTrack?.durationSec && currentTrack.durationSec > 0) {
          this.mediaSession.updatePositionState(currentTrack.durationSec, currentTime);
        }
      },
      onDurationChange: (durationSec, clientGen) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (!currentTrack?.durationSec || currentTrack.durationSec <= 0) {
          usePlayerStore.getState().updateTrackDuration(durationSec, activeGen);
        }
      },
      onSeeked: (clientGen) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setSeeking(false, activeGen);
      },
      onAutoplayBlocked: (_err, clientGen) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(true, activeGen);
        usePlayerStore.getState().setPlaybackState('paused', activeGen);
      },
      onAutoplayUnlocked: (clientGen) => {
        if (!this.useNativeJam) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(false, activeGen);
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
        const activeGen = this.resolveActiveClientGeneration();
        if (activeGen === null) return;
        usePlayerStore.getState().updateTelemetry(
          {
            startupSkewMs: info.skewMs,
          },
          activeGen,
        );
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
    this.bindLifecycleListeners();
  }

  private bindLifecycleListeners(): void {
    if (this.lifecycleBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return;
    }
    this.lifecycleBound = true;
    this.boundVisibilityHandler = () => {
      if (document.hidden) {
        const state = usePlayerStore.getState().playbackState;
        if (state !== 'playing') {
          void audioEffects.suspendIfIdle().catch(() => {});
        }
      } else {
        this.handleForegroundResume();
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityHandler);
    this.unsubTmaActivated = telegramService.onActivated(() => {
      this.handleForegroundResume();
    });
    this.unsubTmaDeactivated = telegramService.onDeactivated(() => {
      const state = usePlayerStore.getState().playbackState;
      if (state !== 'playing') {
        void audioEffects.suspendIfIdle().catch(() => {});
      }
    });
  }

  public setResyncNeededHandler(handler: (() => void) | null): void {
    this.msePlayer.setResyncNeededHandler(handler);
  }

  public isMediaSourceClosed(): boolean {
    return this.msePlayer.isMediaSourceClosed();
  }

  public handleForegroundResume(): void {
    const state = usePlayerStore.getState().playbackState;
    if (!this.useNativeJam && (state === 'playing' || state === 'buffering')) {
      this.msePlayer.recoverIfClosed();
    }
    if (state === 'playing' && !this.isAutoplayBlocked()) {
      void audioEffects.unlock().catch(() => {});
    }
  }

  /**
   * Initializes the audio subsystem and attaches Web Audio effects (single-flight safe).
   */
  public async initialize(existingAudio?: HTMLAudioElement): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const capturedClientGen = this.clientPlaybackGeneration;
      try {
        const audio = await this.msePlayer.initialize(existingAudio);

        // Defer MediaElementAudioSourceNode creation until DSP is needed (native OS audio by default)
        audioEffects.attachOrDefer(audio);

        // Set initial volume & mute from store
        const { volume, isMuted } = usePlayerStore.getState();
        this.msePlayer.setVolume(volume);
        this.msePlayer.setMuted(isMuted);

        this.isInitialized = true;
      } catch (err) {
        usePlayerStore.getState().setPlaybackState('error', capturedClientGen);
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

  public setClientPlaybackGeneration(generation: number): void {
    this.clientPlaybackGeneration = generation;
    this.msePlayer.setClientGeneration(generation);
    this.nativeJamPlayer.setClientGeneration(generation);
  }

  public getClientPlaybackGeneration(): number {
    return this.clientPlaybackGeneration;
  }

  public clearGenerationGate(): void {
    this.msePlayer.clearGenerationGate();
  }

  public async play(): Promise<void> {
    const capturedClientGen = this.clientPlaybackGeneration;
    if (!this.isInitialized) {
      await this.initialize();
      if (capturedClientGen !== this.clientPlaybackGeneration) return;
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
    const capturedClientGen = usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(capturedClientGen);
    void audioEffects.unlock();
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      const unlocked = await this.nativeJamPlayer.unlockPlayback(targetPositionSec);
      if (unlocked && capturedClientGen === usePlayerStore.getState().playbackGeneration) {
        usePlayerStore.getState().setAutoplayBlocked(false, capturedClientGen);
      }
      return unlocked;
    }
    if (!this.isInitialized) {
      await this.initialize();
      if (capturedClientGen !== this.clientPlaybackGeneration) return false;
    }
    const unlocked = await this.msePlayer.unlockPlayback(targetPositionSec);
    if (unlocked && capturedClientGen === usePlayerStore.getState().playbackGeneration) {
      usePlayerStore.getState().setAutoplayBlocked(false, capturedClientGen);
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
      void audioEffects.suspendIfIdle().catch(() => {});
      return;
    }
    this.msePlayer.pause();
    void audioEffects.suspendIfIdle().catch(() => {});
  }

  public stop(): void {
    this.deactivateNativeJamMode();
    this.msePlayer.stop();
    void audioEffects.suspendIfIdle().catch(() => {});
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

    const diag = this.msePlayer.getDiagnostics();
    if (
      frame.streamGeneration >= diag.activeGeneration &&
      frame.streamGeneration >= diag.minAcceptedGeneration
    ) {
      const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
      if (
        activeGen !== null &&
        usePlayerStore.getState().telemetry.activeGeneration !== frame.streamGeneration
      ) {
        usePlayerStore.getState().updateTelemetry(
          {
            activeGeneration: frame.streamGeneration,
          },
          activeGen,
        );
      }
    }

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
      audioEffects.attachOrDefer(mseAudio);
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
    clientGeneration?: number;
  }): boolean {
    if (
      !isExperimentalNativeAudioEnabled() ||
      options.isExternalSource ||
      !options.trackId
    ) {
      this.deactivateNativeJamMode();
      return false;
    }

    const effectiveClientGen =
      typeof options.clientGeneration === 'number'
        ? options.clientGeneration
        : usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(effectiveClientGen);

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
      clientGeneration: effectiveClientGen,
    });
    const { volume, isMuted } = usePlayerStore.getState();
    this.nativeJamPlayer.setVolume(volume);
    this.nativeJamPlayer.setMuted(isMuted);
    audioEffects.attachOrDefer(nativeAudio);
    void audioEffects.unlock().catch(() => {});
    usePlayerStore.getState().updateTelemetry(
      {
        engineType: 'native-experimental',
        activeGeneration: options.generation,
      },
      effectiveClientGen,
    );
    return true;
  }

  public setBasePosition(basePositionSec: number): void {
    this.msePlayer.setBasePosition(basePositionSec);
  }

  public async prepareTransition(
    targetPositionSec = 0,
    shouldPlay = true,
    clientGeneration?: number,
  ): Promise<void> {
    const effectiveClientGen =
      typeof clientGeneration === 'number'
        ? clientGeneration
        : usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(effectiveClientGen);
    this.msePlayer.prepareTransition(targetPositionSec, shouldPlay, effectiveClientGen);
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
      if (effectiveClientGen !== this.clientPlaybackGeneration) return;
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
    clientGeneration?: number;
  }): Promise<boolean> {
    this.deactivateNativeJamMode();
    const effectiveClientGen =
      typeof options.clientGeneration === 'number'
        ? options.clientGeneration
        : usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(effectiveClientGen);
    const accepted = this.msePlayer.prepareJamTransition({
      ...options,
      clientGeneration: effectiveClientGen,
    });
    if (!accepted) return false;
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
      if (effectiveClientGen !== this.clientPlaybackGeneration) return false;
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
    const capturedClientGen = this.clientPlaybackGeneration;
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      void audioEffects.unlock().catch(() => {});
      return this.nativeJamPlayer.scheduleStart(params);
    }
    if (!this.isInitialized) {
      await this.initialize().catch(() => {});
      if (capturedClientGen !== this.clientPlaybackGeneration) return false;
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

  public resetSession(shouldPlay = false, clientGeneration?: number): void {
    this.deactivateNativeJamMode();
    const effectiveClientGen =
      typeof clientGeneration === 'number'
        ? clientGeneration
        : usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(effectiveClientGen);
    this.msePlayer.resetSession(shouldPlay, effectiveClientGen);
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
    if (
      this.boundVisibilityHandler &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
      this.boundVisibilityHandler = null;
      this.lifecycleBound = false;
    }
    this.unsubTmaActivated?.();
    this.unsubTmaActivated = null;
    this.unsubTmaDeactivated?.();
    this.unsubTmaDeactivated = null;
    this.msePlayer.destroy();
    this.mediaSession.destroy();
    audioEffects.destroy();
    this.isInitialized = false;
  }
}

export const audioEngine = new AudioEngine();
