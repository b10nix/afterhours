import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, History, Loader2, RefreshCw } from 'lucide-react';
import {
  adminOpsApi,
  OperationsAuditLogPageDto,
} from '../../api/admin-ops.api';

export const AdminAuditLogsSection: React.FC = () => {
  const [data, setData] = useState<OperationsAuditLogPageDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [targetType, setTargetType] = useState('');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const reqRef = useRef(0);

  const loadLogs = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminOpsApi.getAuditLogs({
        page,
        limit: 25,
        ...(targetType ? { targetType } : {}),
        ...(action.trim() ? { action: action.trim() } : {}),
      });
      if (reqId !== reqRef.current) return;
      setData(res);
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load audit logs');
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, [page, targetType, action]);

  useEffect(() => {
    void loadLogs();
    return () => {
      reqRef.current++;
    };
  }, [loadLogs]);

  const items = data?.items ?? [];

  return (
    <div className="space-y-5" data-testid="admin-audit-logs-section">
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <History className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Admin Operations Audit Log (Read-Only)
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Immutable trail of privileged Admin actions. Secrets, cookies, and presigned URLs are
            automatically redacted.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLogs()}
          disabled={loading}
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
      <div className="theme-card p-4 flex flex-wrap items-center gap-3">
        <select
          value={targetType}
          onChange={(e) => {
            setPage(1);
            setTargetType(e.target.value);
          }}
          data-testid="audit-target-filter"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Target Types</option>
          <option value="storage_policy">Storage Policy</option>
          <option value="storage_migration_job">Storage Migration</option>
          <option value="hot_cache_entry">Hot Cache Entry</option>
          <option value="provider_cookie">Provider Cookie</option>
          <option value="provider_health">Provider Health</option>
          <option value="ffmpeg_process">FFmpeg Process</option>
          <option value="operational_switch">Operational Switch</option>
          <option value="track_lyrics">Track Lyrics</option>
        </select>

        <input
          type="text"
          value={action}
          onChange={(e) => {
            setPage(1);
            setAction(e.target.value);
          }}
          placeholder="Filter exact action (e.g., storage.policy.updated)"
          data-testid="audit-action-filter"
          className="flex-1 min-w-[220px] rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        />
      </div>

      {/* Table */}
      <div className="theme-card overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading audit logs...
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No audit log entries match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                  <th className="px-3 py-2.5 font-semibold">Actor</th>
                  <th className="px-3 py-2.5 font-semibold">Action</th>
                  <th className="px-3 py-2.5 font-semibold">Target</th>
                  <th className="px-4 py-2.5 font-semibold">Metadata (Redacted)</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                {items.map((item) => (
                  <tr key={item.id} data-testid={`audit-row-${item.id}`}>
                    <td className="px-4 py-3 whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                      {new Date(item.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-3 font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {item.actorLabel}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px]" style={{ color: 'var(--accent)' }}>
                      {item.action}
                    </td>
                    <td className="px-3 py-3 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {item.targetType}
                      {item.targetId ? ` (${item.targetId})` : ''}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] max-w-[300px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      {JSON.stringify(item.metadata)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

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
    </div>
  );
};
