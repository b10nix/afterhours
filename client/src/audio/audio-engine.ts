/**
 * Master Audio Engine
 * Coordinates MSE / MMS playback, Personal HTTP Range Direct Play,
 * Web Audio DSP effects, Media Session API, and Authoritative Zustand Store synchronization.
 */

import { usePlayerStore } from '../stores/player.store';
import type { AudioEngineType, AudioMetadata, PlaybackState } from '../types/player.types';
import type { DecodedAudioFrame, IAudioFrameConsumer } from '../types/ws.types';
import { audioEffects } from './audio-effects';
import { DirectAudioPlayer } from './direct-audio-player';
import { MediaSessionManager } from './media-session';
import { MsePlayer } from './mse-player';
import { isExperimentalNativeAudioEnabled, NativeJamAudioPlayer } from './native-jam-audio';
import { playbackDiagnostics } from './playback-diagnostics';
import { telegramService } from '../services/telegram.service';

class AudioEngine implements IAudioFrameConsumer {
  private msePlayer: MsePlayer;
  private directPlayer: DirectAudioPlayer;
  private nativeJamPlayer: NativeJamAudioPlayer;
  private useDirectPersonal = false;
  private useNativeJam = false;
  private stagingTwinFromPersonal = false;
  private stagingCallbacks: {
    onCommitted?: () => void;
    onAborted?: (reason: string) => void;
  } | null = null;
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
  private directEndedListeners = new Set<(clientGeneration: number) => void>();
  private directErrorListeners = new Set<(error: Error, clientGeneration: number) => void>();
  private playbackStartedListeners = new Set<
    (info: { mode: 'direct' | 'mse' | 'native'; clientGeneration: number }) => void
  >();

