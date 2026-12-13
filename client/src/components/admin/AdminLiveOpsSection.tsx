import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Square,
} from 'lucide-react';
import {
  ActiveStreamMonitorItemDto,
  ActiveStreamsResponseDto,
  adminOpsApi,
  OperationsTelemetryDto,
  OperationsTelemetryHistoryDto,
} from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { formatStorageBytes } from './AdminStorageDashboardSection';
import { TelemetryChartSeries, TelemetrySvgChart } from './TelemetrySvgChart';
import type { AdminHealthStatus, AdminSectionProps } from './admin-navigation';

function formatDurationMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export const AdminLiveOpsSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [streamsData, setStreamsData] = useState<ActiveStreamsResponseDto | null>(null);
  const [telemetry, setTelemetry] = useState<OperationsTelemetryDto | null>(null);
  const [historyData, setHistoryData] = useState<OperationsTelemetryHistoryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<ActiveStreamMonitorItemDto | null>(null);
  const [stopping, setStopping] = useState(false);
  const [monitoring, setMonitoring] = useState<any>(null);
  const [backupsData, setBackupsData] = useState<{
    backups: any[];
    summary: any;
    retention: any;
  } | null>(null);
  const [rateLimits, setRateLimits] = useState<any>(null);
  const [alertsConfig, setAlertsConfig] = useState<any>(null);
  const [runningBackup, setRunningBackup] = useState(false);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [isTabHidden, setIsTabHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.hidden) : false,
  );

  const liveReqRef = useRef(0);
  const liveInFlightRef = useRef(false);
  const monitoringReqRef = useRef(0);
  const monitoringInFlightRef = useRef(false);
  const lastMonitoringFetchAtRef = useRef(0);
  const staticReqRef = useRef(0);
  const staticInFlightRef = useRef(false);
  const livePausedRef = useRef(livePaused);
  livePausedRef.current = livePaused;
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadLiveTelemetry = useCallback(
    async ({ background = false, force = false }: { background?: boolean; force?: boolean } = {}) => {
      if (liveInFlightRef.current && !force) return;
      liveInFlightRef.current = true;
      const reqId = ++liveReqRef.current;
      if (!background) {
        setLoading(true);
        setError(null);
        onRefreshStateChange?.({ loading: true, status: 'loading' });
      }

      try {
        const [streamsRes, telRes, histRes] = await Promise.all([
          adminOpsApi.getStreams(),
          adminOpsApi.getTelemetry(),
          typeof adminOpsApi.getTelemetryHistory === 'function'
            ? adminOpsApi.getTelemetryHistory().catch(() => null)
            : Promise.resolve(null),
        ]);
        if (reqId !== liveReqRef.current) return;
        setStreamsData(streamsRes);
        setTelemetry(telRes);
        if (histRes) {
          setHistoryData(histRes);
        }
        setError(null);
      } catch (err: unknown) {
        if (reqId !== liveReqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load live operations data');
        onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
      } finally {
        liveInFlightRef.current = false;
        if (!background && reqId === liveReqRef.current) {
          setLoading(false);
        }
      }
    },
    [onRefreshStateChange],
  );

  const loadMonitoring = useCallback(async (force = false) => {
    if (monitoringInFlightRef.current && !force) return;
    monitoringInFlightRef.current = true;
    const reqId = ++monitoringReqRef.current;
    try {
      const monRes = await adminOpsApi.getMonitoring().catch(() => null);
      if (reqId !== monitoringReqRef.current) return;
      if (monRes !== null) {
        setMonitoring(monRes);
      }
      lastMonitoringFetchAtRef.current = Date.now();
    } finally {
      monitoringInFlightRef.current = false;
    }
  }, []);

  const loadStaticOpsConfig = useCallback(async (force = false) => {
    if (staticInFlightRef.current && !force) return;
    staticInFlightRef.current = true;
    const reqId = ++staticReqRef.current;
    try {
      const [bakRes, rlRes, alRes] = await Promise.all([
        adminOpsApi.getBackups().catch(() => null),
        adminOpsApi.getRateLimits().catch(() => null),
        adminOpsApi.getAlerts().catch(() => null),
      ]);
      if (reqId !== staticReqRef.current) return;
      setBackupsData(bakRes);
      setRateLimits(rlRes);
      setAlertsConfig(alRes);
    } finally {
      staticInFlightRef.current = false;
    }
  }, []);

  const loadBackupsOnly = useCallback(async () => {
    const reqId = ++staticReqRef.current;
    const bakRes = await adminOpsApi.getBackups().catch(() => null);
    if (reqId !== staticReqRef.current) return;
    if (bakRes !== null) {
      setBackupsData(bakRes);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      loadLiveTelemetry({ background: false, force: true }),
      loadMonitoring(true),
      loadStaticOpsConfig(true),
    ]);
  }, [loadLiveTelemetry, loadMonitoring, loadStaticOpsConfig]);

  useEffect(() => {
    void refreshAll();
    return () => {
      liveReqRef.current++;
      monitoringReqRef.current++;
      staticReqRef.current++;
    };
  }, [refreshAll]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleVisibilityChange = () => {
      const hidden = Boolean(document.hidden);
      setIsTabHidden(hidden);
      if (!hidden && !livePausedRef.current) {
        void loadLiveTelemetry({ background: true, force: false });
        if (Date.now() - lastMonitoringFetchAtRef.current >= 30_000) {
          void loadMonitoring(false);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadLiveTelemetry, loadMonitoring]);

  useEffect(() => {
    const liveTimer = window.setInterval(() => {
      if (livePausedRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadLiveTelemetry({ background: true, force: false });
    }, 5_000);
    return () => {
      window.clearInterval(liveTimer);
    };
  }, [loadLiveTelemetry]);

  useEffect(() => {
    const monitoringTimer = window.setInterval(() => {
      if (livePausedRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadMonitoring(false);
    }, 30_000);
    return () => {
      window.clearInterval(monitoringTimer);
    };
  }, [loadMonitoring]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void refreshAll();
    }
  }, [refreshToken, refreshAll]);

  const derivedStatus: AdminHealthStatus = useMemo(() => {
    if (loading) return 'loading';
    if (error || monitoring?.database?.status === 'unhealthy') return 'error';
    if (!telemetry && !streamsData) return 'unknown';
    if ((streamsData?.stuckCount ?? 0) > 0 || (backupsData?.summary?.failedCount ?? 0) > 0) {
      return 'degraded';
    }
    return 'healthy';
  }, [
    loading,
    error,
    monitoring?.database?.status,
    telemetry,
    streamsData,
    backupsData?.summary?.failedCount,
  ]);

  useEffect(() => {
    if (loading) return;
    onRefreshStateChange?.({
      loading: false,
      status: derivedStatus,
      statusLabel:
        derivedStatus === 'healthy'
          ? 'Healthy'
          : derivedStatus === 'degraded'
            ? 'Degraded'
            : derivedStatus === 'error'
              ? 'Error'
              : 'Pending',
    });
  }, [loading, derivedStatus, onRefreshStateChange]);

  const handleForceStop = async () => {
    if (!stopTarget?.pid || stopping) return;
    setStopping(true);
    setError(null);
    try {
      const res = await adminOpsApi.forceStopFfmpeg(
        stopTarget.pid,
        'Admin force-stopped confirmed stuck FFmpeg process',
      );
      setStopTarget(null);
      addToast({
        type: 'success',
        message: `Stopped stuck FFmpeg PID ${res.pid} (${res.roomId})`,
      });
      await loadLiveTelemetry({ background: false, force: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to force-stop FFmpeg process');
      setStopTarget(null);
    } finally {
      setStopping(false);
    }
  };

  const handleRunBackup = async () => {
    if (runningBackup) return;
    setRunningBackup(true);
    try {
      const created = await adminOpsApi.createBackup('manual');
      addToast({ type: 'success', message: `Verified backup ${created.backupId}` });
      await loadBackupsOnly();
    } catch (err: unknown) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Database backup failed',
      });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleVerifyBackup = async (id: string) => {
    if (verifyingBackupId) return;
    setVerifyingBackupId(id);
    try {
      const res = await adminOpsApi.verifyBackup(id);
      addToast({
        type: res.verified ? 'success' : 'error',
        message: res.verified
          ? `Backup verified (${res.pgRestoreEntryCount} archive entries)`
          : 'Backup verification failed',
      });
      await loadBackupsOnly();
    } catch (err: unknown) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Verification failed',
      });
    } finally {
      setVerifyingBackupId(null);
    }
  };

  const handleToggleAlerts = async () => {
    if (!alertsConfig) return;
    try {
      const updated = await adminOpsApi.updateAlerts({ enabled: !alertsConfig.enabled });
      setAlertsConfig(updated);
      addToast({
        type: 'info',
        message: `Telegram alerts ${updated.enabled ? 'enabled' : 'disabled'}`,
      });
    } catch (err: unknown) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update alert config',
      });
    }
  };

  const handleTogglePause = () => {
    const nextPaused = !livePaused;
    livePausedRef.current = nextPaused;
    setLivePaused(nextPaused);
    if (!nextPaused && (typeof document === 'undefined' || !document.hidden)) {
      void loadLiveTelemetry({ background: true, force: false });
      if (Date.now() - lastMonitoringFetchAtRef.current >= 30_000) {
        void loadMonitoring(false);
      }
    }
  };

  const streams = streamsData?.streams ?? [];
  const eluPercent = useMemo(() => {
    if (telemetry?.utilization) {
      const val = telemetry.utilization.eventLoopUtilizationPercent;
      if (val !== null && val !== undefined && Number.isFinite(val)) {
        return `${val.toFixed(1)}%`;
      }
      return 'Warming up';
    }
    if (
      telemetry?.eventLoop?.utilization !== null &&
      telemetry?.eventLoop?.utilization !== undefined &&
      Number.isFinite(telemetry.eventLoop.utilization)
    ) {
      return `${(telemetry.eventLoop.utilization * 100).toFixed(1)}%`;
    }
    return 'Unavailable';
  }, [telemetry]);

  const cpuPercentLabel = useMemo(() => {
    const val = telemetry?.utilization?.cpuPercent;
    if (val !== null && val !== undefined && Number.isFinite(val)) {
      return `${val.toFixed(1)}%`;
    }
    return telemetry?.utilization ? 'Warming up' : '—';
  }, [telemetry?.utilization]);

  const historySamples = historyData?.samples ?? [];
  const historyTimestamps = useMemo(
    () => historySamples.map((s) => s.timestamp),
    [historySamples],
  );

  const cpuScopeBadge = useMemo(() => {
    const scope = historyData?.cpuSource ?? telemetry?.utilization?.cpuSource;
    if (scope === 'cgroup_v2') return 'Container Cgroup v2';
    if (scope === 'process_fallback') return 'Process Fallback';
    return telemetry?.containerCgroup?.available ? 'Container Cgroup' : 'Process Fallback';
  }, [
    historyData?.cpuSource,
    telemetry?.utilization?.cpuSource,
    telemetry?.containerCgroup?.available,
  ]);

  const cpuSeries: TelemetryChartSeries[] = useMemo(
    () => [
      {
        id: 'cpu',
        label: 'CPU',
        color: 'var(--accent)',
        values: historySamples.map((s) => s.cpuPercent),
        fillArea: true,
      },
    ],
    [historySamples],
  );

  const eluSeries: TelemetryChartSeries[] = useMemo(
    () => [
      {
        id: 'elu',
        label: 'ELU',
        color: 'var(--accent)',
        values: historySamples.map((s) => s.eventLoopUtilizationPercent),
        fillArea: true,
        valueFormatter: (v) => `${v.toFixed(1)}%`,
      },
      {
        id: 'lag_p95',
        label: 'Lag P95',
        color: 'var(--jam-indicator)',
        values: historySamples.map((s) => s.eventLoopLagP95Ms),
        dashed: true,
        valueFormatter: (v) => `${v.toFixed(1)} ms`,
        yMaxOverride: null,
      },
    ],
    [historySamples],
  );

  const hasContainerMemorySeries = useMemo(
    () =>
      historySamples.some(
        (s) => s.containerMemoryBytes !== null && Number.isFinite(s.containerMemoryBytes),
      ),
    [historySamples],
  );

  const memorySeries: TelemetryChartSeries[] = useMemo(() => {
    const list: TelemetryChartSeries[] = [
      {
        id: 'rss',
        label: 'Process RSS',
        color: 'var(--accent)',
        values: historySamples.map((s) => s.processRssBytes),
        fillArea: !hasContainerMemorySeries,
      },
    ];
    if (hasContainerMemorySeries) {
      list.push({
        id: 'container_mem',
        label: 'Container',
        color: 'var(--jam-indicator)',
        values: historySamples.map((s) => s.containerMemoryBytes),
        fillArea: true,
      });
    }
    return list;
  }, [historySamples, hasContainerMemorySeries]);

  const streamChartState = useMemo(() => {
    let anyValid = false;
    let anyNonZero = false;
    for (const s of historySamples) {
      for (const val of [s.activeStreamCount, s.stuckStreamCount]) {
        if (val !== null && val !== undefined && Number.isFinite(val)) {
          anyValid = true;
          if (val > 0) anyNonZero = true;
        }
      }
    }
    return {
      hasData: anyValid,
      isZeroBaseline: anyValid && !anyNonZero,
    };
  }, [historySamples]);

  const streamsSeries: TelemetryChartSeries[] = useMemo(
    () => [
      {
        id: 'active_streams',
        label: 'Active',
        color: 'var(--accent)',
        values: historySamples.map((s) => s.activeStreamCount),
        fillArea: true,
      },
      {
        id: 'stuck_streams',
        label: 'Stuck',
        color: 'var(--danger)',
        values: historySamples.map((s) => s.stuckStreamCount),
      },
    ],
    [historySamples],
  );

  const pollingStatusLabel = livePaused
    ? 'Paused'
    : isTabHidden
      ? 'Paused (Hidden Tab)'
      : 'Live (5s)';

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-live-ops-section">
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-sm font-sans font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span>Live Operations &amp; System Telemetry</span>
            </h2>
            {telemetry?.collectedAt && (
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Updated {new Date(telemetry.collectedAt).toLocaleTimeString()}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            data-testid="live-ops-refresh-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {/* Visibility-Aware Live Polling Control Bar */}
      <div
        className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 min-w-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="min-w-0">
          <div className="text-xs font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
            Rolling Telemetry Window (15m · 5s resolution)
          </div>
          <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            {historySamples.length}/{historyData?.maxSamples ?? 180} samples buffered in memory
            {telemetry?.utilization ? ` · CPU now: ${cpuPercentLabel}` : ''}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            data-testid="live-ops-polling-status"
            className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
            style={{
              backgroundColor:
                livePaused || isTabHidden ? 'var(--bg-elevated)' : 'var(--accent-soft)',
              borderColor:
                livePaused || isTabHidden ? 'var(--border-default)' : 'var(--accent)',
              color:
                livePaused || isTabHidden ? 'var(--text-secondary)' : 'var(--accent)',
            }}
          >
            {pollingStatusLabel}
          </span>
          <button
            type="button"
            onClick={handleTogglePause}
            aria-pressed={livePaused}
            data-testid="live-ops-pause-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            <span>{livePaused ? 'Resume' : 'Pause'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          data-testid="live-ops-error"
          className="rounded-xl border px-4 py-3 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--danger-soft)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Telemetry Cards & 15m SVG Trends */}
      {(telemetry || historyData) && (
        <div className="space-y-3" data-testid="telemetry-panel">
          {telemetry && (
            <>
              <div
                className="rounded-xl border px-3.5 py-2 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <strong>Measurement Scope:</strong> {telemetry.scopeNote}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Process-Level Telemetry */}
                <div className="theme-card p-4 space-y-2 min-w-0">
                  <div className="text-xs font-sans font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                    <Cpu className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                    <span>Application Process (PID {telemetry.process.pid})</span>
                  </div>
                  <div className="text-xs space-y-1.5 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <div className="flex justify-between gap-2">
                      <span>Node.js Version</span>
                      <span className="font-mono font-semibold" data-testid="live-ops-node-version" style={{ color: 'var(--text-primary)' }}>
                        {telemetry.process.nodeVersion}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Event Loop Utilization</span>
                      <span className="font-semibold" data-testid="live-ops-elu" style={{ color: 'var(--text-primary)' }}>
                        {eluPercent}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Process RSS</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(telemetry.process.memoryBytes.rss)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Heap Used / Total</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(telemetry.process.memoryBytes.heapUsed)} /{' '}
                        {formatStorageBytes(telemetry.process.memoryBytes.heapTotal)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Uptime</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {Math.floor(telemetry.process.uptimeSeconds / 60)}m{' '}
                        {telemetry.process.uptimeSeconds % 60}s
                      </span>
                    </div>
                  </div>
                </div>

                {/* Container Cgroup */}
                <div className="theme-card p-4 space-y-2 min-w-0">
                  <div className="text-xs font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Container Cgroup ({telemetry.containerCgroup.version})
                  </div>
                  {telemetry.containerCgroup.available ? (
                    <div className="text-xs space-y-1.5 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      <div className="flex justify-between gap-2">
                        <span>Container Memory</span>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {formatStorageBytes(telemetry.containerCgroup.memoryCurrentBytes)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Container Limit</span>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {telemetry.containerCgroup.memoryLimitBytes
                            ? formatStorageBytes(telemetry.containerCgroup.memoryLimitBytes)
                            : 'Unlimited'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Cumulative CPU Time (s)</span>
                        <span className="font-semibold" data-testid="live-ops-cumulative-cpu" style={{ color: 'var(--text-primary)' }}>
                          {telemetry.containerCgroup.cpuUsageMicros !== null
                            ? `${(telemetry.containerCgroup.cpuUsageMicros / 1_000_000).toFixed(1)} s`
                            : 'Unavailable'}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {telemetry.containerCgroup.limitation || 'Unavailable'}
                    </div>
                  )}
                </div>

                {/* Host-Level */}
                <div className="theme-card p-4 space-y-2 min-w-0">
                  <div className="text-xs font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Host OS ({telemetry.host.platform}/{telemetry.host.arch})
                  </div>
                  <div className="text-xs space-y-1.5 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <div className="flex justify-between gap-2">
                      <span>CPU Cores</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {telemetry.host.cpuCount}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Load Avg (1m / 5m)</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {telemetry.host.loadAvg1m} / {telemetry.host.loadAvg5m}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Free / Total RAM</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(telemetry.host.freeMemoryBytes)} /{' '}
                        {formatStorageBytes(telemetry.host.totalMemoryBytes)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* 4 Zero-Dependency Rolling SVG Telemetry Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3" data-testid="telemetry-charts-grid">
            <TelemetrySvgChart
              title="CPU Utilization"
              subtitle={
                historyData?.effectiveCpuCores
                  ? `${historyData.effectiveCpuCores} effective cores`
                  : telemetry?.containerCgroup?.limitation || '5s rolling process delta'
              }
              scopeBadge={cpuScopeBadge}
              testId="telemetry-chart-cpu"
              series={cpuSeries}
              timestamps={historyTimestamps}
              yMin={0}
              yMax={100}
              valueFormatter={(v) => `${v.toFixed(1)}%`}
              emptyStateMessage="Warming up CPU baseline (first sample due after 5s)..."
            />

            <TelemetrySvgChart
              title="Event Loop Health"
              subtitle="ELU (0-100%) and P95 lag across 5s sampler windows"
              scopeBadge="5s window"
              testId="telemetry-chart-event-loop"
              series={eluSeries}
              timestamps={historyTimestamps}
              yMin={0}
              yMax={100}
              valueFormatter={(v) => `${v.toFixed(1)}%`}
              emptyStateMessage="Warming up event-loop baseline (first sample due after 5s)..."
            />

            <TelemetrySvgChart
              title="Memory Footprint"
              subtitle={
                telemetry?.containerCgroup?.memoryLimitBytes
                  ? `Container limit ${formatStorageBytes(telemetry.containerCgroup.memoryLimitBytes)}`
                  : telemetry?.host?.totalMemoryBytes
                    ? `Host RAM ${formatStorageBytes(telemetry.host.totalMemoryBytes)}`
                    : undefined
              }
              scopeBadge={hasContainerMemorySeries ? 'Cgroup + RSS' : 'Process RSS'}
              testId="telemetry-chart-memory"
              series={memorySeries}
              timestamps={historyTimestamps}
              yMin={0}
              minYMaxFloor={64 * 1024 * 1024}
              referenceLine={
                telemetry?.containerCgroup?.memoryLimitBytes
                  ? {
                      value: telemetry.containerCgroup.memoryLimitBytes,
                      label: 'Limit',
                      color: 'var(--danger)',
                    }
                  : null
              }
              valueFormatter={(v) => formatStorageBytes(v)}
              emptyStateMessage="Collecting memory samples..."
            />

            <TelemetrySvgChart
              title="Active & Stuck FFmpeg Streams"
              subtitle="Authoritative in-memory stream registry counts"
              scopeBadge={streamChartState.hasData ? 'Audio Registry' : 'Unavailable'}
              testId="telemetry-chart-streams"
              series={streamsSeries}
              timestamps={historyTimestamps}
              yMin={0}
              minYMaxFloor={2}
              valueFormatter={(v) => String(Math.round(v))}
              isZeroBaseline={streamChartState.isZeroBaseline}
              zeroStateMessage="0 active · 0 stuck across window"
              emptyStateMessage={
                historySamples.length > 0
                  ? 'FFmpeg stream history unavailable (stream registry not attached).'
                  : 'Warming up FFmpeg stream telemetry...'
              }
            />
          </div>
        </div>
      )}

      {/* Active Streams & FFmpeg Monitor */}
      <section className="theme-card overflow-hidden min-w-0">
        <div
          className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <h3
            className="text-xs font-sans font-semibold uppercase tracking-wider flex items-center gap-2"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Radio className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="tabular-nums">
              App-Owned FFmpeg Streams ({streamsData?.activeCount ?? 0} active · {streamsData?.stuckCount ?? 0} stuck)
            </span>
          </h3>
        </div>

        {streams.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No active application-owned FFmpeg streams right now.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Stream Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {streams.map((s) => (
                <div
                  key={`card-${s.roomId}-${s.streamGeneration}`}
                  data-testid={`stream-card-${s.pid ?? s.roomId}`}
                  className="p-3.5 space-y-2 text-xs min-w-0"
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {s.roomId}
                      </div>
                      <div className="text-[11px] capitalize" style={{ color: 'var(--text-secondary)' }}>
                        {s.sessionType} · Gen #{s.streamGeneration} · {s.bitrateKbps} kbps
                      </div>
                    </div>
                    {s.isStuck ? (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0"
                        style={{
                          backgroundColor: 'var(--danger-soft)',
                          borderColor: 'var(--danger)',
                          color: 'var(--danger)',
                        }}
                      >
                        Stuck
                      </span>
                    ) : s.isPaused ? (
                      <span className="text-amber-400 font-semibold shrink-0">Paused</span>
                    ) : (
                      <span className="text-emerald-400 font-semibold shrink-0">Healthy</span>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <div>
                      PID:{' '}
                      <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {s.pid ?? '—'}
                      </span>
                    </div>
                    <div>Uptime: {formatDurationMs(s.uptimeMs)}</div>
                    <div>Listeners: {s.listenerCount}</div>
                  </div>

                  {s.isStuck && s.pid && (
                    <div className="pt-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] truncate" style={{ color: 'var(--danger)' }}>
                        {s.stuckReason || 'Stalled stream'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setStopTarget(s)}
                        data-testid={`force-stop-mobile-btn-${s.pid}`}
                        className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 shrink-0"
                        style={{
                          backgroundColor: 'var(--danger-soft)',
                          borderColor: 'var(--danger)',
                          color: 'var(--danger)',
                        }}
                      >
                        <Square className="w-3 h-3" /> Force-Stop
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Stream / Room</th>
                    <th className="px-3 py-2.5 font-semibold">Type</th>
                    <th className="px-3 py-2.5 font-semibold">App PID</th>
                    <th className="px-3 py-2.5 font-semibold">Uptime</th>
                    <th className="px-3 py-2.5 font-semibold">State</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Safe Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {streams.map((s) => (
                    <tr key={`${s.roomId}-${s.streamGeneration}`} data-testid={`stream-row-${s.pid ?? s.roomId}`}>
                      <td className="px-4 py-3">
                        <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {s.roomId}
                        </div>
                        <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                          Gen #{s.streamGeneration} · {s.bitrateKbps} kbps · {s.listenerCount} listeners
                        </div>
                      </td>
                      <td className="px-3 py-3 capitalize" style={{ color: 'var(--text-primary)' }}>
                        {s.sessionType}
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        {s.pid ?? '—'}
                      </td>
                      <td className="px-3 py-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {formatDurationMs(s.uptimeMs)}
                      </td>
                      <td className="px-3 py-3">
                        {s.isStuck ? (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border"
                            style={{
                              backgroundColor: 'var(--danger-soft)',
                              borderColor: 'var(--danger)',
                              color: 'var(--danger)',
                            }}
                          >
                            Stuck: {s.stuckReason}
                          </span>
                        ) : s.isPaused ? (
                          <span className="text-amber-400 font-semibold">Paused</span>
                        ) : (
                          <span className="text-emerald-400 font-semibold">Healthy</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {s.isStuck && s.pid ? (
                          <button
                            type="button"
                            onClick={() => setStopTarget(s)}
                            data-testid={`force-stop-btn-${s.pid}`}
                            className="min-h-[36px] px-3 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1"
                            style={{
                              backgroundColor: 'var(--danger-soft)',
                              borderColor: 'var(--danger)',
                              color: 'var(--danger)',
                            }}
                          >
                            <Square className="w-3 h-3" /> Force-Stop
                          </button>
                        ) : (
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            Protected
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Monitoring, Rate Limits, Alerts & PostgreSQL Backups */}
      {(monitoring || backupsData) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3" data-testid="admin-ops-m7-panel">
          <div className="theme-card p-4 space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                Operational Health &amp; Alerts
              </h3>
              {alertsConfig && (
                <button
                  type="button"
                  onClick={() => void handleToggleAlerts()}
                  className="min-h-[40px] px-3 rounded-xl text-[11px] font-semibold border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Alerts: {alertsConfig.enabled ? 'Enabled' : 'Disabled'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2.5 text-xs pt-1 border-t" style={{ borderColor: 'var(--border-default)' }}>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>PostgreSQL</div>
                <div className="font-semibold capitalize" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.database?.status || 'Unknown'}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Redis Cache</div>
                <div className="font-semibold capitalize" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.redis?.mode || monitoring?.redis?.status || 'Unknown'}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>R2 Vault / HotCache</div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.storage?.r2Vault?.status || '—'} /{' '}
                  {monitoring?.storage?.r2HotCache?.status || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Rate Limiting</div>
                <div className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {rateLimits?.enabled ? 'Active' : 'Disabled'} (Auth {rateLimits?.rules?.auth?.limit ?? '—'}/m)
                </div>
              </div>
            </div>
          </div>

          <div className="theme-card p-4 space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                  PostgreSQL Backups (R2)
                </h3>
                <p className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  Verified: {backupsData?.summary?.verifiedCount ?? 0} · Failed: {backupsData?.summary?.failedCount ?? 0}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunBackup()}
                disabled={runningBackup}
                data-testid="run-backup-btn"
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {runningBackup ? 'Backing up...' : 'Run Backup'}
              </button>
            </div>
            <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
              {(backupsData?.backups || []).slice(0, 3).map((b: any) => (
                <div
                  key={b.id}
                  className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs min-w-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[11px] truncate" style={{ color: 'var(--text-primary)' }}>
                      {b.backupId}
                    </div>
                    <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {b.status} · {formatStorageBytes(Number(b.fileSizeBytes || 0))} · pg_restore:{' '}
                      {b.pgRestoreVerified ? 'ok' : 'pending'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleVerifyBackup(b.id)}
                    disabled={verifyingBackupId === b.id}
                    className="min-h-[40px] px-3 rounded-xl text-[11px] font-semibold border shrink-0 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {verifyingBackupId === b.id ? 'Verifying...' : 'Verify'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <AdminConfirmDialog
        open={!!stopTarget}
        title="Force-Stop Stuck FFmpeg Process"
        description="Terminate this confirmed stuck application-owned FFmpeg process? Graceful SIGTERM is attempted first, followed by SIGKILL if needed. This action is audit logged."
        details={
          stopTarget
            ? `PID: ${stopTarget.pid} | Stream: ${stopTarget.roomId} (${stopTarget.sessionType}) | Reason: ${stopTarget.stuckReason || 'Stuck'}`
            : undefined
        }
        confirmLabel="Force-Stop Process"
        destructive
        isSubmitting={stopping}
        onConfirm={() => void handleForceStop()}
        onCancel={() => setStopTarget(null)}
      />
    </div>
  );
};
