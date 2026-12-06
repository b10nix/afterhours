/**
 * Serialized MSE Buffer & FIFO Queue Manager
 * Handles updateend synchronization, QuotaExceededError recovery,
 * old range eviction (>10s behind playhead), and playback drift telemetry.
 */

import { playbackDiagnostics } from './playback-diagnostics';

export interface BufferManagerCallbacks {
  onDriftUpdate?: (driftSec: number, bufferedEndSec: number, currentTimeSec: number) => void;
  onBufferedChange?: () => void;
  onQuotaExceeded?: () => void;
  onError?: (error: Error) => void;
}

export interface QueueItem {
  data: ArrayBuffer;
  isInit: boolean;
}

/**
 * Resolves the buffered end position (seconds) for the contiguous TimeRange containing
 * `currentTimeSec` (or the earliest upcoming range ahead if playback has not yet entered one).
 * Never assumes disconnected TimeRanges are continuous.
 */
export function resolveBufferedEndForPosition(
  ranges: TimeRanges | null | undefined,
  currentTimeSec: number,
): number {
  if (!ranges || ranges.length === 0) return 0;
  const pos = Number.isFinite(currentTimeSec) ? Math.max(0, currentTimeSec) : 0;

  let upcomingEnd = 0;
  let nearestUpcomingStart = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (pos >= Math.max(0, start - 0.15) && pos <= end + 0.05) {
      return end;
    }
    if (start > pos && start < nearestUpcomingStart) {
      nearestUpcomingStart = start;
      upcomingEnd = end;
    }
  }

  return nearestUpcomingStart < Number.POSITIVE_INFINITY ? upcomingEnd : 0;
}

export class BufferManager {
  private queue: QueueItem[] = [];
  private currentItem: QueueItem | null = null;
  private isProcessing = false;
  private isEvicting = false;
  private isClearing = false;
  private clearResolvers: Array<() => void> = [];
  private pendingTimestampOffset: number | null = null;
  private sb: SourceBuffer | null = null;
  private audio: HTMLAudioElement | null = null;
  private callbacks: BufferManagerCallbacks = {};

  private successfulAppends = 0;
  private initSegmentAppends = 0;
  private mediaFragmentAppends = 0;
  private errorCount = 0;
  private quotaRetryCount = 0;
  private quotaRetryTimer: ReturnType<typeof setTimeout> | null = null;

  // Preserve at least 10 seconds behind playhead on routine evictions
  private static readonly PRESERVE_BEHIND_SEC = 10;
  private static readonly EVICTION_INTERVAL_MS = 15000;
  private static readonly MAX_QUOTA_RETRIES = 3;
  private static readonly MAX_FORWARD_KEEP_SEC = 15;
  private lastEvictionTime = 0;

  constructor(callbacks?: BufferManagerCallbacks) {
    if (callbacks) {
      this.callbacks = callbacks;
    }
  }

  public setSourceBuffer(sb: SourceBuffer | null): void {
    if (this.sb === sb) return;

    if (this.sb) {
      this.removeEventListeners(this.sb);
    }

    this.sb = sb;
    this.isProcessing = false;
    this.isEvicting = false;
    this.isClearing = false;
    this.resolveClearWaiters();

    if (this.sb) {
      if (this.pendingTimestampOffset !== null && !this.sb.updating) {
        try {
          this.sb.timestampOffset = this.pendingTimestampOffset;
        } catch {
          // Ignored
        }
        this.pendingTimestampOffset = null;
      }
      this.addEventListeners(this.sb);
      if (this.queue.length > 0) {
        this.processQueue();
      }
    }
  }

  public setAudioElement(audio: HTMLAudioElement | null): void {
    this.audio = audio;
  }

  public setCallbacks(callbacks: BufferManagerCallbacks): void {
    this.callbacks = callbacks;
  }

  private addEventListeners(sb: SourceBuffer): void {
    sb.addEventListener('updateend', this.handleUpdateEnd);
    sb.addEventListener('error', this.handleBufferError);
  }

  private removeEventListeners(sb: SourceBuffer): void {
    sb.removeEventListener('updateend', this.handleUpdateEnd);
    sb.removeEventListener('error', this.handleBufferError);
  }

