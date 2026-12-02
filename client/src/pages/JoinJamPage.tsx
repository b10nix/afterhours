/**
 * Deep-Link Jam Invite Join Page (/join/:inviteCode)
 * Handles invite links cleanly: authenticates if needed, joins private 2-person Jam,
 * and redirects to /jam/:id.
 */

import { useEffect, useState, FC } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, Loader2, LogIn } from 'lucide-react';
import { roomsApi } from '../api/rooms.api';
import { playbackService } from '../services/playback.service';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';

export const JoinJamPage: FC = () => {
  const { inviteCode } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: isAuthLoading } = useAuthStore();
  const { openModal, showToast } = useUiStore();

  const [error, setError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);

  useEffect(() => {
    if (!inviteCode) {
      setError('Missing Jam invite code.');
      return;
    }

    if (isAuthLoading) return;

    if (!isAuthenticated) {
      openModal('telegram-login');
      return;
    }

    let cancelled = false;
    setIsJoining(true);
    setError(null);

    roomsApi
      .joinByInvite(inviteCode)
      .then(async (jam) => {
        if (cancelled) return;
        await playbackService.hydrateJoinedJam(jam);
        if (cancelled) return;
        showToast(`Joined "${jam.title}"`, 'success');
        navigate(`/jam/${jam.id}`, { replace: true });
      })
      .catch((err: any) => {
        if (cancelled) return;
        const msg =
          err?.response?.data?.message ||
          err?.message ||
          'This Jam invite is invalid, expired, or full.';
        setError(Array.isArray(msg) ? msg[0] : msg);
      })
      .finally(() => {
        if (!cancelled) setIsJoining(false);
      });

    return () => {
      cancelled = true;
    };
  }, [inviteCode, isAuthenticated, isAuthLoading, navigate, openModal, showToast]);

  if (!isAuthenticated && !isAuthLoading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full theme-card p-6 text-center flex flex-col items-center gap-4">
          <div
            className="w-11 h-11 rounded-full flex items-center justify-center"
            style={{ backgroundColor: 'var(--jam-soft)', color: 'var(--jam-indicator)' }}
          >
            <LogIn className="w-5 h-5" />
          </div>
          <h2
            className="text-lg font-bold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            Sign in to join this Jam
          </h2>
          <p className="text-sm font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
            Authenticate your account to accept this private Jam invite.
          </p>
          {inviteCode && (
            <div
              className="w-full px-3 py-2 rounded-xl text-xs font-mono"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Invite Code: <span style={{ color: 'var(--jam-indicator)' }}>{inviteCode}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => openModal('telegram-login')}
            className="w-full py-2.5 px-4 rounded-full font-bold text-sm theme-btn-primary"
          >
            Sign In
          </button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full theme-card p-6 text-center flex flex-col items-center gap-4">
          <div
            className="w-11 h-11 rounded-full flex items-center justify-center"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            <AlertCircle className="w-5 h-5" />
          </div>
          <h2
            className="text-lg font-bold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            Unable to Join Jam
          </h2>
          <p className="text-sm font-editorial-serif leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {error}
          </p>
          <div className="flex flex-col sm:flex-row w-full gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => navigate('/jam', { replace: true })}
              className="flex-1 py-2.5 px-4 rounded-full font-semibold text-sm theme-btn-primary"
            >
              Go to Jam
            </button>
            <button
              type="button"
              onClick={() => navigate('/discover', { replace: true })}
              className="flex-1 py-2.5 px-4 rounded-full font-semibold text-sm"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: 'var(--border-width) solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Discover
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[70vh] flex items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="w-7 h-7 animate-spin" style={{ color: 'var(--accent)' }} />
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {isJoining ? 'Joining private Jam...' : 'Preparing Jam invite...'}
        </span>
        {inviteCode && (
          <span
            className="px-3 py-1 rounded-full text-xs font-mono"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            Invite: {inviteCode}
          </span>
        )}
      </div>
    </div>
  );
};

export default JoinJamPage;
