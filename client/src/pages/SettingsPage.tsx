/**
 * SettingsPage & Full-Screen SettingsSheet (z-[80] Portal)
 * Unified sticky Save, segmented privacy control, deduplicated genres,
 * Beat Aura & Appearance preferences, and restrained Account section.
 */

import { useState, useEffect, useMemo, useRef, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  LogOut,
  Terminal,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ChevronRight,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import { useThemeStore, type AppTheme } from '../stores/theme.store';
import { profileApi } from '../api/profile.api';
import { overlayHistory } from '../services/overlay-history';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { PlaybackDiagnosticsCard } from '../components/settings/PlaybackDiagnosticsCard';

export const AVAILABLE_GENRES = [
  'Ambient',
  'Lo-Fi',
  'Synthwave',
  'R&B',
  'Electronic',
  'Indie Pop',
  'Post-Rock',
  'Nocturnal Jazz',
  'Neo-Soul',
  'Trip-Hop',
] as const;

const CANONICAL_GENRE_MAP = new Map<string, string>(
  AVAILABLE_GENRES.map((g) => [g.toLowerCase(), g]),
);

export function dedupeGenres(genres: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of genres) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      const canonical =
        CANONICAL_GENRE_MAP.get(key) ||
        trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
      seen.set(key, canonical);
    }
  }
  return Array.from(seen.values());
}

const PRIVACY_OPTIONS = [
  {
    id: 'public' as const,
    label: 'Public',
    helper: 'Anyone on Afterhours can see what you are currently listening to.',
  },
  {
    id: 'friends' as const,
    label: 'Friends',
    helper: 'Only people you connect with in Twins can see your live listening activity.',
  },
  {
    id: 'private' as const,
    label: 'Private',
    helper: 'Your listening activity stays completely hidden from other listeners.',
  },
];

const THEME_PILLS: { id: AppTheme; label: string }[] = [
  { id: 'editorial-paper', label: 'Paper' },
  { id: 'editorial-midnight', label: 'Midnight' },
  { id: 'minimal-dark', label: 'Minimal' },
];

const AURA_ENABLED_STORAGE_KEY = 'afterhours_aura_enabled';