  private handleUpdateEnd = (): void => {
    const wasEvicting = this.isEvicting;
    this.isProcessing = false;
    this.isEvicting = false;

    if (this.isClearing) {
      this.continueAbortAndClear();
      return;
    }

    if (!wasEvicting) {
      this.successfulAppends++;
      this.quotaRetryCount = 0;
      if (this.currentItem?.isInit) {
        this.initSegmentAppends++;
      } else {
        this.mediaFragmentAppends++;
      }
      this.currentItem = null;
    }

    const currentTime = this.audio?.currentTime ?? 0;
    const bufferedRanges = this.getBufferedRanges();
    const bufferedEnd = this.sb ? resolveBufferedEndForPosition(this.sb.buffered, currentTime) : 0;
    playbackDiagnostics.recordAppendEnd({
      wasEvicting,
      queueLen: this.queue.length,
      bufferRunwaySec: Math.max(0, bufferedEnd - currentTime),
      bufferedRanges,
    });

    // Check drift and telemetry after every buffer update
    this.evaluateDrift();
    this.callbacks.onBufferedChange?.();

    // Trigger routine eviction if enough time has passed
    if (!wasEvicting) {
      const now = Date.now();
      if (now - this.lastEvictionTime > BufferManager.EVICTION_INTERVAL_MS) {
        this.lastEvictionTime = now;
        this.evictStaleRanges();
      }
    }

    // Process next queued operation
    this.processQueue();
  };

  private handleBufferError = (e: Event): void => {
    this.isProcessing = false;
    this.isEvicting = false;
    this.errorCount++;
    this.currentItem = null;
    if (this.isClearing) {
      this.isClearing = false;
      this.resolveClearWaiters();
    }
    const err = new Error(`SourceBuffer error encountered: ${e.type}`);
    playbackDiagnostics.recordSourceBufferError(err.message);
    this.callbacks.onError?.(err);
  };

  /**
   * Enqueue a raw audio fragment (InitSegment or MediaFragment)
   */
  public enqueue(data: ArrayBuffer, isInit = false): void {
    this.queue.push({ data, isInit });
    this.processQueue();
  }

  public getStats() {
    return {
      successfulAppends: this.successfulAppends,
      initSegmentAppends: this.initSegmentAppends,
      mediaFragmentAppends: this.mediaFragmentAppends,
      errorCount: this.errorCount,
      queueLength: this.queue.length,
      isProcessing: this.isProcessing,
      isEvicting: this.isEvicting,
    };
  }

  /**
   * Process the FIFO queue sequentially
   */
  public processQueue(): void {
    if (!this.sb || this.isProcessing || this.isEvicting || this.isClearing) {
      return;
    }

    if (this.sb.updating) {
      return;
    }

    if (this.queue.length === 0) {
      return;
    }

    const nextItem = this.queue.shift();
    if (!nextItem) return;

    try {
      this.isProcessing = true;
      this.currentItem = nextItem;
      playbackDiagnostics.recordAppendStart(this.queue.length);
      this.sb.appendBuffer(nextItem.data);
    } catch (err: unknown) {
      this.isProcessing = false;
      this.currentItem = null;
      const error = err as Error;

      // Handle browser buffer memory pressure
      if (error.name === 'QuotaExceededError') {
        this.callbacks.onQuotaExceeded?.();
        this.quotaRetryCount += 1;
        const evicted = this.evictStaleRanges(true);
        playbackDiagnostics.recordQuotaExceeded(evicted, this.quotaRetryCount);

        if (evicted) {
          // Re-insert segment at front of queue; updateend after sb.remove() will invoke processQueue()
          this.queue.unshift(nextItem);
          return;
        }

        if (this.quotaRetryCount <= BufferManager.MAX_QUOTA_RETRIES) {
          this.queue.unshift(nextItem);
          if (!this.quotaRetryTimer) {
            const delayMs = 150 * this.quotaRetryCount;
            this.quotaRetryTimer = setTimeout(() => {
              this.quotaRetryTimer = null;
              this.processQueue();
            }, delayMs);
          }
          return;
        }

        // Bounded retry limit exhausted: drop stale fragment rather than wedging the entire queue forever
        this.quotaRetryCount = 0;
        if (nextItem.isInit) {
          this.callbacks.onError?.(error);
          return;
        }
        this.processQueue();
      } else {
        this.callbacks.onError?.(error);
      }
    }
  }

