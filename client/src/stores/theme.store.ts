/**
 * Centralized Three-Theme Store (Zustand)
 * Manages global theme selection, DOM [data-theme] synchronization,
 * localStorage persistence, and first-time user onboarding state.
 */

import { create } from 'zustand';
import { telegramService } from '../services/telegram.service';

export type AppTheme = 'editorial-paper' | 'editorial-midnight' | 'minimal-dark';

export const THEME_STORAGE_KEY = 'afterhours.theme';
export const THEME_ONBOARDING_KEY = 'afterhours.theme-onboarding-completed';
export const DEFAULT_THEME: AppTheme = 'editorial-paper';

export interface ThemeMeta {
  id: AppTheme;
  label: string;
  profileLabel: string;
  tagline: string;
  canvas: string;
  surface: string;
  elevated: string;
  text: string;
  secondaryText: string;
  accent: string;
  border: string;
  buttonBg: string;
  buttonText: string;
  isDark: boolean;
  isEditorial: boolean;
}

export const THEME_CATALOG: Record<AppTheme, ThemeMeta> = {
  'editorial-paper': {
    id: 'editorial-paper',
    label: 'Editorial Paper',
    profileLabel: 'Editorial Paper',
    tagline: 'Warm, expressive, personal.',
    canvas: '#F4F1EA',
    surface: '#FAF8F3',
    elevated: '#FFFDF9',
    text: '#1D1C1A',
    secondaryText: '#6F6A62',
    accent: '#C86D51',
    border: '#1D1C1A',
    buttonBg: '#1D1C1A',
    buttonText: '#FFFDF9',
    isDark: false,
    isEditorial: true,
  },
  'editorial-midnight': {
    id: 'editorial-midnight',
    label: 'Editorial Midnight',
    profileLabel: 'Midnight Ink',
    tagline: 'Quiet, intimate, atmospheric.',
    canvas: '#141311',
    surface: '#1B1A17',
    elevated: '#22201D',
    text: '#F2EEE5',
    secondaryText: '#ACA69B',
    accent: '#DF7F60',
    border: 'rgba(242, 238, 229, 0.72)',
    buttonBg: '#F2EEE5',
    buttonText: '#141311',
    isDark: true,
    isEditorial: true,
  },
  'minimal-dark': {
    id: 'minimal-dark',
    label: 'Minimal Dark',
    profileLabel: 'Minimal Dark',
    tagline: 'Clean, focused, minimal.',
    canvas: '#0A0A0A',
    surface: '#141416',
    elevated: '#1D1D20',
    text: '#FFFFFF',
    secondaryText: '#A1A1AA',
    accent: '#22C55E',
    border: 'rgba(255, 255, 255, 0.10)',
    buttonBg: '#FFFFFF',
    buttonText: '#0A0A0A',
    isDark: true,
    isEditorial: false,
  },
};

export const THEME_LIST: ThemeMeta[] = [
  THEME_CATALOG['editorial-paper'],
  THEME_CATALOG['editorial-midnight'],
  THEME_CATALOG['minimal-dark'],
];

export function isValidAppTheme(value: unknown): value is AppTheme {
  return (
    value === 'editorial-paper' ||
    value === 'editorial-midnight' ||
    value === 'minimal-dark'
  );
}

function safeGetStorage(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function applyThemeToDocument(theme: AppTheme): void {
  if (typeof document === 'undefined') return;
  const meta = THEME_CATALOG[theme] || THEME_CATALOG[DEFAULT_THEME];
  const root = document.documentElement;
  root.setAttribute('data-theme', meta.id);

  // Sync Tailwind dark class for any remaining dark: utility modifiers
  if (meta.isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }

  // Update browser theme-color meta tag
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', meta.canvas);
  }

  // Sync Telegram WebApp header & background colors when running inside TMA
  const tg = telegramService.getWebApp();
  if (tg) {
    try {
      if (typeof tg.setHeaderColor === 'function') {
        tg.setHeaderColor(meta.canvas);
      }
      if (typeof tg.setBackgroundColor === 'function') {
        tg.setBackgroundColor(meta.canvas);
      }
    } catch {
      // Ignore on unsupported Telegram WebApp shims
    }
  }
}

function readInitialThemeState(): {
  theme: AppTheme;
  hasSavedTheme: boolean;
  onboardingCompleted: boolean;
} {
  const savedTheme = safeGetStorage(THEME_STORAGE_KEY);
  const hasSavedTheme = isValidAppTheme(savedTheme);
  const completedFlag = safeGetStorage(THEME_ONBOARDING_KEY) === 'true';

  // Existing users who already have a saved theme skip onboarding automatically
  const onboardingCompleted = completedFlag || hasSavedTheme;
  const theme: AppTheme = hasSavedTheme ? savedTheme : DEFAULT_THEME;

  return { theme, hasSavedTheme, onboardingCompleted };
}

interface ThemeState {
  theme: AppTheme;
  hasSavedTheme: boolean;
  onboardingCompleted: boolean;
  isOnboardingOpen: boolean;

  initializeTheme: () => void;
  setTheme: (theme: AppTheme) => void;
  previewTheme: (theme: AppTheme) => void;
  evaluateOnboarding: (isAuthenticated: boolean, initCompleted: boolean) => void;
  completeOnboarding: (selectedTheme?: AppTheme) => void;
}

const initial = readInitialThemeState();

export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: initial.theme,
  hasSavedTheme: initial.hasSavedTheme,
  onboardingCompleted: initial.onboardingCompleted,
  isOnboardingOpen: false,

  initializeTheme: () => {
    const fresh = readInitialThemeState();
    applyThemeToDocument(fresh.theme);
    set({
      theme: fresh.theme,
      hasSavedTheme: fresh.hasSavedTheme,
      onboardingCompleted: fresh.onboardingCompleted,
    });
  },

  setTheme: (theme: AppTheme) => {
    const safeTheme = isValidAppTheme(theme) ? theme : DEFAULT_THEME;
    applyThemeToDocument(safeTheme);
    safeSetStorage(THEME_STORAGE_KEY, safeTheme);
    safeSetStorage(THEME_ONBOARDING_KEY, 'true');
    set({
      theme: safeTheme,
      hasSavedTheme: true,
      onboardingCompleted: true,
    });
  },

  previewTheme: (theme: AppTheme) => {
    const safeTheme = isValidAppTheme(theme) ? theme : DEFAULT_THEME;
    applyThemeToDocument(safeTheme);
    set({ theme: safeTheme });
  },

  evaluateOnboarding: (isAuthenticated: boolean, initCompleted: boolean) => {
    if (!initCompleted || !isAuthenticated) return;
    const savedTheme = safeGetStorage(THEME_STORAGE_KEY);
    const completedFlag = safeGetStorage(THEME_ONBOARDING_KEY) === 'true';
    const alreadyDone = completedFlag || isValidAppTheme(savedTheme);
    if (alreadyDone) {
      if (get().isOnboardingOpen || !get().onboardingCompleted) {
        set({ onboardingCompleted: true, isOnboardingOpen: false });
      }
      return;
    }
    set({ isOnboardingOpen: true });
  },

  completeOnboarding: (selectedTheme?: AppTheme) => {
    const chosen = selectedTheme && isValidAppTheme(selectedTheme) ? selectedTheme : get().theme;
    applyThemeToDocument(chosen);
    safeSetStorage(THEME_STORAGE_KEY, chosen);
    safeSetStorage(THEME_ONBOARDING_KEY, 'true');
    set({
      theme: chosen,
      hasSavedTheme: true,
      onboardingCompleted: true,
      isOnboardingOpen: false,
    });
  },
}));
