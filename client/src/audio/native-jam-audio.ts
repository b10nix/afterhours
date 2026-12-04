/**
 * Experimental Feature-Flagged Native HTML5 Audio Transport (Jam-Only)
 * Milestone J4 — Transport Benchmark & Evaluation
 *
 * Disabled by default. Activated ONLY in Jam Mode when localStorage key
 * `afterhours_jam_transport` is set to `'native-experimental'` and the track
 * is a Vault-hosted file. Automatically falls back to MSE for YouTube/external
 * tracks or HTTP Range errors.
 */

import type { PlaybackState } from '../types/player.types';
import { resolveBufferedEndForPosition } from './buffer-manager';

export const EXPERIMENTAL_NATIVE_TRANSPORT_KEY = 'afterhours_jam_transport';
export const EXPERIMENTAL_NATIVE_TRANSPORT_VALUE = 'native-experimental';

/**
 * Checks whether the experimental Jam-only native HTML5 Audio flag is active.
 */
export function isExperimentalNativeAudioEnabled(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  try {
    return (
      window.localStorage.getItem(EXPERIMENTAL_NATIVE_TRANSPORT_KEY) ===
      EXPERIMENTAL_NATIVE_TRANSPORT_VALUE
    );
  } catch {
    return false;
  }
}

export interface NativeJamAudioCallbacks {
  onPlaybackStateChange?: (state: PlaybackState) => void;
  onDriftUpdate?: (bufferedEndSec: number, currentTimeSec: number) => void;
  onAutoplayBlocked?: (error: Error) => void;
  onAutoplayUnlocked?: () => void;
  onTransitionReady?: (info: { transitionId: string; generation: number; bufferedSec: number }) => void;
  onFallbackRequired?: (reason: string) => void;
  onScheduledStartExecuted?: (info: {
    transitionId?: string;
    generation: number;
    startAtServerMs: number;
    actualServerMs: number;
    skewMs: number;
  }) => void;
}

export class NativeJamAudioPlayer {
  private audio: HTMLAudioElement | null = null;
  private callbacks: NativeJamAudioCallbacks = {};
  private active = false;
  private activeGeneration = -1;
  private pendingTransitionId: string | null = null;
  private reportedReadyKey: string | null = null;
  private wantPlay = false;
  private autoplayBlocked = false;
  private scheduledStartTimer: ReturnType<typeof setTimeout> | null = null;
  private basePositionSec = 0;

