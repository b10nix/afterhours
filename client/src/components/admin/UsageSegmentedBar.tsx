import React from 'react';
import type { AdminOverviewDto } from '../../api/admin.api';

export interface UsageSegmentItem {
  id: string;
  label: string;
  count: number;
  percent: number;
  color: string;
  displayValue: string;
}

export interface LyricsCoverageBarModel {
  denominator: number;
  segments: UsageSegmentItem[];
  adminOverrideCount: number;
  overridePercentOfStored: number | null;
  storedLyricsCount: number;
  totalTracks: number;
}

export interface LocalDiskUsageBarModel {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  hotCacheSubsetBytes: number;
  otherUsedBytes: number;
  segments: UsageSegmentItem[];
}

function roundPct(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatBytesCompact(bytes: number): string {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Computes strictly mutually exclusive segments for Lyrics Coverage.
 * `adminOverrideCount` overlaps enhanced/standard/plain and is NEVER added to segment totals.
 */
export function buildLyricsCoverageBarModel(
  overview: AdminOverviewDto,
): LyricsCoverageBarModel {
  const enhanced = Math.max(0, Number(overview.enhancedCount || 0));
  const standard = Math.max(0, Number(overview.standardCount || 0));
  const plain = Math.max(0, Number(overview.plainCount || 0));
  const storedLyricsCount = Math.max(0, Number(overview.storedLyricsCount || 0));
  const totalTracks = Math.max(0, Number(overview.totalTracks || 0));
  const adminOverrideCount = Math.max(0, Number(overview.adminOverrideCount || 0));

  const categorized = enhanced + standard + plain;
  const emptyCached = Math.max(0, storedLyricsCount - categorized);
  const covered = Math.max(storedLyricsCount, categorized);
  const unindexed = Math.max(0, totalTracks - covered);
  const denominator = Math.max(totalTracks, covered);

  const rawItems: Array<{ id: string; label: string; count: number; color: string }> = [
    { id: 'enhanced', label: 'Enhanced LRC', count: enhanced, color: 'var(--accent)' },
    { id: 'standard', label: 'Standard LRC', count: standard, color: 'var(--jam-indicator)' },
    { id: 'plain', label: 'Plain Text', count: plain, color: '#64748b' },
  ];
  if (emptyCached > 0) {
    rawItems.push({
      id: 'empty_cached',
      label: 'Cached Empty',
      count: emptyCached,
      color: '#a1a1aa',
    });
  }
  rawItems.push({
    id: 'unindexed',
    label: 'Unindexed',
    count: unindexed,
    color: 'var(--bg-active)',
  });

  const segments: UsageSegmentItem[] =
    denominator > 0
      ? rawItems.map((item) => ({
          id: item.id,
          label: item.label,
          count: item.count,
          percent: roundPct((item.count / denominator) * 100),
          color: item.color,
          displayValue: String(item.count),
        }))
      : [];

  const overridePercentOfStored =
    storedLyricsCount > 0
      ? Math.min(100, roundPct((adminOverrideCount / storedLyricsCount) * 100))
      : null;

  return {
    denominator,
    segments,
    adminOverrideCount,
    overridePercentOfStored,
    storedLyricsCount,
    totalTracks,
  };
}

/**
 * Computes non-overlapping Local SSD capacity breakdown.
 * When Hot Cache targets local_disk, Hot Cache bytes are represented strictly
 * as a subset of filesystem usedBytes — never added on top of usedBytes.
 */
export function buildLocalDiskUsageBarModel(params: {
  totalBytes?: number | null;
  freeBytes?: number | null;
  hotCacheBytes?: number | null;
  isHotCacheOnLocalDisk: boolean;
}): LocalDiskUsageBarModel | null {
  const totalBytes = Number(params.totalBytes ?? 0);
  const freeBytes = Number(params.freeBytes ?? -1);
  if (
    !Number.isFinite(totalBytes) ||
    !Number.isFinite(freeBytes) ||
    totalBytes <= 0 ||
    freeBytes < 0 ||
    freeBytes > totalBytes
  ) {
    return null;
  }

  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const usedPercent = roundPct((usedBytes / totalBytes) * 100);
  const rawHotCacheBytes = Math.max(0, Number(params.hotCacheBytes ?? 0));
  const hotCacheSubsetBytes =
    params.isHotCacheOnLocalDisk && rawHotCacheBytes > 0
      ? Math.min(usedBytes, rawHotCacheBytes)
      : 0;
  const otherUsedBytes = Math.max(0, usedBytes - hotCacheSubsetBytes);

  const segments: UsageSegmentItem[] = [];
  if (hotCacheSubsetBytes > 0) {
    segments.push({
      id: 'hot_cache',
      label: 'Local Hot Cache (subset)',
      count: hotCacheSubsetBytes,
      percent: roundPct((hotCacheSubsetBytes / totalBytes) * 100),
      color: 'var(--accent)',
      displayValue: formatBytesCompact(hotCacheSubsetBytes),
    });
  }
  segments.push({
    id: 'other_used',
    label: hotCacheSubsetBytes > 0 ? 'System & Vault Used' : 'Used Disk',
    count: otherUsedBytes,
    percent: roundPct((otherUsedBytes / totalBytes) * 100),
    color: 'var(--jam-indicator)',
    displayValue: formatBytesCompact(otherUsedBytes),
  });
  segments.push({
    id: 'free',
    label: 'Free Space',
    count: freeBytes,
    percent: roundPct((freeBytes / totalBytes) * 100),
    color: 'var(--bg-active)',
    displayValue: formatBytesCompact(freeBytes),
  });

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    usedPercent,
    hotCacheSubsetBytes,
    otherUsedBytes,
    segments,
  };
}

export interface UsageSegmentedBarProps {
  title: string;
  subtitle?: string;
  segments: UsageSegmentItem[];
  denominator: number;
  emptyMessage?: string;
  secondaryStatLabel?: string;
  secondaryStatValue?: string;
  testId?: string;
}

export const UsageSegmentedBar: React.FC<UsageSegmentedBarProps> = ({
  title,
  subtitle,
  segments,
  denominator,
  emptyMessage = 'No capacity metrics available.',
  secondaryStatLabel,
  secondaryStatValue,
  testId,
}) => {
  return (
    <div
      data-testid={testId}
      className="rounded-xl border p-3.5 space-y-2.5 min-w-0"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 min-w-0">
        <div className="min-w-0">
          <h4 className="text-xs font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
            {title}
          </h4>
          {subtitle && (
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              {subtitle}
            </p>
          )}
        </div>

        {secondaryStatLabel && secondaryStatValue !== undefined && (
          <span
            data-testid={testId ? `${testId}-secondary` : undefined}
            className="px-2.5 py-0.5 rounded-full text-[11px] font-medium border tabular-nums shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {secondaryStatLabel}: <strong>{secondaryStatValue}</strong>
          </span>
        )}
      </div>

      {denominator <= 0 || segments.length === 0 ? (
        <div
          data-testid={testId ? `${testId}-empty` : undefined}
          className="h-3 rounded-full flex items-center text-[11px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {emptyMessage}
        </div>
      ) : (
        <>
          <div
            role="img"
            aria-label={title}
            className="w-full h-3 rounded-full overflow-hidden flex border"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
            }}
          >
            {segments.map((seg) => {
              const widthPct = denominator > 0 ? Math.max(0, (seg.count / denominator) * 100) : 0;
              if (widthPct <= 0) return null;
              return (
                <div
                  key={seg.id}
                  data-testid={testId ? `${testId}-seg-${seg.id}` : undefined}
                  title={`${seg.label}: ${seg.displayValue} (${seg.percent}%)`}
                  style={{
                    width: `${widthPct}%`,
                    backgroundColor: seg.color,
                  }}
                />
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11px] tabular-nums">
            {segments.map((seg) => (
              <span
                key={seg.id}
                className="inline-flex items-center gap-1.5"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-sm border shrink-0"
                  style={{
                    backgroundColor: seg.color,
                    borderColor: 'var(--border-default)',
                  }}
                />
                <span>{seg.label}:</span>
                <strong style={{ color: 'var(--text-primary)' }}>{seg.displayValue}</strong>
                <span style={{ color: 'var(--text-muted)' }}>({seg.percent}%)</span>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
