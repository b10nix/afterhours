import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Flame,
  Loader2,
  Pin,
  PinOff,
  Radio,
  RefreshCw,
  Search,
  Shield,
  Trash2,
} from 'lucide-react';
import {
  adminStorageApi,
  HotCacheEntryDto,
  HotCacheEntryStatus,
  HotCacheListResponseDto,
} from '../../api/admin-storage.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { formatStorageBytes, formatTargetLabel } from './AdminStorageDashboardSection';
import type { AdminSectionProps } from './admin-navigation';

export const AdminHotCacheSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [data, setData] = useState<HotCacheListResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [provider, setProvider] = useState<'' | 'youtube' | 'soundcloud'>('');
  const [status, setStatus] = useState<'' | HotCacheEntryStatus>('');
  const [page, setPage] = useState(1);
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [quotaConfirmOpen, setQuotaConfirmOpen] = useState(false);
  const [enforcingQuota, setEnforcingQuota] = useState(false);
  const [lastQuotaResult, setLastQuotaResult] = useState<{
    evictedCount: number;
    freedBytes: number;
  } | null>(null);
  const requestIdRef = useRef(0);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadEntries = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const res = await adminStorageApi.listHotCache({
        page,
        limit: 20,
        ...(provider ? { provider } : {}),
        ...(status ? { status } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      if (reqId !== requestIdRef.current) return;
      setData(res);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load Hot Cache entries');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [page, provider, status, search, onRefreshStateChange]);

  useEffect(() => {
    void loadEntries();
    return () => {
      requestIdRef.current++;
    };
  }, [loadEntries]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadEntries();
    }
  }, [refreshToken, loadEntries]);

  const handleTogglePin = async (entry: HotCacheEntryDto) => {
    if (pinningId) return;
    setPinningId(entry.id);
    setError(null);
    try {
      const updated = await adminStorageApi.setHotCachePin(entry.id, !entry.pinned);
      setData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) =>
                item.id === updated.id ? { ...item, pinned: updated.pinned } : item,
              ),
            }
          : prev,
      );
      addToast({
        type: 'success',
        message: updated.pinned ? 'Hot Cache entry pinned' : 'Hot Cache entry unpinned',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update pin state');
    } finally {
      setPinningId(null);
    }
  };

  const handleEnforceQuota = async () => {
    if (enforcingQuota) return;
    setEnforcingQuota(true);
    setError(null);
    try {
      const result = await adminStorageApi.enforceHotCacheQuota();
      setLastQuotaResult(result);
      setQuotaConfirmOpen(false);
      addToast({
        type: 'success',
        message: `Quota enforcement complete: ${result.evictedCount} evicted (${formatStorageBytes(result.freedBytes)} freed)`,
      });
      await loadEntries();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to enforce Hot Cache quota');
      setQuotaConfirmOpen(false);
    } finally {
      setEnforcingQuota(false);
    }
  };

  const items = data?.items ?? [];

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-hot-cache-section">
      {/* Header & Quota Enforcement */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h2 className="text-sm font-sans font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <Flame className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <span>Hot Cache Manager</span>
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Pinned entries and active streams remain protected. Telegram Vault is never evicted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!hideSectionHeader && (
            <button
              type="button"
              onClick={() => void loadEntries()}
              disabled={loading}
              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <button
            type="button"
            onClick={() => setQuotaConfirmOpen(true)}
            data-testid="enforce-quota-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--danger-soft)',
              borderColor: 'var(--danger)',
              color: 'var(--danger)',
            }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Enforce Quota (LRU)</span>
          </button>
        </div>
      </div>

      {lastQuotaResult && (
        <div
          data-testid="quota-result-banner"
          className="rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <span>
            Last manual quota enforcement: <strong>{lastQuotaResult.evictedCount}</strong> entries
            evicted, <strong>{formatStorageBytes(lastQuotaResult.freedBytes)}</strong> freed.
          </span>
        </div>
      )}

      {/* Summary KPIs */}
      {data?.summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Total Cached</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{data.summary.totalEntries}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Total Size</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{formatStorageBytes(data.summary.totalBytes)}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Pinned Protected</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{data.summary.pinnedCount}</div>
          </div>
          <div className="theme-card p-3">
            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Active Stream Protected</div>
            <div className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{data.summary.activeStreamCount}</div>
          </div>
        </div>
      )}

      {error && (
        <div
          data-testid="hot-cache-error"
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

      {/* Filters */}
      <div className="theme-card p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
        <div className="relative min-w-0">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 opacity-60" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search title, artist, or ID..."
            data-testid="hot-cache-search-input"
            className="w-full min-w-0 min-h-[44px] rounded-xl border pl-8 pr-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
        <select
          value={provider}
          aria-label="Filter Hot Cache by provider"
          onChange={(e) => {
            setPage(1);
            setProvider(e.target.value as '' | 'youtube' | 'soundcloud');
          }}
          data-testid="hot-cache-provider-filter"
          className="w-full min-w-0 min-h-[44px] rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Providers</option>
          <option value="soundcloud">SoundCloud</option>
          <option value="youtube">YouTube</option>
        </select>
        <select
          value={status}
          aria-label="Filter Hot Cache by status"
          onChange={(e) => {
            setPage(1);
            setStatus(e.target.value as '' | HotCacheEntryStatus);
          }}
          data-testid="hot-cache-status-filter"
          className="w-full min-w-0 min-h-[44px] rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Statuses</option>
          <option value="ready">Ready</option>
          <option value="downloading">Downloading</option>
          <option value="failed">Failed</option>
          <option value="evicting">Evicting</option>
        </select>
      </div>

      {/* Entries */}
      <div className="theme-card overflow-hidden min-w-0">
        {loading && items.length === 0 ? (
          <div className="p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading Hot Cache entries...
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No Hot Cache entries match the current filters.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {items.map((entry) => (
                <div key={`card-${entry.id}`} data-testid={`hot-cache-card-${entry.id}`} className="p-3.5 space-y-2 text-xs min-w-0">
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {entry.title || entry.externalId}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {entry.artistName || entry.externalId} · <span className="capitalize">{entry.provider}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={pinningId === entry.id}
                      onClick={() => void handleTogglePin(entry)}
                      className="min-h-[40px] px-3 rounded-xl text-[11px] font-semibold border inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {entry.pinned ? <><PinOff className="w-3 h-3" /> Unpin</> : <><Pin className="w-3 h-3" /> Pin</>}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span className="capitalize">{entry.status}</span>
                    <span>{formatTargetLabel(entry.storageBackend)}</span>
                    <span>{formatStorageBytes(entry.fileSizeBytes)}</span>
                    <span>{entry.hitCount} hits</span>
                    {entry.pinned && <span className="text-amber-400 font-semibold">Pinned</span>}
                    {entry.isActivelyPlaying && <span className="text-emerald-400 font-semibold">Playing</span>}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Track</th>
                    <th className="px-3 py-2.5 font-semibold">Provider</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Backend</th>
                    <th className="px-3 py-2.5 font-semibold">Size</th>
                    <th className="px-3 py-2.5 font-semibold">Hits</th>
                    <th className="px-3 py-2.5 font-semibold">Protection</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {items.map((entry) => (
                    <tr key={entry.id} data-testid={`hot-cache-row-${entry.id}`}>
                      <td className="px-4 py-3 max-w-[240px]">
                        <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {entry.title || entry.externalId}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {entry.artistName || entry.externalId}
                        </div>
                      </td>
                      <td className="px-3 py-3 capitalize" style={{ color: 'var(--text-primary)' }}>
                        {entry.provider}
                      </td>
                      <td className="px-3 py-3 capitalize" style={{ color: 'var(--text-secondary)' }}>
                        {entry.status}
                      </td>
                      <td className="px-3 py-3" style={{ color: 'var(--text-secondary)' }}>
                        {formatTargetLabel(entry.storageBackend)}
                      </td>
                      <td className="px-3 py-3 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(entry.fileSizeBytes)}
                      </td>
                      <td className="px-3 py-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {entry.hitCount}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {entry.pinned && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
                              <Shield className="w-3 h-3" /> Pinned
                            </span>
                          )}
                          {entry.isActivelyPlaying && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                              <Radio className="w-3 h-3" /> Playing
                            </span>
                          )}
                          {!entry.pinned && !entry.isActivelyPlaying && (
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              Eligible
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={pinningId === entry.id}
                          onClick={() => void handleTogglePin(entry)}
                          data-testid={`pin-toggle-${entry.id}`}
                          className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {entry.pinned ? (
                            <>
                              <PinOff className="w-3 h-3" /> Unpin
                            </>
                          ) : (
                            <>
                              <Pin className="w-3 h-3" /> Pin
                            </>
                          )}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination */}
        {data && data.totalPages > 1 && (
          <div className="px-4 py-3 border-t flex items-center justify-between text-xs" style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}>
            <span>
              Page {data.page} of {data.totalPages} ({data.total} entries)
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

      <AdminConfirmDialog
        open={quotaConfirmOpen}
        title="Enforce Hot Cache LRU Quota"
        description="Run manual LRU eviction on Hot Cache? Only eligible unpinned and inactive Hot Cache entries will be evicted. Pinned entries, actively playing streams, and Telegram Vault assets are never touched."
        confirmLabel="Enforce Quota"
        destructive
        isSubmitting={enforcingQuota}
        onConfirm={() => void handleEnforceQuota()}
        onCancel={() => setQuotaConfirmOpen(false)}
      />
    </div>
  );
};
