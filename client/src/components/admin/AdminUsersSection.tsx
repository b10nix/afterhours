import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  Shield,
  User as UserIcon,
  Users,
} from 'lucide-react';
import {
  adminUsersApi,
  AdminUserDetailDto,
  AdminUserListItemDto,
} from '../../api/admin-users.api';
import { useUiStore } from '../../stores/ui.store';
import type { AdminSectionProps } from './admin-navigation';

export const AdminUsersSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [users, setUsers] = useState<AdminUserListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'user' | 'admin'>('all');

  const [selectedUser, setSelectedUser] = useState<AdminUserDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [suspendReason, setSuspendReason] = useState('');
  const [reactivateNote, setReactivateNote] = useState('');
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const res = await adminUsersApi.listUsers({
        search: search.trim() || undefined,
        status: statusFilter,
        role: roleFilter,
        page,
        limit: 20,
      });
      setUsers(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load user directory';
      addToast({ type: 'error', message: msg });
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, roleFilter, page, addToast, onRefreshStateChange]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadUsers();
    }
  }, [refreshToken, loadUsers]);

  const openDetail = useCallback(
    async (userId: string) => {
      setDetailLoading(true);
      try {
        const detail = await adminUsersApi.getUserDetail(userId);
        setSelectedUser(detail);
        setSuspendReason('');
        setReactivateNote('');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to load user details';
        addToast({ type: 'error', message: msg });
      } finally {
        setDetailLoading(false);
      }
    },
    [addToast],
  );

  const handleSuspend = async () => {
    if (!selectedUser) return;
    const reason = suspendReason.trim();
    if (reason.length < 3) {
      addToast({ type: 'error', message: 'Please provide a suspension reason (at least 3 characters).' });
      return;
    }
    setActionBusy(true);
    try {
      const updated = await adminUsersApi.suspendUser(selectedUser.id, reason);
      setSelectedUser(updated);
      setSuspendReason('');
      addToast({ type: 'success', message: 'User suspended and active sessions revoked.' });
      await loadUsers();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to suspend user';
      addToast({ type: 'error', message: msg });
    } finally {
      setActionBusy(false);
    }
  };

  const handleReactivate = async () => {
    if (!selectedUser) return;
    setActionBusy(true);
    try {
      const updated = await adminUsersApi.reactivateUser(
        selectedUser.id,
        reactivateNote.trim() || undefined,
      );
      setSelectedUser(updated);
      setReactivateNote('');
      addToast({ type: 'success', message: 'User account reactivated.' });
      await loadUsers();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to reactivate user';
      addToast({ type: 'error', message: msg });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeSessions = async () => {
    if (!selectedUser) return;
    setActionBusy(true);
    try {
      const res = await adminUsersApi.revokeSessions(selectedUser.id);
      addToast({
        type: 'success',
        message: `Revoked ${res.revokedSessions} session(s) and closed ${res.disconnectedWs} WebSocket(s).`,
      });
      await openDetail(selectedUser.id);
      await loadUsers();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to revoke sessions';
      addToast({ type: 'error', message: msg });
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-users-section">
      <div className="theme-card p-4 space-y-4 min-w-0">
        {!hideSectionHeader && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Users className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              <div>
                <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Public User Directory
                </h2>
                <p className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {total} total registered account{total === 1 ? '' : 's'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void loadUsers()}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold border"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                borderColor: 'var(--border-default)',
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        )}

        {hideSectionHeader && (
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span className="font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              User Directory
            </span>
            <span className="tabular-nums">{total} registered account{total === 1 ? '' : 's'}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
          <div className="relative min-w-0">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              data-testid="admin-users-search"
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search username, ID, Telegram..."
              className="w-full min-w-0 min-h-[44px] pl-9 pr-3 py-2 rounded-xl text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
            />
          </div>

          <select
            data-testid="admin-users-status-filter"
            aria-label="Filter users by status"
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
            }}
            className="w-full min-w-0 min-h-[44px] px-3 py-2 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="suspended">Suspended Only</option>
          </select>

          <select
            data-testid="admin-users-role-filter"
            aria-label="Filter users by role"
            value={roleFilter}
            onChange={(e) => {
              setPage(1);
              setRoleFilter(e.target.value as 'all' | 'user' | 'admin');
            }}
            className="w-full min-w-0 min-h-[44px] px-3 py-2 rounded-xl text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
            }}
          >
            <option value="all">All Roles</option>
            <option value="user">Public Users</option>
            <option value="admin">Administrators</option>
          </select>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
          </div>
        ) : users.length === 0 ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No matching users found.
          </div>
        ) : (
          <>
            {/* Mobile Stacked User Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {users.map((u) => (
                <div
                  key={`card-${u.id}`}
                  data-testid={`admin-user-card-${u.id}`}
                  className="py-3 space-y-2 text-xs min-w-0"
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {u.profile.displayName || u.profile.username || 'Unnamed User'}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        @{u.profile.username || 'no_username'} · TG {u.telegramUserId || '—'}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`admin-user-inspect-mobile-${u.id}`}
                      onClick={() => void openDetail(u.id)}
                      className="min-h-[40px] px-3 rounded-xl text-xs font-semibold border shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        borderColor: 'var(--border-default)',
                      }}
                    >
                      Manage
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold"
                      style={{
                        backgroundColor: u.globalRole === 'admin' ? 'rgba(99, 102, 241, 0.16)' : 'var(--bg-surface)',
                        color: u.globalRole === 'admin' ? '#818cf8' : 'var(--text-secondary)',
                      }}
                    >
                      {u.globalRole}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold"
                      style={{
                        backgroundColor: u.isSuspended ? 'rgba(239, 68, 68, 0.16)' : 'rgba(16, 185, 129, 0.16)',
                        color: u.isSuspended ? '#f87171' : '#34d399',
                      }}
                    >
                      {u.isSuspended ? 'Suspended' : 'Active'}
                    </span>
                    <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {u.activeSessionsCount} sessions
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-default)' }}>
                    <th className="py-2 pr-3 font-semibold">User</th>
                    <th className="py-2 pr-3 font-semibold">Telegram ID</th>
                    <th className="py-2 pr-3 font-semibold">Role</th>
                    <th className="py-2 pr-3 font-semibold">Status</th>
                    <th className="py-2 pr-3 font-semibold">Active Sessions</th>
                    <th className="py-2 pr-3 font-semibold">Joined</th>
                    <th className="py-2 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr
                      key={u.id}
                      data-testid={`admin-user-row-${u.id}`}
                      style={{ borderBottom: '1px solid var(--border-default)' }}
                    >
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {u.profile.displayName || u.profile.username || 'Unnamed User'}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          @{u.profile.username || 'no_username'} · {u.id.slice(0, 8)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {u.telegramUserId || '—'}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: u.globalRole === 'admin' ? 'rgba(99, 102, 241, 0.16)' : 'var(--bg-surface)',
                            color: u.globalRole === 'admin' ? '#818cf8' : 'var(--text-secondary)',
                          }}
                        >
                          {u.globalRole === 'admin' ? <Shield className="w-3 h-3" /> : <UserIcon className="w-3 h-3" />}
                          {u.globalRole}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: u.isSuspended ? 'rgba(239, 68, 68, 0.16)' : 'rgba(16, 185, 129, 0.16)',
                            color: u.isSuspended ? '#f87171' : '#34d399',
                          }}
                        >
                          {u.isSuspended ? <Ban className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                          {u.isSuspended ? 'Suspended' : 'Active'}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        {u.activeSessionsCount}
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {new Date(u.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          data-testid={`admin-user-inspect-${u.id}`}
                          onClick={() => void openDetail(u.id)}
                          className="min-h-[36px] px-3 py-1 rounded-lg text-[11px] font-semibold border"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                            borderColor: 'var(--border-default)',
                          }}
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded-lg disabled:opacity-40"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded-lg disabled:opacity-40"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {(detailLoading || selectedUser) && (
        <div
          className="rounded-2xl p-5 space-y-4"
          data-testid="admin-user-detail-panel"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
          }}
        >
          {detailLoading || !selectedUser ? (
            <div className="py-6 flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                    {selectedUser.profile.displayName || selectedUser.profile.username || selectedUser.id}
                  </h3>
                  <p className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                    ID: {selectedUser.id} · @{selectedUser.profile.username || 'none'} · TG:{' '}
                    {selectedUser.telegramUserId || 'N/A'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedUser(null)}
                  className="text-xs px-2.5 py-1 rounded-lg"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  Close
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>Playlists</div>
                  <div className="text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {selectedUser.stats.playlistsCount}
                  </div>
                </div>
                <div className="p-3 rounded-xl" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>Owned Rooms</div>
                  <div className="text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {selectedUser.stats.roomsOwnedCount}
                  </div>
                </div>
                <div className="p-3 rounded-xl" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>Active Sessions</div>
                  <div className="text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {selectedUser.stats.activeSessionsCount}
                  </div>
                </div>
              </div>

              {selectedUser.isSuspended && (
                <div
                  className="p-3 rounded-xl text-xs"
                  style={{
                    backgroundColor: 'rgba(239, 68, 68, 0.12)',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    color: '#fca5a5',
                  }}
                >
                  <strong>Suspended:</strong> {selectedUser.suspensionReason || 'No reason recorded'}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {!selectedUser.isSuspended ? (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      Suspend Account (requires reason)
                    </label>
                    <input
                      type="text"
                      data-testid="admin-user-suspend-reason"
                      value={suspendReason}
                      onChange={(e) => setSuspendReason(e.target.value)}
                      placeholder="Reason for suspension..."
                      className="w-full px-3 py-2 rounded-xl text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-default)',
                      }}
                    />
                    <button
                      type="button"
                      data-testid="admin-user-suspend-btn"
                      disabled={actionBusy || selectedUser.globalRole === 'admin'}
                      onClick={() => void handleSuspend()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold disabled:opacity-40"
                      style={{ backgroundColor: '#dc2626', color: '#fff' }}
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Suspend User
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      Reactivate Account (optional note)
                    </label>
                    <input
                      type="text"
                      data-testid="admin-user-reactivate-note"
                      value={reactivateNote}
                      onChange={(e) => setReactivateNote(e.target.value)}
                      placeholder="Optional reactivation note..."
                      className="w-full px-3 py-2 rounded-xl text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-default)',
                      }}
                    />
                    <button
                      type="button"
                      data-testid="admin-user-reactivate-btn"
                      disabled={actionBusy}
                      onClick={() => void handleReactivate()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold disabled:opacity-40"
                      style={{ backgroundColor: '#059669', color: '#fff' }}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Reactivate User
                    </button>
                  </div>
                )}

                <div className="space-y-2 flex flex-col justify-end">
                  <button
                    type="button"
                    data-testid="admin-user-revoke-sessions-btn"
                    disabled={actionBusy}
                    onClick={() => void handleRevokeSessions()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-default)',
                    }}
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Revoke All Active Sessions &amp; Disconnect WS
                  </button>
                </div>
              </div>

              {selectedUser.sessions.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
                    Recent Sessions (Sanitized)
                  </h4>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto text-[11px]">
                    {selectedUser.sessions.map((s) => (
                      <div
                        key={s.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                          {s.id.slice(0, 8)} · {s.ipAddress || 'unknown IP'}
                        </span>
                        <span style={{ color: s.isRevoked ? '#f87171' : '#34d399' }}>
                          {s.isRevoked ? 'Revoked' : 'Active'} · Exp {new Date(s.expiresAt).toLocaleDateString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
