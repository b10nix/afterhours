/**
 * Lightweight, Bounded Client Playback Diagnostics
 * Separates server/network delivery delays, MSE buffer starvation,
 * append backpressure, AudioContext interruptions, and main-thread/UI jank.
 */

export type AudioGraphMode = 'native-unattached' | 'minimal-bypass' | 'active-dsp';

export type DiagnosticBottleneckCategory =
  | 'server_network_delay'
  | 'mse_buffer_starvation'
  | 'mse_append_backlog'
  | 'audiocontext_interruption'
  | 'main_thread_jank'
  | 'healthy';

export type DiagnosticComponentKey =
  | 'FullPlayer'
  | 'MiniPlayer'
  | 'LyricsViewer'
  | 'BeatAura'
  | 'RoomPage';

export interface DiagnosticEventEntry {
  atMs: number;
  isoTime: string;
  kind:
    | 'audio_event'
    | 'stall'
    | 'recovery'
    | 'quota_exceeded'
    | 'sb_error'
    | 'audio_ctx'
    | 'ws_status'
    | 'long_task'
    | 'user_marker'
    | 'lrc_divergence';
  detail: string;
  data?: Record<string, string | number | boolean | null>;
}

export interface PlaybackDiagnosticsSnapshot {
  enabled: boolean;
  startedAtIso: string | null;
  capturedAtIso: string;
  runtime: {
    userAgent: string;
    platform: string;
    hardwareConcurrency: number | null;
    deviceMemoryGb: number | null;
    prefersReducedMotion: boolean;
    hasPerformanceObserver: boolean;
  };
  session: {
    mode: 'personal' | 'twin' | 'idle';
    trackId: string | null;
    streamGeneration: number;
    playbackState: string;
    wsStatus: string;
    wsReconnectCount: number;
  };
  audio: {
    currentTimeSec: number;
    lastProgressDeltaSec: number;
    readyState: number;
    paused: boolean;
    playbackRate: number;
    mediaError: string | null;
    audioContextState: string;
    audioContextSampleRate: number | null;
    audioContextBaseLatencySec: number | null;
    audioContextOutputLatencySec: number | null;
    audioGraphMode: AudioGraphMode;
    activeNodeCount: number;
    audioContextInterruptions: number;
  };
  mse: {
    sbUpdating: boolean;
    bufferedRanges: Array<[number, number]>;
    bufferRunwaySec: number;
    appendQueueLength: number;
    appendCount: number;
    updateendCount: number;
    appendDurationMs: {
      last: number;
      avg: number;
      max: number;
    };
    sourceBufferErrors: number;
    quotaExceededCount: number;
    quotaEvictions: number;
    quotaEvictionFailures: number;
    fragmentIntervalMs: {
      last: number;
      avg: number;
      p95: number;
      max: number;
      gapsOver500ms: number;
    };
    duplicateFragmentsDropped: number;
    sequenceGaps: number;
  };
  performance: {
    longTaskCount: number;
    maxLongTaskMs: number;
    rafSampleCount: number;
    maxFrameGapMs: number;
    frameGapBuckets: {
      under20ms: number;
      from20To50ms: number;
      from50To100ms: number;
      over100ms: number;
    };
    uiRenderCounts: Record<DiagnosticComponentKey, number>;
    lrcUpdates: number;
    lrcClockSec: number;
    maxLrcAudioDivergenceSec: number;
    beatAuraUpdates: number;
    stallsCount: number;
    recoveriesCount: number;
  };
  attributionSummary: {
    primaryCategory: DiagnosticBottleneckCategory;
    reasons: string[];
  };
  events: DiagnosticEventEntry[];
}

const DIAG_STORAGE_KEY = 'afterhours_playback_diag';
const MAX_EVENTS = 160;
const MAX_SAMPLES = 180;

const SENSITIVE_URL_RE = /https?:\/\/\S+/gi;
const SENSITIVE_TOKEN_RE = /(Bearer\s+[A-Za-z0-9._~+/-]+=*|token=[^&\s]+|sig=[^&\s]+|X-Amz-[^=\s]+=[^&\s]+|X-Goog-[^=\s]+=[^&\s]+|(?:cookie|set-cookie|authorization|initData|password|secret|jwt)\s*[=:]\s*[^\s;,&]+)/gi;

