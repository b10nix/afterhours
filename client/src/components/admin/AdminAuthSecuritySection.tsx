import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  adminAuthApi,
  AdminAuthMeDto,
  AdminWebSessionItemDto,
} from '../../api/admin-auth.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import type { AdminSectionProps } from './admin-navigation';

export const AdminAuthSecuritySection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const [me, setMe] = useState<AdminAuthMeDto | null>(null);
  const [sessions, setSessions] = useState<AdminWebSessionItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Bootstrap / Change password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const reqRef = useRef(0);
  const inFlightRef = useRef(false);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadAll = useCallback(async (force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const [meRes, sessionsRes] = await Promise.all([
        adminAuthApi.getMe(),
        adminAuthApi.listSessions(),
      ]);
      if (reqId !== reqRef.current) return;
      setMe(meRes);
      setSessions(sessionsRes.sessions || []);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load Admin security state');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      inFlightRef.current = false;
      if (reqId === reqRef.current) setLoading(false);
    }
  }, [onRefreshStateChange]);

  useEffect(() => {
    void loadAll(true);
    return () => {
      reqRef.current++;
    };
  }, [loadAll]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadAll(true);
    }
  }, [refreshToken, loadAll]);

  const handleBootstrap = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await adminAuthApi.bootstrap(newPassword, confirmPassword);
      setNewPassword('');
      setConfirmPassword('');
      addToast({ type: 'success', message: 'Web Admin password initialized securely' });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password bootstrap failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await adminAuthApi.changePassword(currentPassword, newPassword, confirmPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      addToast({
        type: 'success',
        message: 'Admin password changed. All web sessions revoked; please sign in again.',
      });
      navigate('/admin/login', { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeOthers = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminAuthApi.revokeOtherSessions();
      addToast({
        type: 'success',
        message: `Revoked ${res.revokedCount} other Admin web session(s)`,
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke sessions');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await adminAuthApi.logout();
      setLogoutConfirmOpen(false);
      addToast({ type: 'success', message: 'Signed out of Admin web session' });
      navigate('/admin/login', { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Logout failed');
      setLogoutConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-auth-security-section">
      {/* Header / Web Session Status */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h2 className="text-sm font-sans font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <KeyRound className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <span>Admin Authentication &amp; Web Sessions</span>
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Authenticated via:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>
              {me?.authMethod === 'web_admin' ? 'Browser Web Admin' : 'Telegram Admin'}
            </strong>
            {me?.sessionId ? ` · Session ${me.sessionId.slice(0, 8)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!hideSectionHeader && (
            <button
              type="button"
              onClick={() => void loadAll(true)}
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
          {me?.authMethod === 'web_admin' && (
            <button
              type="button"
              onClick={() => setLogoutConfirmOpen(true)}
              data-testid="admin-logout-btn"
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger)',
                color: 'var(--danger)',
              }}
            >
              <LogOut className="w-3.5 h-3.5" />
              Logout
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          data-testid="admin-security-error"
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

      {/* Password Setup or Change */}
      <div className="theme-card p-5 space-y-4">
        {loading && !me ? (
          <div className="text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading security configuration...
          </div>
        ) : me && !me.passwordConfigured ? (
          <form onSubmit={(e) => void handleBootstrap(e)} className="space-y-3" data-testid="admin-bootstrap-form">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                Initialize Browser Web Admin Password
              </h3>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              No browser Admin password is configured yet. Set a strong password (minimum 12
              characters) to enable browser login via the `BENTENNYSON` Jam invite trigger.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 12 chars)"
                data-testid="bootstrap-password-input"
                className="rounded-xl border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm password"
                data-testid="bootstrap-confirm-input"
                className="rounded-xl border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !newPassword || !confirmPassword}
                data-testid="bootstrap-submit-btn"
                className="px-4 py-2 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
              >
                {submitting ? 'Saving...' : 'Initialize Admin Password'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-3" data-testid="admin-change-password-form">
            <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Change Web Admin Password
            </h3>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Changing the password immediately revokes all active browser Admin sessions and
              requires a fresh login.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                data-testid="change-pw-current"
                className="rounded-xl border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 12 chars)"
                data-testid="change-pw-new"
                className="rounded-xl border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                data-testid="change-pw-confirm"
                className="rounded-xl border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
                data-testid="change-pw-submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
              >
                {submitting ? 'Updating...' : 'Change Password & Revoke Sessions'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Active Web Sessions */}
      <div className="theme-card overflow-hidden">
        <div className="p-4 border-b flex flex-wrap items-center justify-between gap-2 min-w-0" style={{ borderColor: 'var(--border-default)' }}>
          <h3 className="text-xs font-sans font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
            Active Web Admin Sessions ({sessions.length})
          </h3>
          {sessions.length > 0 && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleRevokeOthers()}
              data-testid="revoke-other-sessions-btn"
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              Revoke Other Sessions
            </button>
          )}
        </div>

        {sessions.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No active browser Admin web sessions.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Session Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {sessions.map((s) => (
                <div key={`card-${s.id}`} data-testid={`admin-session-card-${s.id}`} className="p-3.5 space-y-1.5 text-xs min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {s.id.slice(0, 8)}
                    </span>
                    {s.isCurrent && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                        Current
                      </span>
                    )}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    IP: <span className="font-mono">{s.ipAddress || '—'}</span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    <span>Seen: {s.lastSeenAt ? new Date(s.lastSeenAt).toLocaleString() : '—'}</span>
                    <span>Exp: {new Date(s.expiresAt).toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Session</th>
                    <th className="px-3 py-2.5 font-semibold">IP</th>
                    <th className="px-3 py-2.5 font-semibold">Last Seen</th>
                    <th className="px-4 py-2.5 font-semibold">Expires</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {sessions.map((s) => (
                    <tr key={s.id} data-testid={`admin-session-row-${s.id}`}>
                      <td className="px-4 py-3 font-mono text-[11px]" style={{ color: 'var(--text-primary)' }}>
                        {s.id.slice(0, 8)}
                        {s.isCurrent && (
                          <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-sans font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                            Current
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3" style={{ color: 'var(--text-secondary)' }}>
                        {s.ipAddress || '—'}
                      </td>
                      <td className="px-3 py-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {s.lastSeenAt ? new Date(s.lastSeenAt).toLocaleString() : '—'}
                      </td>
                      <td className="px-4 py-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {new Date(s.expiresAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <AdminConfirmDialog
        open={logoutConfirmOpen}
        title="Sign Out of Admin Panel"
        description="Revoke the current browser Admin web session and return to the Admin Login page?"
        confirmLabel="Sign Out"
        destructive
        isSubmitting={submitting}
        onConfirm={() => void handleLogout()}
        onCancel={() => setLogoutConfirmOpen(false)}
      />
    </div>
  );
};
