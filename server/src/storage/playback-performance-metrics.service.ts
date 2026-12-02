import { Injectable } from '@nestjs/common';

export interface LatencyStat {
  count: number;
  avgMs: number;
  maxMs: number;
  lastMs: number | null;
}

interface InternalMetricAcc {
  count: number;
  totalMs: number;
  maxMs: number;
  lastMs: number | null;
}

export interface HotCachePerformanceSnapshot {
  cacheHits: number;
  cacheMisses: number;
  hitRatePct: number;
  evictionCount: number;
  prewarmSuccessCount: number;
  prewarmFailureCount: number;
  timings: {
    providerResolveMs: LatencyStat;
    storageLookupMs: LatencyStat;
    cacheDownloadMs: LatencyStat;
    r2UploadMs: LatencyStat;
    playbackStartupMs: LatencyStat;
    firstSegmentMs: LatencyStat;
    seekLatencyMs: LatencyStat;
  };
}

@Injectable()
export class PlaybackPerformanceMetricsService {
  private cacheHits = 0;
  private cacheMisses = 0;
  private evictionCount = 0;
  private prewarmSuccessCount = 0;
  private prewarmFailureCount = 0;

  private readonly stats: Record<
    | 'providerResolveMs'
    | 'storageLookupMs'
    | 'cacheDownloadMs'
    | 'r2UploadMs'
    | 'playbackStartupMs'
    | 'firstSegmentMs'
    | 'seekLatencyMs',
    InternalMetricAcc
  > = {
    providerResolveMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    storageLookupMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    cacheDownloadMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    r2UploadMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    playbackStartupMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    firstSegmentMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
    seekLatencyMs: { count: 0, totalMs: 0, maxMs: 0, lastMs: null },
  };

  public recordCacheHit(): void {
    this.cacheHits += 1;
  }

  public recordCacheMiss(): void {
    this.cacheMisses += 1;
  }

  public recordEvictions(count: number): void {
    if (count > 0) this.evictionCount += count;
  }

  public recordPrewarmResult(success: boolean): void {
    if (success) this.prewarmSuccessCount += 1;
    else this.prewarmFailureCount += 1;
  }

  public recordTiming(
    metric:
      | 'providerResolveMs'
      | 'storageLookupMs'
      | 'cacheDownloadMs'
      | 'r2UploadMs'
      | 'playbackStartupMs'
      | 'firstSegmentMs'
      | 'seekLatencyMs',
    durationMs: number,
  ): void {
    const clean = Math.max(0, Number(durationMs) || 0);
    const acc = this.stats[metric];
    acc.count += 1;
    acc.totalMs += clean;
    acc.lastMs = clean;
    if (clean > acc.maxMs) acc.maxMs = clean;
  }

  public getSnapshot(): HotCachePerformanceSnapshot {
    const totalLookups = this.cacheHits + this.cacheMisses;
    const toStat = (acc: InternalMetricAcc): LatencyStat => ({
      count: acc.count,
      avgMs: acc.count > 0 ? Number((acc.totalMs / acc.count).toFixed(2)) : 0,
      maxMs: acc.maxMs,
      lastMs: acc.lastMs,
    });

    return {
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      hitRatePct:
        totalLookups > 0
          ? Number(((this.cacheHits / totalLookups) * 100).toFixed(1))
          : 0,
      evictionCount: this.evictionCount,
      prewarmSuccessCount: this.prewarmSuccessCount,
      prewarmFailureCount: this.prewarmFailureCount,
      timings: {
        providerResolveMs: toStat(this.stats.providerResolveMs),
        storageLookupMs: toStat(this.stats.storageLookupMs),
        cacheDownloadMs: toStat(this.stats.cacheDownloadMs),
        r2UploadMs: toStat(this.stats.r2UploadMs),
        playbackStartupMs: toStat(this.stats.playbackStartupMs),
        firstSegmentMs: toStat(this.stats.firstSegmentMs),
        seekLatencyMs: toStat(this.stats.seekLatencyMs),
      },
    };
  }
}
