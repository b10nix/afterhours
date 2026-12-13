/**
 * SettingsPage & SettingsSheet
 * Clean editorial-minimal preferences with separated Edit Profile sub-view,
 * grouped auto-save settings, and subtle confirmed Sign Out.
 */

import { useState, useEffect, useMemo, useRef, useCallback, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Loader2,
  LogIn,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import {
  useThemeStore,
  isValidAppTheme,
  type AppTheme,
} from '../stores/theme.store';
import { profileApi } from '../api/profile.api';
import { overlayHistory } from '../services/overlay-history';
import { playbackDiagnostics } from '../audio/playback-diagnostics';
import {
  AURA_PREF_CHANGED_EVENT,
  persistAuraEnabled,
  readAuraEnabled,
} from '../utils/aura-preferences';
import { Avatar } from '../components/common/Avatar';
import { OverlayPortal } from '../components/common/OverlayPortal';
import { PlaybackDiagnosticsCard } from '../components/settings/PlaybackDiagnosticsCard';
import {
  AVAILABLE_GENRES,
  dedupeGenres,
  EditProfileView,
} from '../components/settings/EditProfileView';

export { AVAILABLE_GENRES, dedupeGenres };

type SettingsSubView = 'main' | 'edit-profile' | 'diagnostics';
type UiPrivacyLevel = 'public' | 'private';

const THEME_PILLS: { id: AppTheme; label: string }[] = [
  { id: 'editorial-paper', label: 'Paper' },
  { id: 'editorial-midnight', label: 'Midnight' },
  { id: 'minimal-dark', label: 'Minimal' },
];

const PRIVACY_PILLS: { id: UiPrivacyLevel; label: string }[] = [
  { id: 'public', label: 'Public' },
  { id: 'private', label: 'Private' },
];

export interface SettingsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SettingsSheet: FC<SettingsSheetProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const {
    user,
    isAuthenticated,
    logout,
    loginWithDev,
    refreshProfile,
    patchProfile,
  } = useAuthStore();
  const { showToast, addToast, openModal } = useUiStore();
  const { theme, setTheme } = useThemeStore();

  const [subView, setSubView] = useState<SettingsSubView>('main');
  const [auraEnabled, setAuraEnabled] = useState<boolean>(() => readAuraEnabled());
  const [diagEnabled, setDiagEnabled] = useState<boolean>(() =>
    playbackDiagnostics.isEnabled(),
  );

  const serverPrivacy: UiPrivacyLevel =
    user?.profile?.currentlyListeningVisibility === 'public' ? 'public' : 'private';
  const [listeningVisibility, setListeningVisibility] =
    useState<UiPrivacyLevel>(serverPrivacy);

  const confirmedPrivacyRef = useRef<UiPrivacyLevel>(serverPrivacy);
  const desiredPrivacyRef = useRef<UiPrivacyLevel>(serverPrivacy);
  const privacyInFlightRef = useRef(false);
  const [isPrivacySaving, setIsPrivacySaving] = useState(false);

  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signingOutRef = useRef(false);

  const [showDevPersonas, setShowDevPersonas] = useState(false);
  const editProfileBackGuardRef = useRef<(() => void) | null>(null);

  const registerEditBackGuard = useCallback((guard: () => void) => {
    editProfileBackGuardRef.current = guard;
  }, []);

  // Reset sub-views and sync confirmed server privacy when sheet opens
  useEffect(() => {
    if (!isOpen) return;
    setSubView('main');
    setShowSignOutConfirm(false);
    setAuraEnabled(readAuraEnabled());
    setDiagEnabled(playbackDiagnostics.isEnabled());
  }, [isOpen]);

  useEffect(() => {
    if (!privacyInFlightRef.current) {
      confirmedPrivacyRef.current = serverPrivacy;
      desiredPrivacyRef.current = serverPrivacy;
      setListeningVisibility(serverPrivacy);
    }
  }, [serverPrivacy]);

  // Keep Beat Aura synchronized with FullPlayer toggle events
  useEffect(() => {
    if (!isOpen) return;
    const handleAuraSync = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') {
        setAuraEnabled(detail);
      }
    };
    window.addEventListener(AURA_PREF_CHANGED_EVENT, handleAuraSync);
    return () => window.removeEventListener(AURA_PREF_CHANGED_EVENT, handleAuraSync);
  }, [isOpen]);

  // Keep Diagnostics pill state live when opening or returning from Diagnostics sub-view
  useEffect(() => {
    if (!isOpen) return;
    setDiagEnabled(playbackDiagnostics.isEnabled());
    return playbackDiagnostics.subscribe((snap) => {
      setDiagEnabled(snap.enabled);
    });
  }, [isOpen, subView]);

  const handleClose = useCallback(() => {
    overlayHistory.closeOverlay('settings');
    onClose();
  }, [onClose]);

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
      if (e.key !== 'Escape') return;
      if (showSignOutConfirm) {
        if (!isSigningOut) setShowSignOutConfirm(false);
        return;
      }
      if (subView === 'edit-profile') {
        editProfileBackGuardRef.current?.();
        return;
      }
      if (subView === 'diagnostics') {
        setSubView('main');
        return;
      }
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, subView, showSignOutConfirm, isSigningOut, handleClose]);

  const summaryName =
    user?.profile?.displayName?.trim() ||
    (user?.profile?.username ? `@${user.profile.username}` : 'Listener');

  const summaryGenres = useMemo(
    () => dedupeGenres(user?.profile?.favoriteGenres || []).slice(0, 3),
    [user?.profile?.favoriteGenres],
  );

  const summarySubtitle =
    user?.profile?.bio?.trim() ||
    (summaryGenres.length > 0 ? summaryGenres.join(' · ') : '') ||
    (user?.profile?.username ? `@${user.profile.username}` : 'Add a short bio or genres');

  const handleThemeSelect = (nextTheme: AppTheme) => {
    if (!isValidAppTheme(nextTheme)) {
      addToast({ type: 'error', message: 'Unsupported appearance selection.' });
      return;
    }
    if (nextTheme === theme) return;
    setTheme(nextTheme);
  };

  const handleAuraToggle = () => {
    const previous = auraEnabled;
    const next = !previous;
    setAuraEnabled(next);
    try {
      persistAuraEnabled(next);
    } catch {
      setAuraEnabled(previous);
      addToast({
        type: 'error',
        message: 'Could not save Ambient Beat Aura preference.',
      });
    }
  };

  const flushPrivacyUpdates = async () => {
    if (privacyInFlightRef.current) return;
    privacyInFlightRef.current = true;
    setIsPrivacySaving(true);

    try {
      while (desiredPrivacyRef.current !== confirmedPrivacyRef.current) {
        const target = desiredPrivacyRef.current;
        try {
          const updated = await profileApi.updateProfile({
            currentlyListeningVisibility: target,
            isPublic: target === 'public',
          });
          const serverLevel: UiPrivacyLevel =
            updated?.currentlyListeningVisibility === 'public' ? 'public' : 'private';
          confirmedPrivacyRef.current = serverLevel;
          patchProfile({
            currentlyListeningVisibility: serverLevel,
            isPublic: updated?.isPublic ?? serverLevel === 'public',
          });
        } catch (err: any) {
          // Only roll back if user did not change selection again while this request was in flight
          if (desiredPrivacyRef.current === target) {
            desiredPrivacyRef.current = confirmedPrivacyRef.current;
            setListeningVisibility(confirmedPrivacyRef.current);
            addToast({
              type: 'error',
              message: err?.message || 'Could not update listening privacy.',
            });
            break;
          }
        }
      }
      setListeningVisibility(confirmedPrivacyRef.current);
      void refreshProfile();
    } finally {
      privacyInFlightRef.current = false;
      setIsPrivacySaving(false);
    }
  };

  const handlePrivacySelect = (next: UiPrivacyLevel) => {
    if (next !== 'public' && next !== 'private') return;
    if (next === desiredPrivacyRef.current && !privacyInFlightRef.current) return;
    desiredPrivacyRef.current = next;
    setListeningVisibility(next);
    void flushPrivacyUpdates();
  };

  const handleConfirmSignOut = async () => {
    if (signingOutRef.current || isSigningOut) return;
    signingOutRef.current = true;
    setIsSigningOut(true);
    try {
      await logout();
      setShowSignOutConfirm(false);
      handleClose();
      showToast('Signed out of session.', 'info');
      navigate('/discover');
    } finally {
      signingOutRef.current = false;
      setIsSigningOut(false);
    }
  };

  const handleDevSwitch = async (username: string, role: 'user' | 'admin' = 'user') => {
    try {
      await loginWithDev(username, role);
      showToast(`Switched persona to ${username}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Persona switch failed', 'error');
    }
  };

  if (!isOpen) return null;

  const isDev = Boolean((import.meta as any).env?.DEV);
  const isAdmin = isAuthenticated && user?.globalRole === 'admin';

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
          className="w-full h-[100dvh] md:h-auto md:max-h-[88dvh] md:max-w-lg md:rounded-[24px] flex flex-col overflow-hidden min-w-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--text-primary)',
            border: 'var(--border-width) solid var(--border-strong)',
            boxShadow: 'var(--modal-shadow)',
          }}
        >
          {subView === 'edit-profile' && isAuthenticated ? (
            <EditProfileView
              onBack={() => setSubView('main')}
              onRegisterBackGuard={registerEditBackGuard}
            />
          ) : subView === 'diagnostics' ? (
            <>
              <header
                className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
                }}
              >
                <button
                  type="button"
                  data-testid="diagnostics-back-btn"
                  onClick={() => setSubView('main')}
                  aria-label="Back to settings"
                  className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--bg-active)] transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-base font-semibold tracking-tight font-sans truncate">
                  Playback Diagnostics
                </h2>
                <div className="w-9 shrink-0" />
              </header>

              <div
                className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 min-w-0"
                style={{
                  paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom, 0px))',
                }}
              >
                <PlaybackDiagnosticsCard
                  defaultExpanded
                  hideHeader
                  onNotify={(msg, type) => showToast(msg, type)}
                />
              </div>
            </>
          ) : (
            <>
              {/* Clean Sans-Serif Settings Header */}
              <header
                className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b"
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
                  className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--bg-active)] transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>

                <h2 className="text-base font-semibold tracking-tight font-sans truncate">
                  Settings
                </h2>

                <div className="w-9 shrink-0" />
              </header>

              {/* Main Compact Scrollable Settings Body */}
              <div
                className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-5 min-w-0"
                style={{
                  paddingBottom: 'max(3rem, env(safe-area-inset-bottom, 0px))',
                }}
              >
                {/* Compact Profile Summary Row */}
                {isAuthenticated && user ? (
                  <button
                    type="button"
                    data-testid="settings-profile-summary-row"
                    onClick={() => setSubView('edit-profile')}
                    className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-2xl text-left border transition-colors hover:bg-[var(--bg-active)] min-w-0"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <Avatar
                        src={user.profile?.avatarUrl}
                        name={summaryName}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          data-testid="settings-profile-summary-name"
                          className="text-sm font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {summaryName}
                        </div>
                        <div
                          data-testid="settings-profile-summary-subtitle"
                          className="text-xs truncate mt-0.5"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {summarySubtitle}
                        </div>
                      </div>
                    </div>

                    <span
                      className="inline-flex items-center gap-0.5 text-xs font-medium shrink-0"
                      style={{ color: 'var(--accent)' }}
                    >
                      <span>Edit</span>
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  </button>
                ) : (
                  <div
                    className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-2xl border min-w-0"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        Guest Listener
                      </div>
                      <div className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                        Sign in to sync profile &amp; privacy
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="settings-signin-btn"
                      onClick={() => {
                        handleClose();
                        openModal('telegram-login');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0"
                      style={{
                        backgroundColor: 'var(--button-primary-bg)',
                        color: 'var(--button-primary-text)',
                      }}
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      <span>Sign In</span>
                    </button>
                  </div>
                )}

                {/* Group A — Playback & Look */}
                <section
                  data-testid="settings-group-playback-look"
                  className="space-y-2 min-w-0"
                >
                  <h3
                    className="px-1 text-[11px] font-semibold uppercase tracking-[0.08em]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Playback &amp; Look
                  </h3>

                  <div
                    className="rounded-2xl border divide-y overflow-hidden min-w-0"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    {/* Appearance */}
                    <div className="px-3.5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between min-w-0">
                      <span
                        className="text-sm font-medium shrink-0"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Appearance
                      </span>
                      <div
                        role="radiogroup"
                        aria-label="Appearance"
                        className="grid grid-cols-3 gap-1 p-1 rounded-xl w-full sm:w-auto sm:min-w-[220px]"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          border: '1px solid var(--border-default)',
                        }}
                      >
                        {THEME_PILLS.map((t) => {
                          const active = theme === t.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              data-testid={`settings-theme-${t.id}`}
                              onClick={() => handleThemeSelect(t.id)}
                              className="px-2 py-1.5 rounded-lg text-xs font-semibold transition-all truncate"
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

                    {/* Ambient Beat Aura */}
                    <div className="px-3.5 py-3 flex items-center justify-between gap-3 min-h-[48px] min-w-0">
                      <span
                        className="text-sm font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Ambient Beat Aura
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={auraEnabled}
                        aria-label="Ambient Beat Aura"
                        data-testid="settings-aura-toggle"
                        onClick={handleAuraToggle}
                        className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200"
                        style={{
                          backgroundColor: auraEnabled
                            ? 'var(--accent)'
                            : 'var(--bg-active)',
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className="pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transition duration-200"
                          style={{
                            transform: auraEnabled
                              ? 'translateX(20px)'
                              : 'translateX(0px)',
                          }}
                        />
                      </button>
                    </div>

                    {/* Listening Privacy (Public / Private only) */}
                    {isAuthenticated && (
                      <div className="px-3.5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="text-sm font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            Listening Privacy
                          </span>
                          {isPrivacySaving && (
                            <Loader2
                              aria-label="Saving listening privacy"
                              className="w-3.5 h-3.5 animate-spin shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            />
                          )}
                        </div>
                        <div
                          role="radiogroup"
                          aria-label="Listening privacy"
                          className="grid grid-cols-2 gap-1 p-1 rounded-xl w-full sm:w-auto sm:min-w-[164px]"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          {PRIVACY_PILLS.map((opt) => {
                            const active = listeningVisibility === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                data-testid={`privacy-segment-${opt.id}`}
                                onClick={() => handlePrivacySelect(opt.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-all truncate"
                                style={
                                  active
                                    ? {
                                        backgroundColor: 'var(--button-primary-bg)',
                                        color: 'var(--button-primary-text)',
                                      }
                                    : { color: 'var(--text-secondary)' }
                                }
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                {/* Group B — System & Account */}
                <section
                  data-testid="settings-group-system-account"
                  className="space-y-2 min-w-0"
                >
                  <h3
                    className="px-1 text-[11px] font-semibold uppercase tracking-[0.08em]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    System &amp; Account
                  </h3>

                  <div
                    className="rounded-2xl border divide-y overflow-hidden min-w-0"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    {isAdmin && (
                      <button
                        type="button"
                        data-testid="settings-admin-dashboard-btn"
                        onClick={() => {
                          handleClose();
                          navigate('/admin');
                        }}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-3 text-left min-h-[48px] transition-colors hover:bg-[var(--bg-active)] min-w-0"
                      >
                        <span
                          className="text-sm font-medium truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          Admin Console
                        </span>
                        <ChevronRight
                          className="w-4 h-4 shrink-0"
                          style={{ color: 'var(--text-muted)' }}
                        />
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="settings-diagnostics-row"
                      onClick={() => setSubView('diagnostics')}
                      className="w-full flex items-center justify-between gap-3 px-3.5 py-3 text-left min-h-[48px] transition-colors hover:bg-[var(--bg-active)] min-w-0"
                    >
                      <span
                        className="text-sm font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Playback Diagnostics
                      </span>
                      <span className="inline-flex items-center gap-1.5 shrink-0">
                        <span
                          data-testid="settings-diagnostics-status"
                          className="text-xs font-medium"
                          style={{
                            color: diagEnabled ? 'var(--accent)' : 'var(--text-muted)',
                          }}
                        >
                          {diagEnabled ? 'Active' : 'Off'}
                        </span>
                        <ChevronRight
                          className="w-4 h-4"
                          style={{ color: 'var(--text-muted)' }}
                        />
                      </span>
                    </button>
                  </div>
                </section>

                {/* Subtle Text Destructive Sign Out Action */}
                {isAuthenticated && (
                  <div className="pt-2 flex justify-center">
                    <button
                      type="button"
                      data-testid="settings-signout-btn"
                      onClick={() => setShowSignOutConfirm(true)}
                      className="px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-medium transition-opacity hover:opacity-80 active:opacity-60"
                      style={{ color: 'var(--danger)' }}
                    >
                      Sign Out
                    </button>
                  </div>
                )}

                {/* Developer Personas (strictly hidden in production builds) */}
                {isDev && (
                  <section
                    className="pt-3 border-t space-y-2"
                    style={{ borderColor: 'var(--border-default)' }}
                  >
                    <button
                      type="button"
                      onClick={() => setShowDevPersonas((prev) => !prev)}
                      className="w-full flex items-center justify-between text-left text-xs font-medium py-1"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>Developer Personas</span>
                      {showDevPersonas ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>

                    {showDevPersonas && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDevSwitch('AliceHost', 'admin')}
                          className="px-3 py-1.5 rounded-full text-xs font-semibold border"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          Switch to Alice (Admin)
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDevSwitch('BobDJ', 'user')}
                          className="px-3 py-1.5 rounded-full text-xs font-semibold border"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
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
            </>
          )}
        </div>
      </div>

      {/* Sign Out Confirmation Dialog */}
      {showSignOutConfirm && (
        <OverlayPortal
          isOpen={showSignOutConfirm}
          onClose={() => {
            if (!isSigningOut) setShowSignOutConfirm(false);
          }}
          layer="modal"
        >
          <div
            className="w-full h-full flex items-center justify-center p-4"
            style={{ backgroundColor: 'var(--bg-overlay)' }}
            onClick={() => {
              if (!isSigningOut) setShowSignOutConfirm(false);
            }}
          >
            <div
              data-testid="signout-confirm-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="signout-confirm-title"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xs rounded-2xl p-5 space-y-4 border"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                borderColor: 'var(--border-strong)',
                boxShadow: 'var(--modal-shadow)',
              }}
            >
              <div className="space-y-1.5">
                <h3
                  id="signout-confirm-title"
                  className="text-base font-semibold font-sans"
                >
                  Sign out?
                </h3>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  You will need to authenticate again to use Afterhours.
                </p>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="signout-cancel-btn"
                  disabled={isSigningOut}
                  onClick={() => setShowSignOutConfirm(false)}
                  className="px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-semibold transition-colors disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="signout-confirm-btn"
                  disabled={isSigningOut}
                  onClick={() => void handleConfirmSignOut()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-semibold transition-colors disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--danger)',
                    color: '#FFFFFF',
                  }}
                >
                  {isSigningOut && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
    </OverlayPortal>
  );
};

export const SettingsPage: FC = () => {
  const navigate = useNavigate();
  return <SettingsSheet isOpen onClose={() => navigate('/profile')} />;
};

export default SettingsPage;
