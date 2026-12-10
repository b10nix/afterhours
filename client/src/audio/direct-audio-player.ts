/**
 * Native HTML5 Direct Audio Player (Personal Playback)
 * Uses authenticated HTTP Range streaming (/api/me/playback/stream) with native browser decoding
 * and zero real-time server FFmpeg transcoding.
 */

import type { PlaybackState } from '../types/player.types';
import { resolveBufferedEndForPosition } from './buffer-manager';
import { playbackDiagnostics } from './playback-diagnostics';

export interface DirectAudioCallbacks {
  onPlaybackStateChange?: (state: PlaybackState, clientGeneration?: number) => void;
  onDriftUpdate?: (
    bufferedEndSec: number,
    currentTimeSec: number,
    clientGeneration?: number,
    bufferedRanges?: Array<[number, number]>,
  ) => void;
  onDurationChange?: (durationSec: number, clientGeneration: number) => void;
  onSeeked?: (clientGeneration: number) => void;
  onEnded?: (clientGeneration: number) => void;
  onError?: (error: Error, clientGeneration: number) => void;
  onAutoplayBlocked?: (error: Error, clientGeneration?: number) => void;
  onAutoplayUnlocked?: (clientGeneration?: number) => void;
}

export class DirectAudioPlayer {
  private audio: HTMLAudioElement | null = null;
  private callbacks: DirectAudioCallbacks = {};
  private active = false;
  private clientGeneration = 0;
  private wantPlay = false;
  private autoplayBlocked = false;
  private suppressPauseEvent = false;
  private pendingStartPositionSec = 0;

