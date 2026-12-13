/**
 * ProfilePage Component
 * Clean, consumer-grade listener identity, compact 3-column horizontal theme switcher,
 * deduplicated genre vibes, and grouped account navigation.
 */

import { useState, useMemo, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Settings,
  LogIn,
  User,
  ShieldCheck,
  ChevronRight,
  Check,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import { useThemeStore, type AppTheme } from '../stores/theme.store';
import { Avatar } from '../components/common/Avatar';
import { SettingsSheet, dedupeGenres } from './SettingsPage';

const COMPACT_THEMES: {
  id: AppTheme;
  label: string;
  swatchBg: string;
  dotColor: string;
  inkColor: string;
}[] = [
  {
    id: 'editorial-paper',
    label: 'Paper',
    swatchBg: '#F4F1EA',
    dotColor: '#C86D51',
    inkColor: '#1D1C1A',
  },
  {
    id: 'editorial-midnight',
    label: 'Midnight',
    swatchBg: '#1B1A17',
    dotColor: '#DF7F60',
    inkColor: '#F2EEE5',
  },
  {
    id: 'minimal-dark',
    label: 'Minimal',
    swatchBg: '#0A0A0A',
    dotColor: '#22C55E',
    inkColor: '#FFFFFF',
  },
];

function formatMemberSince(isoDate?: string): string {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export const ProfilePage: FC = () => {
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuthStore();
  const { openModal } = useUiStore();
  const { theme, setTheme } = useThemeStore();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const favoriteGenres = useMemo(
    () => dedupeGenres(user?.profile?.favoriteGenres || []).slice(0, 5),
    [user?.profile?.favoriteGenres],
  );

  const visibilityLabel =
    user?.profile?.currentlyListeningVisibility === 'public' ? 'Public' : 'Private';

  const joinedLabel = formatMemberSince(user?.createdAt);

  return (
    <div className="max-w-xl mx-auto space-y-6 pb-4 animate-in fade-in duration-200 min-w-0">
      {/* Compact Editorial Identity Header */}
      {isAuthenticated && user ? (
        <section
          data-testid="profile-identity-header"
          className="pb-5 border-b space-y-4 min-w-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <Avatar
                src={user.profile?.avatarUrl}
                name={user.profile?.displayName || user.profile?.username || 'User'}
                size="lg"
                statusIndicator="online"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1
                    className="text-xl font-bold font-editorial-display tracking-tight truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {user.profile?.displayName || user.profile?.username || 'Listener'}
                  </h1>
                  {user.globalRole === 'admin' && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide shrink-0"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      Admin
                    </span>
                  )}
                </div>
                <p className="text-xs font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  @{user.profile?.username || 'anonymous'}
                </p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                  {visibilityLabel}
                  {joinedLabel ? ` · Joined ${joinedLabel}` : ''}
                </p>
              </div>
            </div>
          </div>

          {user.profile?.bio && (
            <p
              className="text-sm font-editorial-serif leading-relaxed line-clamp-2"
              style={{ color: 'var(--text-secondary)' }}
            >
              {user.profile.bio}
            </p>
          )}

          {favoriteGenres.length > 0 && (
            <div
              data-testid="profile-genres-list"
              className="flex flex-wrap gap-1.5"
            >
              {favoriteGenres.map((genre) => (
                <span
                  key={genre}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {genre}
                </span>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section
          className="pb-5 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3.5">
            <div
              className="w-14 h-14 rounded-full flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-muted)',
              }}
            >
              <User className="w-6 h-6" />
            </div>
            <div>
              <h1
                className="text-lg font-bold font-editorial-display"
                style={{ color: 'var(--text-primary)' }}
              >
                Guest Listener
              </h1>
              <p className="text-xs font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                Connect Telegram to save playlists and join Twins.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openModal('telegram-login')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          </div>
        </section>
      )}

      {/* Compact 3-Column Horizontal Appearance Switcher */}
      <section className="space-y-2.5">
        <h2
          className="text-[11px] font-semibold uppercase tracking-[0.12em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Appearance
        </h2>
        <div
          data-testid="profile-theme-grid"
          className="grid grid-cols-3 gap-2.5"
        >
          {COMPACT_THEMES.map((item) => {
            const isSelected = theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`profile-theme-${item.id}`}
                onClick={() => setTheme(item.id)}
                aria-pressed={isSelected}
                className="flex items-center justify-between gap-1.5 px-2.5 py-2.5 rounded-xl transition-all active:scale-[0.98]"
                style={{
                  backgroundColor: item.swatchBg,
                  color: item.inkColor,
                  border: isSelected
                    ? '1.5px solid var(--accent)'
                    : '1px solid var(--border-default)',
                }}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: item.dotColor }}
                  />
                  <span className="text-xs font-semibold truncate">{item.label}</span>
                </div>
                {isSelected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: item.dotColor }} />}
              </button>
            );
          })}
        </div>
      </section>

      {/* Clean Grouped Account Navigation */}
      <section className="space-y-2.5">
        <h2
          className="text-[11px] font-semibold uppercase tracking-[0.12em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Account
        </h2>
        <div
          className="rounded-xl divide-y overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            data-testid="profile-privacy-row"
            onClick={() => setIsSettingsOpen(true)}
            className="w-full flex items-center justify-between px-4 py-3.5 text-left hover:bg-[var(--bg-active)] transition-colors"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Settings className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Settings &amp; Privacy
              </span>
            </div>
            <ChevronRight className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
          </button>

          {user?.globalRole === 'admin' && (
            <button
              type="button"
              data-testid="profile-admin-row"
              onClick={() => navigate('/admin')}
              className="w-full flex items-center justify-between px-4 py-3.5 text-left hover:bg-[var(--bg-active)] transition-colors"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  Admin Console
                </span>
              </div>
              <ChevronRight className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
            </button>
          )}
        </div>
      </section>

      {/* Full-Screen Settings Sheet */}
      <SettingsSheet isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
};

export default ProfilePage;
