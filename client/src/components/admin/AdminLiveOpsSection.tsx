import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Radio,
  RefreshCw,
  Square,
} from 'lucide-react';
import {
  ActiveStreamMonitorItemDto,
  ActiveStreamsResponseDto,
  adminOpsApi,
  OperationsTelemetryDto,
} from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { formatStorageBytes } from './AdminStorageDashboardSection';

function formatDurationMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export const AdminLiveOpsSection: React.FC = () => {
  const { addToast } = useUiStore();
  const [streamsData, setStreamsData] = useState<ActiveStreamsResponseDto | null>(null);
  const [telemetry, setTelemetry] = useState<OperationsTelemetryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<ActiveStreamMonitorItemDto | null>(null);
  const [stopping, setStopping] = useState(false);
  const [monitoring, setMonitoring] = useState<any>(null);
  const [backupsData, setBackupsData] = useState<{ backups: any[]; summary: any; retention: any } | null>(null);
  const [rateLimits, setRateLimits] = useState<any>(null);
  const [alertsConfig, setAlertsConfig] = useState<any>(null);
  const [runningBackup, setRunningBackup] = useState(false);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const reqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [streamsRes, telRes, monRes, bakRes, rlRes, alRes] = await Promise.all([
        adminOpsApi.getStreams(),
        adminOpsApi.getTelemetry(),
        adminOpsApi.getMonitoring().catch(() => null),
        adminOpsApi.getBackups().catch(() => null),
        adminOpsApi.getRateLimits().catch(() => null),
        adminOpsApi.getAlerts().catch(() => null),
      ]);
      if (reqId !== reqRef.current) return;
      setStreamsData(streamsRes);
      setTelemetry(telRes);
      setMonitoring(monRes);
      setBackupsData(bakRes);
      setRateLimits(rlRes);
      setAlertsConfig(alRes);
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load live operations data');
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(() => {
      void loadAll();
    }, 15_000);
    return () => {
      reqRef.current++;
      window.clearInterval(timer);
    };
  }, [loadAll]);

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
      await loadAll();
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
      await loadAll();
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
      await loadAll();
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

  const streams = streamsData?.streams ?? [];

  return (
    <div className="space-y-5" data-testid="admin-live-ops-section">
      {/* Header */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Live Streams, FFmpeg &amp; System Telemetry
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Monitors application-owned FFmpeg encoders and scoped process/container/host metrics.
            {telemetry?.collectedAt && (
              <span className="ml-2 opacity-80">
                Updated {new Date(telemetry.collectedAt).toLocaleTimeString()}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          data-testid="live-ops-refresh-btn"
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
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

      {/* Telemetry Cards */}
      {telemetry && (
        <div className="space-y-3" data-testid="telemetry-panel">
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

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Process-Level */}
            <div className="theme-card p-4 space-y-2">
              <div className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <Cpu className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                Application Process (PID {telemetry.process.pid})
              </div>
              <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
                <div className="flex justify-between">
                  <span>Process RSS</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {formatStorageBytes(telemetry.process.memoryBytes.rss)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Heap Used / Total</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {formatStorageBytes(telemetry.process.memoryBytes.heapUsed)} /{' '}
                    {formatStorageBytes(telemetry.process.memoryBytes.heapTotal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Uptime</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {Math.floor(telemetry.process.uptimeSeconds / 60)}m{' '}
                    {telemetry.process.uptimeSeconds % 60}s
                  </span>
                </div>
              </div>
            </div>

            {/* Container Cgroup */}
            <div className="theme-card p-4 space-y-2">
              <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Container Cgroup ({telemetry.containerCgroup.version})
              </div>
              {telemetry.containerCgroup.available ? (
                <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
                  <div className="flex justify-between">
                    <span>Container Memory</span>
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {formatStorageBytes(telemetry.containerCgroup.memoryCurrentBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Container Limit</span>
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {telemetry.containerCgroup.memoryLimitBytes
                        ? formatStorageBytes(telemetry.containerCgroup.memoryLimitBytes)
                        : 'Unlimited'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>CPU Usage</span>
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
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
            <div className="theme-card p-4 space-y-2">
              <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Host OS ({telemetry.host.platform}/{telemetry.host.arch})
              </div>
              <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
                <div className="flex justify-between">
                  <span>CPU Cores</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {telemetry.host.cpuCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Load Avg (1m / 5m)</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {telemetry.host.loadAvg1m} / {telemetry.host.loadAvg5m}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Free / Total RAM</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {formatStorageBytes(telemetry.host.freeMemoryBytes)} /{' '}
                    {formatStorageBytes(telemetry.host.totalMemoryBytes)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Active Streams & FFmpeg Monitor */}
      <div className="theme-card overflow-hidden">
        <div className="p-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-default)' }}>
          <h3 className="text-xs font-bold uppercase tracking-wider flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Radio className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            App-Owned FFmpeg Streams ({streamsData?.activeCount ?? 0} active · {streamsData?.stuckCount ?? 0} stuck)
          </h3>
        </div>

        {streams.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No active application-owned FFmpeg streams right now.
          </div>
        ) : (
          <div className="overflow-x-auto">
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
                      <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        Gen #{s.streamGeneration} · {s.bitrateKbps} kbps · {s.listenerCount} listeners
                      </div>
                    </td>
                    <td className="px-3 py-3 capitalize" style={{ color: 'var(--text-primary)' }}>
                      {s.sessionType}
                    </td>
                    <td className="px-3 py-3 font-mono" style={{ color: 'var(--text-primary)' }}>
                      {s.pid ?? '—'}
                    </td>
                    <td className="px-3 py-3" style={{ color: 'var(--text-secondary)' }}>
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
                          className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1"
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
        )}
      </div>

      {/* Production Operations: Monitoring, Backups & Retention, Rate Limits & Alerts */}
      {(monitoring || backupsData) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-testid="admin-ops-m7-panel">
          <div
            className="rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                System Health &amp; Operational Policies
              </h3>
              {alertsConfig && (
                <button
                  type="button"
                  onClick={() => void handleToggleAlerts()}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                >
                  Alerts: {alertsConfig.enabled ? 'Enabled' : 'Disabled (Local Default)'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                <div style={{ color: 'var(--text-secondary)' }}>PostgreSQL</div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.database?.status || 'unknown'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                <div style={{ color: 'var(--text-secondary)' }}>Redis Cache</div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.redis?.mode || 'unknown'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                <div style={{ color: 'var(--text-secondary)' }}>R2 Vault / HotCache</div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {monitoring?.storage?.r2Vault?.status || '—'} / {monitoring?.storage?.r2HotCache?.status || '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                <div style={{ color: 'var(--text-secondary)' }}>Rate Limiting</div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {rateLimits?.enabled ? 'Active' : 'Disabled'} (Auth {rateLimits?.rules?.auth?.limit ?? '—'}/m)
                </div>
              </div>
            </div>
          </div>

          <div
            className="rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  PostgreSQL Backups (R2)
                </h3>
                <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  Verified: {backupsData?.summary?.verifiedCount ?? 0} · Failed: {backupsData?.summary?.failedCount ?? 0} · Auto-Delete: Disabled
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunBackup()}
                disabled={runningBackup}
                data-testid="run-backup-btn"
                className="px-3 py-1.5 rounded-xl text-xs font-semibold border disabled:opacity-50"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              >
                {runningBackup ? 'Backing up...' : 'Run Backup'}
              </button>
            </div>
            {(backupsData?.backups || []).slice(0, 3).map((b: any) => (
              <div
                key={b.id}
                className="flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs"
                style={{ borderColor: 'var(--border-default)' }}
              >
                <div className="min-w-0">
                  <div className="font-mono truncate" style={{ color: 'var(--text-primary)' }}>
                    {b.backupId}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {b.status} · {formatStorageBytes(Number(b.fileSizeBytes || 0))} · pg_restore: {b.pgRestoreVerified ? 'ok' : 'pending'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleVerifyBackup(b.id)}
                  disabled={verifyingBackupId === b.id}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border shrink-0 disabled:opacity-50"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                >
                  {verifyingBackupId === b.id ? 'Verifying...' : 'Verify'}
                </button>
              </div>
            ))}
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
