import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {
  adminOpsApi,
  OperationsAuditLogItemDto,
  OperationsAuditLogPageDto,
} from '../../api/admin-ops.api';
import type { AdminSectionProps } from './admin-navigation';

const ACTION_LABELS: Record<string, string> = {
  'music.sources.updated': 'Updated Music Source Policy',
  'provider.arl.updated': 'Updated Deezer ARL',
  'provider.arl.deleted': 'Deleted Deezer ARL',
  'provider.arl.verified': 'Verified Deezer Connectivity',
  'provider.cookie.updated': 'Updated Provider Cookies',
  'provider.cookie.rolled_back': 'Rolled Back Provider Cookies',
  'provider.cookie.deleted': 'Deleted Provider Cookies',
  'provider.health.verified': 'Verified Provider Health',
  'operations.switch.vault_only': 'Toggled Vault-Only Playback',
  'operations.switch.maintenance': 'Toggled Maintenance Flag',
  'operations.ffmpeg.force_stop': 'Force-Stopped FFmpeg Stream',
  'storage.policy.updated': 'Updated Storage Policy',
  'storage.migration.started': 'Started Storage Migration',
  'storage.hot_cache.evicted': 'Evicted Hot Cache Entry',
  admin_lyrics_create: 'Created Lyrics Override',
  admin_lyrics_edit: 'Edited Lyrics Override',
  admin_lyrics_replace: 'Replaced Track Lyrics',
  admin_lyrics_delete: 'Deleted Lyrics Override',
  admin_lyrics_refresh: 'Refreshed External Lyrics',
};

