import { Injectable, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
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
}

@Injectable()
export class OperationsTelemetryService {
  constructor(
    @Optional()
    private readonly perfMetrics?: PlaybackPerformanceMetricsService,
  ) {}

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
      ...(this.perfMetrics ? { hotCachePerformance: this.perfMetrics.getSnapshot() } : {}),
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
