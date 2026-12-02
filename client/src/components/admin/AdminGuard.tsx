import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Lock, ShieldAlert } from 'lucide-react';
import { adminAuthApi } from '../../api/admin-auth.api';
import { useAuthStore } from '../../stores/auth.store';
import { useUiStore } from '../../stores/ui.store';

interface AdminGuardProps {
  children: React.ReactNode;
}

/**
 * Protects /admin routes strictly after auth hydration completes.
 * Supports both Telegram Admin JWT sessions and Browser Web Admin cookie sessions.
 * Actual API enforcement lives on the server (JwtAuthGuard + RolesGuard('admin')).
 */
export const AdminGuard: React.FC<AdminGuardProps> = ({ children }) => {
  const navigate = useNavigate();
  const { user, isAuthenticated, initCompleted, isLoading } = useAuthStore();
  const { openModal } = useUiStore();
  const [webAdminChecked, setWebAdminChecked] = useState(false);
  const [webAdminAuthed, setWebAdminAuthed] = useState(false);

  const isTelegramAdmin = isAuthenticated && user?.globalRole === 'admin';

  useEffect(() => {
    if (!initCompleted || isLoading || isTelegramAdmin) {
      return;
    }

    let active = true;
    (async () => {
      try {
        const me = await adminAuthApi.getMe();
        if (!active) return;
        setWebAdminAuthed(Boolean(me?.authenticated));
      } catch {
        if (!active) return;
        setWebAdminAuthed(false);
      } finally {
        if (active) setWebAdminChecked(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [initCompleted, isLoading, isTelegramAdmin]);

  if (!initCompleted || isLoading || (!isTelegramAdmin && !webAdminChecked)) {
    return (
      <div
        data-testid="admin-auth-loading"
        className="max-w-xl mx-auto py-16 flex flex-col items-center justify-center gap-3 text-center"
      >
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
        <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
          Verifying session permissions...
        </p>
      </div>
    );
  }

  if (isTelegramAdmin || webAdminAuthed) {
    return <>{children}</>;
  }

  if (!isAuthenticated || !user) {
    return (
      <div
        data-testid="admin-auth-required"
        className="max-w-md mx-auto my-10 theme-card p-6 text-center space-y-4"
      >
        <div
          className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center border"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--accent)',
          }}
        >
          <Lock className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h1
            className="text-xl font-bold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            Sign In Required
          </h1>
          <p className="text-xs font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
            Authenticate with an authorized Admin account to access the Admin Dashboard.
          </p>
        </div>
        <div className="flex items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => openModal('telegram-login')}
            className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary"
          >
            Sign In
          </button>
          <button
            type="button"
            data-testid="admin-guard-web-login-btn"
            onClick={() => navigate('/admin/login')}
            className="px-4 py-2 rounded-full text-xs font-semibold border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Web Admin Login
          </button>
          <button
            type="button"
            onClick={() => navigate('/discover')}
            className="px-4 py-2 rounded-full text-xs font-semibold border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            Go to Discover
          </button>
        </div>
      </div>
    );
  }

  if (user.globalRole !== 'admin') {
    return (
      <div
        data-testid="admin-access-denied"
        className="max-w-md mx-auto my-10 theme-card p-6 text-center space-y-4"
      >
        <div
          className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center border"
          style={{
            backgroundColor: 'var(--danger-soft)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          <ShieldAlert className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h1
            className="text-xl font-bold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            Access Denied
          </h1>
          <p className="text-xs font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
            Administrator privileges are required to view this area.
          </p>
        </div>
        <button
          type="button"
          data-testid="admin-denied-back-btn"
          onClick={() => navigate('/discover', { replace: true })}
          className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary"
        >
          Return to Discover
        </button>
      </div>
    );
  }

  return <>{children}</>;
};