  /**
   * Evict buffered audio ranges safely without removing the currently playing region.
   * On aggressive/quota calls, falls back to tighter behind-playhead preservation (1.5s)
   * or trimming far-ahead ranges (> 15s ahead) when behind-playhead is unavailable.
   */
  public evictStaleRanges(aggressive = false): boolean {
    if (!this.sb || this.sb.updating || this.isProcessing || this.isEvicting || this.isClearing) {
      return false;
    }

    try {
      if (this.sb.buffered.length === 0) {
        return false;
      }

      const currentTime = this.audio?.currentTime ?? 0;
      const preserveSec = aggressive ? 5 : BufferManager.PRESERVE_BEHIND_SEC;
      const evictionThreshold = currentTime - preserveSec;
      const firstStart = this.sb.buffered.start(0);

      if (evictionThreshold > 0 && firstStart < evictionThreshold) {
        this.isEvicting = true;
        this.sb.remove(firstStart, evictionThreshold);
        return true;
      }

      if (aggressive) {
        // Fallback 1: shrink behind-playhead safety window down to 1.5s while protecting active playhead
        const tightThreshold = currentTime - 1.5;
        if (tightThreshold > 0 && firstStart < tightThreshold - 0.1) {
          this.isEvicting = true;
          this.sb.remove(firstStart, tightThreshold);
          return true;
        }

        // Fallback 2: trim excessive buffered audio far ahead (>15s) if currentTime <= 1.5s
        const lastIdx = this.sb.buffered.length - 1;
        const tailStart = this.sb.buffered.start(lastIdx);
        const tailEnd = this.sb.buffered.end(lastIdx);
        const forwardSafeEnd = currentTime + BufferManager.MAX_FORWARD_KEEP_SEC;
        if (tailEnd > forwardSafeEnd + 0.5) {
          const removeFrom = Math.max(tailStart, forwardSafeEnd);
          if (tailEnd > removeFrom + 0.1) {
            this.isEvicting = true;
            this.sb.remove(removeFrom, tailEnd);
            return true;
          }
        }
      }
    } catch {
      this.isEvicting = false;
    }

    return false;
  }

  /**
   * Calculate drift between latest buffered range end and audio element currentTime
   */
  public evaluateDrift(): void {
    if (!this.sb || !this.audio) return;

    try {
      if (this.sb.buffered.length > 0) {
        const currentTime = this.audio.currentTime;
        const bufferedEnd = resolveBufferedEndForPosition(this.sb.buffered, currentTime);
        const driftSec = Math.max(0, bufferedEnd - currentTime);
        this.callbacks.onDriftUpdate?.(driftSec, bufferedEnd, currentTime);

        // Reflect telemetry onto audio dataset for DOM observability
        if (this.audio.dataset) {
          this.audio.dataset.currentTime = currentTime.toFixed(3);
          this.audio.dataset.paused = String(this.audio.paused);
          this.audio.dataset.readyState = String(this.audio.readyState);
          this.audio.dataset.updating = String(this.sb.updating);
          this.audio.dataset.bufferedRanges = String(this.sb.buffered.length);
          this.audio.dataset.bufferedStart = this.sb.buffered.start(0).toFixed(3);
          this.audio.dataset.bufferedEnd = bufferedEnd.toFixed(3);
          this.audio.dataset.successfulAppends = String(this.successfulAppends);
          this.audio.dataset.initSegmentAppends = String(this.initSegmentAppends);
          this.audio.dataset.mediaFragmentAppends = String(this.mediaFragmentAppends);
          this.audio.dataset.errorCount = String(this.errorCount);
        }
      }
    } catch {
      // SourceBuffer or audio might be invalid
    }
  }

