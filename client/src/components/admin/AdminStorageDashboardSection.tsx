import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Cloud,
  Database,
  Flame,
  HardDrive,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { AdminOverviewDto } from '../../api/admin.api';
import {
  adminStorageApi,
  HotCacheListResponseDto,
  StorageConfigResponseDto,
  StorageHealthResponseDto,
  StorageMigrationJobDto,
  StorageTarget,
} from '../../api/admin-storage.api';

interface AdminStorageDashboardSectionProps {
  overview: AdminOverviewDto | null;
  overviewLoading: boolean;
  onNavigateSection: (section: 'storage' | 'vault' | 'hot-cache' | 'migrations') => void;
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
  overview,
  overviewLoading,
  onNavigateSection,
}) => {
  const [config, setConfig] = useState<StorageConfigResponseDto | null>(null);
  const [health, setHealth] = useState<StorageHealthResponseDto | null>(null);
  const [hotCache, setHotCache] = useState<HotCacheListResponseDto | null>(null);
  const [migrations, setMigrations] = useState<StorageMigrationJobDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const loadDashboard = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const [cfgRes, healthRes, hcRes, migRes] = await Promise.all([
        adminStorageApi.getConfig(),
        adminStorageApi.getHealth(),
        adminStorageApi.listHotCache({ page: 1, limit: 1 }),
        adminStorageApi.listMigrations({ page: 1, limit: 10 }),
      ]);

      if (reqId !== requestIdRef.current) return;
      setConfig(cfgRes);
      setHealth(healthRes);
      setHotCache(hcRes);
      setMigrations(migRes.items || []);
      setLastSuccessAt(healthRes.checkedAt || new Date().toISOString());
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load storage telemetry';
      setError(msg);
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
    const timer = window.setInterval(() => {
      void loadDashboard();
    }, 30_000);
    return () => {
      requestIdRef.current++;
      window.clearInterval(timer);
    };
  }, [loadDashboard]);

  const localState: BackendHealthBadgeState = loading && !health
    ? 'loading'
    : !health
      ? 'unknown'
      : health.localDisk.accessible
        ? 'healthy'
        : 'unavailable';

  const r2VaultState: BackendHealthBadgeState = loading && !health
    ? 'loading'
    : !health
      ? 'unknown'
      : health.r2Vault.status === 'healthy'
        ? 'healthy'
        : health.r2Vault.status === 'unconfigured'
          ? 'unavailable'
          : 'degraded';

  const r2HotCacheState: BackendHealthBadgeState = loading && !health
    ? 'loading'
    : !health
      ? 'unknown'
      : health.r2HotCache.status === 'healthy'
        ? 'healthy'
        : health.r2HotCache.status === 'unconfigured'
          ? 'unavailable'
          : 'degraded';

  const runningMigrations = migrations.filter(
    (m) => m.status === 'running' || m.status === 'pending',
  );
  const recentFailures = migrations.filter(
    (m) => m.status === 'failed' || m.status === 'completed_with_errors',
  );

  return (
    <div className="space-y-5" data-testid="admin-storage-dashboard">
      {/* Header Bar */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
            Core Storage Operations Dashboard
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Live storage backend health, active targets, Hot Cache capacity, and migration status.
            {lastSuccessAt && (
              <span className="ml-2 opacity-80">
                Last checked: {new Date(lastSuccessAt).toLocaleTimeString()}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDashboard()}
          disabled={loading}
          data-testid="dashboard-refresh-btn"
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 disabled:opacity-50"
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

      {/* Backend Health Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="theme-card p-4 space-y-2.5" data-testid="health-card-local-disk">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Local SSD
              </span>
            </div>
            <HealthStateBadge state={localState} />
          </div>
          <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Available Space</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {health?.localDisk?.freeBytes !== undefined
                  ? formatStorageBytes(health.localDisk.freeBytes)
                  : 'Unavailable'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Latency</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {health?.localDisk?.latencyMs !== undefined
                  ? `${health.localDisk.latencyMs} ms`
                  : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>

        <div className="theme-card p-4 space-y-2.5" data-testid="health-card-r2-vault">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                R2 Vault
              </span>
            </div>
            <HealthStateBadge state={r2VaultState} />
          </div>
          <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Bucket</span>
              <span className="font-semibold truncate max-w-[140px]" style={{ color: 'var(--text-primary)' }}>
                {health?.r2Vault?.bucket || 'Not configured'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Latency</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {health?.r2Vault?.latencyMs !== null && health?.r2Vault?.latencyMs !== undefined
                  ? `${health.r2Vault.latencyMs} ms`
                  : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>

        <div className="theme-card p-4 space-y-2.5" data-testid="health-card-r2-hot-cache">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                R2 Hot Cache
              </span>
            </div>
            <HealthStateBadge state={r2HotCacheState} />
          </div>
          <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Bucket</span>
              <span className="font-semibold truncate max-w-[140px]" style={{ color: 'var(--text-primary)' }}>
                {health?.r2HotCache?.bucket || 'Not configured'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Latency</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {health?.r2HotCache?.latencyMs !== null && health?.r2HotCache?.latencyMs !== undefined
                  ? `${health.r2HotCache.latencyMs} ms`
                  : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Active Storage Targets + Hot Cache + Migrations Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="theme-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Active Storage Targets
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('storage')}
              className="text-[11px] font-semibold flex items-center gap-1 hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Configure <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Telegram Vault Target</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {config ? formatTargetLabel(config.policy.vaultTarget) : 'Unavailable'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Hot Cache Target</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {config ? formatTargetLabel(config.policy.hotCacheTarget) : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>

        <div className="theme-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Hot Cache Summary
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('hot-cache')}
              className="text-[11px] font-semibold flex items-center gap-1 hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Manage <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Cached Entries</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {hotCache?.summary ? hotCache.summary.totalEntries : hotCache?.total ?? 'Unavailable'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Total Cache Size</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {hotCache?.summary
                  ? formatStorageBytes(hotCache.summary.totalBytes)
                  : 'Unavailable'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Pinned Entries</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {hotCache?.summary ? hotCache.summary.pinnedCount : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>

        <div className="theme-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                Migrations Overview
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('migrations')}
              className="text-[11px] font-semibold flex items-center gap-1 hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Open <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Running Jobs</span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {runningMigrations.length}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Recent Failures / Errors</span>
              <span
                className="font-semibold"
                style={{
                  color: recentFailures.length > 0 ? 'var(--danger)' : 'var(--text-primary)',
                }}
              >
                {recentFailures.length}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Vault Manager</span>
              <button
                type="button"
                onClick={() => onNavigateSection('vault')}
                className="font-semibold flex items-center gap-1 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                <Archive className="w-3 h-3" /> Open Vault
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Platform Overview Counts (M6.8) */}
      <div className="theme-card p-4 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
          Platform Catalog & Activity Counts
        </h3>
        {overviewLoading && !overview ? (
          <div className="text-xs flex items-center gap-2 py-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading platform statistics...
          </div>
        ) : overview ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Total Users</div>
              <div className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{overview.totalUsers}</div>
            </div>
            <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Catalog Tracks</div>
              <div className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{overview.totalTracks}</div>
            </div>
            <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Stored Lyrics</div>
              <div className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{overview.storedLyricsCount}</div>
            </div>
            <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Active Jam Rooms</div>
              <div className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{overview.activeJamCount}</div>
            </div>
          </div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Platform overview unavailable.
          </div>
        )}
      </div>
    </div>
  );
};
