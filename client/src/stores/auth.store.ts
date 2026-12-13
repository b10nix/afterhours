/**
 * Authentication Store (Zustand)
 * Milestone 6.1 — Telegram Mini App Integration & Mobile Runtime
 *
 * Handles Telegram WebApp initData authentication, stored JWT session restoration,
 * and isolated development persona logins.
 */

import { create } from 'zustand';
import { authApi } from '../api/auth.api';
import { apiClient } from '../api/client';
import { SafeProfileDto, SafeUserDto } from '../types/api.types';
import { telegramService } from '../services/telegram.service';
import { useHistoryStore } from './history.store';

const TOKEN_STORAGE_KEY = 'afterhours_access_token';

let inFlightInitPromise: Promise<void> | null = null;
let inFlightLogoutPromise: Promise<void> | null = null;

interface AuthState {
  user: SafeUserDto | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  initCompleted: boolean;
  error: string | null;

  // Actions
  initializeAuth: () => Promise<void>;
  loginWithTelegram: (initData?: string) => Promise<void>;
  loginWithDev: (username?: string, role?: 'user' | 'admin') => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  patchProfile: (partial: Partial<SafeProfileDto>) => void;
  clearError: () => void;
  setAccessToken: (token: string | null) => void;
}

export const useAuthStore = create<AuthState>((set) => {
  // Wire 401 unauthorized handler to clear auth state
  apiClient.onUnauthorized(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    apiClient.setToken(null);
    useHistoryStore.getState().reset();
    set({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      error: 'Session expired. Please sign in again.',
    });
  });

  const runAuthInitialization = async () => {
    set({ isLoading: true, error: null });

    try {
      // 1. Check if running inside Telegram Mini App with valid initData
      const tgInitData = telegramService.getInitData();
      const isTma = telegramService.isTelegramMiniApp();

      if (tgInitData && typeof tgInitData === 'string' && tgInitData.trim().length > 0) {
        try {
          const authRes = await authApi.loginWithTelegram(tgInitData);
          if (authRes.accessToken) {
            localStorage.setItem(TOKEN_STORAGE_KEY, authRes.accessToken);
          }
          set({
            user: authRes.user,
            accessToken: authRes.accessToken,
            isAuthenticated: true,
            isLoading: false,
            initCompleted: true,
          });
          return;
        } catch (tgErr: any) {
          console.warn('[AuthStore] Telegram initData auth failed:', tgErr?.message);
          // CRITICAL IDENTITY SAFETY: When in Telegram Mini App, failure to authenticate
          // with raw initData MUST NEVER fall through to an unrelated stored browser JWT.
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          apiClient.setToken(null);
          set({
            user: null,
            accessToken: null,
            isAuthenticated: false,
            isLoading: false,
            initCompleted: true,
            error: 'Telegram authentication failed. Please reload from Telegram.',
          });
          return;
        }
      }

      // If in Telegram environment but initData is missing or empty
      if (isTma) {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        apiClient.setToken(null);
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          isLoading: false,
          initCompleted: true,
          error: 'Telegram initialization data missing.',
        });
        return;
      }

      // 2. Normal browser fallback: Check for stored JWT token in localStorage
      const storedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (storedToken) {
        apiClient.setToken(storedToken);
      }

      // 3. Attempt session restoration via GET /api/auth/me (validates sat cookie or Bearer token)
      try {
        const profile = await authApi.getMe();
        set({
          user: profile,
          accessToken: apiClient.getToken(),
          isAuthenticated: true,
          isLoading: false,
          initCompleted: true,
        });
        return;
      } catch {
        // No active session cookie or invalid token
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        apiClient.setToken(null);
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          isLoading: false,
          initCompleted: true,
        });
      }
    } catch (err: any) {
      set({
        user: null,
        accessToken: null,
        isAuthenticated: false,
        isLoading: false,
        initCompleted: true,
        error: err?.message || 'Authentication initialization error',
      });
    }
  };

  return {
    user: null,
    accessToken: null,
    isAuthenticated: false,
    isLoading: true,
    initCompleted: false,
    error: null,

    initializeAuth: async () => {
      if (inFlightInitPromise) {
        return inFlightInitPromise;
      }

      inFlightInitPromise = runAuthInitialization().finally(() => {
        inFlightInitPromise = null;
      });

      return inFlightInitPromise;
    },

    loginWithTelegram: async (initData?: string) => {
      set({ isLoading: true, error: null });
      try {
        const rawInitData = initData || telegramService.getInitData();
        if (!rawInitData) {
          throw new Error('Telegram initData is missing or unavailable');
        }
        const authRes = await authApi.loginWithTelegram(rawInitData);
        if (authRes.accessToken) {
          localStorage.setItem(TOKEN_STORAGE_KEY, authRes.accessToken);
        }
        set({
          user: authRes.user,
          accessToken: authRes.accessToken,
          isAuthenticated: true,
          isLoading: false,
        });
      } catch (err: any) {
        set({
          isLoading: false,
          error: err?.message || 'Telegram login failed',
        });
        throw err;
      }
    },

    loginWithDev: async (username: string = 'dev_user', role: 'user' | 'admin' = 'user') => {
      set({ isLoading: true, error: null });
      try {
        const authRes = await authApi.loginWithDev(username, role);
        if (authRes.accessToken) {
          localStorage.setItem(TOKEN_STORAGE_KEY, authRes.accessToken);
        }
        set({
          user: authRes.user,
          accessToken: authRes.accessToken,
          isAuthenticated: true,
          isLoading: false,
        });
      } catch (err: any) {
        set({
          isLoading: false,
          error: err?.message || 'Development login failed',
        });
        throw err;
      }
    },

    logout: async () => {
      if (inFlightLogoutPromise) {
        return inFlightLogoutPromise;
      }

      inFlightLogoutPromise = (async () => {
        set({ isLoading: true });
        try {
          await authApi.logout();
        } catch (err) {
          console.warn('[AuthStore] Logout error:', err);
        } finally {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          apiClient.setToken(null);
          useHistoryStore.getState().reset();
          set({
            user: null,
            accessToken: null,
            isAuthenticated: false,
            isLoading: false,
          });
        }
      })().finally(() => {
        inFlightLogoutPromise = null;
      });

      return inFlightLogoutPromise;
    },

    refreshProfile: async () => {
      try {
        const profile = await authApi.getMe();
        set({ user: profile });
      } catch (err: any) {
        console.warn('[AuthStore] Failed to refresh user profile:', err);
      }
    },

    patchProfile: (partial: Partial<SafeProfileDto>) => {
      set((state) => {
        if (!state.user) return state;
        return {
          user: {
            ...state.user,
            profile: {
              ...state.user.profile,
              ...partial,
            },
          },
        };
      });
    },

    clearError: () => set({ error: null }),

    setAccessToken: (token: string | null) => {
      if (token) {
        localStorage.setItem(TOKEN_STORAGE_KEY, token);
        apiClient.setToken(token);
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        apiClient.setToken(null);
      }
      set({ accessToken: token, isAuthenticated: Boolean(token) });
    },
  };
});