  /**
   * Safely sets SourceBuffer.timestampOffset only when not updating or clearing.
   */
  public setTimestampOffset(offsetSec: number): boolean {
    const safeOffset = Math.max(0, offsetSec);
    if (this.isClearing || !this.sb) {
      this.pendingTimestampOffset = safeOffset;
      return true;
    }
    if (!this.sb || this.sb.updating || this.isProcessing || this.isEvicting) {
      return false;
    }
    try {
      this.sb.timestampOffset = safeOffset;
      return true;
    } catch {
      return false;
    }
  }

  public isResetting(): boolean {
    return this.isClearing;
  }

  public getBufferedRanges(): Array<[number, number]> {
    if (!this.sb) return [];
    try {
      const ranges: Array<[number, number]> = [];
      for (let i = 0; i < this.sb.buffered.length; i++) {
        ranges.push([this.sb.buffered.start(i), this.sb.buffered.end(i)]);
      }
      return ranges;
    } catch {
      return [];
    }
  }

  /**
   * Aborts active operations and evicts all buffered ranges.
   * Serializes clearing so no queued segments can append until eviction completes
   * and targetTimestampOffsetSec is locked onto the SourceBuffer.
   */
  private clearQuotaRetryTimer(): void {
    if (this.quotaRetryTimer) {
      clearTimeout(this.quotaRetryTimer);
      this.quotaRetryTimer = null;
    }
    this.quotaRetryCount = 0;
  }

  public async abortAndClear(targetTimestampOffsetSec?: number): Promise<void> {
    this.clearQuotaRetryTimer();
    this.queue = [];
    this.isProcessing = false;
    this.currentItem = null;
    this.pendingTimestampOffset =
      typeof targetTimestampOffsetSec === 'number' ? Math.max(0, targetTimestampOffsetSec) : null;

    const sb = this.sb;
    if (!sb) {
      this.isClearing = false;
      this.isEvicting = false;
      this.resolveClearWaiters();
      return;
    }

    try {
      if (sb.updating) {
        sb.abort();
      }
    } catch {
      // Ignore abort errors on idle buffer
    }

    return new Promise<void>((resolve) => {
      this.clearResolvers.push(resolve);
      this.isClearing = true;
      this.continueAbortAndClear();
    });
  }

  private continueAbortAndClear(): void {
    const sb = this.sb;
    if (!sb) {
      this.isClearing = false;
      this.isEvicting = false;
      this.resolveClearWaiters();
      return;
    }

    if (sb.updating) {
      // Wait for in-flight abort/remove updateend
      return;
    }

    try {
      if (sb.buffered && sb.buffered.length > 0) {
        const start = sb.buffered.start(0);
        const end = sb.buffered.end(sb.buffered.length - 1);
        if (end > start) {
          this.isEvicting = true;
          sb.remove(start, end);
          return;
        }
      }
    } catch {
      // Fall through and complete clear
    }

    // All buffered ranges are cleared and SourceBuffer is idle
    this.isEvicting = false;
    if (this.pendingTimestampOffset !== null) {
      const targetOffset = this.pendingTimestampOffset;
      try {
        sb.timestampOffset = targetOffset;
      } catch {
        // Ignored
      }
      // Align audio.currentTime immediately once sb.buffered is empty and before
      // processQueue appends new fragments (avoids prior-track clamping or microtask lag).
      if (this.audio) {
        try {
          this.audio.currentTime = targetOffset;
        } catch {
          // Ignored
        }
      }
      this.pendingTimestampOffset = null;
    }
    this.isClearing = false;
    this.resolveClearWaiters();
    this.processQueue();
  }

  private resolveClearWaiters(): void {
    if (this.clearResolvers.length === 0) return;
    const waiters = this.clearResolvers;
    this.clearResolvers = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  public clearQueue(): void {
    this.clearQuotaRetryTimer();
    this.queue = [];
  }

  public getQueueLength(): number {
    return this.queue.length;
  }

  public destroy(): void {
    this.clearQuotaRetryTimer();
    this.queue = [];
    if (this.sb) {
      this.removeEventListeners(this.sb);
      this.sb = null;
    }
    this.audio = null;
    this.callbacks = {};
  }
}