export function sanitizeDiagnosticText(input: string): string {
  return input
    .replace(SENSITIVE_URL_RE, '[URL_REDACTED]')
    .replace(SENSITIVE_TOKEN_RE, '[CREDENTIAL_REDACTED]')
    .slice(0, 240);
}

function pushBounded(arr: number[], value: number, maxLen = MAX_SAMPLES): void {
  if (!Number.isFinite(value) || value < 0) return;
  arr.push(value);
  if (arr.length > maxLen) {
    arr.shift();
  }
}

function computeSummary(samples: number[]): { last: number; avg: number; p95: number; max: number } {
  if (samples.length === 0) {
    return { last: 0, avg: 0, p95: 0, max: 0 };
  }
  const last = samples[samples.length - 1];
  let sum = 0;
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v;
    if (v > max) max = v;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return {
    last: Math.round(last * 100) / 100,
    avg: Math.round((sum / samples.length) * 100) / 100,
    p95: Math.round(p95 * 100) / 100,
    max: Math.round(max * 100) / 100,
  };
}

class PlaybackDiagnosticsCollector {
  private enabled = false;
  private startedAtIso: string | null = null;
  private listeners = new Set<(snapshot: PlaybackDiagnosticsSnapshot) => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  private longTaskObserver: PerformanceObserver | null = null;
  private rafMonitorId: number | null = null;
  private lastRafTimeMs: number | null = null;

  // Session state
  private mode: 'personal' | 'twin' | 'idle' = 'idle';
  private trackId: string | null = null;
  private streamGeneration = 0;
  private playbackState = 'idle';
  private wsStatus = 'disconnected';
  private wsReconnectCount = 0;
  private prevWsStatus = 'disconnected';

  // Audio state
  private audioCurrentTimeSec = 0;
  private lastProgressDeltaSec = 0;
  private readyState = 0;
  private paused = true;
  private playbackRate = 1;
  private mediaError: string | null = null;
  private audioContextState = 'uninitialized';
  private audioContextSampleRate: number | null = null;
  private audioContextBaseLatencySec: number | null = null;
  private audioContextOutputLatencySec: number | null = null;
  private audioGraphMode: AudioGraphMode = 'native-unattached';
  private activeNodeCount = 0;
  private audioContextInterruptions = 0;

  // MSE state
  private sbUpdating = false;
  private bufferedRanges: Array<[number, number]> = [];
  private bufferRunwaySec = 0;
  private appendQueueLength = 0;
  private appendCount = 0;
  private updateendCount = 0;
  private appendStartMs: number | null = null;
  private appendDurationsMs: number[] = [];
  private sourceBufferErrors = 0;
  private quotaExceededCount = 0;
  private quotaEvictions = 0;
  private quotaEvictionFailures = 0;
  private fragmentIntervalsMs: number[] = [];
  private gapsOver500ms = 0;
  private duplicateFragmentsDropped = 0;
  private sequenceGaps = 0;

  // Performance state
  private longTaskCount = 0;
  private maxLongTaskMs = 0;
  private rafSampleCount = 0;
  private maxFrameGapMs = 0;
  private frameGapBuckets = {
    under20ms: 0,
    from20To50ms: 0,
    from50To100ms: 0,
    over100ms: 0,
  };
  private uiRenderCounts: Record<DiagnosticComponentKey, number> = {
    FullPlayer: 0,
    MiniPlayer: 0,
    LyricsViewer: 0,
    BeatAura: 0,
    RoomPage: 0,
  };
  private lrcUpdates = 0;
  private lrcClockSec = 0;
  private maxLrcAudioDivergenceSec = 0;
  private beatAuraUpdates = 0;
  private stallsCount = 0;
  private recoveriesCount = 0;

  private events: DiagnosticEventEntry[] = [];

