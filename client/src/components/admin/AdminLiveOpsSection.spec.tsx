// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ActiveStreamsResponseDto,
  OperationsTelemetryDto,
  OperationsTelemetryHistoryDto,
  TelemetryHistorySampleDto,
  adminOpsApi,
} from '../../api/admin-ops.api';
import { AdminLiveOpsSection } from './AdminLiveOpsSection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeTelemetry(overrides: Partial<OperationsTelemetryDto> = {}): OperationsTelemetryDto {
  return {
    collectedAt: '2026-12-13T00:00:05.000Z',
    scopeNote: 'Metrics reflect the Afterhours backend container.',
    utilization: {
      cpuPercent: 18.4,
      cpuSource: 'process_fallback',
      effectiveCpuCores: 4,
      eventLoopUtilizationPercent: 24.6,
      eventLoopLagP95Ms: 4.2,
      lagWindowMs: 5000,
      sampleIntervalMs: 5000,
      sampledAt: '2026-12-13T00:00:05.000Z',
      activeStreamCount: 2,
      stuckStreamCount: 1,
    },
    process: {
      pid: 4242,
      nodeVersion: 'v22.14.0',
      uptimeSeconds: 3600,
      memoryBytes: {
        rss: 120 * 1024 * 1024,
        heapUsed: 55 * 1024 * 1024,
        heapTotal: 80 * 1024 * 1024,
        external: 10 * 1024 * 1024,
        arrayBuffers: 2 * 1024 * 1024,
      },
      cpuMicros: { user: 1000, system: 200 },
    },
    containerCgroup: {
      available: false,
      version: 'unavailable',
      limitation: 'Non-Linux host in unit test.',
      memoryCurrentBytes: null,
      memoryLimitBytes: null,
      cpuUsageMicros: null,
    },
    host: {
      platform: 'linux',
      arch: 'x64',
      cpuCount: 4,
      loadAvg1m: 0.4,
      loadAvg5m: 0.3,
      loadAvg15m: 0.25,
      totalMemoryBytes: 8 * 1024 ** 3,
      freeMemoryBytes: 4 * 1024 ** 3,
    },
    eventLoop: {
      lagMinMs: 0.2,
      lagMeanMs: 1.1,
      lagP95Ms: 4.2,
      lagMaxMs: 9.8,
      utilization: 0.246,
    },
    ...overrides,
  };
}

function makeSample(overrides: Partial<TelemetryHistorySampleDto> = {}): TelemetryHistorySampleDto {
  return {
    timestamp: '2026-12-13T00:00:05.000Z',
    cpuPercent: 18.4,
    eventLoopUtilizationPercent: 24.6,
    eventLoopLagP95Ms: 4.2,
    processRssBytes: 120 * 1024 * 1024,
    heapUsedBytes: 55 * 1024 * 1024,
    containerMemoryBytes: null,
    containerMemoryLimitBytes: null,
    activeStreamCount: 2,
    stuckStreamCount: 1,
    ...overrides,
  };
}

function makeHistory(
  samples: TelemetryHistorySampleDto[] = [makeSample()],
): OperationsTelemetryHistoryDto {
  return {
    sampleIntervalMs: 5000,
    windowSeconds: 900,
    maxSamples: 180,
    cpuSource: 'process_fallback',
    effectiveCpuCores: 4,
    scopeNote: 'Process CPU % fallback active on non-Linux host.',
    samples,
  };
}

function makeStreams(overrides: Partial<ActiveStreamsResponseDto> = {}): ActiveStreamsResponseDto {
  return {
    collectedAt: '2026-12-13T00:00:05.000Z',
    activeCount: 1,
    stuckCount: 1,
    streams: [
      {
        roomId: 'room-alpha',
        sessionType: 'jam',
        pid: 4512,
        uptimeMs: 65_000,
        streamGeneration: 3,
        listenerCount: 2,
        bitrateKbps: 192,
        isPlaying: true,
        isPaused: false,
        isStuck: true,
        stuckReason: 'No stdout bytes for 35s',
        startedAt: 1_700_000_000_000,
        lastActivityAt: 1_700_000_030_000,
        initSegmentAtMs: 1_700_000_001_000,
        firstMediaFragmentAtMs: 1_700_000_002_000,
        hotCacheEntryId: 'hc-1',
        commandSummary: 'ffmpeg -i input ...',
      },
    ],
    ...overrides,
  };
}

