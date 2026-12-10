/**
 * MSE / MMS Audio Player Engine
 * Implements IAudioFrameConsumer for binary WebSocket stream consumption.
 * Supports MediaSource & ManagedMediaSource (Safari iOS 17+).
 * Handles capability detection, AirPlay conflict prevention, serialized buffer appending,
 * discontinuity recovery, buffer eviction, and drift synchronization.
 */

import type { AudioEngineType, PlaybackState } from '../types/player.types';
import { AudioFrameFlags, type DecodedAudioFrame, type IAudioFrameConsumer } from '../types/ws.types';
import { BufferManager } from './buffer-manager';
import { DEFAULT_JAM_DRIFT_CONFIG } from './jam-sync-controller';
import { playbackDiagnostics } from './playback-diagnostics';

export const CODEC_MIME_QUOTED = 'audio/mp4; codecs="mp4a.40.2"';
export const CODEC_MIME_UNQUOTED = 'audio/mp4; codecs=mp4a.40.2';

export interface MsePlayerCallbacks {
  onPlaybackStateChange?: (state: PlaybackState) => void;
  onDriftUpdate?: (driftSec: number, bufferedEndSec: number, currentTimeSec: number) => void;
  onDurationChange?: (durationSec: number, clientGeneration: number) => void;
  onCanPlay?: (clientGeneration: number) => void;
  onSeeked?: (clientGeneration: number) => void;
  onError?: (error: Error) => void;
  onAutoplayBlocked?: (error: Error) => void;
  onAutoplayUnlocked?: () => void;
  onTransitionReady?: (info: { transitionId: string; generation: number; bufferedSec: number }) => void;
  onBeforeScheduledStart?: (info: {
    transitionId?: string | null;
    generation: number;
    bufferedSec: number;
  }) => void;
  onScheduledStartExecuted?: (info: {
    transitionId?: string;
    generation: number;
    startAtServerMs: number;
    actualServerMs: number;
    skewMs: number;
  }) => void;
}

export class MsePlayer implements IAudioFrameConsumer {
  private audio: HTMLAudioElement | null = null;
  private ms: MediaSource | null = null;
  private sb: SourceBuffer | null = null;
  private bufferManager: BufferManager;

  private engineType: AudioEngineType = 'unsupported';
  private supportedMime: string = CODEC_MIME_QUOTED;

  private activeGeneration = -1;
  private minAcceptedGeneration = 0;
  private clientGeneration = 0;
  private suppressPauseEvent = false;
  private hasInitSegment = false;
  private hasAppendedMedia = false;
  private wantPlay = false;
  private isBuffering = false;
  private autoplayBlocked = false;
  private basePositionSec = 0;
  private hasExplicitTransitionTarget = false;
  private startupWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly STARTUP_TIMEOUT_MS = 50000; // 50s deadline allowing cold remote stream extraction (45s server limit + FFmpeg startup)
  private initPromise: Promise<HTMLAudioElement> | null = null;
  private eventsBound = false;

  private jamModeSyncActive = false;
  private pendingTransitionId: string | null = null;
  private pendingTransitionGeneration = 0;
  private reportedReadyKey: string | null = null;
  private scheduledStartTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduledStartTarget: {
    transitionId?: string;
    generation: number;
    startAtServerMs: number;
  } | null = null;

  private callbacks: MsePlayerCallbacks = {};

  // Adaptive buffering & stall telemetry (M8.2.2)
  private underrunCount = 0;
  private totalBufferingMs = 0;
  private longestStallMs = 0;
  private stallStartedAtMs: number | null = null;
  private lastFragmentArrivalAtMs: number | null = null;
  private lastFragmentIntervalMs = 0;
  private adaptiveJamBufferSec = 0.6;
  private adaptivePersonalBufferSec = 1.0;
  private lastUnderrunAtMs = 0;
  private lastAcceptedSeqPerGen = new Map<number, number>();
  private objectUrl: string | null = null;
  private needsReinitialize = false;
  private recoveringMediaSource = false;
  private onResyncNeeded: (() => void) | null = null;

  // Buffer thresholds (seconds)
  private static readonly BUFFER_STARTUP_THRESHOLD = 1.0;
  private static readonly SYNC_DRIFT_THRESHOLD = 25.0;

  constructor(callbacks?: MsePlayerCallbacks) {
    if (callbacks) {
      this.callbacks = callbacks;
    }

    this.engineType = MsePlayer.detectEngineType();
    this.supportedMime = MsePlayer.resolveSupportedMime();

    this.bufferManager = new BufferManager({
      onDriftUpdate: (driftSec, bufferedEnd, currentTime) => {
        if (!this.hasInitSegment || !this.hasAppendedMedia || this.bufferManager.isResetting()) {
          return;
        }
        this.callbacks.onDriftUpdate?.(driftSec, bufferedEnd, currentTime);
        this.checkPlaybackDrift(driftSec, bufferedEnd, currentTime);
      },
      onBufferedChange: () => {
        this.attemptAutoPlay();
        this.checkAndEmitTransitionReady();
      },
      onQuotaExceeded: () => {
        // Handled inside BufferManager
      },
      onError: (err) => {
        this.callbacks.onError?.(err);
      },
    });
  }

  /**
   * Capability Detection: Independent checks for ManagedMediaSource and MediaSource
   */
  public static hasMMS(): boolean {
    return typeof window !== 'undefined' && 'ManagedMediaSource' in window;
  }

  public static hasMSE(): boolean {
    return typeof window !== 'undefined' && 'MediaSource' in window;
  }