  constructor() {
    this.detectInitialEnableFlag();
    if (typeof window !== 'undefined') {
      (window as unknown as { __AFTERHOURS_PLAYBACK_DIAGNOSTICS__?: { getSnapshot: () => PlaybackDiagnosticsSnapshot; markStutter: (note?: string) => void } }).__AFTERHOURS_PLAYBACK_DIAGNOSTICS__ = {
        getSnapshot: () => this.getSnapshot(),
        markStutter: (note?: string) => this.markStutter(note),
      };
    }
  }

  private detectInitialEnableFlag(): void {
    try {
      const fromStorage =
        typeof localStorage !== 'undefined' && localStorage.getItem(DIAG_STORAGE_KEY) === '1';
      const fromQuery =
        typeof window !== 'undefined' &&
        typeof window.location?.search === 'string' &&
        new URLSearchParams(window.location.search).get('diag') === '1';
      if (fromStorage || fromQuery) {
        this.setEnabled(true, false);
      }
    } catch {
      // Ignore restricted storage contexts
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean, persist = true): void {
    if (this.enabled === next) return;
    this.enabled = next;
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          if (next) {
            localStorage.setItem(DIAG_STORAGE_KEY, '1');
          } else {
            localStorage.removeItem(DIAG_STORAGE_KEY);
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
    if (next) {
      this.startedAtIso = new Date().toISOString();
      this.startPerfMonitors();
      this.scheduleNotify();
    } else {
      if (this.notifyTimer !== null) {
        clearTimeout(this.notifyTimer);
        this.notifyTimer = null;
      }
      this.stopPerfMonitors();
    }
  }

  public subscribe(listener: (snapshot: PlaybackDiagnosticsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private scheduleNotify(): void {
    if (this.listeners.size === 0 || this.notifyTimer !== null) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const snap = this.getSnapshot();
      for (const listener of this.listeners) {
        try {
          listener(snap);
        } catch {
          // Ignored
        }
      }
    }, 500);
  }

  private startPerfMonitors(): void {
    if (typeof window === 'undefined') return;

    if (
      !this.longTaskObserver &&
      typeof PerformanceObserver !== 'undefined' &&
      Array.isArray(PerformanceObserver.supportedEntryTypes) &&
      PerformanceObserver.supportedEntryTypes.includes('longtask')
    ) {
      try {
        this.longTaskObserver = new PerformanceObserver((list) => {
          if (!this.enabled) return;
          for (const entry of list.getEntries()) {
            const dur = Math.round(entry.duration * 10) / 10;
            this.longTaskCount += 1;
            if (dur > this.maxLongTaskMs) {
              this.maxLongTaskMs = dur;
            }
            if (dur >= 80) {
              this.pushEvent('long_task', `Main-thread long task ${dur}ms`, {
                durationMs: dur,
              });
            }
          }
          this.scheduleNotify();
        });
        this.longTaskObserver.observe({ entryTypes: ['longtask'] });
      } catch {
        this.longTaskObserver = null;
      }
    }

    if (this.rafMonitorId === null && typeof window.requestAnimationFrame === 'function') {
      this.lastRafTimeMs = null;
      const sampleFrame = (now: number) => {
        if (!this.enabled) {
          this.rafMonitorId = null;
          return;
        }
        if (typeof document !== 'undefined' && document.hidden) {
          this.lastRafTimeMs = null;
        } else if (this.lastRafTimeMs !== null) {
          const gap = now - this.lastRafTimeMs;
          this.rafSampleCount += 1;
          if (gap > this.maxFrameGapMs) {
            this.maxFrameGapMs = Math.round(gap * 10) / 10;
          }
          if (gap < 20) this.frameGapBuckets.under20ms += 1;
          else if (gap < 50) this.frameGapBuckets.from20To50ms += 1;
          else if (gap < 100) this.frameGapBuckets.from50To100ms += 1;
          else this.frameGapBuckets.over100ms += 1;
        }
        this.lastRafTimeMs = now;
        this.rafMonitorId = window.requestAnimationFrame(sampleFrame);
      };
      this.rafMonitorId = window.requestAnimationFrame(sampleFrame);
    }
  }

  private stopPerfMonitors(): void {
    if (this.longTaskObserver) {
      try {
        this.longTaskObserver.disconnect();
      } catch {
        // Ignored
      }
      this.longTaskObserver = null;
    }
    if (this.rafMonitorId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.rafMonitorId);
    }
    this.rafMonitorId = null;
    this.lastRafTimeMs = null;
  }

  private pushEvent(
    kind: DiagnosticEventEntry['kind'],
    detail: string,
    data?: Record<string, string | number | boolean | null>,
  ): void {
    if (!this.enabled && kind !== 'user_marker') {
      return;
    }
    const sanitizedData = data
      ? Object.fromEntries(
          Object.entries(data).map(([k, v]) => [
            k,
            typeof v === 'string' ? sanitizeDiagnosticText(v) : v,
          ]),
        )
      : undefined;
    const now = Date.now();
    this.events.push({
      atMs: now,
      isoTime: new Date(now).toISOString(),
      kind,
      detail: sanitizeDiagnosticText(detail),
      ...(sanitizedData ? { data: sanitizedData } : {}),
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.shift();
    }
  }

  public recordSessionContext(params: {
    mode?: 'personal' | 'twin' | 'idle';
    trackId?: string | null;
    streamGeneration?: number;
    playbackState?: string;
  }): void {
    if (!this.enabled) return;
    if (params.mode !== undefined) this.mode = params.mode;
    if (params.trackId !== undefined) this.trackId = params.trackId;
    if (params.streamGeneration !== undefined) this.streamGeneration = params.streamGeneration;
    if (params.playbackState !== undefined) this.playbackState = params.playbackState;
    this.scheduleNotify();
  }

  public recordWsStatus(status: string): void {
    if (!this.enabled) return;
    if (status === 'reconnecting' && this.prevWsStatus !== 'reconnecting') {
      this.wsReconnectCount += 1;
    }
    if (status !== this.wsStatus) {
      this.prevWsStatus = this.wsStatus;
      this.wsStatus = status;
      this.pushEvent('ws_status', `WebSocket status -> ${status}`, {
        reconnectCount: this.wsReconnectCount,
      });
      this.scheduleNotify();
    }
  }

  public recordFragmentArrival(params: {
    streamGeneration: number;
    intervalMs: number;
    duplicate?: boolean;
    sequenceGap?: boolean;
  }): void {
    if (!this.enabled) return;
    this.streamGeneration = params.streamGeneration;
    if (params.duplicate) {
      this.duplicateFragmentsDropped += 1;
    }
    if (params.sequenceGap) {
      this.sequenceGaps += 1;
    }
    if (params.intervalMs > 0) {
      pushBounded(this.fragmentIntervalsMs, params.intervalMs);
      if (params.intervalMs > 500) {
        this.gapsOver500ms += 1;
      }
    }
    this.scheduleNotify();
  }

  public recordAppendStart(queueLen: number): void {
    if (!this.enabled) return;
    this.appendQueueLength = queueLen;
    this.sbUpdating = true;
    this.appendStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  public recordAppendEnd(params: {
    wasEvicting: boolean;
    queueLen: number;
    bufferRunwaySec: number;
    bufferedRanges: Array<[number, number]>;
  }): void {
    if (!this.enabled) return;
    this.sbUpdating = false;
    this.appendQueueLength = params.queueLen;
    this.bufferRunwaySec = Math.round(Math.max(0, params.bufferRunwaySec) * 1000) / 1000;
    this.bufferedRanges = params.bufferedRanges.slice(0, 8);
    this.updateendCount += 1;
    if (!params.wasEvicting) {
      this.appendCount += 1;
      if (this.appendStartMs !== null) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const dur = Math.max(0, now - this.appendStartMs);
        pushBounded(this.appendDurationsMs, dur);
      }
    }
    this.appendStartMs = null;
    this.scheduleNotify();
  }

  public recordQuotaExceeded(evicted: boolean, retryAttempt: number): void {
    if (!this.enabled) return;
    this.quotaExceededCount += 1;
    if (evicted) {
      this.quotaEvictions += 1;
    } else {
      this.quotaEvictionFailures += 1;
    }
    this.pushEvent('quota_exceeded', `QuotaExceededError (evicted=${evicted}, attempt=${retryAttempt})`, {
      evicted,
      retryAttempt,
      runwaySec: this.bufferRunwaySec,
    });
    this.scheduleNotify();
  }

  public recordSourceBufferError(message: string): void {
    if (!this.enabled) return;
    this.sourceBufferErrors += 1;
    this.sbUpdating = false;
    this.appendStartMs = null;
    this.pushEvent('sb_error', message);
    this.scheduleNotify();
  }

  public recordAudioState(params: {
    currentTimeSec: number;
    readyState?: number;
    paused?: boolean;
    playbackRate?: number;
    bufferRunwaySec?: number;
    mediaError?: string | null;
    eventType?: string;
  }): void {
    if (!this.enabled) return;
    const delta = params.currentTimeSec - this.audioCurrentTimeSec;
    if (Number.isFinite(delta) && delta >= 0 && delta < 5) {
      this.lastProgressDeltaSec = Math.round(delta * 1000) / 1000;
    }
    this.audioCurrentTimeSec = params.currentTimeSec;
    if (params.readyState !== undefined) this.readyState = params.readyState;
    if (params.paused !== undefined) this.paused = params.paused;
    if (params.playbackRate !== undefined) this.playbackRate = params.playbackRate;
    if (params.bufferRunwaySec !== undefined) {
      this.bufferRunwaySec = Math.round(Math.max(0, params.bufferRunwaySec) * 1000) / 1000;
    }
    if (params.mediaError !== undefined) this.mediaError = params.mediaError;

    if (params.eventType === 'waiting' || params.eventType === 'stalled') {
      this.stallsCount += 1;
      this.pushEvent('stall', `Audio ${params.eventType} (runway=${this.bufferRunwaySec}s)`, {
        currentTimeSec: Math.round(params.currentTimeSec * 1000) / 1000,
        runwaySec: this.bufferRunwaySec,
        readyState: this.readyState,
      });
    } else if (params.eventType === 'playing' && this.stallsCount > this.recoveriesCount) {
      this.recoveriesCount += 1;
      this.pushEvent('recovery', 'Audio resumed playing', {
        currentTimeSec: Math.round(params.currentTimeSec * 1000) / 1000,
        runwaySec: this.bufferRunwaySec,
      });
    } else if (params.eventType && this.enabled) {
      this.pushEvent('audio_event', `Audio ${params.eventType}`, {
        currentTimeSec: Math.round(params.currentTimeSec * 1000) / 1000,
      });
    }
    if (this.enabled) this.scheduleNotify();
  }

  public recordAudioContextInfo(params: {
    state: string;
    sampleRate?: number | null;
    baseLatencySec?: number | null;
    outputLatencySec?: number | null;
    graphMode?: AudioGraphMode;
    activeNodeCount?: number;
    interrupted?: boolean;
  }): void {
    if (!this.enabled) return;
    const prevState = this.audioContextState;
    this.audioContextState = params.state;
    if (params.sampleRate !== undefined) this.audioContextSampleRate = params.sampleRate;
    if (params.baseLatencySec !== undefined) this.audioContextBaseLatencySec = params.baseLatencySec;
    if (params.outputLatencySec !== undefined) this.audioContextOutputLatencySec = params.outputLatencySec;
    if (params.graphMode !== undefined) this.audioGraphMode = params.graphMode;
    if (params.activeNodeCount !== undefined) this.activeNodeCount = params.activeNodeCount;
    if (params.interrupted || (prevState === 'running' && params.state !== 'running')) {
      this.audioContextInterruptions += 1;
      this.pushEvent('audio_ctx', `AudioContext ${prevState} -> ${params.state}`, {
        graphMode: this.audioGraphMode,
      });
    }
    if (this.enabled) this.scheduleNotify();
  }

  public recordUiUpdate(component: DiagnosticComponentKey): void {
    if (!this.enabled) return;
    this.uiRenderCounts[component] += 1;
  }

  public recordBeatAuraUpdate(): void {
    if (!this.enabled) return;
    this.beatAuraUpdates += 1;
  }

  public recordLrcTick(lrcClockSec: number, audioCurrentTimeSec: number): void {
    if (!this.enabled) return;
    this.lrcUpdates += 1;
    this.lrcClockSec = Math.round(lrcClockSec * 1000) / 1000;
    const div = Math.abs(lrcClockSec - audioCurrentTimeSec);
    if (Number.isFinite(div) && div > this.maxLrcAudioDivergenceSec) {
      this.maxLrcAudioDivergenceSec = Math.round(div * 1000) / 1000;
      if (div > 0.35) {
        this.pushEvent('lrc_divergence', `LRC diverged ${this.maxLrcAudioDivergenceSec}s from audio.currentTime`, {
          lrcClockSec: this.lrcClockSec,
          audioCurrentTimeSec: Math.round(audioCurrentTimeSec * 1000) / 1000,
        });
      }
    }
  }

  public markStutter(note = 'user_heard_stutter'): void {
    const wasEnabled = this.enabled;
    if (!wasEnabled) {
      this.setEnabled(true, false);
    }
    this.pushEvent('user_marker', note, {
      currentTimeSec: Math.round(this.audioCurrentTimeSec * 1000) / 1000,
      runwaySec: this.bufferRunwaySec,
      audioCtxState: this.audioContextState,
      graphMode: this.audioGraphMode,
      wsStatus: this.wsStatus,
    });
    this.scheduleNotify();
  }

  private computeAttribution(): {
    primaryCategory: DiagnosticBottleneckCategory;
    reasons: string[];
  } {
    const fragStats = computeSummary(this.fragmentIntervalsMs);
    const appendStats = computeSummary(this.appendDurationsMs);
    const reasons: string[] = [];

    if (this.audioContextInterruptions > 0 && this.audioGraphMode !== 'native-unattached') {
      reasons.push(`AudioContext left running state ${this.audioContextInterruptions} time(s)`);
    }
    if (this.gapsOver500ms > 0 || fragStats.max > 750) {
      reasons.push(`Incoming fragment gap peaked at ${fragStats.max}ms (${this.gapsOver500ms} gaps >500ms)`);
    }
    if (this.quotaExceededCount > 0 || appendStats.max > 50 || this.sourceBufferErrors > 0) {
      reasons.push(
        `MSE SourceBuffer pressure (quota=${this.quotaExceededCount}, errors=${this.sourceBufferErrors}, maxAppend=${appendStats.max}ms)`,
      );
    }
    if (this.stallsCount > 0 && this.bufferRunwaySec < 0.35) {
      reasons.push(`Buffer starvation (${this.stallsCount} stall(s), runway=${this.bufferRunwaySec}s)`);
    }
    if (this.maxLongTaskMs >= 50 || this.frameGapBuckets.over100ms > 0) {
      reasons.push(
        `Main-thread UI contention (longTasks=${this.longTaskCount}, max=${this.maxLongTaskMs}ms, frameGaps>100ms=${this.frameGapBuckets.over100ms})`,
      );
    }

    let primaryCategory: DiagnosticBottleneckCategory = 'healthy';
    if (this.audioContextInterruptions > 0) primaryCategory = 'audiocontext_interruption';
    else if (this.quotaExceededCount > 0 || appendStats.max > 80) primaryCategory = 'mse_append_backlog';
    else if (this.gapsOver500ms > 0 && this.stallsCount > 0) primaryCategory = 'server_network_delay';
    else if (this.stallsCount > 0 && this.bufferRunwaySec < 0.35) primaryCategory = 'mse_buffer_starvation';
    else if (this.maxLongTaskMs >= 80 || this.frameGapBuckets.over100ms > 0) primaryCategory = 'main_thread_jank';

    return { primaryCategory, reasons };
  }

  public getSnapshot(): PlaybackDiagnosticsSnapshot {
    const fragStats = computeSummary(this.fragmentIntervalsMs);
    const appendStats = computeSummary(this.appendDurationsMs);
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    return {
      enabled: this.enabled,
      startedAtIso: this.startedAtIso,
      capturedAtIso: new Date().toISOString(),
      runtime: {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'node',
        platform: typeof navigator !== 'undefined' ? navigator.platform : 'node',
        hardwareConcurrency: typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
        deviceMemoryGb: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null,
        prefersReducedMotion,
        hasPerformanceObserver: typeof PerformanceObserver !== 'undefined',
      },
      session: {
        mode: this.mode,
        trackId: this.trackId,
        streamGeneration: this.streamGeneration,
        playbackState: this.playbackState,
        wsStatus: this.wsStatus,
        wsReconnectCount: this.wsReconnectCount,
      },
      audio: {
        currentTimeSec: Math.round(this.audioCurrentTimeSec * 1000) / 1000,
        lastProgressDeltaSec: this.lastProgressDeltaSec,
        readyState: this.readyState,
        paused: this.paused,
        playbackRate: this.playbackRate,
        mediaError: this.mediaError,
        audioContextState: this.audioContextState,
        audioContextSampleRate: this.audioContextSampleRate,
        audioContextBaseLatencySec: this.audioContextBaseLatencySec,
        audioContextOutputLatencySec: this.audioContextOutputLatencySec,
        audioGraphMode: this.audioGraphMode,
        activeNodeCount: this.activeNodeCount,
        audioContextInterruptions: this.audioContextInterruptions,
      },
      mse: {
        sbUpdating: this.sbUpdating,
        bufferedRanges: [...this.bufferedRanges],
        bufferRunwaySec: this.bufferRunwaySec,
        appendQueueLength: this.appendQueueLength,
        appendCount: this.appendCount,
        updateendCount: this.updateendCount,
        appendDurationMs: {
          last: appendStats.last,
          avg: appendStats.avg,
          max: appendStats.max,
        },
        sourceBufferErrors: this.sourceBufferErrors,
        quotaExceededCount: this.quotaExceededCount,
        quotaEvictions: this.quotaEvictions,
        quotaEvictionFailures: this.quotaEvictionFailures,
        fragmentIntervalMs: {
          last: fragStats.last,
          avg: fragStats.avg,
          p95: fragStats.p95,
          max: fragStats.max,
          gapsOver500ms: this.gapsOver500ms,
        },
        duplicateFragmentsDropped: this.duplicateFragmentsDropped,
        sequenceGaps: this.sequenceGaps,
      },
      performance: {
        longTaskCount: this.longTaskCount,
        maxLongTaskMs: this.maxLongTaskMs,
        rafSampleCount: this.rafSampleCount,
        maxFrameGapMs: this.maxFrameGapMs,
        frameGapBuckets: { ...this.frameGapBuckets },
        uiRenderCounts: { ...this.uiRenderCounts },
        lrcUpdates: this.lrcUpdates,
        lrcClockSec: this.lrcClockSec,
        maxLrcAudioDivergenceSec: this.maxLrcAudioDivergenceSec,
        beatAuraUpdates: this.beatAuraUpdates,
        stallsCount: this.stallsCount,
        recoveriesCount: this.recoveriesCount,
      },
      attributionSummary: this.computeAttribution(),
      events: [...this.events],
    };
  }

  public reset(): void {
    if (this.notifyTimer !== null) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    this.startedAtIso = this.enabled ? new Date().toISOString() : null;
    this.wsReconnectCount = 0;
    this.audioContextInterruptions = 0;
    this.appendCount = 0;
    this.updateendCount = 0;
    this.appendDurationsMs = [];
    this.sourceBufferErrors = 0;
    this.quotaExceededCount = 0;
    this.quotaEvictions = 0;
    this.quotaEvictionFailures = 0;
    this.fragmentIntervalsMs = [];
    this.gapsOver500ms = 0;
    this.duplicateFragmentsDropped = 0;
    this.sequenceGaps = 0;
    this.longTaskCount = 0;
    this.maxLongTaskMs = 0;
    this.rafSampleCount = 0;
    this.maxFrameGapMs = 0;
    this.frameGapBuckets = { under20ms: 0, from20To50ms: 0, from50To100ms: 0, over100ms: 0 };
    this.uiRenderCounts = { FullPlayer: 0, MiniPlayer: 0, LyricsViewer: 0, BeatAura: 0, RoomPage: 0 };
    this.lrcUpdates = 0;
    this.maxLrcAudioDivergenceSec = 0;
    this.beatAuraUpdates = 0;
    this.stallsCount = 0;
    this.recoveriesCount = 0;
    this.events = [];
    this.scheduleNotify();
  }
}

export const playbackDiagnostics = new PlaybackDiagnosticsCollector();
