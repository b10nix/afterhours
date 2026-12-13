import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import {
  monitorEventLoopDelay,
  performance,
  EventLoopUtilization,
  IntervalHistogram,
} from 'perf_hooks';
import { AudioService } from '../../audio/audio.service';
import { AudioStreamingDiagnosticsSummary } from '../../audio/interfaces/audio-stream.interface';
import {
  WsBroadcasterDiagnosticsSummary,
  WsBroadcasterService,
} from '../../rooms/gateway/ws-broadcaster.service';
import {
  HotCachePerformanceSnapshot,
  PlaybackPerformanceMetricsService,
} from '../../storage/playback-performance-metrics.service';

export const TELEMETRY_SAMPLE_INTERVAL_MS = 5_000;
export const TELEMETRY_MAX_HISTORY_SAMPLES = 180;
export const TELEMETRY_DEFAULT_WINDOW_SEC = 900;
export const TELEMETRY_MIN_WINDOW_SEC = 60;
export const TELEMETRY_MAX_WINDOW_SEC = 900;

export type TelemetryCpuSource = 'cgroup_v2' | 'process_fallback' | 'unavailable';

export interface TelemetryUtilizationSummary {
  cpuPercent: number | null;
  cpuSource: TelemetryCpuSource;
  effectiveCpuCores: number | null;
  eventLoopUtilizationPercent: number | null;
  eventLoopLagP95Ms: number | null;
  lagWindowMs: number;
  sampleIntervalMs: number;
  sampledAt: string | null;
  activeStreamCount: number | null;
  stuckStreamCount: number | null;
}

export interface TelemetryHistorySample {
  timestamp: string;
  cpuPercent: number | null;
  eventLoopUtilizationPercent: number | null;
  eventLoopLagP95Ms: number | null;
  processRssBytes: number;
  heapUsedBytes: number;
  containerMemoryBytes: number | null;
  containerMemoryLimitBytes: number | null;
  activeStreamCount: number | null;
  stuckStreamCount: number | null;
}

export interface OperationsTelemetryHistoryDto {
  sampleIntervalMs: number;
  maxSamples: number;
  windowSeconds: number;
  cpuSource: TelemetryCpuSource;
  effectiveCpuCores: number | null;
  scopeNote: string;
  samples: TelemetryHistorySample[];
}

export interface TelemetrySnapshot {
  scopeNote: string;
  collectedAt: string;
  process: {
    pid: number;
    nodeVersion: string;
    uptimeSeconds: number;
    memoryBytes: {
      rss: number;
      heapTotal: number;
      heapUsed: number;
      external: number;
      arrayBuffers: number;
    };
    cpuMicros: {
      user: number;
      system: number;
    };
  };
  host: {
    platform: string;
    arch: string;
    cpuCount: number;
    loadAvg1m: number;
    loadAvg5m: number;
    loadAvg15m: number;
    totalMemoryBytes: number;
    freeMemoryBytes: number;
  };
  containerCgroup: {
    available: boolean;
    version: 'v2' | 'v1' | 'unavailable';
    memoryCurrentBytes: number | null;
    memoryLimitBytes: number | null;
    cpuUsageMicros: number | null;
    limitation: string | null;
  };
  utilization?: TelemetryUtilizationSummary;
  hotCachePerformance?: HotCachePerformanceSnapshot;
  eventLoop?: {
    lagMinMs: number;
    lagMeanMs: number;
    lagP95Ms: number;
    lagMaxMs: number;
    utilization: number | null;
  };
  streaming?: AudioStreamingDiagnosticsSummary;
  websocket?: WsBroadcasterDiagnosticsSummary;
}

export interface TelemetryRuntimeReaders {
  fileExists: (filePath: string) => boolean;
  readFileText: (filePath: string) => string;
  getHostCpuCount: () => number;
  getProcessCpuUsage: () => NodeJS.CpuUsage;
  getProcessMemoryUsage: () => NodeJS.MemoryUsage;
  getMonotonicNs: () => bigint;
  getWallMs: () => number;
  getElu: (util1?: EventLoopUtilization, util2?: EventLoopUtilization) => EventLoopUtilization;
  createEventLoopMonitor: () => IntervalHistogram | null;
}

