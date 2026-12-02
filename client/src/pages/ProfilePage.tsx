/**
 * ProfilePage Component
 * Clean, consumer-grade listener identity, compact 3-column horizontal theme switcher,
 * deduplicated genre vibes, and grouped utility shortcuts.
 */

import { useState, useMemo, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Settings,
  LogIn,
  User,
  Sliders,
  ShieldCheck,
  ChevronRight,
  Check,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import { useThemeStore, type AppTheme } from '../stores/theme.store';
import { useEqualizer } from '../hooks/use-equalizer';
import { Avatar } from '../components/common/Avatar';
import { EqDrawerModal } from '../components/player/EqDrawerModal';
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
  const { presets, activePresetId } = useEqualizer();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isEqOpen, setIsEqOpen] = useState(false);

  const activePresetName =
    presets.find((p) => p.id === activePresetId)?.name || 'Flat';

  const favoriteGenres = useMemo(
    () => dedupeGenres(user?.profile?.favoriteGenres || []).slice(0, 5),
    [user?.profile?.favoriteGenres],
  );

  const visibilityLabel =
    user?.profile?.currentlyListeningVisibility === 'private'
      ? 'Private'
      : user?.profile?.currentlyListeningVisibility === 'friends'
        ? 'Friends'
        : 'Public';

  const joinedLabel = formatMemberSince(user?.createdAt);

  return (
    <div className="max-w-xl mx-auto space-y-6 pb-40 animate-in fade-in duration-200 min-w-0">
      {/* Compact Editorial Identity Header */}
      {isAuthenticated && user ? (
        <section
          data-testid="profile-identity-header"
          className="pb-5 border-b border-dashed space-y-4 min-w-0"
          style={{ borderColor: 'var(--border-default)' }}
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

            <button
              type="button"
              data-testid="profile-settings-btn"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Open Settings"
              title="Settings"
              className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors hover:bg-[var(--bg-active)]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Settings className="w-4 h-4" />
            </button>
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
                    border: '1px solid var(--border-default)',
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
          className="pb-5 border-b border-dashed flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          style={{ borderColor: 'var(--border-default)' }}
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
                Connect Telegram to save playlists and join Jams.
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
            <button
              type="button"
              data-testid="profile-settings-btn"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Open Settings"
              className="w-9 h-9 rounded-full flex items-center justify-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Settings className="w-4 h-4" />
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
                className="flex items-center justify-between gap-1.5 px-2.5 py-2.5 rounded-2xl transition-all active:scale-[0.98]"
                style={{
                  backgroundColor: item.swatchBg,
                  color: item.inkColor,
                  border: isSelected
                    ? '2px solid var(--accent)'
                    : '1px solid var(--border-default)',
                  boxShadow: isSelected ? 'var(--pill-shadow)' : 'none',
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

      {/* Clean Grouped Utility List */}
      <section className="space-y-2.5">
        <h2
          className="text-[11px] font-semibold uppercase tracking-[0.12em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Audio &amp; Account
        </h2>
        <div
          className="rounded-2xl divide-y divide-dashed overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: 'var(--border-width) solid var(--border-default)',
            borderColor: 'var(--border-default)',
          }}
        >
          <button
            type="button"
            data-testid="profile-eq-row"
            onClick={() => setIsEqOpen(true)}
            className="w-full flex items-center justify-between px-4 py-3.5 text-left hover:bg-[var(--bg-active)] transition-colors"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Sliders className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Sound &amp; Equalizer
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {activePresetName}
              </span>
              <ChevronRight className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
            </div>
          </button>

          <button
            type="button"
            data-testid="profile-privacy-row"
            onClick={() => setIsSettingsOpen(true)}
            className="w-full flex items-center justify-between px-4 py-3.5 text-left hover:bg-[var(--bg-active)] transition-colors"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Settings className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Profile &amp; Privacy Settings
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
              style={{ borderColor: 'var(--border-default)' }}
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

      {/* Direct Equalizer Drawer (Portal z-[80] above MiniPlayer & BottomNav) */}
      <EqDrawerModal isOpen={isEqOpen} onClose={() => setIsEqOpen(false)} />
    </div>
  );
};

export default ProfilePage;