  public static detectEngineType(): AudioEngineType {
    if (typeof window === 'undefined') return 'unsupported';

    // 1. Check ManagedMediaSource first (iOS 17+ Safari)
    if (MsePlayer.hasMMS()) {
      const MMS = (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
      if (MMS) {
        if (
          typeof MMS.isTypeSupported !== 'function' ||
          MMS.isTypeSupported(CODEC_MIME_QUOTED) ||
          MMS.isTypeSupported(CODEC_MIME_UNQUOTED)
        ) {
          return 'mms';
        }
      }
    }

    // 2. Check standard MediaSource
    if (MsePlayer.hasMSE()) {
      const MSE = window.MediaSource;
      if (
        typeof MSE.isTypeSupported !== 'function' ||
        MSE.isTypeSupported(CODEC_MIME_QUOTED) ||
        MSE.isTypeSupported(CODEC_MIME_UNQUOTED)
      ) {
        return 'mse';
      }
    }

    return 'unsupported';
  }

  public static resolveSupportedMime(): string {
    if (typeof window === 'undefined') return CODEC_MIME_QUOTED;

    const MS = (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? window.MediaSource;
    if (!MS || typeof MS.isTypeSupported !== 'function') {
      return CODEC_MIME_QUOTED;
    }

    if (MS.isTypeSupported(CODEC_MIME_QUOTED)) {
      return CODEC_MIME_QUOTED;
    }
    if (MS.isTypeSupported(CODEC_MIME_UNQUOTED)) {
      return CODEC_MIME_UNQUOTED;
    }
    return CODEC_MIME_QUOTED;
  }

  public getEngineType(): AudioEngineType {
    return this.engineType;
  }

  public getAudioElement(): HTMLAudioElement | null {
    return this.audio;
  }

  public getSourceBuffer(): SourceBuffer | null {
    return this.sb;
  }

  public getMediaSource(): MediaSource | null {
    return this.ms;
  }

  public getBufferManager(): BufferManager {
    return this.bufferManager;
  }

  public hasInit(): boolean {
    return this.hasInitSegment;
  }

  public getActiveGeneration(): number {
    return this.activeGeneration;
  }

  public getClientGeneration(): number {
    return this.clientGeneration;
  }

  public setClientGeneration(generation: number): void {
    this.clientGeneration = generation;
  }

  public getBufferedRanges(): Array<[number, number]> {
    return this.bufferManager.getBufferedRanges();
  }

  public setJamModeSyncActive(enabled: boolean): void {
    this.jamModeSyncActive = enabled;
    if (!enabled) {
      this.clearScheduledStart();
      this.pendingTransitionId = null;
      this.pendingTransitionGeneration = 0;
      this.reportedReadyKey = null;
      this.resetPlaybackRate();
    }
  }

  public resetPlaybackRate(): void {
    if (this.audio) {
      try {
        this.audio.playbackRate = 1.0;
      } catch {
        // Ignored
      }
    }
  }

  public clearScheduledStart(): void {
    if (this.scheduledStartTimer) {
      clearTimeout(this.scheduledStartTimer);
      this.scheduledStartTimer = null;
    }
    this.scheduledStartTarget = null;
  }

  public setBasePosition(posSec: number): void {
    const safePos = Math.max(0, posSec);
    this.basePositionSec = safePos;
    if (!this.hasAppendedMedia) {
      this.bufferManager.setTimestampOffset(safePos);
      if (this.audio && !this.bufferManager.isResetting() && (!this.sb || this.sb.buffered.length === 0)) {
        try {
          this.audio.currentTime = safePos;
        } catch {
          // Ignored
        }
      }
    }
  }

  public getBasePosition(): number {
    return this.basePositionSec;
  }

  public getDiagnostics() {
    return {
      wantPlay: this.wantPlay,
      autoplayBlocked: this.autoplayBlocked,
      activeGeneration: this.activeGeneration,
      minAcceptedGeneration: this.minAcceptedGeneration,
      hasInitSegment: this.hasInitSegment,
      hasAppendedMedia: this.hasAppendedMedia,
      basePositionSec: this.basePositionSec,
      timestampOffset: this.sb ? this.sb.timestampOffset : null,
      bufferedRanges: this.bufferManager.getBufferedRanges(),
      isResetting: this.bufferManager.isResetting(),
      currentTime: this.audio ? this.audio.currentTime : null,
      paused: this.audio ? this.audio.paused : null,
      readyState: this.audio ? this.audio.readyState : null,
    };
  }

  public isAutoplayBlockedState(): boolean {
    return this.autoplayBlocked;
  }

  /**
   * Synchronously triggers HTMLAudioElement.play() inside a user gesture to recover from
   * browser autoplay blocking without recreating the audio element or WebSocket session.
   */
  public async unlockPlayback(targetPositionSec?: number): Promise<boolean> {
    this.autoplayBlocked = false;
    this.wantPlay = true;

    if (!this.audio) {
      return false;
    }

    if (
      this.sb &&
      !this.bufferManager.isResetting() &&
      this.hasInitSegment &&
      this.sb.buffered.length > 0
    ) {
      const ranges = this.bufferManager.getBufferedRanges();
      if (ranges.length > 0) {
        const desired =
          typeof targetPositionSec === 'number' && Number.isFinite(targetPositionSec)
            ? targetPositionSec
            : this.audio.currentTime;
        const matchingRange = ranges.find(
          ([start, end]) => desired >= Math.max(0, start - 0.05) && desired <= end,
        );
        const [fallbackStart, fallbackEnd] = ranges[ranges.length - 1];
        const targetRange = matchingRange ?? [fallbackStart, fallbackEnd];
        const clamped = Math.max(
          targetRange[0],
          Math.min(desired, Math.max(targetRange[0], targetRange[1] - 0.08)),
        );
        try {
          if (Math.abs(this.audio.currentTime - clamped) > 0.08) {
            this.audio.currentTime = clamped;
          }
          (this.audio as unknown as { preservesPitch?: boolean }).preservesPitch = true;
          this.audio.playbackRate = 1.0;
        } catch {
          // Ignored if element metadata is not yet seekable
        }
      }
    }

    const capturedClientGen = this.clientGeneration;
    try {
      const playPromise = this.audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        await playPromise;
      }
      if (capturedClientGen !== this.clientGeneration) {
        return false;
      }
      this.autoplayBlocked = false;
      this.isBuffering = false;
      this.clearStartupWatchdog();
      this.callbacks.onAutoplayUnlocked?.();
      this.callbacks.onPlaybackStateChange?.('playing');
      return true;
    } catch (err: unknown) {
      if (capturedClientGen !== this.clientGeneration) {
        return false;
      }
      this.handlePlayRejection(err, 'unlockPlayback', capturedClientGen);
      return false;
    }
  }

  private safePlayAudio(context: string): void {
    if (!this.audio) return;
    const capturedClientGen = this.clientGeneration;
    let bufferedSec = 0;
    try {
      if (this.sb && this.sb.buffered.length > 0) {
        const end = this.sb.buffered.end(this.sb.buffered.length - 1);
        bufferedSec = Math.max(0, end - (this.audio.currentTime || 0));
      }
    } catch {
      // Ignored
    }
    if (this.hasInitSegment && this.hasAppendedMedia && bufferedSec >= 0.05) {
      this.callbacks.onBeforeScheduledStart?.({
        transitionId: this.pendingTransitionId,
        generation: this.activeGeneration,
        bufferedSec,
      });
    }
    try {
      const playPromise = this.audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (capturedClientGen !== this.clientGeneration) return;
            if (this.autoplayBlocked) {
              this.autoplayBlocked = false;
              this.callbacks.onAutoplayUnlocked?.();
            }
          })
          .catch((err: unknown) => {
            if (capturedClientGen !== this.clientGeneration) return;
            this.handlePlayRejection(err, context, capturedClientGen);
          });
      }
    } catch (err: unknown) {
      this.handlePlayRejection(err, context, capturedClientGen);
    }
  }

  private handlePlayRejection(
    err: unknown,
    context: string,
    capturedClientGen: number = this.clientGeneration,
  ): void {
    if (capturedClientGen !== this.clientGeneration) return;
    const errorObj = err instanceof Error ? err : new Error(String(err));
    const name = (errorObj as { name?: string }).name || '';
    const msg = errorObj.message || '';
    const isNotAllowed =
      name === 'NotAllowedError' ||
      /notallowederror|didn't interact|user gesture|autoplay|play\(\) failed because/i.test(msg);

    if (isNotAllowed) {
      this.autoplayBlocked = true;
      this.isBuffering = false;
      this.clearStartupWatchdog();
      this.callbacks.onAutoplayBlocked?.(errorObj);
      this.callbacks.onPlaybackStateChange?.('paused');
      return;
    }

    if (name === 'AbortError') {
      return;
    }

    console.warn(`[MsePlayer] audio.play() failed during ${context}:`, errorObj);
    if (name === 'NotSupportedError') {
      this.isBuffering = false;
      this.clearStartupWatchdog();
      this.callbacks.onPlaybackStateChange?.('error');
      this.callbacks.onError?.(errorObj);
    }
  }

  /**
   * Prepares the MSE pipeline for an imminent track switch, resume, or seek.
   * Stops audio output immediately, invalidates older stream frames, and clears old buffered ranges
   * while locking the target timestampOffset before new fragments can append.
   */
  public prepareTransition(
    targetPositionSec = 0,
    shouldPlay = true,
    clientGeneration?: number,
  ): void {
    const safePos = Math.max(0, targetPositionSec);
    if (typeof clientGeneration === 'number') {
      this.clientGeneration = clientGeneration;
    }
    const capturedClientGen = this.clientGeneration;
    this.clearScheduledStart();
    this.pendingTransitionId = null;
    this.pendingTransitionGeneration = 0;
    this.reportedReadyKey = null;
    this.resetPlaybackRate();
    this.wantPlay = shouldPlay;
    this.isBuffering = shouldPlay;
    this.autoplayBlocked = false;
    this.suppressPauseEvent = true;
    this.basePositionSec = safePos;
    this.hasExplicitTransitionTarget = true;
    this.hasInitSegment = false;
    this.hasAppendedMedia = false;
    this.lastAcceptedSeqPerGen.clear();
    if (this.activeGeneration >= 0) {
      this.minAcceptedGeneration = Math.max(this.minAcceptedGeneration, this.activeGeneration + 1);
    }
    this.activeGeneration = -1;
    if (this.audio) {
      if (!this.audio.paused) {
        this.audio.pause();
      }
      try {
        this.audio.currentTime = safePos;
      } catch {
        // Ignored when MediaSource has not opened or element is resetting
      }
    }
    if (shouldPlay) {
      this.startStartupWatchdog();
      this.callbacks.onPlaybackStateChange?.('buffering');
    }
    void this.bufferManager.abortAndClear(safePos).then(() => {
      if (capturedClientGen !== this.clientGeneration) return;
      if (this.audio && !this.hasAppendedMedia) {
        try {
          this.audio.currentTime = this.basePositionSec;
        } catch {
          // Ignored
        }
      }
    });
  }

  /**
   * Stage A/B Jam transition preparation: clears stale buffers immediately, locks expected
   * generation (rejecting older frames), and pauses audio until scheduled start arrives.
   */
  public prepareJamTransition(options: {
    transitionId: string;
    generation: number;
    basePositionSec: number;
    clientGeneration?: number;
  }): boolean {
    if (options.generation < this.minAcceptedGeneration) {
      return false;
    }

    if (typeof options.clientGeneration === 'number') {
      this.clientGeneration = options.clientGeneration;
    }
    const capturedClientGen = this.clientGeneration;
    const safePos = Math.max(0, options.basePositionSec);
    this.jamModeSyncActive = true;
    this.clearScheduledStart();
    this.clearStartupWatchdog();
    this.resetPlaybackRate();

    this.pendingTransitionId = options.transitionId;
    this.pendingTransitionGeneration = options.generation;
    this.reportedReadyKey = null;

    this.wantPlay = false;
    this.isBuffering = true;
    this.autoplayBlocked = false;
    this.suppressPauseEvent = true;
    this.basePositionSec = safePos;
    this.hasExplicitTransitionTarget = true;
    this.activeGeneration = options.generation;
    this.minAcceptedGeneration = Math.max(this.minAcceptedGeneration, options.generation);
    this.hasInitSegment = false;
    this.hasAppendedMedia = false;
    this.lastAcceptedSeqPerGen.clear();

    if (this.audio) {
      if (!this.audio.paused) {
        this.audio.pause();
      }
      try {
        this.audio.currentTime = safePos;
      } catch {
        // Ignored when MediaSource has not opened or element is resetting
      }
    }
    this.callbacks.onPlaybackStateChange?.('buffering');

    void this.bufferManager.abortAndClear(safePos).then(() => {
      if (capturedClientGen !== this.clientGeneration) return;
      if (this.audio && !this.hasAppendedMedia) {
        try {
          this.audio.currentTime = this.basePositionSec;
        } catch {
          // Ignored
        }
      }
    });
    return true;
  }

  /**
   * Coordinates synchronized audio start at a server timestamp using PingMeasure clock offset.
   */
  public scheduleJamStart(params: {
    transitionId?: string | null;
    generation: number;
    basePositionSec: number;
    expectedPositionSec?: number;
    startAtServerMs: number;
    getServerNowMs: () => number;
  }): boolean {
    if (
      params.generation < this.minAcceptedGeneration ||
      params.generation < this.activeGeneration
    ) {
      return false;
    }

    this.jamModeSyncActive = true;
    this.clearScheduledStart();

    if (!this.hasAppendedMedia) {
      this.setBasePosition(params.basePositionSec);
    }

    if (params.generation > this.activeGeneration) {
      this.activeGeneration = params.generation;
      this.minAcceptedGeneration = Math.max(this.minAcceptedGeneration, params.generation);
    }

    const capturedClientGen = this.clientGeneration;
    const executeStart = () => {
      this.scheduledStartTimer = null;
      if (
        capturedClientGen !== this.clientGeneration ||
        !this.wantPlay ||
        params.generation < this.minAcceptedGeneration ||
        params.generation < this.activeGeneration
      ) {
        return;
      }

      this.scheduledStartTarget = null;
      const nowServerMs = params.getServerNowMs();

      if (
        this.audio &&
        this.sb &&
        !this.bufferManager.isResetting() &&
        this.hasInitSegment &&
        this.sb.buffered.length > 0
      ) {
        const start = this.sb.buffered.start(0);
        const end = this.sb.buffered.end(this.sb.buffered.length - 1);
        const elapsedSec = Math.max(0, (nowServerMs - params.startAtServerMs) / 1000);
        const desiredPos =
          params.expectedPositionSec !== undefined && elapsedSec > 0.05
            ? Math.max(params.expectedPositionSec, params.basePositionSec + elapsedSec)
            : params.basePositionSec + elapsedSec;
        const safeTailMargin = Math.min(0.35, Math.max(0.05, (end - start) * 0.5));
        const clampedPos = Math.max(
          start,
          Math.min(desiredPos, Math.max(start, end - safeTailMargin)),
        );
        const alreadyActivelyPlaying =
          !this.audio.paused &&
          this.hasAppendedMedia &&
          this.activeGeneration === params.generation;
        try {
          if (
            Math.abs(this.audio.currentTime - clampedPos) > (alreadyActivelyPlaying ? 0.75 : 0.05)
          ) {
            this.audio.currentTime = clampedPos;
          }
          if (!alreadyActivelyPlaying) {
            (this.audio as unknown as { preservesPitch?: boolean }).preservesPitch = true;
            this.audio.playbackRate = 1.0;
          }
        } catch {
          // Ignored
        }
        if (this.audio.paused && !this.autoplayBlocked) {
          this.safePlayAudio('scheduleJamStart');
        }
        this.clearStartupWatchdog();
        this.callbacks.onScheduledStartExecuted?.({
          transitionId: params.transitionId ?? undefined,
          generation: params.generation,
          startAtServerMs: params.startAtServerMs,
          actualServerMs: nowServerMs,
          skewMs: Math.round(nowServerMs - params.startAtServerMs),
        });
      }
    };

    this.wantPlay = true;
    const delayMs = params.startAtServerMs - params.getServerNowMs();

    if (delayMs > 8) {
      this.scheduledStartTarget = {
        transitionId: params.transitionId ?? undefined,
        generation: params.generation,
        startAtServerMs: params.startAtServerMs,
      };
      if (this.audio && !this.audio.paused) {
        this.audio.pause();
      }
      if (!this.autoplayBlocked) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      }
      this.scheduledStartTimer = setTimeout(executeStart, Math.max(0, Math.round(delayMs - 2)));
      return true;
    }

    executeStart();
    if (this.audio?.paused && !this.hasInitSegment && !this.autoplayBlocked) {
      this.startStartupWatchdog();
      this.callbacks.onPlaybackStateChange?.('buffering');
    }
    return true;
  }

  public applyJamPlaybackAdjustment(params: {
    targetRate: number;
    targetSeekSec?: number;
  }): boolean {
    if (!this.audio || !this.sb || this.bufferManager.isResetting() || !this.hasInitSegment) {
      return false;
    }
    try {
      (this.audio as unknown as { preservesPitch?: boolean }).preservesPitch = true;
      if (typeof params.targetSeekSec === 'number' && this.sb.buffered.length > 0) {
        const ranges = this.bufferManager.getBufferedRanges();
        const matchingRange = ranges.find(
          ([start, end]) =>
            params.targetSeekSec! >= Math.max(0, start - 0.05) &&
            params.targetSeekSec! <= end - 0.05,
        );
        if (matchingRange) {
          this.audio.currentTime = Math.max(matchingRange[0], params.targetSeekSec);
          this.audio.playbackRate = 1.0;
          return true;
        }
      }
      if (Math.abs(this.audio.playbackRate - params.targetRate) > 0.005) {
        this.audio.playbackRate = params.targetRate;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resets stream generation lower-bound gate cleanly before switching between
   * independent stream sessions (e.g. Personal -> new Jam starting at gen=2).
   */
  public clearGenerationGate(): void {
    this.activeGeneration = -1;
    this.minAcceptedGeneration = 0;
    this.hasExplicitTransitionTarget = false;
  }

  /**
   * Resets generation tracking when switching between Room and Personal sessions.
   */
  public resetSession(shouldPlay = false, clientGeneration?: number): void {
    this.jamModeSyncActive = false;
    this.activeGeneration = -1;
    this.minAcceptedGeneration = 0;
    this.hasExplicitTransitionTarget = false;
    this.prepareTransition(0, shouldPlay, clientGeneration);
  }

  public setCallbacks(callbacks: MsePlayerCallbacks): void {
    this.callbacks = callbacks;
  }

  /**
   * Initialize or attach to an HTMLAudioElement using a single-flight promise
   * so concurrent callers (e.g. RoomJoined + incoming InitSegment) never create
   * duplicate Audio elements or MediaSource instances.
   */
  public async initialize(existingAudio?: HTMLAudioElement): Promise<HTMLAudioElement> {
    if (this.audio && this.ms && this.ms.readyState === 'open' && !this.needsReinitialize) {
      return this.audio;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    const runInit = async (): Promise<HTMLAudioElement> => {
      const existingDomAudio =
        typeof document !== 'undefined'
          ? (document.getElementById('afterhours-audio') as HTMLAudioElement | null)
          : null;
      const audio = this.audio ?? existingAudio ?? existingDomAudio ?? new Audio();
      this.audio = audio;
      audio.id = 'afterhours-audio';
      if (audio.style) {
        audio.style.display = 'none';
      }
      if (typeof document !== 'undefined' && document.body && !audio.isConnected) {
        document.body.appendChild(audio);
      }

      // Safari iOS 17+: Set disableRemotePlayback before attaching to prevent AirPlay conflicts
      audio.disableRemotePlayback = true;
      audio.autoplay = false;

      if (!this.eventsBound) {
        this.bindAudioEvents(audio);
        this.eventsBound = true;
      }
      this.bufferManager.setAudioElement(audio);

      if (this.engineType === 'unsupported') {
        this.callbacks.onPlaybackStateChange?.('error');
        throw new Error('Neither MediaSource nor ManagedMediaSource is supported on this platform');
      }

      await this.setupMediaSource(audio);
      return audio;
    };

    this.initPromise = runInit().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private bindAudioEvents(audio: HTMLAudioElement): void {
    const isMediaReadyForEvents = () =>
      this.hasInitSegment && this.hasAppendedMedia && !this.bufferManager.isResetting();

    const emitValidDuration = () => {
      if (!this.hasInitSegment || this.bufferManager.isResetting()) return;
      const dur = audio.duration;
      if (Number.isFinite(dur) && dur > 0) {
        this.callbacks.onDurationChange?.(dur, this.clientGeneration);
      }
    };

    audio.addEventListener('playing', () => {
      if (!isMediaReadyForEvents()) return;
      this.suppressPauseEvent = false;
      this.clearStartupWatchdog();
      this.isBuffering = false;
      playbackDiagnostics.recordAudioState({
        currentTimeSec: audio.currentTime,
        readyState: audio.readyState,
        paused: audio.paused,
        playbackRate: audio.playbackRate,
        bufferRunwaySec: this.computeBufferedAhead(audio),
        mediaError: null,
        eventType: 'playing',
      });
      if (this.autoplayBlocked) {
        this.autoplayBlocked = false;
        this.callbacks.onAutoplayUnlocked?.();
      }
      if (this.stallStartedAtMs !== null) {
        const stallMs = Math.max(0, Date.now() - this.stallStartedAtMs);
        this.totalBufferingMs += stallMs;
        if (stallMs > this.longestStallMs) {
          this.longestStallMs = stallMs;
        }
        this.stallStartedAtMs = null;
      }
      this.callbacks.onPlaybackStateChange?.('playing');
    });

    audio.addEventListener('pause', () => {
      if (this.suppressPauseEvent || !isMediaReadyForEvents()) return;
      if (
        this.wantPlay &&
        !this.autoplayBlocked &&
        (this.isBuffering || this.bufferManager.isResetting() || this.scheduledStartTarget !== null)
      ) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      } else {
        this.callbacks.onPlaybackStateChange?.('paused');
      }
    });

    audio.addEventListener('waiting', () => {
      if (!this.wantPlay && !isMediaReadyForEvents()) return;
      const bufferedAhead = this.computeBufferedAhead(audio);
      playbackDiagnostics.recordAudioState({
        currentTimeSec: audio.currentTime,
        readyState: audio.readyState,
        paused: audio.paused,
        playbackRate: audio.playbackRate,
        bufferRunwaySec: bufferedAhead,
        eventType: 'waiting',
      });
      // Transient Chromium MSE decode hiccups with healthy buffer ahead shouldn't escalate threshold
      const isGenuineUnderrun = !this.hasAppendedMedia || bufferedAhead < 0.35;
      if (!isGenuineUnderrun) {
        return;
      }
      this.isBuffering = true;
      if (this.hasAppendedMedia && this.stallStartedAtMs === null) {
        const now = Date.now();
        this.stallStartedAtMs = now;
        this.underrunCount += 1;
        this.lastUnderrunAtMs = now;
        this.adaptiveJamBufferSec = Math.min(1.8, this.adaptiveJamBufferSec + 0.3);
        this.adaptivePersonalBufferSec = Math.min(2.2, this.adaptivePersonalBufferSec + 0.3);
      }
      this.callbacks.onPlaybackStateChange?.('buffering');
    });

    audio.addEventListener('stalled', () => {
      if (!this.wantPlay && !isMediaReadyForEvents()) return;
      playbackDiagnostics.recordAudioState({
        currentTimeSec: audio.currentTime,
        readyState: audio.readyState,
        paused: audio.paused,
        playbackRate: audio.playbackRate,
        bufferRunwaySec: this.computeBufferedAhead(audio),
        eventType: 'stalled',
      });
    });

    audio.addEventListener('ended', () => {
      if (!isMediaReadyForEvents()) return;
      this.isBuffering = false;
      this.callbacks.onPlaybackStateChange?.('idle');
    });

    audio.addEventListener('error', () => {
      this.callbacks.onPlaybackStateChange?.('error');
      const err = audio.error
        ? new Error(`HTMLAudioElement error: ${audio.error.message}`)
        : new Error('Audio playback error');
      playbackDiagnostics.recordAudioState({
        currentTimeSec: audio.currentTime,
        readyState: audio.readyState,
        paused: audio.paused,
        mediaError: err.message,
        eventType: 'error',
      });
      this.callbacks.onError?.(err);
    });

    audio.addEventListener('timeupdate', () => {
      if (!isMediaReadyForEvents()) return;
      this.bufferManager.evaluateDrift();
    });

    audio.addEventListener('progress', () => {
      if (!isMediaReadyForEvents()) return;
      this.bufferManager.evaluateDrift();
    });

    audio.addEventListener('loadedmetadata', () => {
      emitValidDuration();
    });

    audio.addEventListener('durationchange', () => {
      emitValidDuration();
    });

    audio.addEventListener('canplay', () => {
      if (!isMediaReadyForEvents()) return;
      this.callbacks.onCanPlay?.(this.clientGeneration);
    });

    audio.addEventListener('seeked', () => {
      if (!isMediaReadyForEvents()) return;
      this.callbacks.onSeeked?.(this.clientGeneration);
      this.bufferManager.evaluateDrift();
    });
  }

  private setupMediaSource(audio: HTMLAudioElement): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const MSClass =
        this.engineType === 'mms' && (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource
          ? (window as unknown as { ManagedMediaSource: typeof MediaSource }).ManagedMediaSource
          : window.MediaSource;

      const ms = new MSClass();
      this.revokeObjectUrl();
      this.ms = ms;
      this.needsReinitialize = false;

      if (typeof (ms as EventTarget).addEventListener === 'function') {
        ms.addEventListener('sourceclose', () => {
          if (this.ms === ms) {
            this.needsReinitialize = true;
            this.revokeObjectUrl();
            playbackDiagnostics.recordAudioState({
              currentTimeSec: this.audio?.currentTime ?? 0,
              readyState: this.audio?.readyState,
              paused: this.audio?.paused,
              eventType: 'sourceclose',
            });
          }
        });
        ms.addEventListener('sourceended', () => {
          if (this.ms === ms) {
            playbackDiagnostics.recordAudioState({
              currentTimeSec: this.audio?.currentTime ?? 0,
              readyState: this.audio?.readyState,
              paused: this.audio?.paused,
              eventType: 'sourceended',
            });
          }
        });
      }

      // ManagedMediaSource streaming events
      if (this.engineType === 'mms') {
        (ms as EventTarget).addEventListener('startstreaming', () => {
          if (this.audio?.paused && this.wantPlay && !this.autoplayBlocked) {
            this.safePlayAudio('mms-startstreaming');
          }
        });
      }

      const onSourceOpen = () => {
        try {
          if (ms.readyState === 'open') {
            const sb = ms.addSourceBuffer(this.supportedMime);
            sb.mode = 'segments';
            this.sb = sb;
            this.bufferManager.setSourceBuffer(sb);
            resolve();
          }
        } catch (err) {
          reject(err);
        }
      };

      if (ms.readyState === 'open') {
        onSourceOpen();
      } else {
        ms.addEventListener('sourceopen', onSourceOpen, { once: true });
      }

      // Attach via handle if available (MMS), otherwise URL.createObjectURL
      const msWithHandle = ms as MediaSource & { handle?: MediaSourceHandle };
      if (msWithHandle.handle) {
        (audio as unknown as { srcObject: MediaSourceHandle }).srcObject = msWithHandle.handle;
      } else {
        this.objectUrl = URL.createObjectURL(ms);
        audio.src = this.objectUrl;
      }
    });
  }

  /**
   * Play the stream
   */
  public async play(): Promise<void> {
    this.wantPlay = true;
    this.startStartupWatchdog();
    if (!this.audio) return;

    this.callbacks.onPlaybackStateChange?.('loading');
    if (
      !this.bufferManager.isResetting() &&
      this.hasInitSegment &&
      this.sb &&
      this.sb.buffered.length > 0
    ) {
      this.attemptAutoPlay();
      if (this.audio.paused && this.wantPlay) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      }
    } else {
      // Buffer empty or resetting: wait for new generation frames before starting HTMLAudioElement.
      if (this.audio.paused && this.wantPlay) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      }
    }
  }

  /**
   * Pause the stream without discarding buffered data or resetting generation
   */
  public pause(): void {
    this.suppressPauseEvent = false;
    this.clearScheduledStart();
    this.pendingTransitionId = null;
    this.resetPlaybackRate();
    this.wantPlay = false;
    this.isBuffering = false;
    this.autoplayBlocked = false;
    this.clearStartupWatchdog();
    if (this.audio) {
      this.audio.pause();
    }
    this.callbacks.onPlaybackStateChange?.('paused');
  }

  /**
   * Stop the stream
   */
  public stop(silent = false): void {
    this.suppressPauseEvent = true;
    this.clearScheduledStart();
    this.pendingTransitionId = null;
    this.resetPlaybackRate();
    this.wantPlay = false;
    this.isBuffering = false;
    this.autoplayBlocked = false;
    this.clearStartupWatchdog();
    if (this.audio) {
      this.audio.pause();
    }
    if (!silent) {
      this.callbacks.onPlaybackStateChange?.('idle');
    }
  }

  /**
   * Set volume
   */
  public setVolume(vol: number): void {
    if (this.audio) {
      this.audio.volume = Math.max(0, Math.min(1, vol));
    }
  }

  /**
   * Set muted
   */
  public setMuted(muted: boolean): void {
    if (this.audio) {
      this.audio.muted = muted;
    }
  }

  // -------------------------------------------------------------
  // IAudioFrameConsumer Implementation
  // -------------------------------------------------------------

  /**
   * Push incoming audio frame from WebSocket
   */
  public pushAudioFrame(frame: DecodedAudioFrame): void {
    // Discard stale frames from older generations or invalidated transitions
    if (
      frame.streamGeneration < this.activeGeneration ||
      frame.streamGeneration < this.minAcceptedGeneration
    ) {
      return;
    }

    // If incoming generation is newer than active, preserve live playhead ONLY for
    // unplanned mid-track stream recoveries; planned transitions/seeks must honor basePositionSec.
    if (frame.streamGeneration > this.activeGeneration) {
      const preservedPosSec =
        !this.hasExplicitTransitionTarget &&
        this.activeGeneration > 0 &&
        this.audio &&
        Number.isFinite(this.audio.currentTime)
          ? Math.max(this.basePositionSec, this.audio.currentTime)
          : this.basePositionSec;
      this.resetStream(frame.streamGeneration, preservedPosSec);
    }

    const isInit =
      frame.isInitSegment || (frame.flags & AudioFrameFlags.IsInitSegment) !== 0;

    // Recover closed MediaSource (e.g. after mobile OS background reclaim)
    if (
      !this.recoveringMediaSource &&
      this.ms &&
      this.ms.readyState === 'closed' &&
      this.audio &&
      !this.initPromise
    ) {
      this.needsReinitialize = true;
      this.recoverClosedMediaSource(!isInit);
    }

    const isDiscontinuity =
      frame.isDiscontinuity || (frame.flags & AudioFrameFlags.Discontinuity) !== 0;

    // Deduplicate stale / duplicate non-init media fragments in the same generation
    let hasSeqGap = false;
    if (!isInit && !isDiscontinuity) {
      const prevSeq = this.lastAcceptedSeqPerGen.get(frame.streamGeneration);
      if (prevSeq !== undefined) {
        if (frame.sequenceNumber <= prevSeq) {
          playbackDiagnostics.recordFragmentArrival({
            streamGeneration: frame.streamGeneration,
            intervalMs: 0,
            duplicate: true,
          });
          return;
        }
        if (frame.sequenceNumber > prevSeq + 1) {
          hasSeqGap = true;
        }
      }
      this.lastAcceptedSeqPerGen.set(frame.streamGeneration, frame.sequenceNumber);
      if (this.lastAcceptedSeqPerGen.size > 8) {
        const oldestKey = this.lastAcceptedSeqPerGen.keys().next().value;
        if (typeof oldestKey === 'number' && oldestKey !== frame.streamGeneration) {
          this.lastAcceptedSeqPerGen.delete(oldestKey);
        }
      }
    }

    // Track fragment cadence for diagnostics & adaptive buffer decay
    if (!isInit) {
      const now = Date.now();
      const intervalMs =
        this.lastFragmentArrivalAtMs !== null ? now - this.lastFragmentArrivalAtMs : 0;
      if (this.lastFragmentArrivalAtMs !== null) {
        this.lastFragmentIntervalMs = intervalMs;
      }
      this.lastFragmentArrivalAtMs = now;
      playbackDiagnostics.recordFragmentArrival({
        streamGeneration: frame.streamGeneration,
        intervalMs,
        sequenceGap: hasSeqGap,
      });
      if (this.lastUnderrunAtMs > 0 && now - this.lastUnderrunAtMs > 30_000) {
        this.adaptiveJamBufferSec = Math.max(0.6, this.adaptiveJamBufferSec - 0.1);
        this.adaptivePersonalBufferSec = Math.max(1.0, this.adaptivePersonalBufferSec - 0.1);
        this.lastUnderrunAtMs = now;
      }
    }

    // Check discontinuity flag on media fragments
    // (Initialization segments carry stream setup flags and must be enqueued, not dropped)
    if (isDiscontinuity && !isInit) {
      const preservedPosSec =
        !this.hasExplicitTransitionTarget &&
        this.hasAppendedMedia &&
        this.audio &&
        Number.isFinite(this.audio.currentTime)
          ? Math.max(this.basePositionSec, this.audio.currentTime)
          : this.basePositionSec;
      this.handleDiscontinuity(frame.streamGeneration, preservedPosSec);
      return;
    }

    // Contract: InitSegment MUST be appended before media fragments
    if (!this.hasInitSegment && !isInit) {
      // Stale or out-of-order fragment before initSegment — drop
      return;
    }

    if (isInit) {
      if (this.hasInitSegment) {
        // Ignore duplicate init segment within the same active generation
        playbackDiagnostics.recordFragmentArrival({
          streamGeneration: frame.streamGeneration,
          intervalMs: 0,
          duplicate: true,
        });
        return;
      }
      this.hasInitSegment = true;
      this.bufferManager.setTimestampOffset(this.basePositionSec);
    } else {
      this.hasAppendedMedia = true;
      this.hasExplicitTransitionTarget = false;
    }

    // Copy to isolated ArrayBuffer
    const payloadBuffer = new ArrayBuffer(frame.payload.byteLength);
    new Uint8Array(payloadBuffer).set(frame.payload);

    this.bufferManager.enqueue(payloadBuffer, isInit);

    // Auto-resume play if buffer threshold is reached and user wants play
    this.attemptAutoPlay();
    this.clearStartupWatchdog();
  }

  /**
   * Handle stream discontinuity (e.g., track transition, track seek, packet drop)
   */
  public handleDiscontinuity(generation: number, basePositionSec?: number): void {
    const targetPos =
      typeof basePositionSec === 'number' ? Math.max(0, basePositionSec) : this.basePositionSec;
    this.basePositionSec = targetPos;
    this.callbacks.onPlaybackStateChange?.('resynchronizing');
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }

    this.hasInitSegment = false;
    this.hasAppendedMedia = false;
    this.lastAcceptedSeqPerGen.clear();
    this.activeGeneration = generation;
    this.minAcceptedGeneration = Math.max(this.minAcceptedGeneration, generation);

    const capturedClientGen = this.clientGeneration;
    // Abort active buffer append and evict stale ranges atomically with targetPos
    this.bufferManager.abortAndClear(targetPos).then(() => {
      if (capturedClientGen !== this.clientGeneration) return;
      if (this.audio && !this.hasAppendedMedia) {
        try {
          this.audio.currentTime = this.basePositionSec;
        } catch {
          // Ignored
        }
      }
      if (this.wantPlay) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      }
    });
  }

  /**
   * Reset stream (e.g. room rejoin, new stream generation)
   */
  public resetStream(generation: number, basePositionSec?: number): void {
    const capturedClientGen = this.clientGeneration;
    const targetPos =
      typeof basePositionSec === 'number' ? Math.max(0, basePositionSec) : this.basePositionSec;
    this.basePositionSec = targetPos;
    this.activeGeneration = generation;
    this.minAcceptedGeneration = Math.max(this.minAcceptedGeneration, generation);
    this.hasInitSegment = false;
    this.hasAppendedMedia = false;
    this.lastAcceptedSeqPerGen.clear();
    if (this.wantPlay && !this.autoplayBlocked) {
      this.isBuffering = true;
    }
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
    void this.bufferManager.abortAndClear(targetPos).then(() => {
      if (capturedClientGen !== this.clientGeneration) return;
      if (this.audio && !this.hasAppendedMedia) {
        try {
          this.audio.currentTime = this.basePositionSec;
        } catch {
          // Ignored
        }
      }
    });
  }

  private checkAndEmitTransitionReady(): void {
    if (
      !this.pendingTransitionId ||
      this.activeGeneration !== this.pendingTransitionGeneration ||
      !this.hasInitSegment ||
      !this.hasAppendedMedia ||
      this.bufferManager.isResetting() ||
      !this.sb ||
      this.sb.buffered.length === 0
    ) {
      return;
    }

    try {
      const start = this.sb.buffered.start(0);
      const end = this.sb.buffered.end(this.sb.buffered.length - 1);
      const bufferedSpan = Math.max(0, end - start);
      if (bufferedSpan < DEFAULT_JAM_DRIFT_CONFIG.minReadyBufferedSec) {
        return;
      }

      if (this.audio && (this.audio.currentTime < start - 0.05 || this.audio.currentTime > end)) {
        const parked =
          this.basePositionSec >= start && this.basePositionSec <= end
            ? this.basePositionSec
            : start;
        try {
          this.audio.currentTime = parked;
        } catch {
          // Ignored
        }
      }

      const key = `${this.pendingTransitionId}:${this.pendingTransitionGeneration}`;
      if (this.reportedReadyKey === key) {
        return;
      }
      this.reportedReadyKey = key;
      this.callbacks.onTransitionReady?.({
        transitionId: this.pendingTransitionId,
        generation: this.pendingTransitionGeneration,
        bufferedSec: bufferedSpan,
      });
    } catch {
      // Ignored
    }
  }

  private attemptAutoPlay(): void {
    if (!this.audio || !this.sb || this.bufferManager.isResetting() || !this.hasInitSegment) return;

    try {
      if (this.sb.buffered.length > 0) {
        const start = this.sb.buffered.start(0);
        const end = this.sb.buffered.end(this.sb.buffered.length - 1);

        // Ensure current playhead is within valid buffered window (even when paused after a seek)
        if (this.audio.currentTime < start - 0.05 || this.audio.currentTime > end) {
          const target =
            this.basePositionSec >= start && this.basePositionSec <= end
              ? this.basePositionSec
              : start;
          this.audio.currentTime = target;
        }

        // Do not auto-play while holding for an active transition readiness or future scheduled start,
        // or if waiting for explicit user gesture unlock after NotAllowedError.
        if (this.scheduledStartTarget !== null || !this.wantPlay || this.autoplayBlocked) return;

        const availableBuffer = end - this.audio.currentTime;
        const startupThreshold = this.jamModeSyncActive
          ? Math.min(this.adaptiveJamBufferSec, MsePlayer.BUFFER_STARTUP_THRESHOLD)
          : Math.max(MsePlayer.BUFFER_STARTUP_THRESHOLD, this.adaptivePersonalBufferSec);
        // Once minimum buffer startup threshold is satisfied, initiate playback
        if (
          availableBuffer >= startupThreshold ||
          end - start >= startupThreshold
        ) {
          if (this.audio.paused) {
            this.safePlayAudio('attemptAutoPlay');
          }
        }
      }
    } catch {
      // Ignored
    }
  }

  private checkPlaybackDrift(driftSec: number, bufferedEnd: number, currentTime: number): void {
    if (this.jamModeSyncActive) {
      // In Jam Mode, server-time drift controller manages playback rate & controlled seeking
      return;
    }

    if (
      !this.audio ||
      !this.wantPlay ||
      this.bufferManager.isResetting() ||
      !this.hasInitSegment ||
      this.audio.paused
    ) {
      return;
    }

    if (this.sb && this.sb.buffered.length > 0) {
      const start = this.sb.buffered.start(0);
      if (currentTime < start - 0.5) {
        return;
      }
    }

    // If drift exceeds threshold (> 5.0s), seek closer to live edge
    if (driftSec > MsePlayer.SYNC_DRIFT_THRESHOLD) {
      const targetTime = Math.max(0, bufferedEnd - MsePlayer.BUFFER_STARTUP_THRESHOLD);
      try {
        this.audio.currentTime = targetTime;
      } catch {
        // Ignored
      }
    }
  }

  public getStabilityMetrics() {
    return {
      underrunCount: this.underrunCount,
      totalBufferingMs: this.totalBufferingMs,
      longestStallMs: this.longestStallMs,
      lastFragmentIntervalMs: this.lastFragmentIntervalMs,
      adaptiveJamBufferSec: this.adaptiveJamBufferSec,
    };
  }

  private startStartupWatchdog(): void {
    this.clearStartupWatchdog();
    const capturedClientGen = this.clientGeneration;
    this.startupWatchdogTimer = setTimeout(() => {
      if (capturedClientGen !== this.clientGeneration) return;
      if (this.wantPlay && (!this.hasInitSegment || (this.sb && this.sb.buffered.length === 0))) {
        this.isBuffering = false;
        this.callbacks.onPlaybackStateChange?.('error');
        this.callbacks.onError?.(
          new Error('Playback timed out waiting for audio data from server'),
        );
      }
    }, MsePlayer.STARTUP_TIMEOUT_MS);
  }

  private clearStartupWatchdog(): void {
    if (this.startupWatchdogTimer) {
      clearTimeout(this.startupWatchdogTimer);
      this.startupWatchdogTimer = null;
    }
  }

  public setResyncNeededHandler(handler: (() => void) | null): void {
    this.onResyncNeeded = handler;
  }

  public isMediaSourceClosed(): boolean {
    return this.needsReinitialize || Boolean(this.ms && this.ms.readyState === 'closed');
  }

  public recoverIfClosed(): boolean {
    if (!this.isMediaSourceClosed() || !this.audio || this.recoveringMediaSource || this.initPromise) {
      return false;
    }
    this.recoverClosedMediaSource(true);
    return true;
  }

  private computeBufferedAhead(audio: HTMLAudioElement): number {
    if (!this.sb || !this.sb.buffered || this.sb.buffered.length === 0) return 0;
    const cur = audio.currentTime;
    let bufferedAhead = 0;
    for (let i = 0; i < this.sb.buffered.length; i++) {
      const s = this.sb.buffered.start(i);
      const e = this.sb.buffered.end(i);
      if (cur >= s - 0.05 && cur <= e) {
        bufferedAhead = Math.max(bufferedAhead, e - cur);
      }
    }
    return bufferedAhead;
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(this.objectUrl);
        }
      } catch {
        // Ignored
      }
      this.objectUrl = null;
    }
  }

  private recoverClosedMediaSource(requestResync: boolean): void {
    if (this.recoveringMediaSource || !this.audio) return;
    this.recoveringMediaSource = true;
    const audio = this.audio;
    const resumePos = Number.isFinite(audio.currentTime)
      ? Math.max(this.basePositionSec, audio.currentTime)
      : this.basePositionSec;
    this.basePositionSec = resumePos;
    this.hasInitSegment = false;
    this.hasAppendedMedia = false;
    this.lastAcceptedSeqPerGen.clear();
    this.bufferManager.clearQueue();
    this.bufferManager.setTimestampOffset(this.basePositionSec);
    this.revokeObjectUrl();
    this.ms = null;
    this.sb = null;
    void this.setupMediaSource(audio)
      .then(() => {
        this.needsReinitialize = false;
        if (requestResync) {
          this.onResyncNeeded?.();
        }
      })
      .catch(() => {
        // Ignored; startup watchdog or resync handles errors
      })
      .finally(() => {
        this.recoveringMediaSource = false;
      });
  }

  public destroy(): void {
    this.clearStartupWatchdog();
    this.clearScheduledStart();
    this.stop();
    this.bufferManager.destroy();
    this.revokeObjectUrl();
    this.lastAcceptedSeqPerGen.clear();
    this.needsReinitialize = false;
    this.onResyncNeeded = null;
    if (this.audio) {
      this.audio.src = '';
      this.audio = null;
    }
    this.ms = null;
    this.sb = null;
    this.callbacks = {};
  }
}
