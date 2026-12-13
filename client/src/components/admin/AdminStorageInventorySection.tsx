import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  adminStorageApi,
  InventoryReconciliationState,
  StorageInventoryResponseDto,
  StorageTarget,
} from '../../api/admin-storage.api';
import { formatStorageBytes, formatTargetLabel } from './AdminStorageDashboardSection';
import type { AdminSectionProps } from './admin-navigation';

function StateBadge({ state }: { state: InventoryReconciliationState }) {
  switch (state) {
    case 'active':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" /> Active DB Ref
        </span>
      );
    case 'retained_source':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/10 text-sky-400 border border-sky-500/30">
          Retained Source
        </span>
      );
    case 'missing':
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border"
          style={{
            backgroundColor: 'var(--danger-soft)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          Missing Object
        </span>
      );
    case 'orphan':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
          Orphan File
        </span>
      );
  }
}

export const AdminStorageInventorySection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const [data, setData] = useState<StorageInventoryResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState<'all' | StorageTarget>('all');
  const [category, setCategory] = useState<'all' | 'vault' | 'hot_cache'>('all');
  const [provider, setProvider] = useState<'all' | 'vault' | 'youtube' | 'soundcloud'>('all');
  const [stateFilter, setStateFilter] = useState<'all' | InventoryReconciliationState>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const reqRef = useRef(0);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadInventory = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++reqRef.current;
      setLoading(true);
      setError(null);
      onRefreshStateChange?.({ loading: true, status: 'loading' });
      try {
        const res = await adminStorageApi.getInventory({
          location,
          category,
          provider,
          state: stateFilter,
          ...(search.trim() ? { search: search.trim() } : {}),
          page,
          limit: 25,
          refresh: forceRefresh,
        });
        if (reqId !== reqRef.current) return;
        setData(res);
        onRefreshStateChange?.({
          loading: false,
          status: (res.summary?.missingCount ?? 0) > 0 || res.r2Error ? 'degraded' : 'healthy',
          statusLabel: (res.summary?.missingCount ?? 0) > 0 || res.r2Error ? 'Attention' : 'Healthy',
        });
      } catch (err: unknown) {
        if (reqId !== reqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load storage inventory');
        onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
      } finally {
        if (reqId === reqRef.current) {
          setLoading(false);
        }
      }
    },
    [location, category, provider, stateFilter, search, page, onRefreshStateChange],
  );

  useEffect(() => {
    void loadInventory(false);
    return () => {
      reqRef.current++;
    };
  }, [loadInventory]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadInventory(true);
    }
  }, [refreshToken, loadInventory]);

  const items = data?.items ?? [];

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-storage-inventory-section">
      {/* Header */}
      {!hideSectionHeader && (
        <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-sans font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Database className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Storage Inventory Explorer (Read-Only)
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Physical files on Local SSD and Cloudflare R2 reconciled against DB references.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadInventory(true)}
            disabled={loading}
            data-testid="inventory-refresh-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Scan
          </button>
        </div>
      )}

      {/* Reconciliation Explanation */}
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
          <strong>Physical Presence vs. Active DB Reference:</strong> Retained source copies after a
          migration are preserved intentionally and labeled <em>Retained Source</em>—not Missing.
          This explorer is strictly read-only.
        </span>
      </div>

      {data?.r2Error && (
        <div
          className="rounded-xl border px-4 py-2.5 text-xs flex items-center gap-2 border-amber-500/40 bg-amber-500/10 text-amber-300"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Partial R2 listing notice: {data.r2Error}</span>
        </div>
      )}

      {error && (
        <div
          data-testid="inventory-error"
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

      {/* Summary KPIs */}
      {data?.summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Local SSD Files</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{data.summary.localCount}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>R2 Objects</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{data.summary.r2Count}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Active DB Refs</div>
            <div className="text-base font-bold text-emerald-400">{data.summary.activeCount}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Retained Sources</div>
            <div className="text-base font-bold text-sky-400">{data.summary.retainedSourceCount}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Missing Objects</div>
            <div className="text-base font-bold" style={{ color: data.summary.missingCount > 0 ? 'var(--danger)' : 'var(--text-primary)' }}>
              {data.summary.missingCount}
            </div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Orphan Files</div>
            <div className="text-base font-bold text-amber-400">{data.summary.orphanCount}</div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="theme-card p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 opacity-60" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search title, artist, filename, or key..."
            data-testid="inventory-search-input"
            className="w-full rounded-xl border pl-8 pr-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
        <select
          value={location}
          onChange={(e) => {
            setPage(1);
            setLocation(e.target.value as 'all' | StorageTarget);
          }}
          data-testid="inventory-location-filter"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="all">All Locations</option>
          <option value="local_disk">Local SSD</option>
          <option value="cloudflare_r2">Cloudflare R2</option>
        </select>
        <select
          value={category}
          onChange={(e) => {
            setPage(1);
            setCategory(e.target.value as 'all' | 'vault' | 'hot_cache');
          }}
          data-testid="inventory-category-filter"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="all">All Categories</option>
          <option value="vault">Telegram Vault</option>
          <option value="hot_cache">Hot Cache</option>
        </select>
        <select
          value={provider}
          onChange={(e) => {
            setPage(1);
            setProvider(e.target.value as 'all' | 'vault' | 'youtube' | 'soundcloud');
          }}
          data-testid="inventory-provider-filter"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="all">All Providers</option>
          <option value="vault">Vault</option>
          <option value="youtube">YouTube</option>
          <option value="soundcloud">SoundCloud</option>
        </select>
        <select
          value={stateFilter}
          onChange={(e) => {
            setPage(1);
            setStateFilter(e.target.value as 'all' | InventoryReconciliationState);
          }}
          data-testid="inventory-state-filter"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="all">All States</option>
          <option value="active">Active DB Ref</option>
          <option value="retained_source">Retained Source</option>
          <option value="missing">Missing</option>
          <option value="orphan">Orphan</option>
        </select>
      </div>

      {/* Inventory Items */}
      <div className="theme-card overflow-hidden min-w-0">
        {loading && items.length === 0 ? (
          <div className="p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Scanning storage inventory...
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No storage inventory objects match the current filters.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {items.map((item) => (
                <div key={`card-${item.id}`} data-testid={`inventory-card-${item.id}`} className="p-3.5 space-y-1.5 text-xs min-w-0">
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {item.title || item.filename}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {item.artistName ? `${item.artistName} · ` : ''}
                        <span className="capitalize">{item.provider}</span> ({item.category === 'vault' ? 'Vault' : 'Hot Cache'})
                      </div>
                    </div>
                    <StateBadge state={item.reconciliationState} />
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span>{formatTargetLabel(item.storageLocation)}</span>
                    <span>DB: {item.activeDbBackend ? formatTargetLabel(item.activeDbBackend) : 'None'}</span>
                    <span className="font-mono">{formatStorageBytes(item.fileSizeBytes)}</span>
                  </div>
                  <div className="font-mono text-[10px] break-all" style={{ color: 'var(--text-muted)' }}>
                    {item.storageKey}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Asset / Object</th>
                    <th className="px-3 py-2.5 font-semibold">Location</th>
                    <th className="px-3 py-2.5 font-semibold">DB Active Ref</th>
                    <th className="px-3 py-2.5 font-semibold">State</th>
                    <th className="px-3 py-2.5 font-semibold">Size</th>
                    <th className="px-4 py-2.5 font-semibold">Key / Path</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {items.map((item) => (
                    <tr key={item.id} data-testid={`inventory-row-${item.id}`}>
                      <td className="px-4 py-3 max-w-[220px]">
                        <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {item.title || item.filename}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {item.artistName ? `${item.artistName} · ` : ''}
                          <span className="capitalize">{item.provider}</span> ({item.category === 'vault' ? 'Vault' : 'Hot Cache'})
                        </div>
                      </td>
                      <td className="px-3 py-3" style={{ color: 'var(--text-primary)' }}>
                        <span className="inline-flex items-center gap-1">
                          {item.storageLocation === 'cloudflare_r2' ? (
                            <Cloud className="w-3.5 h-3.5 text-sky-400" />
                          ) : (
                            <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                          )}
                          {formatTargetLabel(item.storageLocation)}
                        </span>
                      </td>
                      <td className="px-3 py-3" style={{ color: 'var(--text-secondary)' }}>
                        {item.activeDbBackend ? formatTargetLabel(item.activeDbBackend) : 'None'}
                      </td>
                      <td className="px-3 py-3">
                        <StateBadge state={item.reconciliationState} />
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(item.fileSizeBytes)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] max-w-[240px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {item.storageKey}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {data && data.totalPages > 1 && (
          <div className="px-4 py-3 border-t flex items-center justify-between text-xs" style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}>
            <span>
              Page {data.page} of {data.totalPages} ({data.total} objects)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg border disabled:opacity-40"
                style={{ borderColor: 'var(--border-default)' }}
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded-lg border disabled:opacity-40"
                style={{ borderColor: 'var(--border-default)' }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
