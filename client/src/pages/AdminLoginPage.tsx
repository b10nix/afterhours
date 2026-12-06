import React, { FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { adminAuthApi } from '../api/admin-auth.api';

export const AdminLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [passwordConfigured, setPasswordConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // Check if already authenticated as Admin
        const me = await adminAuthApi.getMe().catch(() => null);
        if (!active) return;
        if (me?.authenticated) {
          navigate('/admin', { replace: true });
          return;
        }
        const status = await adminAuthApi.getStatus().catch(() => null);
        if (!active) return;
        setPasswordConfigured(status ? status.passwordConfigured : null);
      } finally {
        if (active) setCheckingSession(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [navigate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await adminAuthApi.login(password);
      setPassword('');
      navigate('/admin', { replace: true });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Authentication failed. Check your password and try again.';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingSession) {
    return (
      <div
        data-testid="admin-login-loading"
        className="max-w-md mx-auto py-16 flex flex-col items-center gap-3 text-center"
      >
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          Checking Admin session...
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="admin-login-page"
      className="max-w-md mx-auto my-8 sm:my-12 theme-card p-6 space-y-5"
    >
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate('/jam')}
          data-testid="admin-login-back-btn"
          className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline"
          style={{ color: 'var(--text-secondary)' }}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Twin
        </button>
        <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent)' }} />
      </div>

      <div className="space-y-1.5">
        <h1
          className="text-xl font-bold font-editorial-display"
          style={{ color: 'var(--text-primary)' }}
        >
          Admin Web Login
        </h1>
        <p className="text-xs font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
          Enter the dedicated Admin password to establish a secure browser session.
        </p>
      </div>

      {passwordConfigured === false && (
        <div
          data-testid="admin-login-not-configured"
          className="rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <span>
            Web Admin password has not been initialized yet. Sign in via an authorized Telegram
            Admin account first and configure it under Admin → Security.
          </span>
        </div>
      )}

      {error && (
        <div
          data-testid="admin-login-error"
          className="rounded-xl border px-3.5 py-2.5 text-xs flex items-center gap-2"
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

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="admin-password-input"
            className="block text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            Admin Password
          </label>
          <div className="relative">
            <Lock
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              id="admin-password-input"
              data-testid="admin-password-input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter Admin password"
              className="w-full rounded-xl border pl-9 pr-10 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              data-testid="admin-password-toggle"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 opacity-70 hover:opacity-100"
              style={{ color: 'var(--text-secondary)' }}
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={!password || submitting}
          data-testid="admin-login-submit"
          className="w-full py-2.5 rounded-xl text-xs font-semibold theme-btn-primary flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{submitting ? 'Signing in...' : 'Sign In to Admin Panel'}</span>
        </button>
      </form>
    </div>
  );
};

export default AdminLoginPage;
