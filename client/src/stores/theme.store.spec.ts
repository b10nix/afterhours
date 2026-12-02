import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_THEME,
  THEME_ONBOARDING_KEY,
  THEME_STORAGE_KEY,
  isValidAppTheme,
  useThemeStore,
} from './theme.store';

function createMockLocalStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

describe('ThemeStore — Three-Theme Design System & First-Run Onboarding', () => {
  beforeEach(() => {
    (globalThis as any).localStorage = createMockLocalStorage();
    useThemeStore.setState({
      theme: DEFAULT_THEME,
      hasSavedTheme: false,
      onboardingCompleted: false,
      isOnboardingOpen: false,
    });
  });

  it('validates the three supported themes', () => {
    expect(isValidAppTheme('editorial-paper')).toBe(true);
    expect(isValidAppTheme('editorial-midnight')).toBe(true);
    expect(isValidAppTheme('minimal-dark')).toBe(true);
    expect(isValidAppTheme('invalid-theme')).toBe(false);
  });

  it('prompts onboarding for first-time authenticated user without saved theme', () => {
    useThemeStore.getState().evaluateOnboarding(false, true);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(false);

    useThemeStore.getState().evaluateOnboarding(true, false);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(false);

    useThemeStore.getState().evaluateOnboarding(true, true);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(true);
  });

  it('previews and persists theme selection on completeOnboarding', () => {
    useThemeStore.getState().evaluateOnboarding(true, true);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(true);

    useThemeStore.getState().previewTheme('editorial-midnight');
    expect(useThemeStore.getState().theme).toBe('editorial-midnight');
    expect(localStorage.getItem(THEME_ONBOARDING_KEY)).toBeNull();

    useThemeStore.getState().completeOnboarding('minimal-dark');
    expect(useThemeStore.getState().theme).toBe('minimal-dark');
    expect(useThemeStore.getState().onboardingCompleted).toBe(true);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('minimal-dark');
    expect(localStorage.getItem(THEME_ONBOARDING_KEY)).toBe('true');
  });

  it('skips onboarding for existing users with persisted theme', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'editorial-paper');
    useThemeStore.getState().initializeTheme();
    useThemeStore.getState().evaluateOnboarding(true, true);

    expect(useThemeStore.getState().theme).toBe('editorial-paper');
    expect(useThemeStore.getState().onboardingCompleted).toBe(true);
    expect(useThemeStore.getState().isOnboardingOpen).toBe(false);
  });
});
