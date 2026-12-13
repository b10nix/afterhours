import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { adminApi, AdminOverviewDto } from '../../api/admin.api';
import {
  ActiveStreamsResponseDto,
  adminOpsApi,
} from '../../api/admin-ops.api';
import {
  adminStorageApi,
  HotCacheListResponseDto,
  StorageConfigResponseDto,
  StorageHealthResponseDto,
  StorageMigrationJobDto,
  StorageTarget,
} from '../../api/admin-storage.api';
import {
  UsageSegmentedBar,
  buildLocalDiskUsageBarModel,
  buildLyricsCoverageBarModel,
} from './UsageSegmentedBar';
import type { AdminHealthStatus, AdminSectionProps } from './admin-navigation';

interface AdminStorageDashboardSectionProps extends AdminSectionProps {
  overview?: AdminOverviewDto | null;
  overviewLoading?: boolean;
  onNavigateSection: (section: string) => void;
}

export function formatStorageBytes(bytes?: number | string | null): string {
  const num = Number(bytes ?? 0);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTargetLabel(target: StorageTarget | string | undefined): string {
  if (target === 'cloudflare_r2') return 'Cloudflare R2';
  if (target === 'local_disk') return 'Local SSD';
  return 'Unknown';
}

type BackendHealthBadgeState = 'healthy' | 'degraded' | 'unavailable' | 'unknown' | 'loading';

function HealthStateBadge({ state }: { state: BackendHealthBadgeState }) {
  if (state === 'loading') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-secondary)',
        }}
      >
        <Loader2 className="w-3 h-3 animate-spin" />
        Loading
      </span>
    );
  }
  if (state === 'healthy') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-emerald-500/40 bg-emerald-500/10 text-emerald-400">
        <CheckCircle2 className="w-3 h-3" />
        Healthy
      </span>
    );
  }
  if (state === 'degraded') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-amber-500/40 bg-amber-500/10 text-amber-400">
        <AlertTriangle className="w-3 h-3" />
        Degraded
      </span>
    );
  }
  if (state === 'unavailable') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
        style={{
          backgroundColor: 'var(--danger-soft)',
          borderColor: 'var(--danger)',
          color: 'var(--danger)',
        }}
      >
        <XCircle className="w-3 h-3" />
        Unavailable
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
        color: 'var(--text-secondary)',
      }}
    >
      Unknown
    </span>
  );
}