describe('AdminLiveOpsSection (RUN 2 Telemetry, Polling & SVG Charts)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let hiddenValue = false;

  beforeEach(() => {
    vi.useFakeTimers();
    hiddenValue = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hiddenValue,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function getByTestId(testId: string): HTMLElement {
    const el = container.querySelector(`[data-testid="${testId}"]`);
    if (!el) throw new Error(`Element not found: [data-testid="${testId}"]`);
    return el as HTMLElement;
  }

  function queryByTestId(testId: string): HTMLElement | null {
    return container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  }

  function setupApiMocks(opts: {
    history?: OperationsTelemetryHistoryDto;
    streams?: ActiveStreamsResponseDto;
    telemetry?: OperationsTelemetryDto;
  } = {}) {
    const getStreams = vi
      .spyOn(adminOpsApi, 'getStreams')
      .mockResolvedValue(opts.streams ?? makeStreams());
    const getTelemetry = vi
      .spyOn(adminOpsApi, 'getTelemetry')
      .mockResolvedValue(opts.telemetry ?? makeTelemetry());
    const getTelemetryHistory = vi
      .spyOn(adminOpsApi, 'getTelemetryHistory')
      .mockResolvedValue(opts.history ?? makeHistory());
    const getMonitoring = vi.spyOn(adminOpsApi, 'getMonitoring').mockResolvedValue({
      database: { status: 'healthy' },
      redis: { status: 'connected', mode: 'redis' },
      storage: { r2Vault: { status: 'healthy' }, r2HotCache: { status: 'healthy' } },
    });
    const getBackups = vi.spyOn(adminOpsApi, 'getBackups').mockResolvedValue({
      backups: [],
      summary: { verifiedCount: 1, failedCount: 0 },
      retention: { days: 7 },
    });
    const getRateLimits = vi.spyOn(adminOpsApi, 'getRateLimits').mockResolvedValue({
      enabled: true,
      rules: { auth: { limit: 10 } },
    });
    const getAlerts = vi.spyOn(adminOpsApi, 'getAlerts').mockResolvedValue({
      enabled: true,
    });
    const createBackup = vi.spyOn(adminOpsApi, 'createBackup').mockResolvedValue({
      backupId: 'bkp-123',
    });
    const forceStopFfmpeg = vi.spyOn(adminOpsApi, 'forceStopFfmpeg').mockResolvedValue({
      stopped: true,
      pid: 4512,
      roomId: 'room-alpha',
      sessionType: 'jam',
      reason: 'Admin force-stopped confirmed stuck FFmpeg process',
    });

    return {
      getStreams,
      getTelemetry,
      getTelemetryHistory,
      getMonitoring,
      getBackups,
      getRateLimits,
      getAlerts,
      createBackup,
      forceStopFfmpeg,
    };
  }

  async function flushPromises() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('enforces 5s telemetry/streams polling, 30s monitoring polling, and mount/manual/post-action-only heavy endpoints', async () => {
    const spies = setupApiMocks();

    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    expect(spies.getStreams).toHaveBeenCalledTimes(1);
    expect(spies.getTelemetry).toHaveBeenCalledTimes(1);
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(1);
    expect(spies.getMonitoring).toHaveBeenCalledTimes(1);
    expect(spies.getBackups).toHaveBeenCalledTimes(1);
    expect(spies.getRateLimits).toHaveBeenCalledTimes(1);
    expect(spies.getAlerts).toHaveBeenCalledTimes(1);
    expect(getByTestId('live-ops-polling-status').textContent).toContain('Live (5s)');

    // Advance 5 seconds -> only live telemetry + streams poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spies.getStreams).toHaveBeenCalledTimes(2);
    expect(spies.getTelemetry).toHaveBeenCalledTimes(2);
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(2);
    expect(spies.getMonitoring).toHaveBeenCalledTimes(1);
    expect(spies.getBackups).toHaveBeenCalledTimes(1);
    expect(spies.getRateLimits).toHaveBeenCalledTimes(1);
    expect(spies.getAlerts).toHaveBeenCalledTimes(1);

    // Advance to 30 seconds total -> monitoring polls once; heavy endpoints stay at 1
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(spies.getMonitoring).toHaveBeenCalledTimes(2);
    expect(spies.getBackups).toHaveBeenCalledTimes(1);
    expect(spies.getRateLimits).toHaveBeenCalledTimes(1);
    expect(spies.getAlerts).toHaveBeenCalledTimes(1);

    // Post-action backup refreshes ONLY backups, not rateLimits/alerts
    await act(async () => {
      getByTestId('run-backup-btn').click();
    });
    await flushPromises();
    expect(spies.createBackup).toHaveBeenCalledTimes(1);
    expect(spies.getBackups).toHaveBeenCalledTimes(2);
    expect(spies.getRateLimits).toHaveBeenCalledTimes(1);
    expect(spies.getAlerts).toHaveBeenCalledTimes(1);

    // Manual Refresh reloads all sections intentionally
    await act(async () => {
      getByTestId('live-ops-refresh-btn').click();
    });
    await flushPromises();
    expect(spies.getBackups).toHaveBeenCalledTimes(3);
    expect(spies.getRateLimits).toHaveBeenCalledTimes(2);
    expect(spies.getAlerts).toHaveBeenCalledTimes(2);
  });

  it('pauses when tab becomes hidden or Pause is clicked, and refreshes on Resume or visibility return', async () => {
    const spies = setupApiMocks();

    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    // Hide browser tab -> stops 5s and 30s intervals
    await act(async () => {
      hiddenValue = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(getByTestId('live-ops-polling-status').textContent).toContain('Paused (Hidden Tab)');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(1);
    expect(spies.getMonitoring).toHaveBeenCalledTimes(1);

    // Return visible -> immediate refresh
    await act(async () => {
      hiddenValue = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(getByTestId('live-ops-polling-status').textContent).toContain('Live (5s)');
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(2);

    // Manual Pause button stops background polling
    await act(async () => {
      getByTestId('live-ops-pause-btn').click();
    });
    expect(getByTestId('live-ops-polling-status').textContent).toBe('Paused');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(2);

    // Manual Resume restarts and fetches immediately
    await act(async () => {
      getByTestId('live-ops-pause-btn').click();
    });
    await flushPromises();
    expect(getByTestId('live-ops-polling-status').textContent).toContain('Live (5s)');
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(3);
  });

  it('skips overlapping 5s polls while a previous live telemetry request is still in flight', async () => {
    const spies = setupApiMocks();
    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    let resolvePending!: (v: OperationsTelemetryHistoryDto) => void;
    spies.getTelemetryHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );

    // First 5s tick starts in-flight call #2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(2);

    // Second 5s tick should be skipped because #2 hasn't finished
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(2);

    // Resolve pending request; subsequent 5s tick resumes normally
    await act(async () => {
      resolvePending(makeHistory());
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spies.getTelemetryHistory).toHaveBeenCalledTimes(3);
  });

  it('handles warming-up null samples and renders Active/Stuck Streams chart across available, zero, and unavailable states', async () => {
    // State 1: Initial warm-up null metrics + unavailable stream counts (null)
    setupApiMocks({
      telemetry: makeTelemetry({
        utilization: {
          cpuPercent: null,
          cpuSource: 'process_fallback',
          effectiveCpuCores: 4,
          eventLoopUtilizationPercent: null,
          eventLoopLagP95Ms: null,
          lagWindowMs: 5000,
          sampleIntervalMs: 5000,
          sampledAt: '2026-12-13T00:00:00.000Z',
          activeStreamCount: null,
          stuckStreamCount: null,
        },
        eventLoop: {
          lagMinMs: 0,
          lagMeanMs: 0,
          lagP95Ms: 0,
          lagMaxMs: 0,
          utilization: null,
        },
      }),
      history: makeHistory([
        makeSample({
          cpuPercent: null,
          eventLoopUtilizationPercent: null,
          eventLoopLagP95Ms: null,
          activeStreamCount: null,
          stuckStreamCount: null,
        }),
      ]),
    });

    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    expect(getByTestId('live-ops-elu').textContent).toBe('Warming up');
    expect(getByTestId('telemetry-chart-cpu-empty')).toBeTruthy();
    expect(getByTestId('telemetry-chart-event-loop-empty')).toBeTruthy();
    expect(getByTestId('telemetry-chart-streams-empty').textContent).toContain(
      'FFmpeg stream history unavailable',
    );
    expect(queryByTestId('telemetry-chart-streams-zero')).toBeNull();

    // State 2: Genuine zero streams (0 active, 0 stuck) + null-gap split in CPU points
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    setupApiMocks({
      history: makeHistory([
        makeSample({ cpuPercent: 12, activeStreamCount: 0, stuckStreamCount: 0 }),
        makeSample({ cpuPercent: null, activeStreamCount: 0, stuckStreamCount: 0 }),
        makeSample({ cpuPercent: 25, activeStreamCount: 0, stuckStreamCount: 0 }),
      ]),
      streams: makeStreams({ activeCount: 0, stuckCount: 0, streams: [] }),
    });
    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    const cpuChart = getByTestId('telemetry-chart-cpu');
    // Null gap produces two isolated SVG point markers instead of bridging across null
    expect(cpuChart.querySelectorAll('circle').length).toBe(2);
    expect(getByTestId('telemetry-chart-streams-zero').textContent).toContain(
      '0 active · 0 stuck across window',
    );

    // State 3: Active + stuck stream data renders chart with both legend values and preserves Force-Stop confirmation
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    const spies3 = setupApiMocks({
      history: makeHistory([
        makeSample({ activeStreamCount: 2, stuckStreamCount: 0 }),
        makeSample({ activeStreamCount: 3, stuckStreamCount: 1 }),
      ]),
    });
    act(() => {
      root.render(<AdminLiveOpsSection />);
    });
    await flushPromises();

    const streamsChart = getByTestId('telemetry-chart-streams');
    expect(streamsChart.textContent).toMatch(/Active:\s*3/);
    expect(streamsChart.textContent).toMatch(/Stuck:\s*1/);

    await act(async () => {
      getByTestId('force-stop-mobile-btn-4512').click();
    });
    expect(document.body.querySelector('[data-testid="admin-confirm-dialog"]')).toBeTruthy();
    await act(async () => {
      (document.body.querySelector('[data-testid="admin-confirm-submit"]') as HTMLButtonElement).click();
    });
    await flushPromises();

    expect(spies3.forceStopFfmpeg).toHaveBeenCalledWith(
      4512,
      'Admin force-stopped confirmed stuck FFmpeg process',
    );
  });
});
