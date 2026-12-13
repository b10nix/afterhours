// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import { AVAILABLE_GENRES } from '../components/settings/EditProfileView';
import { profileApi } from '../api/profile.api';
import { authApi } from '../api/auth.api';
import { useAuthStore } from '../stores/auth.store';
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  useThemeStore,
} from '../stores/theme.store';
import { useUiStore } from '../stores/ui.store';
import { playbackDiagnostics } from '../audio/playback-diagnostics';
import { overlayHistory } from '../services/overlay-history';
import {
  AURA_ENABLED_STORAGE_KEY,
  AURA_PREF_CHANGED_EVENT,
} from '../utils/aura-preferences';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControlledValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname}</div>;
}

describe('Profile Settings UX Redesign (SettingsPage, EditProfile, Auto-save, Privacy, Sign Out)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let storageStore: Map<string, string>;
  let setItemSpy: any;

  const baseUser: any = {
    id: 'user-1',
    globalRole: 'user',
    status: 'active',
    createdAt: '2026-11-22T00:00:00Z',
    profile: {
      username: 'midnight_listener',
      displayName: 'Midnight Listener',
      avatarUrl: null,
      bio: 'Late night vinyl & synth',
      favoriteGenres: ['Ambient', 'Synthwave'],
      isPublic: true,
      currentlyListeningVisibility: 'public',
    },
  };

  const renderSettings = (initialRoute = '/settings') => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[initialRoute]}>
          <LocationProbe />
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/profile" element={<div data-testid="profile-route">Profile Route</div>} />
            <Route path="/admin" element={<div data-testid="admin-route">Admin Route</div>} />
            <Route path="/discover" element={<div data-testid="discover-route">Discover Route</div>} />
          </Routes>
        </MemoryRouter>,
      );
    });
  };

  const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.body.querySelector(`[data-testid="${id}"]`);
    if (!el) throw new Error(`Missing element [data-testid="${id}"]`);
    return el as T;
  };

  const queryTestId = (id: string): HTMLElement | null =>
    document.body.querySelector(`[data-testid="${id}"]`);

  beforeEach(() => {
    vi.restoreAllMocks();
    storageStore = new Map<string, string>();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((k: string) =>
      storageStore.has(k) ? storageStore.get(k)! : null,
    );
    setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((k: string, v: string) => {
      storageStore.set(k, String(v));
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation((k: string) => {
      storageStore.delete(k);
    });
    vi.spyOn(Storage.prototype, 'clear').mockImplementation(() => {
      storageStore.clear();
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    overlayHistory.closeOverlay('settings', { skipHistoryBack: true });
    playbackDiagnostics.reset();
    playbackDiagnostics.setEnabled(false);

    useThemeStore.setState({
      theme: DEFAULT_THEME,
      hasSavedTheme: false,
      onboardingCompleted: true,
      isOnboardingOpen: false,
    });
    useUiStore.setState({ toast: null, activeModal: null });
    useAuthStore.setState({
      user: JSON.parse(JSON.stringify(baseUser)),
      accessToken: 'jwt-123',
      isAuthenticated: true,
      isLoading: false,
      initCompleted: true,
      error: null,
    });
    vi.spyOn(authApi, 'getMe').mockResolvedValue(JSON.parse(JSON.stringify(baseUser)));
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    overlayHistory.closeOverlay('settings', { skipHistoryBack: true });
  });

  it('renders clean sans-serif header, compact Profile Summary row, two groups only, and no Friends option', () => {
    renderSettings();

    const sheet = byTestId('settings-sheet');
    const heading = sheet.querySelector('h2');
    expect(heading?.textContent).toBe('Settings');
    expect(heading?.className).toContain('font-sans');
    expect(heading?.className).not.toContain('font-editorial-display');

    expect(queryTestId('settings-save-btn')).toBeNull();
    expect(byTestId('settings-profile-summary-name').textContent).toBe('Midnight Listener');
    expect(byTestId('settings-profile-summary-subtitle').textContent).toBe('Late night vinyl & synth');
    expect(byTestId('settings-profile-summary-name').className).toContain('truncate');
    expect(byTestId('settings-profile-summary-subtitle').className).toContain('truncate');

    expect(queryTestId('settings-group-playback-look')).not.toBeNull();
    expect(queryTestId('settings-group-system-account')).not.toBeNull();

    // Friends is NOT exposed
    expect(queryTestId('privacy-segment-friends')).toBeNull();
    expect(queryTestId('privacy-segment-public')).not.toBeNull();
    expect(queryTestId('privacy-segment-private')).not.toBeNull();
  });

  it('opens Edit Profile, validates field rules, preserves old profile on failure, and persists saved changes across remount', async () => {
    renderSettings();

    act(() => {
      byTestId('settings-profile-summary-row').click();
    });

    const saveBtn = byTestId<HTMLButtonElement>('edit-profile-save-btn');
    expect(saveBtn.disabled).toBe(true);

    const nameInput = byTestId<HTMLInputElement>('edit-display-name-input');
    const bioInput = byTestId<HTMLTextAreaElement>('edit-bio-input');

    // Empty display name error
    act(() => {
      setControlledValue(nameInput, '   ');
    });
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      saveBtn.click();
    });
    expect(byTestId('edit-display-name-error').textContent).toContain('cannot be empty');

    // > 50 display name and > 160 bio errors
    act(() => {
      setControlledValue(nameInput, 'A'.repeat(51));
      setControlledValue(bioInput, 'B'.repeat(161));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(byTestId('edit-display-name-error').textContent).toContain('50 characters');
    expect(byTestId('edit-bio-error').textContent).toContain('160 characters');

    // Selecting 6th genre shows inline error
    act(() => {
      byTestId('genre-pill-lo-fi').click();
      byTestId('genre-pill-r-b').click();
      byTestId('genre-pill-electronic').click();
    });
    expect(AVAILABLE_GENRES.length).toBeGreaterThan(5);
    act(() => {
      byTestId('genre-pill-post-rock').click();
    });
    expect(byTestId('edit-genres-error').textContent).toContain('up to 5');

    // Valid edit + failed API save must preserve previous confirmed profile
    act(() => {
      setControlledValue(nameInput, 'Updated Listener');
      setControlledValue(bioInput, 'New nocturnal notes');
    });
    const updateSpy = vi
      .spyOn(profileApi, 'updateProfile')
      .mockRejectedValueOnce(new Error('Validation rejected'));

    await act(async () => {
      saveBtn.click();
    });
    expect(byTestId('edit-profile-submit-error').textContent).toContain('Validation rejected');
    expect(useAuthStore.getState().user?.profile.displayName).toBe('Midnight Listener');

    // Successful save updates store & summary, and survives remount (reload simulation)
    const updatedProfile = {
      ...baseUser.profile,
      displayName: 'Updated Listener',
      bio: 'New nocturnal notes',
      favoriteGenres: ['Ambient', 'Synthwave', 'Lo-Fi', 'R&B', 'Electronic'],
    };
    updateSpy.mockResolvedValueOnce(updatedProfile);
    vi.spyOn(authApi, 'getMe').mockResolvedValueOnce({
      ...baseUser,
      profile: updatedProfile,
    });

    await act(async () => {
      saveBtn.click();
    });

    expect(byTestId('settings-profile-summary-name').textContent).toBe('Updated Listener');
    expect(byTestId('settings-profile-summary-subtitle').textContent).toBe('New nocturnal notes');

    // Unmount & remount simulates reload with updated auth store
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    renderSettings();
    expect(byTestId('settings-profile-summary-name').textContent).toBe('Updated Listener');
    expect(byTestId('settings-profile-summary-subtitle').textContent).toBe('New nocturnal notes');
  });

  it('prompts discard confirmation when navigating back with unsaved profile edits', () => {
    renderSettings();
    act(() => {
      byTestId('settings-profile-summary-row').click();
    });

    act(() => {
      setControlledValue(byTestId<HTMLInputElement>('edit-display-name-input'), 'Unsaved Name');
    });

    act(() => {
      byTestId('edit-profile-back-btn').click();
    });
    expect(byTestId('discard-profile-dialog').textContent).toContain('Discard changes?');

    // Keep Editing stays on form
    act(() => {
      byTestId('discard-cancel-btn').click();
    });
    expect(queryTestId('discard-profile-dialog')).toBeNull();
    expect(queryTestId('edit-display-name-input')).not.toBeNull();

    // Discard returns to Settings without altering stored profile
    act(() => {
      byTestId('edit-profile-back-btn').click();
    });
    act(() => {
      byTestId('discard-confirm-btn').click();
    });
    expect(queryTestId('settings-profile-summary-name')?.textContent).toBe('Midnight Listener');
  });

  it('applies Paper, Midnight, and Minimal appearances immediately and persists across reload', () => {
    renderSettings();

    act(() => {
      byTestId('settings-theme-editorial-midnight').click();
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('editorial-midnight');
    expect(useThemeStore.getState().theme).toBe('editorial-midnight');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('editorial-midnight');

    act(() => {
      byTestId('settings-theme-minimal-dark').click();
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('minimal-dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('minimal-dark');

    act(() => {
      byTestId('settings-theme-editorial-paper').click();
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('editorial-paper');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('editorial-paper');

    // Invalid persisted theme falls back safely on reload
    localStorage.setItem(THEME_STORAGE_KEY, 'unknown-theme');
    act(() => {
      useThemeStore.getState().initializeTheme();
    });
    expect(useThemeStore.getState().theme).toBe(DEFAULT_THEME);
  });

  it('auto-saves Ambient Beat Aura toggle, emits sync event, and rolls back on storage failure', () => {
    renderSettings();
    const eventListener = vi.fn();
    window.addEventListener(AURA_PREF_CHANGED_EVENT, eventListener);

    const toggle = byTestId<HTMLButtonElement>('settings-aura-toggle');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(AURA_ENABLED_STORAGE_KEY)).toBe('false');
    expect(eventListener).toHaveBeenCalledTimes(1);

    // Roll back when persistence fails
    setItemSpy.mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(useUiStore.getState().toast?.type).toBe('error');

    window.removeEventListener(AURA_PREF_CHANGED_EVENT, eventListener);
  });

  it('auto-saves Listening Privacy immediately, rolls back on failure, and avoids stale races on rapid toggles', async () => {
    renderSettings();

    const publicBtn = byTestId('privacy-segment-public');
    const privateBtn = byTestId('privacy-segment-private');
    expect(publicBtn.getAttribute('aria-checked')).toBe('true');

    // 1. Failed save rolls back optimistic state & displays error toast
    const failSpy = vi
      .spyOn(profileApi, 'updateProfile')
      .mockRejectedValueOnce(new Error('Network offline'));

    await act(async () => {
      privateBtn.click();
    });
    expect(failSpy).toHaveBeenCalledWith({
      currentlyListeningVisibility: 'private',
      isPublic: false,
    });
    expect(publicBtn.getAttribute('aria-checked')).toBe('true');
    expect(privateBtn.getAttribute('aria-checked')).toBe('false');
    expect(useAuthStore.getState().user?.profile.currentlyListeningVisibility).toBe('public');

    // 2. Rapid toggles (Private -> Public) while first request is in flight never leave stale state
    let resolveFirst!: (val: any) => void;
    const calls: string[] = [];
    const raceSpy = vi
      .spyOn(profileApi, 'updateProfile')
      .mockImplementationOnce(
        (dto) =>
          new Promise((resolve) => {
            calls.push(String(dto.currentlyListeningVisibility));
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(async (dto) => {
        calls.push(String(dto.currentlyListeningVisibility));
        return {
          ...baseUser.profile,
          currentlyListeningVisibility: dto.currentlyListeningVisibility as any,
          isPublic: Boolean(dto.isPublic),
        };
      });

    act(() => {
      privateBtn.click();
    });
    expect(privateBtn.getAttribute('aria-checked')).toBe('true');

    // User immediately taps back to Public while Private call is still pending
    act(() => {
      publicBtn.click();
    });
    expect(publicBtn.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      resolveFirst({
        ...baseUser.profile,
        currentlyListeningVisibility: 'private',
        isPublic: false,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(calls).toEqual(['private', 'public']);
    expect(raceSpy).toHaveBeenCalledTimes(2);
    expect(publicBtn.getAttribute('aria-checked')).toBe('true');
    expect(useAuthStore.getState().user?.profile.currentlyListeningVisibility).toBe('public');
  });

  it('shows Admin Console only for admin accounts and places Playback Diagnostics above Sign Out', () => {
    // Non-admin does NOT see Admin Console
    renderSettings();
    expect(queryTestId('settings-admin-dashboard-btn')).toBeNull();

    const diagRow = byTestId('settings-diagnostics-row');
    const signOutBtn = byTestId('settings-signout-btn');
    // DOCUMENT_POSITION_FOLLOWING (4) confirms signOutBtn appears after diagRow in DOM order
    expect(
      diagRow.compareDocumentPosition(signOutBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Tapping Diagnostics row opens dedicated diagnostics view
    act(() => {
      diagRow.click();
    });
    expect(byTestId('playback-diagnostics-card')).toBeTruthy();
    act(() => {
      byTestId('playback-diagnostics-toggle-btn').click();
    });
    expect(playbackDiagnostics.isEnabled()).toBe(true);
    act(() => {
      byTestId('diagnostics-back-btn').click();
    });
    expect(byTestId('settings-diagnostics-status').textContent).toBe('Active');

    // Admin account sees Admin Console and navigates to /admin
    act(() => {
      useAuthStore.setState({
        user: { ...baseUser, globalRole: 'admin' },
      });
    });
    const adminRow = byTestId('settings-admin-dashboard-btn');
    act(() => {
      adminRow.click();
    });
    expect(byTestId('admin-route').textContent).toBe('Admin Route');
  });

  it('requires Sign Out confirmation, cancels cleanly, and executes single-flight logout once on confirm', async () => {
    renderSettings();

    let resolveLogout!: (v: any) => void;
    const logoutSpy = vi.spyOn(authApi, 'logout').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogout = resolve;
        }),
    );

    // Subtle text Sign Out opens confirmation dialog
    act(() => {
      byTestId('settings-signout-btn').click();
    });
    const dialog = byTestId('signout-confirm-dialog');
    expect(dialog.textContent).toContain('Sign out?');
    expect(dialog.textContent).toContain(
      'You will need to authenticate again to use Afterhours.',
    );

    // Cancel closes dialog without calling logout
    act(() => {
      byTestId('signout-cancel-btn').click();
    });
    expect(queryTestId('signout-confirm-dialog')).toBeNull();
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);

    // Confirm triggers single logout even on rapid double click
    act(() => {
      byTestId('settings-signout-btn').click();
    });
    const confirmBtn = byTestId<HTMLButtonElement>('signout-confirm-btn');
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveLogout({ success: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(byTestId('discover-route').textContent).toBe('Discover Route');
  });
});
