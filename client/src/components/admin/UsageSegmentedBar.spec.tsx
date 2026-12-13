// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminOverviewDto } from '../../api/admin.api';
import {
  UsageSegmentedBar,
  buildLocalDiskUsageBarModel,
  buildLyricsCoverageBarModel,
} from './UsageSegmentedBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeOverview(overrides: Partial<AdminOverviewDto> = {}): AdminOverviewDto {
  return {
    totalUsers: 25,
    totalTracks: 100,
    activeJamCount: 2,
    storedLyricsCount: 80,
    enhancedCount: 30,
    standardCount: 40,
    plainCount: 10,
    adminOverrideCount: 15,
    generatedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

describe('UsageSegmentedBar & non-overlapping bar math', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('excludes adminOverrideCount from Lyrics Coverage segment totals', () => {
    const model = buildLyricsCoverageBarModel(
      makeOverview({
        totalTracks: 100,
        storedLyricsCount: 80,
        enhancedCount: 30,
        standardCount: 40,
        plainCount: 10,
        adminOverrideCount: 50,
      }),
    );

    expect(model.denominator).toBe(100);
    const totalSegmentCounts = model.segments.reduce((sum, s) => sum + s.count, 0);
    expect(totalSegmentCounts).toBe(100);
    expect(model.segments.map((s) => s.id)).toEqual([
      'enhanced',
      'standard',
      'plain',
      'unindexed',
    ]);
    expect(model.adminOverrideCount).toBe(50);
    expect(model.overridePercentOfStored).toBe(62.5);
  });

  it('includes emptyCached segment when storedLyricsCount exceeds categorized lyrics', () => {
    const model = buildLyricsCoverageBarModel(
      makeOverview({
        totalTracks: 100,
        storedLyricsCount: 85,
        enhancedCount: 30,
        standardCount: 40,
        plainCount: 5,
        adminOverrideCount: 5,
      }),
    );

    const emptySeg = model.segments.find((s) => s.id === 'empty_cached');
    const unindexedSeg = model.segments.find((s) => s.id === 'unindexed');
    expect(emptySeg?.count).toBe(10);
    expect(unindexedSeg?.count).toBe(15);
    expect(model.segments.reduce((sum, s) => sum + s.count, 0)).toBe(100);
  });

  it('handles zero totalTracks safely without NaN', () => {
    const model = buildLyricsCoverageBarModel(
      makeOverview({
        totalTracks: 0,
        storedLyricsCount: 0,
        enhancedCount: 0,
        standardCount: 0,
        plainCount: 0,
        adminOverrideCount: 0,
      }),
    );

    expect(model.denominator).toBe(0);
    expect(model.segments).toEqual([]);
    expect(model.overridePercentOfStored).toBeNull();
  });

  it('treats local Hot Cache as a subset of filesystem usedBytes instead of double-counting', () => {
    const total = 100 * 1024 ** 3;
    const free = 60 * 1024 ** 3;
    const hotCache = 10 * 1024 ** 3;

    const model = buildLocalDiskUsageBarModel({
      totalBytes: total,
      freeBytes: free,
      hotCacheBytes: hotCache,
      isHotCacheOnLocalDisk: true,
    });

    expect(model).not.toBeNull();
    expect(model?.usedBytes).toBe(40 * 1024 ** 3);
    expect(model?.hotCacheSubsetBytes).toBe(10 * 1024 ** 3);
    expect(model?.otherUsedBytes).toBe(30 * 1024 ** 3);
    expect(model?.segments.reduce((sum, s) => sum + s.count, 0)).toBe(total);
  });

  it('does not carve Hot Cache subset out of Local SSD when Hot Cache is hosted on R2', () => {
    const total = 100 * 1024 ** 3;
    const free = 60 * 1024 ** 3;
    const hotCache = 10 * 1024 ** 3;

    const model = buildLocalDiskUsageBarModel({
      totalBytes: total,
      freeBytes: free,
      hotCacheBytes: hotCache,
      isHotCacheOnLocalDisk: false,
    });

    expect(model?.hotCacheSubsetBytes).toBe(0);
    expect(model?.otherUsedBytes).toBe(40 * 1024 ** 3);
    expect(model?.segments.map((s) => s.id)).toEqual(['other_used', 'free']);
  });

  it('returns null when disk capacity bytes are missing or invalid', () => {
    expect(
      buildLocalDiskUsageBarModel({
        totalBytes: 0,
        freeBytes: 0,
        hotCacheBytes: 100,
        isHotCacheOnLocalDisk: true,
      }),
    ).toBeNull();
    expect(
      buildLocalDiskUsageBarModel({
        totalBytes: 1000,
        freeBytes: 1200,
        hotCacheBytes: 0,
        isHotCacheOnLocalDisk: true,
      }),
    ).toBeNull();
  });

  it('renders separate secondary stat badge and proportional segments without R2 % fake bars', () => {
    const model = buildLyricsCoverageBarModel(makeOverview());
    act(() => {
      root.render(
        <UsageSegmentedBar
          testId="lyrics-bar"
          title="Lyrics Coverage"
          denominator={model.denominator}
          segments={model.segments}
          secondaryStatLabel="Admin Overrides"
          secondaryStatValue="15 (18.8% of stored)"
        />,
      );
    });

    const secondary = container.querySelector('[data-testid="lyrics-bar-secondary"]');
    expect(secondary?.textContent).toContain('Admin Overrides: 15 (18.8% of stored)');
    expect((container.querySelector('[data-testid="lyrics-bar-seg-enhanced"]') as HTMLElement)?.style.width).toBe('30%');
    expect((container.querySelector('[data-testid="lyrics-bar-seg-standard"]') as HTMLElement)?.style.width).toBe('40%');
    expect((container.querySelector('[data-testid="lyrics-bar-seg-plain"]') as HTMLElement)?.style.width).toBe('10%');
    expect((container.querySelector('[data-testid="lyrics-bar-seg-unindexed"]') as HTMLElement)?.style.width).toBe('20%');
  });
});
