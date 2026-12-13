import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import {
  adminStorageApi,
  StorageConfigResponseDto,
  StorageHealthResponseDto,
  StorageTarget,
} from '../../api/admin-storage.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { formatStorageBytes, formatTargetLabel } from './AdminStorageDashboardSection';
import type { AdminSectionProps } from './admin-navigation';

export const AdminStorageConfigSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [config, setConfig] = useState<StorageConfigResponseDto | null>(null);
  const [health, setHealth] = useState<StorageHealthResponseDto | null>(null);
  const [vaultTarget, setVaultTarget] = useState<StorageTarget>('local_disk');
  const [hotCacheTarget, setHotCacheTarget] = useState<StorageTarget>('local_disk');
  const [loading, setLoading] = useState(true);
  const [refreshingHealth, setRefreshingHealth] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const requestIdRef = useRef(0);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadAll = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const [cfgRes, healthRes] = await Promise.all([
        adminStorageApi.getConfig(),
        adminStorageApi.getHealth(),
      ]);
      if (reqId !== requestIdRef.current) return;
      setConfig(cfgRes);
      setHealth(healthRes);
      setVaultTarget(cfgRes.policy.vaultTarget);
      setHotCacheTarget(cfgRes.policy.hotCacheTarget);
      onRefreshStateChange?.({
        loading: false,
        status: healthRes.localDisk.accessible ? 'healthy' : 'degraded',
        statusLabel: healthRes.localDisk.accessible ? 'Healthy' : 'Degraded',
      });
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load storage configuration');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [onRefreshStateChange]);

  useEffect(() => {
    void loadAll();
    return () => {
      requestIdRef.current++;
    };
  }, [loadAll]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadAll();
    }
  }, [refreshToken, loadAll]);

  const refreshHealthOnly = async () => {
    setRefreshingHealth(true);
    setError(null);
    try {
      const res = await adminStorageApi.getHealth();
      setHealth(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to refresh storage health');
    } finally {
      setRefreshingHealth(false);
    }
  };

  const hasChanges =
    !!config &&
    (vaultTarget !== config.policy.vaultTarget ||
      hotCacheTarget !== config.policy.hotCacheTarget);

  const handleConfirmSave = async () => {
    if (!config || !hasChanges || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await adminStorageApi.updateConfig({
        vaultTarget,
        hotCacheTarget,
        expectedVersion: config.version,
      });
      setConfirmOpen(false);
      addToast({ type: 'success', message: `Storage policy updated (v${updated.version})` });
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update storage configuration';
      setError(msg);
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !config) {
    return (
      <div className="theme-card p-6 flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
        <Loader2 className="w-4 h-4 animate-spin" /> Loading storage configuration & health...
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="admin-storage-config-section">
      {error && (
        <div
          data-testid="storage-config-error"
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

      {/* Storage Target Configuration */}
      <div className="theme-card p-4 sm:p-5 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Independent Storage Targets
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Policy revision: <span className="font-semibold">v{config?.version ?? 0}</span>
              {config?.updatedAt && (
                <span className="ml-2">
                  · Last saved {new Date(config.updatedAt).toLocaleString()}
                </span>
              )}
            </p>
          </div>
          {!hideSectionHeader && (
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Reload
            </button>
          )}
        </div>

        <div
          className="rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <Info className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
          <span>
            Changing a preferred storage target applies only to new uploads and downloads. Existing
            assets are <strong>not</strong> automatically migrated; use the Migrations tab to move
            existing objects safely. YouTube and SoundCloud share the Hot Cache target.
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Vault Target */}
          <div
            className="rounded-xl border p-4 space-y-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <label
                htmlFor="vault-target-select"
                className="text-xs font-bold"
                style={{ color: 'var(--text-primary)' }}
              >
                Telegram Vault Target
              </label>
              <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Saved: {formatTargetLabel(config?.policy.vaultTarget)}
              </span>
            </div>
            <select
              id="vault-target-select"
              data-testid="vault-target-select"
              value={vaultTarget}
              onChange={(e) => setVaultTarget(e.target.value as StorageTarget)}
              className="w-full rounded-xl border px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="local_disk">Local SSD</option>
              <option value="cloudflare_r2">
                Cloudflare R2 {config?.availability.r2Vault.available ? '(Available)' : '(Check Health)'}
              </option>
            </select>
          </div>

          {/* Hot Cache Target */}
          <div
            className="rounded-xl border p-4 space-y-2.5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <label
                htmlFor="hot-cache-target-select"
                className="text-xs font-bold"
                style={{ color: 'var(--text-primary)' }}
              >
                Hot Cache Target (YouTube & SoundCloud)
              </label>
              <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Saved: {formatTargetLabel(config?.policy.hotCacheTarget)}
              </span>
            </div>
            <select
              id="hot-cache-target-select"
              data-testid="hot-cache-target-select"
              value={hotCacheTarget}
              onChange={(e) => setHotCacheTarget(e.target.value as StorageTarget)}
              className="w-full rounded-xl border px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="local_disk">Local SSD</option>
              <option value="cloudflare_r2">
                Cloudflare R2 {config?.availability.r2HotCache.available ? '(Available)' : '(Check Health)'}
              </option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={!hasChanges || saving}
            onClick={() => setConfirmOpen(true)}
            data-testid="save-storage-config-btn"
            className="px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 theme-btn-primary disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Storage Targets</span>
          </button>
        </div>
      </div>

      {/* Storage Health & Performance */}
      <div className="theme-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Storage Health & Latency
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {health?.checkedAt
                ? `Last checked: ${new Date(health.checkedAt).toLocaleString()}`
                : 'Health check pending'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshHealthOnly()}
            disabled={refreshingHealth}
            data-testid="refresh-storage-health-btn"
            className="px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingHealth ? 'animate-spin' : ''}`} />
            Check Health
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Local SSD */}
          <div
            className="rounded-xl border p-4 space-y-2"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <HardDrive className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                Local SSD
              </span>
              {health?.localDisk.accessible ? (
                <span className="text-[11px] font-semibold text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Healthy
                </span>
              ) : (
                <span className="text-[11px] font-semibold flex items-center gap-1" style={{ color: 'var(--danger)' }}>
                  <XCircle className="w-3.5 h-3.5" /> Unavailable
                </span>
              )}
            </div>
            <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
              <div>Free: {health?.localDisk.freeBytes !== undefined ? formatStorageBytes(health.localDisk.freeBytes) : 'Unavailable'}</div>
              <div>Total: {health?.localDisk.totalBytes !== undefined ? formatStorageBytes(health.localDisk.totalBytes) : 'Unavailable'}</div>
              <div>Latency: {health?.localDisk.latencyMs !== undefined ? `${health.localDisk.latencyMs} ms` : 'Unavailable'}</div>
              {health?.localDisk.error && <div style={{ color: 'var(--danger)' }}>{health.localDisk.error}</div>}
            </div>
          </div>

          {/* R2 Vault */}
          <div
            className="rounded-xl border p-4 space-y-2"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <Cloud className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                R2 Vault
              </span>
              {health?.r2Vault.status === 'healthy' ? (
                <span className="text-[11px] font-semibold text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Healthy
                </span>
              ) : health?.r2Vault.status === 'unavailable' ? (
                <span className="text-[11px] font-semibold text-amber-400 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> Degraded
                </span>
              ) : (
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Unconfigured
                </span>
              )}
            </div>
            <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
              <div>Bucket: {health?.r2Vault.bucket || 'Not configured'}</div>
              <div>Latency: {health?.r2Vault.latencyMs !== null && health?.r2Vault.latencyMs !== undefined ? `${health.r2Vault.latencyMs} ms` : 'Unavailable'}</div>
              {health?.r2Vault.error && <div style={{ color: 'var(--danger)' }}>{health.r2Vault.error}</div>}
            </div>
          </div>

          {/* R2 Hot Cache */}
          <div
            className="rounded-xl border p-4 space-y-2"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                <Cloud className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                R2 Hot Cache
              </span>
              {health?.r2HotCache.status === 'healthy' ? (
                <span className="text-[11px] font-semibold text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Healthy
                </span>
              ) : health?.r2HotCache.status === 'unavailable' ? (
                <span className="text-[11px] font-semibold text-amber-400 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> Degraded
                </span>
              ) : (
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Unconfigured
                </span>
              )}
            </div>
            <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
              <div>Bucket: {health?.r2HotCache.bucket || 'Not configured'}</div>
              <div>Latency: {health?.r2HotCache.latencyMs !== null && health?.r2HotCache.latencyMs !== undefined ? `${health.r2HotCache.latencyMs} ms` : 'Unavailable'}</div>
              {health?.r2HotCache.error && <div style={{ color: 'var(--danger)' }}>{health.r2HotCache.error}</div>}
            </div>
          </div>
        </div>
      </div>

      <AdminConfirmDialog
        open={confirmOpen}
        title="Confirm Storage Target Update"
        description="Are you sure you want to update the preferred storage targets? Existing assets will remain in their current backend until migrated."
        details={`Vault: ${formatTargetLabel(config?.policy.vaultTarget)} -> ${formatTargetLabel(vaultTarget)} | Hot Cache: ${formatTargetLabel(config?.policy.hotCacheTarget)} -> ${formatTargetLabel(hotCacheTarget)}`}
        confirmLabel="Apply Targets"
        isSubmitting={saving}
        onConfirm={() => void handleConfirmSave()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
