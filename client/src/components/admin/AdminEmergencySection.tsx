import React, { useCallback, useEffect, useRef, useState } from 'react';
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

export const AdminEmergencySection: React.FC = () => {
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

  const loadSwitches = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminOpsApi.getSwitches();
      if (reqId !== reqRef.current) return;
      setSwitches(res);
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load emergency switches');
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSwitches();
    return () => {
      reqRef.current++;
    };
  }, [loadSwitches]);

  const handleConfirmToggle = async () => {
    if (!pendingToggle || saving) return;
    setSaving(true);
    setError(null);
    try {
      const reason = reasonDraft.trim() || undefined;
      if (pendingToggle.kind === 'vault-only') {
        const updated = await adminOpsApi.setVaultOnlyMode(
          pendingToggle.nextEnabled,
          reason,
        );
        setSwitches((prev) => (prev ? { ...prev, vaultOnlyMode: updated } : prev));
        addToast({
          type: 'success',
          message: `Vault-Only Mode ${updated.enabled ? 'ENABLED' : 'DISABLED'}`,
        });
      } else {
        const updated = await adminOpsApi.setMaintenanceMode(
          pendingToggle.nextEnabled,
          reason,
        );
        setSwitches((prev) => (prev ? { ...prev, maintenanceMode: updated } : prev));
        addToast({
          type: 'success',
          message: `Maintenance Mode ${updated.enabled ? 'ENABLED' : 'DISABLED'}`,
        });
      }
      setReasonDraft('');
      setPendingToggle(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update operational switch');
      setPendingToggle(null);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !switches) {
    return (
      <div className="theme-card p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
        <Loader2 className="w-4 h-4 animate-spin" /> Loading emergency controls...
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="admin-emergency-section">
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <ShieldAlert className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Emergency Operational Controls
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Durable server-enforced switches persisted in PostgreSQL with full audit logging.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSwitches()}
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Vault-Only Mode */}
        <div className="theme-card p-5 space-y-3" data-testid="switch-card-vault-only">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Vault-Only Mode
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                switches?.vaultOnlyMode.enabled
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
              }`}
            >
              {switches?.vaultOnlyMode.enabled ? 'ACTIVE' : 'Inactive'}
            </span>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Blocks new YouTube &amp; SoundCloud extraction and new external Hot Cache downloads.
            Existing Telegram Vault playback, already-cached Hot Cache entries, and ongoing streams
            continue uninterrupted.
          </p>
          {switches?.vaultOnlyMode.reason && (
            <div className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
              Reason: {switches.vaultOnlyMode.reason}
            </div>
          )}
          <div className="pt-1">
            <button
              type="button"
              onClick={() =>
                setPendingToggle({
                  kind: 'vault-only',
                  nextEnabled: !switches?.vaultOnlyMode.enabled,
                })
              }
              data-testid="toggle-vault-only-btn"
              className="px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border"
              style={
                switches?.vaultOnlyMode.enabled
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
              {switches?.vaultOnlyMode.enabled ? 'Disable Vault-Only Mode' : 'Enable Vault-Only Mode'}
            </button>
          </div>
        </div>

        {/* Maintenance Mode */}
        <div className="theme-card p-5 space-y-3" data-testid="switch-card-maintenance">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Maintenance Mode
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                switches?.maintenanceMode.enabled
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
              }`}
            >
              {switches?.maintenanceMode.enabled ? 'ACTIVE' : 'Inactive'}
            </span>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Persists the platform maintenance flag (`operations.maintenance_mode`). Admin access
            and `/api/health` remain available.
          </p>
          {switches?.maintenanceMode.reason && (
            <div className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
              Reason: {switches.maintenanceMode.reason}
            </div>
          )}
          <div className="pt-1">
            <button
              type="button"
              onClick={() =>
                setPendingToggle({
                  kind: 'maintenance',
                  nextEnabled: !switches?.maintenanceMode.enabled,
                })
              }
              data-testid="toggle-maintenance-btn"
              className="px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border"
              style={
                switches?.maintenanceMode.enabled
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
              {switches?.maintenanceMode.enabled
                ? 'Disable Maintenance Mode'
                : 'Enable Maintenance Mode'}
            </button>
          </div>
        </div>
      </div>

      {/* Optional Reason Input for Next Toggle */}
      <div className="theme-card p-4 space-y-2">
        <label className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          Audit Reason (optional, recorded with next switch toggle)
        </label>
        <input
          type="text"
          value={reasonDraft}
          onChange={(e) => setReasonDraft(e.target.value)}
          placeholder="e.g., Upstream YouTube 429 incident mitigation"
          data-testid="emergency-reason-input"
          className="w-full rounded-xl border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        />
      </div>

      <AdminConfirmDialog
        open={!!pendingToggle}
        title={
          pendingToggle?.kind === 'vault-only'
            ? `${pendingToggle.nextEnabled ? 'Enable' : 'Disable'} Vault-Only Mode`
            : `${pendingToggle?.nextEnabled ? 'Enable' : 'Disable'} Maintenance Mode`
        }
        description={
          pendingToggle?.kind === 'vault-only'
            ? 'Confirm toggling Vault-Only Mode? Existing Vault and cached Hot Cache playback will remain active.'
            : 'Confirm toggling Maintenance Mode? Admin and health endpoints remain accessible.'
        }
        details={reasonDraft.trim() ? `Audit reason: ${reasonDraft.trim()}` : undefined}
        confirmLabel="Confirm Toggle"
        destructive={!!pendingToggle?.nextEnabled}
        isSubmitting={saving}
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => setPendingToggle(null)}
      />
    </div>
  );
};