export function parseCpuSetCoreCount(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const cpus = new Set<number>();
  const parts = trimmed.split(',');
  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    if (/^\d+$/.test(token)) {
      const cpu = Number(token);
      if (!Number.isSafeInteger(cpu) || cpu < 0) return null;
      cpus.add(cpu);
    } else if (/^\d+-\d+$/.test(token)) {
      const [startStr, endStr] = token.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end - start > 4096
      ) {
        return null;
      }
      for (let i = start; i <= end; i += 1) {
        cpus.add(i);
      }
    } else {
      return null;
    }
  }

  return cpus.size > 0 ? cpus.size : null;
}

export function parseCpuMaxCores(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const tokens = raw.trim().split(/\s+/);
  if (tokens.length < 2) return null;
  const [quotaStr, periodStr] = tokens;
  if (quotaStr === 'max') return null;
  if (!/^\d+$/.test(quotaStr) || !/^\d+$/.test(periodStr)) return null;
  const quota = Number(quotaStr);
  const period = Number(periodStr);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return null;
  }
  return quota / period;
}

export function parseCgroupV2UsageUsec(statText?: string | null): number | null {
  if (!statText || typeof statText !== 'string') return null;
  const match = statText.match(/usage_usec\s+(\d+)/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundTo(Math.min(100, Math.max(0, value)), 2);
}

@Injectable()
export class OperationsTelemetryService implements OnModuleInit, OnModuleDestroy {
  private readers: TelemetryRuntimeReaders = {
    fileExists: (p) => fs.existsSync(p),
    readFileText: (p) => fs.readFileSync(p, 'utf-8'),
    getHostCpuCount: () => os.cpus()?.length || 0,
    getProcessCpuUsage: () => process.cpuUsage(),
    getProcessMemoryUsage: () => process.memoryUsage(),
    getMonotonicNs: () => process.hrtime.bigint(),
    getWallMs: () => Date.now(),
    getElu: (u1, u2) => performance.eventLoopUtilization(u1, u2),
    createEventLoopMonitor: () => {
      try {
        return monitorEventLoopDelay({ resolution: 20 });
      } catch {
        return null;
      }
    },
  };

  private eld: IntervalHistogram | null = null;
  private samplerTimer: NodeJS.Timeout | null = null;
  private initialized = false;
  private hasBaseline = false;

  private lastCumulativeElu: EventLoopUtilization | null = null;
  private lastCpuSource: TelemetryCpuSource = 'unavailable';
  private lastCpuCounterUsec: number | null = null;
  private lastCpuMonoNs: bigint | null = null;

  private latestCpuSource: TelemetryCpuSource = 'unavailable';
  private latestEffectiveCpuCores: number | null = null;
  private latestLagStats = {
    lagMinMs: 0,
    lagMeanMs: 0,
    lagP95Ms: 0,
    lagMaxMs: 0,
  };
  private latestUtilization: TelemetryUtilizationSummary = {
    cpuPercent: null,
    cpuSource: 'unavailable',
    effectiveCpuCores: null,
    eventLoopUtilizationPercent: null,
    eventLoopLagP95Ms: null,
    lagWindowMs: TELEMETRY_SAMPLE_INTERVAL_MS,
    sampleIntervalMs: TELEMETRY_SAMPLE_INTERVAL_MS,
    sampledAt: null,
    activeStreamCount: null,
    stuckStreamCount: null,
  };

  private readonly history: Array<{ wallMs: number; sample: TelemetryHistorySample }> = [];

  constructor(
    @Optional()
    private readonly perfMetrics?: PlaybackPerformanceMetricsService,
    @Optional()
    private readonly audioService?: AudioService,
    @Optional()
    private readonly wsBroadcaster?: WsBroadcasterService,
  ) {}

  /**
   * Test seam enabling deterministic unit tests across Linux cgroup v2 fixtures,
   * process fallbacks, monotonic clocks, and event loop delay histograms.
   */
  public configureRuntimeForTest(overrides: Partial<TelemetryRuntimeReaders>): void {
    this.readers = { ...this.readers, ...overrides };
  }

  public onModuleInit(): void {
    if (this.initialized) return;
    this.initialized = true;

    this.ensureEventLoopMonitorEnabled();
    // Establish initial baseline sample immediately (cpuPercent/ELU/P95 = null, resets ELD)
    this.collectSampleNow();

    if (this.samplerTimer === null) {
      this.samplerTimer = setInterval(() => {
        this.collectSampleNow();
      }, TELEMETRY_SAMPLE_INTERVAL_MS);
      this.samplerTimer.unref?.();
    }
  }

  public onModuleDestroy(): void {
    if (this.samplerTimer !== null) {
      clearInterval(this.samplerTimer);
      this.samplerTimer = null;
    }
    this.initialized = false;
    try {
      this.eld?.disable();
    } catch {
      // Safe cleanup
    }
    this.eld = null;
  }

  private ensureEventLoopMonitorEnabled(): void {
    if (this.eld !== null) return;
    try {
      const hist = this.readers.createEventLoopMonitor();
      hist?.enable?.();
      this.eld = hist;
    } catch {
      this.eld = null;
    }
  }

  public getSamplerStateForTest(): {
    initialized: boolean;
    hasTimer: boolean;
    hasEld: boolean;
    historyCount: number;
  } {
    return {
      initialized: this.initialized,
      hasTimer: this.samplerTimer !== null,
      hasEld: this.eld !== null,
      historyCount: this.history.length,
    };
  }

  /**
   * Executes one deterministic sampling step. Owned exclusively by the single
   * 5s lifecycle sampler (plus onModuleInit baseline warm-up) and unit tests.
   */
  public collectSampleNow(
    monoNowNs: bigint = this.readers.getMonotonicNs(),
    wallNowMs: number = this.readers.getWallMs(),
  ): TelemetryHistorySample {
    const timestamp = new Date(wallNowMs).toISOString();
    const mem = this.readers.getProcessMemoryUsage();
    const cgroup = this.readCgroupTelemetry();
    const capacityInfo = this.resolveCpuCapacityAndCounter(cgroup);

    this.latestCpuSource = capacityInfo.cpuSource;
    this.latestEffectiveCpuCores =
      capacityInfo.effectiveCpuCores !== null
        ? roundTo(capacityInfo.effectiveCpuCores, 3)
        : null;

    let cpuPercent: number | null = null;
    let eventLoopUtilizationPercent: number | null = null;
    let eventLoopLagP95Ms: number | null = null;

    if (!this.hasBaseline) {
      // Warm-up baseline step: capture initial counters and reset ELD histogram;
      // utilization metrics must remain null until first completed 5-second window.
      this.lastCpuSource = capacityInfo.cpuSource;
      this.lastCpuCounterUsec = capacityInfo.counterUsec;
      this.lastCpuMonoNs = monoNowNs;

      try {
        this.lastCumulativeElu = this.readers.getElu();
      } catch {
        this.lastCumulativeElu = null;
      }

      try {
        this.eld?.reset();
      } catch {
        // Ignore unavailable ELD reset
      }
      this.hasBaseline = true;
    } else {
      // 1. Rolling CPU delta % normalized across effective CPU capacity
      if (
        capacityInfo.cpuSource !== 'unavailable' &&
        capacityInfo.counterUsec !== null &&
        capacityInfo.effectiveCpuCores !== null &&
        capacityInfo.effectiveCpuCores > 0 &&
        this.lastCpuSource === capacityInfo.cpuSource &&
        this.lastCpuCounterUsec !== null &&
        this.lastCpuMonoNs !== null
      ) {
        const deltaUsageUsec = capacityInfo.counterUsec - this.lastCpuCounterUsec;
        const deltaWallNs = monoNowNs - this.lastCpuMonoNs;
        if (deltaUsageUsec >= 0 && deltaWallNs > 0n) {
          const deltaWallUsec = Number(deltaWallNs) / 1000;
          if (Number.isFinite(deltaWallUsec) && deltaWallUsec > 0) {
            const rawPct =
              (deltaUsageUsec / (deltaWallUsec * capacityInfo.effectiveCpuCores)) * 100;
            if (Number.isFinite(rawPct)) {
              cpuPercent = clampPercent(rawPct);
            }
          }
        }
      }
      this.lastCpuSource = capacityInfo.cpuSource;
      this.lastCpuCounterUsec = capacityInfo.counterUsec;
      this.lastCpuMonoNs = monoNowNs;

      // 2. Interval ELU delta (never report cumulative process ELU)
      try {
        const currElu = this.readers.getElu();
        if (this.lastCumulativeElu !== null) {
          const deltaElu = this.readers.getElu(currElu, this.lastCumulativeElu);
          if (Number.isFinite(deltaElu.utilization)) {
            eventLoopUtilizationPercent = clampPercent(deltaElu.utilization * 100);
          }
        }
        this.lastCumulativeElu = currElu;
      } catch {
        eventLoopUtilizationPercent = null;
      }

      // 3. Completed 5s window P95 event loop lag (exclusively reset here)
      if (this.eld) {
        try {
          const count = typeof this.eld.count === 'number' ? this.eld.count : 0;
          if (count > 0) {
            const p95Ns = this.eld.percentile(95);
            if (Number.isFinite(p95Ns) && p95Ns >= 0 && p95Ns <= 1e15) {
              eventLoopLagP95Ms = roundTo(p95Ns / 1e6, 2);
              this.latestLagStats = {
                lagMinMs: this.nsToMs(this.eld.min),
                lagMeanMs: this.nsToMs(this.eld.mean),
                lagP95Ms: eventLoopLagP95Ms,
                lagMaxMs: this.nsToMs(this.eld.max),
              };
            }
          }
          this.eld.reset();
        } catch {
          eventLoopLagP95Ms = null;
        }
      }
    }

    const { activeStreamCount, stuckStreamCount } = this.readAuthoritativeStreamCounts(wallNowMs);

    const sample: TelemetryHistorySample = {
      timestamp,
      cpuPercent,
      eventLoopUtilizationPercent,
      eventLoopLagP95Ms,
      processRssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      containerMemoryBytes: cgroup.memoryCurrentBytes,
      containerMemoryLimitBytes: cgroup.memoryLimitBytes,
      activeStreamCount,
      stuckStreamCount,
    };

    this.history.push({ wallMs: wallNowMs, sample });
    while (this.history.length > TELEMETRY_MAX_HISTORY_SAMPLES) {
      this.history.shift();
    }

    this.latestUtilization = {
      cpuPercent,
      cpuSource: this.latestCpuSource,
      effectiveCpuCores: this.latestEffectiveCpuCores,
      eventLoopUtilizationPercent,
      eventLoopLagP95Ms,
      lagWindowMs: TELEMETRY_SAMPLE_INTERVAL_MS,
      sampleIntervalMs: TELEMETRY_SAMPLE_INTERVAL_MS,
      sampledAt: timestamp,
      activeStreamCount,
      stuckStreamCount,
    };

    return sample;
  }

  public getHistory(windowSeconds = TELEMETRY_DEFAULT_WINDOW_SEC): OperationsTelemetryHistoryDto {
    const parsedWindow = Number.isFinite(windowSeconds)
      ? Math.floor(windowSeconds)
      : TELEMETRY_DEFAULT_WINDOW_SEC;
    const clampedWindow = Math.min(
      TELEMETRY_MAX_WINDOW_SEC,
      Math.max(TELEMETRY_MIN_WINDOW_SEC, parsedWindow),
    );
    const nowMs = this.readers.getWallMs();
    const cutoffMs = nowMs - clampedWindow * 1000;

    const samples = this.history
      .filter((entry) => entry.wallMs >= cutoffMs)
      .map((entry) => entry.sample);

    const cgroup = this.readCgroupTelemetry();
    const cpuCap = this.resolveCpuCapacityAndCounter(cgroup);
    const activeSource =
      this.latestUtilization.sampledAt !== null ? this.latestCpuSource : cpuCap.cpuSource;
    const activeCores =
      this.latestUtilization.sampledAt !== null
        ? this.latestEffectiveCpuCores
        : cpuCap.effectiveCpuCores !== null
          ? roundTo(cpuCap.effectiveCpuCores, 3)
          : null;

    return {
      sampleIntervalMs: TELEMETRY_SAMPLE_INTERVAL_MS,
      maxSamples: TELEMETRY_MAX_HISTORY_SAMPLES,
      windowSeconds: clampedWindow,
      cpuSource: activeSource,
      effectiveCpuCores: activeCores,
      scopeNote: this.buildScopeNote(cgroup.available, activeSource),
      samples,
    };
  }

  public getSnapshot(): TelemetrySnapshot {
    const mem = this.readers.getProcessMemoryUsage();
    const cpu = this.readers.getProcessCpuUsage();
    const [load1, load5, load15] = os.loadavg();
    const cgroup = this.readCgroupTelemetry();
    const nowMs = this.readers.getWallMs();
    const cpuCap = this.resolveCpuCapacityAndCounter(cgroup);
    const { activeStreamCount, stuckStreamCount } = this.readAuthoritativeStreamCounts(nowMs);

    const activeSource =
      this.latestUtilization.sampledAt !== null ? this.latestCpuSource : cpuCap.cpuSource;
    const activeCores =
      this.latestUtilization.sampledAt !== null
        ? this.latestEffectiveCpuCores
        : cpuCap.effectiveCpuCores !== null
          ? roundTo(cpuCap.effectiveCpuCores, 3)
          : null;

    // Never call eld.reset() or advance lastEluSample inside getSnapshot() —
    // return latest interval values owned exclusively by the controlled 5s sampler,
    // falling back to a read-only cumulative ELU fraction only for the legacy field during warm-up.
    let latestEluFraction: number | null =
      this.latestUtilization.eventLoopUtilizationPercent !== null
        ? roundTo(this.latestUtilization.eventLoopUtilizationPercent / 100, 4)
        : null;
    if (latestEluFraction === null) {
      try {
        const cumulative = this.readers.getElu();
        latestEluFraction = Number.isFinite(cumulative.utilization)
          ? roundTo(Math.max(0, Math.min(1, cumulative.utilization)), 4)
          : 0;
      } catch {
        latestEluFraction = null;
      }
    }

    return {
      scopeNote: this.buildScopeNote(cgroup.available, activeSource),
      collectedAt: new Date(nowMs).toISOString(),
      process: {
        pid: process.pid,
        nodeVersion: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryBytes: {
          rss: mem.rss,
          heapTotal: mem.heapTotal,
          heapUsed: mem.heapUsed,
          external: mem.external,
          arrayBuffers: mem.arrayBuffers,
        },
        cpuMicros: {
          user: cpu.user,
          system: cpu.system,
        },
      },
      host: {
        platform: os.platform(),
        arch: os.arch(),
        cpuCount: this.readers.getHostCpuCount(),
        loadAvg1m: Number(load1.toFixed(2)),
        loadAvg5m: Number(load5.toFixed(2)),
        loadAvg15m: Number(load15.toFixed(2)),
        totalMemoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(),
      },
      containerCgroup: cgroup,
      utilization: {
        ...this.latestUtilization,
        cpuSource: activeSource,
        effectiveCpuCores: activeCores,
        activeStreamCount,
        stuckStreamCount,
      },
      eventLoop: {
        lagMinMs: this.latestLagStats.lagMinMs,
        lagMeanMs: this.latestLagStats.lagMeanMs,
        lagP95Ms: this.latestUtilization.eventLoopLagP95Ms ?? this.latestLagStats.lagP95Ms,
        lagMaxMs: this.latestLagStats.lagMaxMs,
        utilization: latestEluFraction,
      },
      ...(this.perfMetrics ? { hotCachePerformance: this.perfMetrics.getSnapshot() } : {}),
      ...(this.audioService
        ? { streaming: this.audioService.getStreamingDiagnosticsSummary() }
        : {}),
      ...(this.wsBroadcaster
        ? { websocket: this.wsBroadcaster.getDiagnosticsSummary() }
        : {}),
    };
  }

  private readAuthoritativeStreamCounts(nowMs: number): {
    activeStreamCount: number | null;
    stuckStreamCount: number | null;
  } {
    if (
      !this.audioService ||
      typeof this.audioService.getActiveStreamsSnapshot !== 'function'
    ) {
      return { activeStreamCount: null, stuckStreamCount: null };
    }
    try {
      const streams = this.audioService.getActiveStreamsSnapshot(nowMs);
      if (!Array.isArray(streams)) {
        return { activeStreamCount: null, stuckStreamCount: null };
      }
      return {
        activeStreamCount: streams.length,
        stuckStreamCount: streams.filter((s) => Boolean(s?.isStuck)).length,
      };
    } catch {
      return { activeStreamCount: null, stuckStreamCount: null };
    }
  }

  private resolveCpuCapacityAndCounter(
    cgroup: TelemetrySnapshot['containerCgroup'],
  ): {
    cpuSource: TelemetryCpuSource;
    counterUsec: number | null;
    effectiveCpuCores: number | null;
  } {
    const hostCores = this.readers.getHostCpuCount();
    const candidates: number[] = [];
    if (Number.isFinite(hostCores) && hostCores > 0) {
      candidates.push(hostCores);
    }

    let quotaCores: number | null = null;
    let cpusetCores: number | null = null;
    try {
      if (this.readers.fileExists('/sys/fs/cgroup/cpu.max')) {
        quotaCores = parseCpuMaxCores(this.readers.readFileText('/sys/fs/cgroup/cpu.max'));
      }
    } catch {
      quotaCores = null;
    }

    try {
      if (this.readers.fileExists('/sys/fs/cgroup/cpuset.cpus.effective')) {
        cpusetCores = parseCpuSetCoreCount(
          this.readers.readFileText('/sys/fs/cgroup/cpuset.cpus.effective'),
        );
      } else if (this.readers.fileExists('/sys/fs/cgroup/cpuset.cpus')) {
        cpusetCores = parseCpuSetCoreCount(
          this.readers.readFileText('/sys/fs/cgroup/cpuset.cpus'),
        );
      }
    } catch {
      cpusetCores = null;
    }

    if (quotaCores !== null && Number.isFinite(quotaCores) && quotaCores > 0) {
      candidates.push(quotaCores);
    }
    if (cpusetCores !== null && Number.isFinite(cpusetCores) && cpusetCores > 0) {
      candidates.push(cpusetCores);
    }

    const effectiveCpuCores = candidates.length > 0 ? Math.min(...candidates) : null;

    if (
      cgroup.available &&
      cgroup.version === 'v2' &&
      cgroup.cpuUsageMicros !== null &&
      Number.isFinite(cgroup.cpuUsageMicros) &&
      cgroup.cpuUsageMicros >= 0
    ) {
      return {
        cpuSource: 'cgroup_v2',
        counterUsec: cgroup.cpuUsageMicros,
        effectiveCpuCores,
      };
    }

    try {
      const procCpu = this.readers.getProcessCpuUsage();
      if (
        procCpu &&
        Number.isFinite(procCpu.user) &&
        Number.isFinite(procCpu.system) &&
        procCpu.user >= 0 &&
        procCpu.system >= 0
      ) {
        return {
          cpuSource: 'process_fallback',
          counterUsec: procCpu.user + procCpu.system,
          effectiveCpuCores,
        };
      }
    } catch {
      // Fall through to unavailable
    }

    return {
      cpuSource: 'unavailable',
      counterUsec: null,
      effectiveCpuCores,
    };
  }

  private buildScopeNote(cgroupAvailable: boolean, cpuSource: TelemetryCpuSource): string {
    if (cpuSource === 'cgroup_v2') {
      return 'Container-scoped cgroup v2 CPU % (normalized to effective quota/cpuset capacity, including FFmpeg child processes), Node.js interval ELU %, and 5s Event Loop Lag P95.';
    }
    if (cpuSource === 'process_fallback') {
      return cgroupAvailable
        ? 'Node.js process-only CPU % fallback (cgroup v2 CPU stats unavailable; excludes child processes like FFmpeg), interval ELU %, and 5s Event Loop Lag P95.'
        : 'Container cgroup files unavailable. Node.js process-only CPU % fallback (normalized to available CPU capacity; excludes child processes), interval ELU %, and 5s Event Loop Lag P95.';
    }
    return 'CPU metrics unavailable in this runtime. Reporting Node.js memory, host OS load averages, and available event loop telemetry.';
  }

  private nsToMs(ns: number): number {
    if (!Number.isFinite(ns) || ns < 0 || ns > 1e15) return 0;
    return roundTo(ns / 1e6, 2);
  }

  private readCgroupTelemetry(): TelemetrySnapshot['containerCgroup'] {
    // Try cgroup v2 first (/sys/fs/cgroup/memory.current, memory.max, cpu.stat)
    try {
      const hasMemory = this.readers.fileExists('/sys/fs/cgroup/memory.current');
      const hasCpu = this.readers.fileExists('/sys/fs/cgroup/cpu.stat');
      if (hasMemory || hasCpu) {
        const currentRaw = hasMemory
          ? this.readers.readFileText('/sys/fs/cgroup/memory.current').trim()
          : '';
        const maxRaw = this.readers.fileExists('/sys/fs/cgroup/memory.max')
          ? this.readers.readFileText('/sys/fs/cgroup/memory.max').trim()
          : 'max';
        const cpuUsageMicros = hasCpu
          ? parseCgroupV2UsageUsec(this.readers.readFileText('/sys/fs/cgroup/cpu.stat'))
          : null;
        return {
          available: true,
          version: 'v2',
          memoryCurrentBytes:
            currentRaw && Number.isFinite(Number(currentRaw)) ? Number(currentRaw) : null,
          memoryLimitBytes:
            maxRaw === 'max' || !maxRaw || !Number.isFinite(Number(maxRaw))
              ? null
              : Number(maxRaw),
          cpuUsageMicros,
          limitation: null,
        };
      }
    } catch {
      // Fallback to v1 or unavailable
    }

    // Try cgroup v1
    try {
      if (this.readers.fileExists('/sys/fs/cgroup/memory/memory.usage_in_bytes')) {
        const currentRaw = this.readers
          .readFileText('/sys/fs/cgroup/memory/memory.usage_in_bytes')
          .trim();
        const maxRaw = this.readers.fileExists('/sys/fs/cgroup/memory/memory.limit_in_bytes')
          ? this.readers.readFileText('/sys/fs/cgroup/memory/memory.limit_in_bytes').trim()
          : '';
        const limitNum = Number(maxRaw);
        return {
          available: true,
          version: 'v1',
          memoryCurrentBytes: Number.isFinite(Number(currentRaw)) ? Number(currentRaw) : null,
          memoryLimitBytes:
            Number.isFinite(limitNum) && limitNum < 1e15 ? limitNum : null,
          cpuUsageMicros: null,
          limitation: 'cgroup v1 CPU accounting fallback is active (process CPU % reported)',
        };
      }
    } catch {
      // Unavailable
    }

    return {
      available: false,
      version: 'unavailable',
      memoryCurrentBytes: null,
      memoryLimitBytes: null,
      cpuUsageMicros: null,
      limitation: 'Container cgroup metrics are not exposed in this environment',
    };
  }
}
