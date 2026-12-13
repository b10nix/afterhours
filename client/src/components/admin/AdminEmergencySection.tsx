import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  adminOpsApi,
  OperationalSwitchesSnapshotDto,
} from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import type { AdminHealthStatus, AdminSectionProps } from './admin-navigation';

function formatTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString();
}

export const AdminEmergencySection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [switches, setSwitches] = useState<OperationalSwitchesSnapshotDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reasonDraft, setReasonDraft] = useState('');
  const [pendingToggle, setPendingToggle] = useState<{
    kind: 'vault-only' | 'maintenance';
    nextEnabled: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const reqRef = useRef(0);
  const inFlightRef = useRef(false);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadSwitches = useCallback(async (force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });

    try {
      const res = await adminOpsApi.getSwitches();
      if (reqId !== reqRef.current) return;
      setSwitches(res);
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load emergency controls');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      inFlightRef.current = false;
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, [onRefreshStateChange]);

  useEffect(() => {
    void loadSwitches(true);
    return () => {
      reqRef.current++;
    };
  }, [loadSwitches]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadSwitches(true);
    }
  }, [refreshToken, loadSwitches]);

  const derivedStatus: AdminHealthStatus = useMemo(() => {
    if (loading) return 'loading';
    if (error && !switches) return 'error';
    if (!switches) return 'unknown';
    if (error) return 'error';
    if (switches.vaultOnlyMode.enabled || switches.maintenanceMode.enabled) {
      return 'degraded';
    }
    return 'healthy';
  }, [loading, error, switches]);

  useEffect(() => {
    if (loading) return;
    onRefreshStateChange?.({
      loading: false,
      status: derivedStatus,
      statusLabel:
        derivedStatus === 'healthy'
          ? 'Nominal'
          : derivedStatus === 'degraded'
            ? 'Switch Active'
            : derivedStatus === 'error'
              ? 'Error'
              : 'Pending',
    });
  }, [loading, derivedStatus, onRefreshStateChange]);

  const handleConfirmToggle = async () => {
    if (!pendingToggle || saving) return;
    setSaving(true);
    setError(null);
    const reason = reasonDraft.trim() || undefined;
    try {
      if (pendingToggle.kind === 'vault-only') {
        const updated = await adminOpsApi.setVaultOnlyMode(
          pendingToggle.nextEnabled,
          reason,
        );
        setSwitches((prev) => (prev ? { ...prev, vaultOnlyMode: updated } : prev));
        addToast({
          type: 'success',
          message: `Vault-Only Playback ${updated.enabled ? 'enabled' : 'disabled'}`,
        });
      } else {
        const updated = await adminOpsApi.setMaintenanceMode(
          pendingToggle.nextEnabled,
          reason,
        );
        setSwitches((prev) => (prev ? { ...prev, maintenanceMode: updated } : prev));
        addToast({
          type: 'success',
          message: `Maintenance Flag ${updated.enabled ? 'enabled' : 'disabled'}`,
        });
      }
      setReasonDraft('');
      setPendingToggle(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update operational switch');
      setReasonDraft('');
      setPendingToggle(null);
      await loadSwitches(true);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !switches) {
    return (
      <div
        className="theme-card p-6 text-xs flex items-center gap-2"
        style={{ color: 'var(--text-secondary)' }}
      >
        <Loader2 className="w-4 h-4 animate-spin" /> Loading emergency controls...
      </div>
    );
  }

  const vaultEnabled = Boolean(switches?.vaultOnlyMode.enabled);
  const maintenanceEnabled = Boolean(switches?.maintenanceMode.enabled);

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-emergency-section">
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2
              className="text-sm font-sans font-semibold flex items-center gap-2"
              style={{ color: 'var(--text-primary)' }}
            >
              <ShieldAlert className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span>Emergency Controls</span>
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Persistent PostgreSQL switches with required confirmation and audit logging.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSwitches(true)}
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
          data-testid="emergency-error"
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

      {/* Compact Human-Readable Switch Rows */}
      <div className="theme-card divide-y min-w-0" style={{ borderColor: 'var(--border-default)' }}>
        {/* Row 1: Vault-Only Playback */}
        <div
          data-testid="switch-row-vault-only"
          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
        >
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                Vault-Only Playback
              </h3>
              <span
                data-testid="switch-status-vault-only"
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  vaultEnabled
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                }`}
              >
                {vaultEnabled ? 'Active' : 'Inactive'}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Restricts new external extraction and prioritizes Telegram Vault and already cached audio.
            </p>
            {(switches?.vaultOnlyMode.reason || switches?.vaultOnlyMode.updatedAt) && (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {switches?.vaultOnlyMode.reason ? `Reason: ${switches.vaultOnlyMode.reason}` : ''}
                {switches?.vaultOnlyMode.reason && switches?.vaultOnlyMode.updatedAt ? ' · ' : ''}
                {formatTimestamp(switches?.vaultOnlyMode.updatedAt)
                  ? `Updated ${formatTimestamp(switches?.vaultOnlyMode.updatedAt)}`
                  : ''}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setReasonDraft('');
              setPendingToggle({
                kind: 'vault-only',
                nextEnabled: !vaultEnabled,
              });
            }}
            data-testid="toggle-vault-only-btn"
            className="min-h-[44px] px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 border shrink-0"
            style={
              vaultEnabled
                ? {
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }
                : {
                    backgroundColor: 'var(--danger-soft)',
                    borderColor: 'var(--danger)',
                    color: 'var(--danger)',
                  }
            }
          >
            <Power className="w-3.5 h-3.5" />
            <span>{vaultEnabled ? 'Disable' : 'Enable'}</span>
          </button>
        </div>

        {/* Row 2: Maintenance Flag */}
        <div
          data-testid="switch-row-maintenance"
          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
        >
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                Maintenance Flag
              </h3>
              <span
                data-testid="switch-status-maintenance"
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  maintenanceEnabled
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                }`}
              >
                {maintenanceEnabled ? 'Active' : 'Inactive'}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Stores the platform maintenance state for administrative operations and visibility.
            </p>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Administrative state flag only — existing API routes and active streams continue normally.
            </p>
            {(switches?.maintenanceMode.reason || switches?.maintenanceMode.updatedAt) && (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {switches?.maintenanceMode.reason ? `Reason: ${switches.maintenanceMode.reason}` : ''}
                {switches?.maintenanceMode.reason && switches?.maintenanceMode.updatedAt ? ' · ' : ''}
                {formatTimestamp(switches?.maintenanceMode.updatedAt)
                  ? `Updated ${formatTimestamp(switches?.maintenanceMode.updatedAt)}`
                  : ''}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setReasonDraft('');
              setPendingToggle({
                kind: 'maintenance',
                nextEnabled: !maintenanceEnabled,
              });
            }}
            data-testid="toggle-maintenance-btn"
            className="min-h-[44px] px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 border shrink-0"
            style={
              maintenanceEnabled
                ? {
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }
                : {
                    backgroundColor: 'var(--danger-soft)',
                    borderColor: 'var(--danger)',
                    color: 'var(--danger)',
                  }
            }
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{maintenanceEnabled ? 'Disable' : 'Enable'}</span>
          </button>
        </div>
      </div>

      <AdminConfirmDialog
        open={!!pendingToggle}
        title={
          pendingToggle?.kind === 'vault-only'
            ? `${pendingToggle.nextEnabled ? 'Enable' : 'Disable'} Vault-Only Playback`
            : `${pendingToggle?.nextEnabled ? 'Enable' : 'Disable'} Maintenance Flag`
        }
        description={
          pendingToggle?.kind === 'vault-only'
            ? 'Restricts new external extraction and prioritizes Telegram Vault and already cached audio. Active cached/Vault streams remain uninterrupted.'
            : 'Updates the stored administrative maintenance flag for visibility and operations. This flag does not block API traffic or terminate ongoing playback.'
        }
        confirmLabel="Confirm Toggle"
        destructive={!!pendingToggle?.nextEnabled}
        isSubmitting={saving}
        showReasonInput
        reasonValue={reasonDraft}
        onReasonChange={setReasonDraft}
        reasonLabel="Audit Reason (optional)"
        reasonPlaceholder="e.g., Upstream provider rate-limit mitigation"
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => {
          setReasonDraft('');
          setPendingToggle(null);
        }}
      />
    </div>
  );
};