  constructor(callbacks?: NativeJamAudioCallbacks) {
    if (callbacks) {
      this.callbacks = callbacks;
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public getAudioElement(): HTMLAudioElement | null {
    return this.audio;
  }

  public getActiveGeneration(): number {
    return this.activeGeneration;
  }

  public isAutoplayBlockedState(): boolean {
    return this.autoplayBlocked;
  }

  public getBufferedRanges(): Array<[number, number]> {
    if (!this.audio) return [];
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < this.audio.buffered.length; i++) {
      ranges.push([this.audio.buffered.start(i), this.audio.buffered.end(i)]);
    }
    return ranges;
  }

  public clearScheduledStart(): void {
    if (this.scheduledStartTimer) {
      clearTimeout(this.scheduledStartTimer);
      this.scheduledStartTimer = null;
    }
  }

  public ensureAudioElement(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const audio = new Audio();
    audio.id = 'afterhours-native-jam-audio';
    audio.preload = 'auto';
    audio.autoplay = false;
    if (audio.style) {
      audio.style.display = 'none';
    }
    if (typeof document !== 'undefined' && document.body && !document.getElementById(audio.id)) {
      document.body.appendChild(audio);
    }

    audio.addEventListener('playing', () => {
      if (!this.active) return;
      if (this.autoplayBlocked) {
        this.autoplayBlocked = false;
        this.callbacks.onAutoplayUnlocked?.();
      }
      this.callbacks.onPlaybackStateChange?.('playing');
    });

    audio.addEventListener('pause', () => {
      if (!this.active) return;
      if (!this.autoplayBlocked && this.wantPlay && audio.readyState < 3) {
        this.callbacks.onPlaybackStateChange?.('buffering');
      } else {
        this.callbacks.onPlaybackStateChange?.('paused');
      }
    });

    audio.addEventListener('waiting', () => {
      if (!this.active) return;
      this.callbacks.onPlaybackStateChange?.('buffering');
    });

    audio.addEventListener('timeupdate', () => {
      if (!this.active) return;
      const end = resolveBufferedEndForPosition(audio.buffered, audio.currentTime);
      this.callbacks.onDriftUpdate?.(end, audio.currentTime);
    });

    audio.addEventListener('canplay', () => {
      if (!this.active) return;
      this.trySeekToBaseAndReportReady();
    });

    audio.addEventListener('error', () => {
      if (!this.active) return;
      this.active = false;
      this.callbacks.onFallbackRequired?.('Native HTTP Range audio load error');
    });

    this.audio = audio;
    return audio;
  }

  public prepareTransition(params: {
    roomId: string;
    trackId: string;
    transitionId: string;
    generation: number;
    basePositionSec: number;
  }): HTMLAudioElement {
    const audio = this.ensureAudioElement();
    this.clearScheduledStart();
    this.active = true;
    this.activeGeneration = params.generation;
    this.pendingTransitionId = params.transitionId;
    this.reportedReadyKey = null;
    this.wantPlay = false;
    this.autoplayBlocked = false;
    this.basePositionSec = Math.max(0, params.basePositionSec);

    if (!audio.paused) {
      audio.pause();
    }
    this.callbacks.onPlaybackStateChange?.('loading');

    const streamUrl = `/api/rooms/${encodeURIComponent(params.roomId)}/audio/stream?trackId=${encodeURIComponent(params.trackId)}&gen=${params.generation}`;
    audio.src = streamUrl;
    audio.load();
    return audio;
  }

  private trySeekToBaseAndReportReady(): void {
    if (!this.audio || !this.pendingTransitionId) return;
    try {
      if (
        this.basePositionSec > 0 &&
        Math.abs(this.audio.currentTime - this.basePositionSec) > 0.1
      ) {
        this.audio.currentTime = this.basePositionSec;
      }
    } catch {
      // Ignore pre-seek timing error
    }

    const ranges = this.getBufferedRanges();
    const bufferedSec =
      ranges.length > 0 ? Math.max(0, ranges[ranges.length - 1][1] - ranges[0][0]) : 0.25;
    const key = `${this.pendingTransitionId}:${this.activeGeneration}`;
    if (this.reportedReadyKey === key) return;
    this.reportedReadyKey = key;
    this.callbacks.onTransitionReady?.({
      transitionId: this.pendingTransitionId,
      generation: this.activeGeneration,
      bufferedSec,
    });
  }

  public scheduleStart(params: {
    transitionId?: string | null;
    generation: number;
    basePositionSec: number;
    expectedPositionSec?: number;
    startAtServerMs: number;
    getServerNowMs: () => number;
  }): boolean {
    if (!this.active || !this.audio || params.generation < this.activeGeneration) {
      return false;
    }

    this.clearScheduledStart();
    this.wantPlay = true;

    const executeStart = () => {
      this.scheduledStartTimer = null;
      if (!this.active || !this.audio || !this.wantPlay) return;
      const nowServerMs = params.getServerNowMs();
      const elapsedSec = Math.max(0, (nowServerMs - params.startAtServerMs) / 1000);
      const desired =
        params.expectedPositionSec !== undefined && elapsedSec > 0.05
          ? Math.max(params.expectedPositionSec, params.basePositionSec + elapsedSec)
          : params.basePositionSec + elapsedSec;
      this.basePositionSec = desired;
      try {
        if (this.audio.readyState >= 1 && Math.abs(this.audio.currentTime - desired) > 0.06) {
          this.audio.currentTime = desired;
        }
        (this.audio as unknown as { preservesPitch?: boolean }).preservesPitch = true;
        this.audio.playbackRate = 1.0;
      } catch {
        // Ignore seek error
      }

      this.safePlay();
      this.callbacks.onScheduledStartExecuted?.({
        transitionId: params.transitionId ?? undefined,
        generation: params.generation,
        startAtServerMs: params.startAtServerMs,
        actualServerMs: nowServerMs,
        skewMs: Math.round(nowServerMs - params.startAtServerMs),
      });
    };

    const delayMs = params.startAtServerMs - params.getServerNowMs();
    if (delayMs > 8) {
      if (!this.audio.paused) this.audio.pause();
      this.callbacks.onPlaybackStateChange?.('buffering');
      this.scheduledStartTimer = setTimeout(executeStart, Math.max(0, Math.round(delayMs - 2)));
      return true;
    }

    executeStart();
    return true;
  }

  public applyAdjustment(params: { targetRate: number; targetSeekSec?: number }): boolean {
    if (!this.active || !this.audio) return false;
    try {
      (this.audio as unknown as { preservesPitch?: boolean }).preservesPitch = true;
      if (typeof params.targetSeekSec === 'number') {
        this.audio.currentTime = params.targetSeekSec;
        this.audio.playbackRate = 1.0;
        return true;
      }
      if (Math.abs(this.audio.playbackRate - params.targetRate) > 0.005) {
        this.audio.playbackRate = params.targetRate;
      }
      return true;
    } catch {
      return false;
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

  public async unlockPlayback(targetPositionSec?: number): Promise<boolean> {
    if (!this.audio) return false;
    this.autoplayBlocked = false;
    this.wantPlay = true;
    if (typeof targetPositionSec === 'number' && Number.isFinite(targetPositionSec)) {
      try {
        this.audio.currentTime = Math.max(0, targetPositionSec);
      } catch {
        // Ignored
      }
    }
    try {
      await this.audio.play();
      this.autoplayBlocked = false;
      this.callbacks.onAutoplayUnlocked?.();
      this.callbacks.onPlaybackStateChange?.('playing');
      return true;
    } catch (err) {
      this.handlePlayRejection(err);
      return false;
    }
  }

  private safePlay(): void {
    if (!this.audio) return;
    try {
      const p = this.audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (this.autoplayBlocked) {
            this.autoplayBlocked = false;
            this.callbacks.onAutoplayUnlocked?.();
          }
        }).catch((err) => this.handlePlayRejection(err));
      }
    } catch (err) {
      this.handlePlayRejection(err);
    }
  }

  private handlePlayRejection(err: unknown): void {
    const errorObj = err instanceof Error ? err : new Error(String(err));
    const name = (errorObj as { name?: string }).name || '';
    const msg = errorObj.message || '';
    if (
      name === 'NotAllowedError' ||
      /notallowederror|didn't interact|user gesture|autoplay|play\(\) failed because/i.test(msg)
    ) {
      this.autoplayBlocked = true;
      this.callbacks.onAutoplayBlocked?.(errorObj);
      this.callbacks.onPlaybackStateChange?.('paused');
    }
  }

  public setVolume(vol: number): void {
    if (this.audio) {
      this.audio.volume = Math.max(0, Math.min(1, vol));
    }
  }

  public setMuted(muted: boolean): void {
    if (this.audio) {
      this.audio.muted = muted;
    }
  }

  public pause(): void {
    this.clearScheduledStart();
    this.wantPlay = false;
    this.autoplayBlocked = false;
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
  }

  public deactivate(): void {
    this.clearScheduledStart();
    this.active = false;
    this.wantPlay = false;
    this.autoplayBlocked = false;
    this.pendingTransitionId = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
  }
}