export interface SettingsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SettingsSheet: FC<SettingsSheetProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const { user, isAuthenticated, logout, loginWithDev, refreshProfile } = useAuthStore();
  const { showToast, addToast } = useUiStore();
  const { theme, setTheme } = useThemeStore();

  const initialName = user?.profile?.displayName || '';
  const initialBio = user?.profile?.bio || '';
  const initialGenres = useMemo(
    () => dedupeGenres(user?.profile?.favoriteGenres || []).slice(0, 5),
    [user?.profile?.favoriteGenres],
  );
  const initialVisibility: 'public' | 'friends' | 'private' =
    user?.profile?.currentlyListeningVisibility || 'public';

  const [displayName, setDisplayName] = useState(initialName);
  const [bio, setBio] = useState(initialBio);
  const [favoriteGenres, setFavoriteGenres] = useState<string[]>(initialGenres);
  const [listeningVisibility, setListeningVisibility] =
    useState<'public' | 'friends' | 'private'>(initialVisibility);
  const [auraDefault, setAuraDefault] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(AURA_ENABLED_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [isSaving, setIsSaving] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (isOpen && user?.profile) {
      setDisplayName(user.profile.displayName || '');
      setBio(user.profile.bio || '');
      setFavoriteGenres(dedupeGenres(user.profile.favoriteGenres || []).slice(0, 5));
      setListeningVisibility(user.profile.currentlyListeningVisibility || 'public');
    }
  }, [isOpen, user]);

  useEffect(() => {
    if (!isOpen) return;
    overlayHistory.pushOverlay('settings');
    const unsub = overlayHistory.subscribe((_top, stack) => {
      if (!stack.includes('settings')) {
        onClose();
      }
    });
    return () => {
      unsub();
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        overlayHistory.closeOverlay('settings');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleClose = () => {
    overlayHistory.closeOverlay('settings');
    onClose();
  };

  const isDirty =
    displayName.trim() !== initialName.trim() ||
    bio.trim() !== initialBio.trim() ||
    listeningVisibility !== initialVisibility ||
    JSON.stringify(favoriteGenres) !== JSON.stringify(initialGenres);

  const toggleGenre = (genre: string) => {
    const key = genre.toLowerCase();
    setFavoriteGenres((prev) => {
      const exists = prev.some((g) => g.toLowerCase() === key);
      if (exists) {
        return prev.filter((g) => g.toLowerCase() !== key);
      }
      if (prev.length >= 5) {
        addToast({
          type: 'warning',
          message: 'Maximum 5 favorite genres allowed.',
        });
        return prev;
      }
      return dedupeGenres([...prev, genre]);
    });
  };

  const handleAuraDefaultToggle = () => {
    const next = !auraDefault;
    setAuraDefault(next);
    try {
      localStorage.setItem(AURA_ENABLED_STORAGE_KEY, String(next));
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent('afterhours:aura-pref-changed', { detail: next }));
  };

  const handleSave = async () => {
    if (!isDirty || isSaving || savingRef.current) return;
    const trimmedName = displayName.trim();
    const trimmedBio = bio.trim();
    if (trimmedName.length > 50) {
      addToast({ type: 'error', message: 'Display Name must be 50 characters or fewer.' });
      return;
    }
    if (trimmedBio.length > 160) {
      addToast({ type: 'error', message: 'Bio must be 160 characters or fewer.' });
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    try {
      await profileApi.updateProfile({
        displayName: trimmedName || undefined,
        bio: trimmedBio,
        favoriteGenres: dedupeGenres(favoriteGenres).slice(0, 5),
        currentlyListeningVisibility: listeningVisibility,
      });
      await refreshProfile();
      addToast({
        type: 'success',
        message: 'Settings saved',
      });
      handleClose();
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to save settings. Please try again.',
      });
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    handleClose();
    showToast('Signed out of session.', 'info');
    navigate('/discover');
  };

  const handleDevSwitch = async (username: string, role: 'user' | 'admin' = 'user') => {
    try {
      await loginWithDev(username, role);
      showToast(`Switched persona to ${username}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Persona switch failed', 'error');
    }
  };

  const isDev = Boolean((import.meta as any).env?.DEV);
  const activePrivacyHelper =
    PRIVACY_OPTIONS.find((opt) => opt.id === listeningVisibility)?.helper || '';

  return (
    <OverlayPortal isOpen={isOpen} onClose={handleClose}>
      <div
        data-testid="settings-overlay"
        className="w-full h-full flex items-stretch md:items-center justify-center md:p-6 bg-black/65 backdrop-blur-sm"
        onClick={handleClose}
      >
      <div
        data-testid="settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[100dvh] md:h-auto md:max-h-[88dvh] md:max-w-lg md:rounded-[24px] flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          color: 'var(--text-primary)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--modal-shadow)',
        }}
      >
        {/* Sticky Minimal Header */}
        <header
          className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
          }}
        >
          <button
            type="button"
            data-testid="settings-close-btn"
            onClick={handleClose}
            aria-label="Close settings"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors"
            style={{ color: 'var(--text-primary)' }}
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <h2 className="text-base font-bold font-editorial-display">Settings</h2>

          {isAuthenticated ? (
            <button
              type="button"
              data-testid="settings-save-btn"
              onClick={() => void handleSave()}
              disabled={!isDirty || isSaving}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold transition-all disabled:opacity-40"
              style={
                isDirty
                  ? {
                      backgroundColor: 'var(--button-primary-bg)',
                      color: 'var(--button-primary-text)',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-muted)',
                    }
              }
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isSaving ? 'Saving' : 'Save'}</span>
            </button>
          ) : (
            <div className="w-9" />
          )}
        </header>

        {/* Scrollable Body */}
        <div
          className="flex-1 overflow-y-auto px-5 py-5 space-y-6"
          style={{
            paddingBottom: 'max(3rem, env(safe-area-inset-bottom, 0px))',
          }}
        >
          {isAuthenticated && (
            <>
              {/* Profile Section */}
              <section className="space-y-3">
                <h3
                  className="text-[11px] font-semibold uppercase tracking-[0.12em]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Profile
                </h3>
                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="settings-display-name"
                      className="block text-xs font-medium mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Display Name
                    </label>
                    <input
                      id="settings-display-name"
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your listener name"
                      maxLength={50}
                      className="w-full h-11 px-3.5 rounded-xl text-sm theme-input"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="settings-bio"
                        className="text-xs font-medium"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        Bio
                      </label>
                      <span
                        className="text-[11px] font-mono tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {bio.length}/160
                      </span>
                    </div>
                    <textarea
                      id="settings-bio"
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      placeholder="Share what you like listening to..."
                      rows={2}
                      maxLength={160}
                      className="w-full px-3.5 py-2.5 rounded-xl text-sm theme-input resize-none"
                    />
                  </div>
                </div>
              </section>

              {/* Listening Privacy Segmented Control */}
              <section className="space-y-2.5 pt-2 border-t border-dashed" style={{ borderColor: 'var(--border-default)' }}>
                <h3
                  className="text-[11px] font-semibold uppercase tracking-[0.12em]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Listening Privacy
                </h3>
                <div
                  role="radiogroup"
                  aria-label="Listening privacy"
                  className="grid grid-cols-3 gap-1 p-1 rounded-xl"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {PRIVACY_OPTIONS.map((opt) => {
                    const active = listeningVisibility === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-testid={`privacy-segment-${opt.id}`}
                        onClick={() => setListeningVisibility(opt.id)}
                        className="py-2 rounded-lg text-xs font-semibold transition-all"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--button-primary-bg)',
                                color: 'var(--button-primary-text)',
                              }
                            : {
                                color: 'var(--text-secondary)',
                              }
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {activePrivacyHelper}
                </p>
              </section>

              {/* Favorite Genres */}
              <section className="space-y-2.5 pt-2 border-t border-dashed" style={{ borderColor: 'var(--border-default)' }}>
                <div className="flex items-center justify-between">
                  <h3
                    className="text-[11px] font-semibold uppercase tracking-[0.12em]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Favorite Genres ({favoriteGenres.length}/5)
                  </h3>
                </div>
                <div className="flex flex-wrap gap-2">
                  {AVAILABLE_GENRES.map((genre) => {
                    const isSelected = favoriteGenres.some(
                      (g) => g.toLowerCase() === genre.toLowerCase(),
                    );
                    return (
                      <button
                        key={genre}
                        type="button"
                        data-testid={`genre-pill-${genre.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                        onClick={() => toggleGenre(genre)}
                        className="px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors"
                        style={
                          isSelected
                            ? {
                                backgroundColor: 'var(--button-primary-bg)',
                                color: 'var(--button-primary-text)',
                                border: '1px solid transparent',
                              }
                            : {
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-default)',
                              }
                        }
                      >
                        {genre}
                      </button>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {/* Preferences */}
          <section className="space-y-3 pt-2 border-t border-dashed" style={{ borderColor: 'var(--border-default)' }}>
            <h3
              className="text-[11px] font-semibold uppercase tracking-[0.12em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Preferences
            </h3>

            <div
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                <div>
                  <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                    Ambient Beat Aura
                  </div>
                  <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Default glow behind FullPlayer
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={auraDefault}
                aria-label="Toggle default Ambient Beat Aura"
                onClick={handleAuraDefaultToggle}
                className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200"
                style={{
                  backgroundColor: auraDefault ? 'var(--accent)' : 'var(--bg-active)',
                }}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transition duration-200"
                  style={{
                    transform: auraDefault ? 'translateX(20px)' : 'translateX(0px)',
                  }}
                />
              </button>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                Appearance
              </span>
              <div
                className="grid grid-cols-3 gap-1 p-1 rounded-xl"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                }}
              >
                {THEME_PILLS.map((t) => {
                  const active = theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTheme(t.id)}
                      className="py-1.5 rounded-lg text-xs font-semibold transition-all"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--button-primary-bg)',
                              color: 'var(--button-primary-text)',
                            }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Account & Admin */}
          {isAuthenticated && (
            <section className="space-y-3 pt-2 border-t border-dashed" style={{ borderColor: 'var(--border-default)' }}>
              <h3
                className="text-[11px] font-semibold uppercase tracking-[0.12em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Account
              </h3>

              {user?.globalRole === 'admin' && (
                <button
                  type="button"
                  data-testid="settings-admin-dashboard-btn"
                  onClick={() => {
                    handleClose();
                    navigate('/admin');
                  }}
                  className="w-full flex items-center justify-between px-4 py-3 rounded-xl text-left transition-colors hover:bg-[var(--bg-active)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                    <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                      Open Admin Console
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                </button>
              )}

              <button
                type="button"
                data-testid="settings-signout-btn"
                onClick={() => void handleLogout()}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--danger-soft)',
                  color: 'var(--danger)',
                  border: '1px solid rgba(239, 68, 68, 0.28)',
                }}
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </section>
          )}

          {/* Playback & Performance Diagnostics (opt-in, zero overhead when off) */}
          <PlaybackDiagnosticsCard onNotify={(msg, type) => showToast(msg, type)} />

          {/* Developer Diagnostics (Collapsed in dev) */}
          {isDev && (
            <section className="pt-2 border-t border-dashed space-y-2.5" style={{ borderColor: 'var(--border-default)' }}>
              <button
                type="button"
                onClick={() => setShowDiagnostics((prev) => !prev)}
                className="w-full flex items-center justify-between text-left text-xs font-medium py-1"
                style={{ color: 'var(--text-secondary)' }}
              >
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  <span>Developer Personas</span>
                </div>
                {showDiagnostics ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showDiagnostics && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDevSwitch('AliceHost', 'admin')}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Switch to Alice (Admin)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDevSwitch('BobDJ', 'user')}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Switch to Bob (User)
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      </div>
    </OverlayPortal>
  );
};

export const SettingsPage: FC = () => {
  const navigate = useNavigate();
  return <SettingsSheet isOpen onClose={() => navigate('/profile')} />;
};

export default SettingsPage;
