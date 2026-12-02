import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2, RefreshCw, Settings } from 'lucide-react';
import {
  adminOpsApi,
  OperationalSwitchesSnapshotDto,
  OperationsTelemetryDto,
} from '../../api/admin-ops.api';
import {
  adminStorageApi,
  StorageConfigResponseDto,
} from '../../api/admin-storage.api';
import { formatTargetLabel } from './AdminStorageDashboardSection';

interface AdminSystemSettingsSectionProps {
  onNavigateSection: (section: 'storage' | 'providers' | 'emergency' | 'hot-cache') => void;
}

export const AdminSystemSettingsSection: React.FC<AdminSystemSettingsSectionProps> = ({
  onNavigateSection,
}) => {
  const [storageCfg, setStorageCfg] = useState<StorageConfigResponseDto | null>(null);
  const [switches, setSwitches] = useState<OperationalSwitchesSnapshotDto | null>(null);
  const [telemetry, setTelemetry] = useState<OperationsTelemetryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const reqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    try {
      const [cfgRes, swRes, telRes] = await Promise.all([
        adminStorageApi.getConfig(),
        adminOpsApi.getSwitches(),
        adminOpsApi.getTelemetry(),
      ]);
      if (reqId !== reqRef.current) return;
      setStorageCfg(cfgRes);
      setSwitches(swRes);
      setTelemetry(telRes);
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      reqRef.current++;
    };
  }, [loadAll]);

  return (
    <div className="space-y-5" data-testid="admin-system-settings-section">
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <Settings className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            System Operations Settings
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Central view of durable platform configuration and read-only runtime info. Secrets and
            environment credentials are never exposed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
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

      {loading && !storageCfg ? (
        <div className="theme-card p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
          <Loader2 className="w-4 h-4 animate-spin" /> Loading system settings...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Storage Policy */}
          <div className="theme-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Editable: Storage Policy
              </h3>
              <button
                type="button"
                onClick={() => onNavigateSection('storage')}
                className="text-xs font-semibold flex items-center gap-1 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Edit <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex justify-between">
                <span>Vault Target</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {formatTargetLabel(storageCfg?.policy.vaultTarget)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Hot Cache Target</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {formatTargetLabel(storageCfg?.policy.hotCacheTarget)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Revision</span>
                <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                  v{storageCfg?.version ?? 0}
                </span>
              </div>
            </div>
          </div>

          {/* Emergency Switches */}
          <div className="theme-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Editable: Operational Switches
              </h3>
              <button
                type="button"
                onClick={() => onNavigateSection('emergency')}
                className="text-xs font-semibold flex items-center gap-1 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Manage <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex justify-between">
                <span>Vault-Only Mode</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {switches?.vaultOnlyMode.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Maintenance Mode</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {switches?.maintenanceMode.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
            </div>
          </div>

          {/* Providers & Search Architecture */}
          <div className="theme-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Read-Only: Provider Priority
              </h3>
              <button
                type="button"
                onClick={() => onNavigateSection('providers')}
                className="text-xs font-semibold flex items-center gap-1 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Cookies &amp; Health <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex justify-between">
                <span>Primary Search</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  SoundCloud
                </span>
              </div>
              <div className="flex justify-between">
                <span>Secondary / Fallback</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  YouTube (with bgutil-pot)
                </span>
              </div>
            </div>
          </div>

          {/* Read-Only Runtime */}
          <div className="theme-card p-5 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
              Read-Only: Runtime Environment
            </h3>
            <div className="text-xs space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
              <div className="flex justify-between">
                <span>Node.js Version</span>
                <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                  {telemetry?.process.nodeVersion || '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Host Platform</span>
                <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                  {telemetry ? `${telemetry.host.platform}/${telemetry.host.arch}` : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Cgroup Telemetry</span>
                <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                  {telemetry?.containerCgroup.available
                    ? telemetry.containerCgroup.version
                    : 'Unavailable'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