function formatHumanAction(action: string): string {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  return action
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatShortTargetId(targetId: string | null): string | null {
  if (!targetId) return null;
  if (targetId.length <= 14) return targetId;
  return `${targetId.slice(0, 8)}...${targetId.slice(-4)}`;
}

function deriveTrustworthyStatus(
  item: OperationsAuditLogItemDto,
): { label: string; tone: 'success' | 'warn' | 'danger' | 'neutral' } | null {
  const meta = item.metadata;
  if (!meta || typeof meta !== 'object') return null;

  if (typeof meta.success === 'boolean') {
    return meta.success
      ? { label: 'Success', tone: 'success' }
      : { label: 'Failed', tone: 'danger' };
  }
  if (typeof meta.healthy === 'boolean') {
    return meta.healthy
      ? { label: 'Healthy', tone: 'success' }
      : { label: 'Unhealthy', tone: 'warn' };
  }
  if (typeof meta.enabled === 'boolean') {
    return meta.enabled
      ? { label: 'Enabled', tone: 'warn' }
      : { label: 'Disabled', tone: 'neutral' };
  }
  const rawStatus =
    typeof meta.status === 'string'
      ? meta.status
      : typeof meta.outcome === 'string'
        ? meta.outcome
        : typeof meta.result === 'string'
          ? meta.result
          : null;
  if (!rawStatus) return null;

  const norm = rawStatus.trim().toLowerCase();
  if (['healthy', 'success', 'succeeded', 'ok', 'completed', 'auth_verified'].includes(norm)) {
    return { label: rawStatus, tone: 'success' };
  }
  if (['failed', 'error', 'invalid', 'expired', 'unavailable', 'revoked'].includes(norm)) {
    return { label: rawStatus, tone: 'danger' };
  }
  if (['degraded', 'rate_limited', 'valid_public_only', 'warning'].includes(norm)) {
    return { label: rawStatus, tone: 'warn' };
  }
  return { label: rawStatus, tone: 'neutral' };
}

function formatMetadataValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const AdminAuditLogsSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const [data, setData] = useState<OperationsAuditLogPageDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [targetType, setTargetType] = useState('');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const reqRef = useRef(0);
  const inFlightRef = useRef(false);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadLogs = useCallback(async (force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });

    try {
      const res = await adminOpsApi.getAuditLogs({
        page,
        limit: 25,
        ...(targetType ? { targetType } : {}),
        ...(action.trim() ? { action: action.trim() } : {}),
      });
      if (reqId !== reqRef.current) return;
      setData(res);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load audit logs');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      inFlightRef.current = false;
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, [page, targetType, action, onRefreshStateChange]);

  useEffect(() => {
    void loadLogs(true);
    return () => {
      reqRef.current++;
    };
  }, [loadLogs]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadLogs(true);
    }
  }, [refreshToken, loadLogs]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const items = data?.items ?? [];

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-audit-logs-section">
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2
              className="text-sm font-sans font-semibold flex items-center gap-2"
              style={{ color: 'var(--text-primary)' }}
            >
              <History className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span>Admin Operations Audit Timeline</span>
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Immutable trail of privileged actions with server-side secret redaction.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadLogs(true)}
            disabled={loading}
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

      {error && (
        <div
          data-testid="audit-error"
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

      {/* Responsive Filter Controls (no fixed min-width overflow) */}
      <div className="theme-card p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
        <select
          value={targetType}
          aria-label="Filter by audit target type"
          onChange={(e) => {
            setPage(1);
            setTargetType(e.target.value);
          }}
          data-testid="audit-target-filter"
          className="w-full min-w-0 min-h-[44px] rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Target Types</option>
          <option value="music_source_policy">Music Source Policy</option>
          <option value="provider_credential">Provider Credential</option>
          <option value="provider_cookie">Provider Cookie</option>
          <option value="provider_health">Provider Health</option>
          <option value="operational_switch">Operational Switch</option>
          <option value="ffmpeg_process">FFmpeg Process</option>
          <option value="storage_policy">Storage Policy</option>
          <option value="storage_migration_job">Storage Migration</option>
          <option value="hot_cache_entry">Hot Cache Entry</option>
          <option value="track_lyrics">Track Lyrics</option>
          <option value="user_account">User Account</option>
          <option value="admin_session">Admin Session</option>
          <option value="eq_preset">EQ Preset</option>
          <option value="discovery_config">Discovery Config</option>
        </select>

        <input
          type="text"
          value={action}
          aria-label="Filter by action"
          onChange={(e) => {
            setPage(1);
            setAction(e.target.value);
          }}
          placeholder="Filter action (e.g., music.sources.updated)"
          data-testid="audit-action-filter"
          className="w-full min-w-0 min-h-[44px] rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        />
      </div>

      {/* Stacked Mobile-First Timeline */}
      <div className="theme-card overflow-hidden min-w-0" data-testid="audit-timeline">
        {loading && items.length === 0 ? (
          <div className="p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading audit timeline...
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No audit log entries match the current filters.
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
            {items.map((item) => {
              const badge = deriveTrustworthyStatus(item);
              const shortTargetId = formatShortTargetId(item.targetId);
              const isExpanded = !!expandedIds[item.id];
              const metaEntries = Object.entries(item.metadata || {});

              return (
                <article
                  key={item.id}
                  data-testid={`audit-card-${item.id}`}
                  className="p-3.5 sm:p-4 space-y-2 min-w-0"
                >
                  {/* Top Row: Human-Readable Action Label + Trustworthy Status Badge */}
                  <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                    <h3
                      className="text-xs sm:text-sm font-sans font-semibold break-words min-w-0"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {formatHumanAction(item.action)}
                    </h3>

                    {badge && (
                      <span
                        data-testid={`audit-status-${item.id}`}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${
                          badge.tone === 'success'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                            : badge.tone === 'warn'
                              ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                              : badge.tone === 'danger'
                                ? 'border-red-500/40 bg-red-500/10 text-red-400'
                                : ''
                        }`}
                        style={
                          badge.tone === 'neutral'
                            ? {
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-secondary)',
                              }
                            : undefined
                        }
                      >
                        {badge.label}
                      </span>
                    )}
                  </div>

                  {/* Middle Row: Actor, Target Type, Short Target ID, Tabular Timestamp */}
                  <div
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] min-w-0"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {item.actorLabel}
                    </span>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
                      {item.targetType}
                    </span>
                    {shortTargetId && (
                      <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        #{shortTargetId}
                      </span>
                    )}
                    <time
                      dateTime={item.createdAt}
                      className="tabular-nums sm:ml-auto"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {new Date(item.createdAt).toLocaleString()}
                    </time>
                  </div>

                  {/* Expand Trigger + Redacted Metadata Details */}
                  <div>
                    <button
                      type="button"
                      onClick={() => toggleExpand(item.id)}
                      data-testid={`audit-expand-${item.id}`}
                      aria-expanded={isExpanded}
                      className="min-h-[40px] px-2.5 -ml-2.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      {isExpanded ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          <span>Hide Details</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>
                            Inspect Details{metaEntries.length > 0 ? ` (${metaEntries.length})` : ''}
                          </span>
                        </>
                      )}
                    </button>

                    {isExpanded && (
                      <div
                        data-testid={`audit-details-${item.id}`}
                        className="mt-1.5 rounded-xl border p-3 space-y-2 text-[11px] min-w-0"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--border-default)' }}>
                          <span>Raw Action</span>
                          <code className="font-mono break-all" style={{ color: 'var(--text-primary)' }}>
                            {item.action}
                          </code>
                        </div>
                        {item.targetId && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--border-default)' }}>
                            <span>Target ID</span>
                            <code className="font-mono break-all" style={{ color: 'var(--text-primary)' }}>
                              {item.targetId}
                            </code>
                          </div>
                        )}
                        {metaEntries.length === 0 ? (
                          <p style={{ color: 'var(--text-muted)' }}>No additional redacted metadata.</p>
                        ) : (
                          <dl className="space-y-1.5">
                            {metaEntries.map(([key, val]) => (
                              <div
                                key={key}
                                className="flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-3 min-w-0"
                              >
                                <dt className="font-mono shrink-0" style={{ color: 'var(--text-muted)' }}>
                                  {key}
                                </dt>
                                <dd
                                  className="font-mono break-all sm:text-right min-w-0"
                                  style={{ color: 'var(--text-primary)' }}
                                >
                                  {formatMetadataValue(val)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {data && data.totalPages > 1 && (
          <div
            className="px-4 py-3 border-t flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
          >
            <span className="tabular-nums">
              Page {data.page} of {data.totalPages} ({data.total} entries)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-[44px] px-3.5 rounded-xl border disabled:opacity-40"
                style={{ borderColor: 'var(--border-default)' }}
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-[44px] px-3.5 rounded-xl border disabled:opacity-40"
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
