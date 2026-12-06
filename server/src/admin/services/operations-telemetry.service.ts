import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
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
  hotCachePerformance?: HotCachePerformanceSnapshot;
  eventLoop?: {
    lagMinMs: number;
    lagMeanMs: number;
    lagP95Ms: number;
    lagMaxMs: number;
    utilization: number;
  };
  streaming?: AudioStreamingDiagnosticsSummary;
  websocket?: WsBroadcasterDiagnosticsSummary;
}

@Injectable()
export class OperationsTelemetryService implements OnModuleDestroy {
  private readonly eld: IntervalHistogram | null;
  private lastElu: EventLoopUtilization;

  constructor(
    @Optional()
    private readonly perfMetrics?: PlaybackPerformanceMetricsService,
    @Optional()
    private readonly audioService?: AudioService,
    @Optional()
    private readonly wsBroadcaster?: WsBroadcasterService,
  ) {
    this.lastElu = performance.eventLoopUtilization();
    try {
      this.eld = monitorEventLoopDelay({ resolution: 20 });
      this.eld.enable();
    } catch {
      this.eld = null;
    }
  }

  public onModuleDestroy(): void {
    try {
      this.eld?.disable();
    } catch {
      // Safe cleanup
    }
  }

  public getSnapshot(): TelemetrySnapshot {
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    const [load1, load5, load15] = os.loadavg();
    const cgroup = this.readCgroupTelemetry();

    return {
      scopeNote: cgroup.available
        ? 'Includes Node.js process metrics, container cgroup limits/usage, and host OS load averages.'
        : 'Includes Node.js process metrics and host OS metrics. Container cgroup files are unavailable in this runtime.',
      collectedAt: new Date().toISOString(),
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
        cpuCount: os.cpus().length,
        loadAvg1m: Number(load1.toFixed(2)),
        loadAvg5m: Number(load5.toFixed(2)),
        loadAvg15m: Number(load15.toFixed(2)),
        totalMemoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(),
      },
      containerCgroup: cgroup,
      eventLoop: this.readEventLoopMetrics(),
      ...(this.perfMetrics ? { hotCachePerformance: this.perfMetrics.getSnapshot() } : {}),
      ...(this.audioService
        ? { streaming: this.audioService.getStreamingDiagnosticsSummary() }
        : {}),
      ...(this.wsBroadcaster
        ? { websocket: this.wsBroadcaster.getDiagnosticsSummary() }
        : {}),
    };
  }

  private readEventLoopMetrics(): NonNullable<TelemetrySnapshot['eventLoop']> {
    const nsToMs = (ns: number): number => {
      if (!Number.isFinite(ns) || ns < 0 || ns > 1e15) return 0;
      return Number((ns / 1e6).toFixed(2));
    };
    const deltaElu = performance.eventLoopUtilization(this.lastElu);
    this.lastElu = performance.eventLoopUtilization();
    const utilization = Number.isFinite(deltaElu.utilization)
      ? Math.min(1, Math.max(0, Number(deltaElu.utilization.toFixed(4))))
      : 0;

    if (!this.eld) {
      return {
        lagMinMs: 0,
        lagMeanMs: 0,
        lagP95Ms: 0,
        lagMaxMs: 0,
        utilization,
      };
    }

    const lagMinMs = nsToMs(this.eld.min);
    const lagMeanMs = nsToMs(this.eld.mean);
    const lagP95Ms = nsToMs(this.eld.percentile(95));
    const lagMaxMs = nsToMs(this.eld.max);
    this.eld.reset();

    return {
      lagMinMs,
      lagMeanMs,
      lagP95Ms,
      lagMaxMs,
      utilization,
    };
  }

  private readCgroupTelemetry(): TelemetrySnapshot['containerCgroup'] {
    // Try cgroup v2 first (/sys/fs/cgroup/memory.current, memory.max, cpu.stat)
    try {
      if (fs.existsSync('/sys/fs/cgroup/memory.current')) {
        const currentRaw = fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf-8').trim();
        const maxRaw = fs.existsSync('/sys/fs/cgroup/memory.max')
          ? fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf-8').trim()
          : 'max';
        let cpuUsageMicros: number | null = null;
        if (fs.existsSync('/sys/fs/cgroup/cpu.stat')) {
          const statText = fs.readFileSync('/sys/fs/cgroup/cpu.stat', 'utf-8');
          const match = statText.match(/usage_usec\s+(\d+)/);
          if (match) {
            cpuUsageMicros = parseInt(match[1], 10);
          }
        }
        return {
          available: true,
          version: 'v2',
          memoryCurrentBytes: Number.isFinite(Number(currentRaw)) ? Number(currentRaw) : null,
          memoryLimitBytes:
            maxRaw === 'max' || !Number.isFinite(Number(maxRaw)) ? null : Number(maxRaw),
          cpuUsageMicros,
          limitation: null,
        };
      }
    } catch {
      // Fallback to v1 or unavailable
    }

    // Try cgroup v1
    try {
      if (fs.existsSync('/sys/fs/cgroup/memory/memory.usage_in_bytes')) {
        const currentRaw = fs
          .readFileSync('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf-8')
          .trim();
        const maxRaw = fs.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')
          ? fs
              .readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf-8')
              .trim()
          : '';
        const limitNum = Number(maxRaw);
        return {
          available: true,
          version: 'v1',
          memoryCurrentBytes: Number.isFinite(Number(currentRaw)) ? Number(currentRaw) : null,
          memoryLimitBytes:
            Number.isFinite(limitNum) && limitNum < 1e15 ? limitNum : null,
          cpuUsageMicros: null,
          limitation: null,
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