  constructor(callbacks?: DirectAudioCallbacks) {
    if (callbacks) {
      this.callbacks = callbacks;
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public isAutoplayBlockedState(): boolean {
    return this.autoplayBlocked;
  }

  public getClientGeneration(): number {
    return this.clientGeneration;
  }

  public setClientGeneration(generation: number): void {
    this.clientGeneration = generation;
  }

  public getAudioElement(): HTMLAudioElement | null {
    return this.audio;
  }

  public getCurrentTimeSec(): number {
    return this.audio ? Number(this.audio.currentTime || 0) : 0;
  }

  public getBufferedRanges(): Array<[number, number]> {
    if (!this.audio || !this.audio.buffered) return [];
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < this.audio.buffered.length; i++) {
      ranges.push([this.audio.buffered.start(i), this.audio.buffered.end(i)]);
    }
    return ranges;
  }

  public ensureAudioElement(): HTMLAudioElement {
    if (this.audio) return this.audio;

    const audio = new Audio();
    audio.id = 'afterhours-direct-audio';
    audio.preload = 'auto';
    audio.autoplay = false;
    (audio as unknown as { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    if (audio.style) {
      audio.style.display = 'none';
    }
    if (typeof document !== 'undefined' && document.body && !document.getElementById(audio.id)) {
      document.body.appendChild(audio);
    }

    audio.addEventListener('playing', () => {
      if (!this.active) return;
      this.suppressPauseEvent = false;
      if (this.autoplayBlocked) {
        this.autoplayBlocked = false;
        this.callbacks.onAutoplayUnlocked?.(this.clientGeneration);
      }
      this.callbacks.onPlaybackStateChange?.('playing', this.clientGeneration);
    });

    audio.addEventListener('pause', () => {
      if (!this.active || this.suppressPauseEvent || audio.readyState < 1) return;
      if (audio.ended) return;
      if (!this.autoplayBlocked && this.wantPlay && audio.readyState < 3) {
        this.callbacks.onPlaybackStateChange?.('buffering', this.clientGeneration);
      } else {
        this.callbacks.onPlaybackStateChange?.('paused', this.clientGeneration);
      }
    });

    audio.addEventListener('waiting', () => {
      if (!this.active || !this.wantPlay) return;
      this.callbacks.onPlaybackStateChange?.('buffering', this.clientGeneration);
    });

    const emitTelemetry = () => {
      if (!this.active || audio.readyState < 1) return;
      const bufferedEnd = audio.buffered
        ? resolveBufferedEndForPosition(audio.buffered, audio.currentTime)
        : 0;
      const ranges = this.getBufferedRanges();
      playbackDiagnostics.recordAudioState({
        currentTimeSec: audio.currentTime,
        readyState: audio.readyState,
        paused: audio.paused,
        playbackRate: audio.playbackRate,
        bufferRunwaySec: Math.max(0, bufferedEnd - audio.currentTime),
      });
      this.callbacks.onDriftUpdate?.(
        bufferedEnd,
        audio.currentTime,
        this.clientGeneration,
        ranges,
      );
    };

    const emitDuration = () => {
      if (!this.active || audio.readyState < 1) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.callbacks.onDurationChange?.(audio.duration, this.clientGeneration);
      }
    };

    audio.addEventListener('loadedmetadata', () => {
      if (!this.active) return;
      emitDuration();
      if (
        this.pendingStartPositionSec > 0 &&
        Math.abs(audio.currentTime - this.pendingStartPositionSec) > 0.1
      ) {
        try {
          audio.currentTime = this.pendingStartPositionSec;
        } catch {
          // Ignore seek errors before readyState
        }
      }
      this.pendingStartPositionSec = 0;
    });

    audio.addEventListener('durationchange', emitDuration);
    audio.addEventListener('timeupdate', emitTelemetry);
    audio.addEventListener('progress', emitTelemetry);

    audio.addEventListener('seeked', () => {
      if (!this.active || audio.readyState < 1) return;
      this.callbacks.onSeeked?.(this.clientGeneration);
      emitTelemetry();
    });

    audio.addEventListener('ended', () => {
      if (!this.active) return;
      this.wantPlay = false;
      this.callbacks.onPlaybackStateChange?.('ended', this.clientGeneration);
      this.callbacks.onEnded?.(this.clientGeneration);
    });

    audio.addEventListener('error', () => {
      if (!this.active) return;
      this.wantPlay = false;
      const err = new Error(audio.error?.message || 'Direct audio playback failed');
      this.callbacks.onError?.(err, this.clientGeneration);
    });

    this.audio = audio;
    return audio;
  }

  public async loadAndPlay(params: {
    streamUrl: string;
    startPositionSec?: number;
    clientGeneration?: number;
    shouldPlay?: boolean;
  }): Promise<void> {
    const audio = this.ensureAudioElement();
    if (typeof params.clientGeneration === 'number') {
      this.clientGeneration = params.clientGeneration;
    }
    const capturedClientGen = this.clientGeneration;
    const startSec = Math.max(0, params.startPositionSec ?? 0);
    const shouldPlay = params.shouldPlay !== false;

    this.active = true;
    this.wantPlay = shouldPlay;
    this.autoplayBlocked = false;
    this.suppressPauseEvent = true;
    this.pendingStartPositionSec = startSec;

    if (!audio.paused) {
      audio.pause();
    }
    audio.src = params.streamUrl;
    audio.load?.();

    if (shouldPlay) {
      this.callbacks.onPlaybackStateChange?.('buffering', capturedClientGen);
      await this.play();
    } else {
      this.callbacks.onPlaybackStateChange?.('paused', capturedClientGen);
    }
  }

  public async play(): Promise<void> {
    if (!this.active || !this.audio) return;
    const capturedClientGen = this.clientGeneration;
    this.wantPlay = true;
    try {
      await this.audio.play();
      if (capturedClientGen !== this.clientGeneration || !this.active) return;
      if (this.autoplayBlocked) {
        this.autoplayBlocked = false;
        this.callbacks.onAutoplayUnlocked?.(capturedClientGen);
      }
      this.callbacks.onPlaybackStateChange?.('playing', capturedClientGen);
    } catch (err) {
      this.handlePlayRejection(err, capturedClientGen);
    }
  }

  public seek(targetSec: number): void {
    const safeSec = Math.max(0, targetSec);
    if (!this.active || !this.audio) {
      this.pendingStartPositionSec = safeSec;
      return;
    }
    if (this.audio.readyState < 1) {
      this.pendingStartPositionSec = safeSec;
      return;
    }
    try {
      this.audio.currentTime = safeSec;
    } catch {
      this.pendingStartPositionSec = safeSec;
    }
  }

  public async unlockPlayback(targetPositionSec?: number): Promise<boolean> {
    if (!this.active || !this.audio) return false;
    const capturedClientGen = this.clientGeneration;
    this.autoplayBlocked = false;
    this.wantPlay = true;
    if (typeof targetPositionSec === 'number' && Number.isFinite(targetPositionSec)) {
      this.seek(targetPositionSec);
    }
    try {
      await this.audio.play();
      if (capturedClientGen !== this.clientGeneration || !this.active) {
        return false;
      }
      this.autoplayBlocked = false;
      this.callbacks.onAutoplayUnlocked?.(capturedClientGen);
      this.callbacks.onPlaybackStateChange?.('playing', capturedClientGen);
      return true;
    } catch (err) {
      this.handlePlayRejection(err, capturedClientGen);
      return false;
    }
  }

  private handlePlayRejection(err: unknown, capturedClientGen: number): void {
    if (capturedClientGen !== this.clientGeneration || !this.active) return;
    const errorObj = err instanceof Error ? err : new Error(String(err));
    const name = (errorObj as { name?: string }).name || '';
    const msg = errorObj.message || '';
    if (
      name === 'NotAllowedError' ||
      /notallowederror|didn't interact|user gesture|autoplay|play\(\) failed because/i.test(msg)
    ) {
      this.autoplayBlocked = true;
      this.callbacks.onAutoplayBlocked?.(errorObj, capturedClientGen);
      this.callbacks.onPlaybackStateChange?.('paused', capturedClientGen);
      return;
    }
    if (name !== 'AbortError') {
      this.callbacks.onError?.(errorObj, capturedClientGen);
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
    this.suppressPauseEvent = false;
    this.wantPlay = false;
    this.autoplayBlocked = false;
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
  }

  public stop(): void {
    this.active = false;
    this.wantPlay = false;
    this.autoplayBlocked = false;
    this.suppressPauseEvent = true;
    this.pendingStartPositionSec = 0;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load?.();
    }
  }

  public destroy(): void {
    this.stop();
    if (this.audio && this.audio.parentNode) {
      this.audio.parentNode.removeChild(this.audio);
    }
    this.audio = null;
  }
}