export const AdminStorageDashboardSection: React.FC<AdminStorageDashboardSectionProps> = ({
  overview: externalOverview,
  overviewLoading: externalOverviewLoading,
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
  onNavigateSection,
}) => {
  const [internalOverview, setInternalOverview] = useState<AdminOverviewDto | null>(null);
  const [config, setConfig] = useState<StorageConfigResponseDto | null>(null);
  const [health, setHealth] = useState<StorageHealthResponseDto | null>(null);
  const [hotCache, setHotCache] = useState<HotCacheListResponseDto | null>(null);
  const [migrations, setMigrations] = useState<StorageMigrationJobDto[]>([]);
  const [streams, setStreams] = useState<ActiveStreamsResponseDto | null>(null);
  const [monitoring, setMonitoring] = useState<any>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);

  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const overview = externalOverview !== undefined ? externalOverview : internalOverview;

  const lyricsCoverageModel = useMemo(
    () => (overview ? buildLyricsCoverageBarModel(overview) : null),
    [overview],
  );

  const localDiskUsageModel = useMemo(
    () =>
      buildLocalDiskUsageBarModel({
        totalBytes: health?.localDisk?.totalBytes ?? null,
        freeBytes: health?.localDisk?.freeBytes ?? null,
        hotCacheBytes: hotCache?.summary?.totalBytes ?? null,
        isHotCacheOnLocalDisk: config?.policy?.hotCacheTarget === 'local_disk',
      }),
    [
      health?.localDisk?.totalBytes,
      health?.localDisk?.freeBytes,
      hotCache?.summary?.totalBytes,
      config?.policy?.hotCacheTarget,
    ],
  );

  const loadDashboard = useCallback(async (force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });

    try {
      const [overviewRes, cfgRes, healthRes, hcRes, migRes, streamsRes, monRes] =
        await Promise.all([
          externalOverview === undefined
            ? adminApi.getOverview()
            : Promise.resolve(externalOverview),
          adminStorageApi.getConfig(),
          adminStorageApi.getHealth(),
          adminStorageApi.listHotCache({ page: 1, limit: 1 }),
          adminStorageApi.listMigrations({ page: 1, limit: 10 }),
          adminOpsApi.getStreams().catch(() => null),
          adminOpsApi.getMonitoring().catch(() => null),
        ]);

      if (reqId !== requestIdRef.current) return;
      if (externalOverview === undefined) {
        setInternalOverview(overviewRes);
      }
      setConfig(cfgRes);
      setHealth(healthRes);
      setHotCache(hcRes);
      setMigrations(migRes.items || []);
      setStreams(streamsRes);
      setMonitoring(monRes);
      setLastSuccessAt(healthRes.checkedAt || new Date().toISOString());
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load admin overview';
      setError(msg);
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      inFlightRef.current = false;
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [externalOverview, onRefreshStateChange]);

  useEffect(() => {
    void loadDashboard(true);
    const timer = window.setInterval(() => {
      void loadDashboard();
    }, 30_000);
    return () => {
      requestIdRef.current++;
      window.clearInterval(timer);
    };
  }, [loadDashboard]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadDashboard(true);
    }
  }, [refreshToken, loadDashboard]);

  const localState: BackendHealthBadgeState =
    loading && !health
      ? 'loading'
      : !health
        ? 'unknown'
        : health.localDisk.accessible
          ? 'healthy'
          : 'unavailable';

  const r2VaultState: BackendHealthBadgeState =
    loading && !health
      ? 'loading'
      : !health
        ? 'unknown'
        : health.r2Vault.status === 'healthy'
          ? 'healthy'
          : health.r2Vault.status === 'unconfigured'
            ? 'unavailable'
            : 'degraded';

  const r2HotCacheState: BackendHealthBadgeState =
    loading && !health
      ? 'loading'
      : !health
        ? 'unknown'
        : health.r2HotCache.status === 'healthy'
          ? 'healthy'
          : health.r2HotCache.status === 'unconfigured'
            ? 'unavailable'
            : 'degraded';

  const runningMigrations = useMemo(
    () => migrations.filter((m) => m.status === 'running' || m.status === 'pending'),
    [migrations],
  );
  const recentFailures = useMemo(
    () =>
      migrations.filter(
        (m) => m.status === 'failed' || m.status === 'completed_with_errors',
      ),
    [migrations],
  );

  const headerStatus: AdminHealthStatus = useMemo(() => {
    if (loading || externalOverviewLoading) return 'loading';
    if (error || monitoring?.database?.status === 'unhealthy') return 'error';
    if (!health && !overview) return 'unknown';

    const r2VaultProblem =
      config?.policy.vaultTarget === 'cloudflare_r2' &&
      health?.r2Vault.status !== 'healthy';
    const r2HotCacheProblem =
      config?.policy.hotCacheTarget === 'cloudflare_r2' &&
      health?.r2HotCache.status !== 'healthy';
    const localProblem = health ? !health.localDisk.accessible : false;

    if (
      localProblem ||
      r2VaultProblem ||
      r2HotCacheProblem ||
      recentFailures.length > 0 ||
      (streams?.stuckCount ?? 0) > 0
    ) {
      return 'degraded';
    }
    return 'healthy';
  }, [
    loading,
    externalOverviewLoading,
    error,
    monitoring?.database?.status,
    health,
    overview,
    config?.policy.vaultTarget,
    config?.policy.hotCacheTarget,
    recentFailures.length,
    streams?.stuckCount,
  ]);

  useEffect(() => {
    if (loading || externalOverviewLoading) return;
    onRefreshStateChange?.({
      loading: false,
      status: headerStatus,
      statusLabel:
        headerStatus === 'healthy'
          ? 'Healthy'
          : headerStatus === 'degraded'
            ? 'Degraded'
            : headerStatus === 'error'
              ? 'Error'
              : 'Pending',
    });
  }, [loading, externalOverviewLoading, headerStatus, onRefreshStateChange]);

  const kpis = [
    {
      label: 'Registered Users',
      value: overview ? overview.totalUsers : '—',
      testId: 'overview-kpi-users',
    },
    {
      label: 'Catalog Tracks',
      value: overview ? overview.totalTracks : '—',
      testId: 'overview-kpi-tracks',
    },
    {
      label: 'Active Twin Rooms',
      value: overview ? overview.activeJamCount : '—',
      testId: 'overview-kpi-rooms',
    },
    {
      label: 'Stored Lyrics',
      value: overview ? overview.storedLyricsCount : '—',
      testId: 'overview-kpi-lyrics',
    },
  ];

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-storage-dashboard">
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Overview Summary
            </h2>
            {lastSuccessAt && (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Last checked: {new Date(lastSuccessAt).toLocaleTimeString()}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadDashboard(true)}
            disabled={loading}
            data-testid="dashboard-refresh-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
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

      {error && (
        <div
          data-testid="dashboard-error"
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

      {/* 1. Compact 2x2 KPI Strip */}
      <section aria-label="Platform metrics" data-testid="overview-kpi-strip" className="space-y-3">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {kpis.map((item) => (
            <div
              key={item.testId}
              data-testid={item.testId}
              className="theme-card p-3.5 space-y-1 min-w-0"
            >
              <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                {item.label}
              </span>
              <span
                className="block text-xl font-sans font-bold tabular-nums"
                style={{ color: 'var(--text-primary)' }}
              >
                {item.value}
              </span>
            </div>
          ))}
        </div>

        {lyricsCoverageModel && (
          <UsageSegmentedBar
            testId="overview-lyrics-usage"
            title="Lyrics Coverage"
            subtitle={`${lyricsCoverageModel.storedLyricsCount} indexed of ${lyricsCoverageModel.totalTracks} tracks`}
            denominator={lyricsCoverageModel.denominator}
            segments={lyricsCoverageModel.segments}
            emptyMessage="No catalog tracks indexed yet."
            secondaryStatLabel="Admin Overrides"
            secondaryStatValue={
              lyricsCoverageModel.overridePercentOfStored !== null
                ? `${lyricsCoverageModel.adminOverrideCount} (${lyricsCoverageModel.overridePercentOfStored}% of stored)`
                : String(lyricsCoverageModel.adminOverrideCount)
            }
          />
        )}
      </section>

      {/* 2. Compact Storage & Cache Health */}
      <section
        data-testid="overview-storage-health"
        className="theme-card p-4 space-y-3.5 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Storage &amp; Cache Health
            </h3>
          </div>
          {config && (
            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              Vault: <strong style={{ color: 'var(--text-primary)' }}>{formatTargetLabel(config.policy.vaultTarget)}</strong> · Cache:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{formatTargetLabel(config.policy.hotCacheTarget)}</strong>
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div
            className="rounded-xl border px-3 py-2.5 space-y-1.5 min-w-0"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
            data-testid="health-card-local-disk"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                Local SSD
              </span>
              <HealthStateBadge state={localState} />
            </div>
            <div className="flex justify-between gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <span>Free / Capacity</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {health?.localDisk?.freeBytes !== undefined
                  ? health.localDisk.totalBytes !== undefined
                    ? `${formatStorageBytes(health.localDisk.freeBytes)} / ${formatStorageBytes(health.localDisk.totalBytes)}`
                    : formatStorageBytes(health.localDisk.freeBytes)
                  : 'Unavailable'}
              </span>
            </div>
          </div>

          <div
            className="rounded-xl border px-3 py-2.5 space-y-1.5 min-w-0"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
            data-testid="health-card-r2-vault"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                R2 Vault
              </span>
              <HealthStateBadge state={r2VaultState} />
            </div>
            <div className="flex justify-between gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <span className="truncate">{health?.r2Vault?.bucket || 'Not configured'}</span>
              <span className="font-semibold shrink-0" style={{ color: 'var(--text-primary)' }}>
                {health?.r2Vault?.latencyMs !== null && health?.r2Vault?.latencyMs !== undefined
                  ? `${health.r2Vault.latencyMs} ms`
                  : '—'}
              </span>
            </div>
          </div>

          <div
            className="rounded-xl border px-3 py-2.5 space-y-1.5 min-w-0"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
            data-testid="health-card-r2-hot-cache"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                R2 Hot Cache
              </span>
              <HealthStateBadge state={r2HotCacheState} />
            </div>
            <div className="flex justify-between gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              <span className="truncate">{health?.r2HotCache?.bucket || 'Not configured'}</span>
              <span className="font-semibold shrink-0" style={{ color: 'var(--text-primary)' }}>
                {health?.r2HotCache?.latencyMs !== null && health?.r2HotCache?.latencyMs !== undefined
                  ? `${health.r2HotCache.latencyMs} ms`
                  : '—'}
              </span>
            </div>
          </div>
        </div>

        {localDiskUsageModel && (
          <UsageSegmentedBar
            testId="overview-local-disk-usage"
            title="Local SSD Capacity"
            subtitle={`${formatStorageBytes(localDiskUsageModel.usedBytes)} used (${localDiskUsageModel.usedPercent}%) of ${formatStorageBytes(localDiskUsageModel.totalBytes)}`}
            denominator={localDiskUsageModel.totalBytes}
            segments={localDiskUsageModel.segments}
            secondaryStatLabel={
              localDiskUsageModel.hotCacheSubsetBytes > 0 ? 'Hot Cache Subset' : undefined
            }
            secondaryStatValue={
              localDiskUsageModel.hotCacheSubsetBytes > 0
                ? formatStorageBytes(localDiskUsageModel.hotCacheSubsetBytes)
                : undefined
            }
          />
        )}

        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t text-xs tabular-nums"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
        >
          <div>
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Cache Entries
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {hotCache?.summary ? hotCache.summary.totalEntries : hotCache?.total ?? '—'}
            </span>
          </div>
          <div>
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Cache Bytes
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {hotCache?.summary ? formatStorageBytes(hotCache.summary.totalBytes) : '—'}
            </span>
          </div>
          <div>
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Pinned Items
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {hotCache?.summary ? hotCache.summary.pinnedCount : '—'}
            </span>
          </div>
          <div>
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Migrations (Active / Failed)
            </span>
            <span
              className="font-semibold"
              style={{ color: recentFailures.length > 0 ? 'var(--danger)' : 'var(--text-primary)' }}
            >
              {runningMigrations.length} / {recentFailures.length}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => onNavigateSection('storage')}
            className="min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Storage <ArrowRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('hot-cache')}
            className="min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Hot Cache <ArrowRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('migrations')}
            className="min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Migrations <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </section>

      {/* 3. Compact Operations Snapshot */}
      <section
        data-testid="overview-ops-snapshot"
        className="theme-card p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Operations Snapshot
            </h3>
          </div>
          <button
            type="button"
            onClick={() => onNavigateSection('live-ops')}
            data-testid="overview-open-live-ops-btn"
            className="min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--accent)',
            }}
          >
            <span>Open Live Ops</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
          <div
            className="rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Active FFmpeg Streams
            </div>
            <div className="text-sm font-bold mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {streams?.activeCount ?? 0}
            </div>
          </div>

          <div
            className="rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Stuck Streams
            </div>
            <div
              className="text-sm font-bold mt-0.5"
              style={{
                color: (streams?.stuckCount ?? 0) > 0 ? 'var(--danger)' : 'var(--text-primary)',
              }}
            >
              {streams?.stuckCount ?? 0}
            </div>
          </div>

          <div
            className="rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="text-[11px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Database className="w-3 h-3" /> Database Health
            </div>
            <div className="text-sm font-bold mt-0.5 capitalize" style={{ color: 'var(--text-primary)' }}>
              {monitoring?.database?.status || 'Unknown'}
            </div>
          </div>

          <div
            className="rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Redis Health
            </div>
            <div className="text-sm font-bold mt-0.5 capitalize" style={{ color: 'var(--text-primary)' }}>
              {monitoring?.redis?.status || monitoring?.redis?.mode || 'Unknown'}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