  private notifyPlaybackStarted(
    mode: 'direct' | 'mse' | 'native',
    clientGeneration: number,
  ): void {
    for (const listener of this.playbackStartedListeners) {
      try {
        listener({ mode, clientGeneration });
      } catch {
        // Ignored
      }
    }
  }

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
        if (this.useNativeJam || this.useDirectPersonal || this.stagingTwinFromPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setPlaybackState(state, activeGen);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
        playbackDiagnostics.recordSessionContext({ playbackState: state });
        if (state === 'playing') {
          this.notifyPlaybackStarted('mse', activeGen);
        }
      },
      onDriftUpdate: (driftSec, bufferedEnd, currentTime) => {
        if (this.useNativeJam || this.useDirectPersonal || this.stagingTwinFromPersonal) return;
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
        if (this.useNativeJam || this.useDirectPersonal || this.stagingTwinFromPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        const currentTrack = usePlayerStore.getState().currentTrack;
        // Never overwrite known authoritative catalog duration with progressive MSE appended span
        if (!currentTrack?.durationSec || currentTrack.durationSec <= 0) {
          usePlayerStore.getState().updateTrackDuration(durationSec, activeGen);
        }
      },
      onSeeked: (clientGen) => {
        if (this.useNativeJam || this.useDirectPersonal || this.stagingTwinFromPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setSeeking(false, activeGen);
      },
      onError: (err) => {
        if (this.useNativeJam) return;
        if (this.stagingTwinFromPersonal) {
          this.abortSeamlessTwinStaging(err?.message || 'Twin audio preparation failed');
          return;
        }
        if (this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(false, activeGen);
        usePlayerStore.getState().setSeeking(false, activeGen);
        usePlayerStore.getState().setPlaybackState('error', activeGen);
      },
      onAutoplayBlocked: () => {
        if (this.useNativeJam) return;
        if (this.stagingTwinFromPersonal) {
          this.abortSeamlessTwinStaging('Autoplay blocked during Twin cutover');
          return;
        }
        if (this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(this.msePlayer.getClientGeneration());
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(true, activeGen);
        usePlayerStore.getState().setPlaybackState('paused', activeGen);
      },
      onAutoplayUnlocked: () => {
        if (this.useNativeJam || this.useDirectPersonal) return;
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
      onBeforeScheduledStart: (info) => {
        if (this.stagingTwinFromPersonal && info.bufferedSec >= 0.05) {
          this.commitSeamlessTwinCutover();
        }
      },
      onScheduledStartExecuted: (info) => {
        if (!this.useNativeJam && !this.useDirectPersonal) {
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

    this.directPlayer = new DirectAudioPlayer({
      onPlaybackStateChange: (state, clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setPlaybackState(state, activeGen);
        this.mediaSession.updatePlaybackState(state === 'playing' ? 'playing' : 'paused');
        playbackDiagnostics.recordSessionContext({ playbackState: state });
        if (state === 'playing') {
          this.notifyPlaybackStarted('direct', activeGen);
        }
      },
      onDriftUpdate: (bufferedEnd, currentTime, clientGen, bufferedRanges) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().updateTelemetry(
          {
            driftSec: 0,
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
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        const currentTrack = usePlayerStore.getState().currentTrack;
        if (!currentTrack?.durationSec || currentTrack.durationSec <= 0) {
          usePlayerStore.getState().updateTrackDuration(durationSec, activeGen);
        }
      },
      onSeeked: (clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setSeeking(false, activeGen);
      },
      onEnded: (clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        for (const listener of this.directEndedListeners) {
          try {
            listener(activeGen);
          } catch {
            // Ignored
          }
        }
      },
      onError: (err, clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setSeeking(false, activeGen);
        usePlayerStore.getState().setPlaybackError(err.message, activeGen);
        usePlayerStore.getState().setPlaybackState('error', activeGen);
        for (const listener of this.directErrorListeners) {
          try {
            listener(err, activeGen);
          } catch {
            // Ignored
          }
        }
      },
      onAutoplayBlocked: (_err, clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(true, activeGen);
        usePlayerStore.getState().setPlaybackState('paused', activeGen);
      },
      onAutoplayUnlocked: (clientGen) => {
        if (!this.useDirectPersonal) return;
        const activeGen = this.resolveActiveClientGeneration(clientGen);
        if (activeGen === null) return;
        usePlayerStore.getState().setAutoplayBlocked(false, activeGen);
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
        if (state === 'playing') {
          this.notifyPlaybackStarted('native', activeGen);
        }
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
        this.setMuted(true);
      },
      onStop: () => {
        this.stop();
      },
    });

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
    if (!this.useNativeJam && !this.useDirectPersonal && (state === 'playing' || state === 'buffering')) {
      this.msePlayer.recoverIfClosed();
    }
    if (state === 'playing' && !this.isAutoplayBlocked()) {
      void audioEffects.unlock().catch(() => {});
    }
  }

  /**
   * Initializes the MSE audio subsystem and attaches Web Audio effects (single-flight safe).
   */
  public async initialize(existingAudio?: HTMLAudioElement): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const capturedClientGen = this.clientPlaybackGeneration;
      try {
        const audio = await this.msePlayer.initialize(existingAudio);
        if (!this.useDirectPersonal && !this.stagingTwinFromPersonal) {
          audioEffects.attachOrDefer(audio);
        }

        const { volume, isMuted } = usePlayerStore.getState();
        this.msePlayer.setVolume(volume);
        this.msePlayer.setMuted(this.stagingTwinFromPersonal ? true : isMuted);

        this.isInitialized = true;
      } catch (err) {
        if (!this.useDirectPersonal && !this.stagingTwinFromPersonal) {
          usePlayerStore.getState().setPlaybackState('error', capturedClientGen);
        }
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
    this.directPlayer.setClientGeneration(generation);
    this.nativeJamPlayer.setClientGeneration(generation);
  }

  public getClientPlaybackGeneration(): number {
    return this.clientPlaybackGeneration;
  }

  public clearGenerationGate(): void {
    this.msePlayer.clearGenerationGate();
  }

  // -------------------------------------------------------------
  // Personal Direct Play & Seamless Personal -> Twin Staging
  // -------------------------------------------------------------

  public isUsingDirectPersonalTransport(): boolean {
    return this.useDirectPersonal && this.directPlayer.isActive();
  }

  public isStagingTwinFromPersonal(): boolean {
    return this.stagingTwinFromPersonal;
  }

  public getCurrentTimeSec(): number {
    if (this.useDirectPersonal && this.directPlayer.isActive()) {
      return this.directPlayer.getCurrentTimeSec();
    }
    const audio = this.getAudioElement();
    return audio ? Number(audio.currentTime || 0) : 0;
  }

  public onDirectEnded(handler: (clientGeneration: number) => void): () => void {
    this.directEndedListeners.add(handler);
    return () => this.directEndedListeners.delete(handler);
  }

  public onDirectError(handler: (error: Error, clientGeneration: number) => void): () => void {
    this.directErrorListeners.add(handler);
    return () => this.directErrorListeners.delete(handler);
  }

  public async startDirectPlayback(params: {
    streamUrl: string;
    startPositionSec?: number;
    clientGeneration?: number;
    shouldPlay?: boolean;
  }): Promise<void> {
    this.stagingTwinFromPersonal = false;
    this.stagingCallbacks = null;
    this.deactivateNativeJamMode();
    this.msePlayer.clearScheduledStart();
    this.msePlayer.stop(true);

    const effectiveClientGen =
      typeof params.clientGeneration === 'number'
        ? params.clientGeneration
        : usePlayerStore.getState().playbackGeneration;
    this.setClientPlaybackGeneration(effectiveClientGen);

    this.useDirectPersonal = true;
    const directAudio = this.directPlayer.ensureAudioElement();
    const { volume, isMuted } = usePlayerStore.getState();
    this.directPlayer.setVolume(volume);
    this.directPlayer.setMuted(isMuted);
    audioEffects.attachOrDefer(directAudio);
    void audioEffects.unlock().catch(() => {});

    usePlayerStore.getState().updateTelemetry(
      {
        engineType: 'direct',
        currentPlayheadSec: Math.max(0, params.startPositionSec ?? 0),
      },
      effectiveClientGen,
    );

    await this.directPlayer.loadAndPlay({
      streamUrl: params.streamUrl,
      startPositionSec: params.startPositionSec,
      clientGeneration: effectiveClientGen,
      shouldPlay: params.shouldPlay,
    });
  }

  public seekDirect(targetSec: number): void {
    if (!this.useDirectPersonal) return;
    this.directPlayer.seek(targetSec);
  }

  public async resumeDirect(): Promise<void> {
    if (!this.useDirectPersonal) return;
    void audioEffects.unlock().catch(() => {});
    await this.directPlayer.play();
  }

  public stopDirectPlayback(): void {
    this.useDirectPersonal = false;
    this.directPlayer.stop();
  }

  /**
   * Begins preparing the Twin MSE pipeline in the background while keeping Personal
   * Direct Play audibly active and keeping the MSE element muted until cutover.
   */
  public beginSeamlessTwinStaging(callbacks?: {
    onCommitted?: () => void;
    onAborted?: (reason: string) => void;
  }): boolean {
    if (!this.isUsingDirectPersonalTransport()) {
      return false;
    }
    this.stagingTwinFromPersonal = true;
    this.stagingCallbacks = callbacks ?? null;
    this.msePlayer.setJamModeSyncActive(true);
    this.msePlayer.setMuted(true);
    if (!this.isInitialized) {
      void this.initialize().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.abortSeamlessTwinStaging(msg || 'Failed to initialize Twin audio engine');
      });
    }
    return true;
  }

  /**
   * Synchronously cuts over audible output from Personal Direct Play to Twin playback
   * once Twin media has reached playable readiness, preventing overlap or silence gaps.
   */
  public commitSeamlessTwinCutover(): boolean {
    if (!this.stagingTwinFromPersonal) {
      return false;
    }
    const callbacks = this.stagingCallbacks;
    this.stagingCallbacks = null;
    this.stagingTwinFromPersonal = false;

    this.directPlayer.stop();
    this.useDirectPersonal = false;

    const { volume, isMuted } = usePlayerStore.getState();
    this.msePlayer.setVolume(volume);
    this.msePlayer.setMuted(isMuted);
    const mseAudio = this.msePlayer.getAudioElement();
    if (mseAudio) {
      audioEffects.attachOrDefer(mseAudio);
    }
    void audioEffects.unlock().catch(() => {});
    usePlayerStore.getState().updateTelemetry({
      engineType: this.msePlayer.getEngineType(),
    });
    callbacks?.onCommitted?.();
    return true;
  }

  /**
   * Aborts Twin preparation cleanly and preserves uninterrupted Personal playback.
   */
  public abortSeamlessTwinStaging(reason: string): void {
    if (!this.stagingTwinFromPersonal) {
      return;
    }
    const callbacks = this.stagingCallbacks;
    this.stagingCallbacks = null;
    this.stagingTwinFromPersonal = false;

    this.msePlayer.clearScheduledStart();
    this.msePlayer.stop(true);
    this.msePlayer.setJamModeSyncActive(false);

    if (this.directPlayer.isActive()) {
      this.useDirectPersonal = true;
      const directAudio = this.directPlayer.getAudioElement();
      if (directAudio) {
        audioEffects.attachOrDefer(directAudio);
      }
      const { volume, isMuted } = usePlayerStore.getState();
      this.directPlayer.setVolume(volume);
      this.directPlayer.setMuted(isMuted);
      usePlayerStore.getState().updateTelemetry({
        engineType: 'direct',
      });
    }
    callbacks?.onAborted?.(reason);
  }

  public async play(): Promise<void> {
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal && this.directPlayer.isActive()) {
      void audioEffects.unlock().catch(() => {});
      await this.directPlayer.play();
      return;
    }
    const capturedClientGen = this.clientPlaybackGeneration;
    if (!this.isInitialized) {
      await this.initialize();
      if (capturedClientGen !== this.clientPlaybackGeneration) return;
    }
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
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal && this.directPlayer.isActive()) {
      const unlocked = await this.directPlayer.unlockPlayback(targetPositionSec);
      if (unlocked && capturedClientGen === usePlayerStore.getState().playbackGeneration) {
        usePlayerStore.getState().setAutoplayBlocked(false, capturedClientGen);
      }
      return unlocked;
    }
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
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal && this.directPlayer.isActive()) {
      return this.directPlayer.isAutoplayBlockedState();
    }
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return this.nativeJamPlayer.isAutoplayBlockedState();
    }
    return this.msePlayer.isAutoplayBlockedState();
  }

  public pause(): void {
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal && this.directPlayer.isActive()) {
      this.directPlayer.pause();
      void audioEffects.suspendIfIdle().catch(() => {});
      return;
    }
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      this.nativeJamPlayer.pause();
      void audioEffects.suspendIfIdle().catch(() => {});
      return;
    }
    this.msePlayer.pause();
    void audioEffects.suspendIfIdle().catch(() => {});
  }

  public stop(options?: { preservePlaybackState?: boolean }): void {
    this.stagingTwinFromPersonal = false;
    this.stagingCallbacks = null;
    this.stopDirectPlayback();
    this.deactivateNativeJamMode();
    this.msePlayer.stop(Boolean(options?.preservePlaybackState));
    void audioEffects.suspendIfIdle().catch(() => {});
  }

  public setVolume(volume: number): void {
    usePlayerStore.getState().setVolume(volume);
    this.directPlayer.setVolume(volume);
    this.msePlayer.setVolume(volume);
    this.nativeJamPlayer.setVolume(volume);
  }

  public setMuted(isMuted: boolean): void {
    usePlayerStore.getState().setMuted(isMuted);
    this.directPlayer.setMuted(isMuted);
    this.msePlayer.setMuted(this.stagingTwinFromPersonal ? true : isMuted);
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
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal) {
      return;
    }
    if (!this.isInitialized) {
      this.initialize().catch(() => {});
    }

    const diag = this.msePlayer.getDiagnostics();
    if (
      !this.stagingTwinFromPersonal &&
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
    if (mseAudio && !this.useDirectPersonal) {
      audioEffects.attachOrDefer(mseAudio);
    }
    if (!this.useDirectPersonal) {
      usePlayerStore.getState().updateTelemetry({
        engineType: this.msePlayer.getEngineType(),
      });
    }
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
    if (this.useDirectPersonal && !this.stagingTwinFromPersonal) {
      this.directPlayer.seek(basePositionSec);
      return;
    }
    this.msePlayer.setBasePosition(basePositionSec);
  }

  public async prepareTransition(
    targetPositionSec = 0,
    shouldPlay = true,
    clientGeneration?: number,
  ): Promise<void> {
    if (!this.stagingTwinFromPersonal) {
      this.stopDirectPlayback();
    }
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
    if (shouldPlay && !this.stagingTwinFromPersonal) {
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
    if (!this.stagingTwinFromPersonal) {
      this.stopDirectPlayback();
    } else {
      this.msePlayer.setMuted(true);
    }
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
    if (!this.stagingTwinFromPersonal) {
      void audioEffects.unlock().catch(() => {});
    }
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

  public onPlaybackStarted(
    handler: (info: { mode: 'direct' | 'mse' | 'native'; clientGeneration: number }) => void,
  ): () => void {
    this.playbackStartedListeners.add(handler);
    return () => this.playbackStartedListeners.delete(handler);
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
    this.stagingTwinFromPersonal = false;
    this.stagingCallbacks = null;
    this.stopDirectPlayback();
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
    const directActive = this.useDirectPersonal && this.directPlayer.isActive();
    const nativeAudio = this.nativeJamPlayer.getAudioElement();
    const directAudio = this.directPlayer.getAudioElement();
    const audioElementCount =
      typeof document !== 'undefined' ? document.querySelectorAll('audio').length : 0;
    return {
      audioElementCount,
      ...fx,
      ...mse,
      stagingTwinFromPersonal: this.stagingTwinFromPersonal,
      directPersonalActive: directActive,
      nativeJamActive: nativeActive,
      ...(directActive && directAudio
        ? {
            engineType: 'direct' as const,
            autoplayBlocked: this.directPlayer.isAutoplayBlockedState(),
            bufferedRanges: this.directPlayer.getBufferedRanges(),
            currentTime: directAudio.currentTime,
            paused: directAudio.paused,
            readyState: directAudio.readyState,
          }
        : {}),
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
    if (this.useDirectPersonal && this.directPlayer.isActive()) {
      return this.directPlayer.getAudioElement();
    }
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return this.nativeJamPlayer.getAudioElement();
    }
    return this.msePlayer.getAudioElement();
  }

  public getEngineType(): AudioEngineType {
    if (this.useDirectPersonal && this.directPlayer.isActive()) {
      return 'direct';
    }
    if (this.useNativeJam && this.nativeJamPlayer.isActive()) {
      return 'native-experimental';
    }
    return this.msePlayer.getEngineType();
  }

  public getMsePlayer(): MsePlayer {
    return this.msePlayer;
  }

  public getDirectPlayer(): DirectAudioPlayer {
    return this.directPlayer;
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
    this.directPlayer.destroy();
    this.msePlayer.destroy();
    this.mediaSession.destroy();
    audioEffects.destroy();
    this.isInitialized = false;
  }
}

export const audioEngine = new AudioEngine();
