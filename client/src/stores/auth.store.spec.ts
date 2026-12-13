import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAuthStore } from './auth.store';
import { authApi } from '../api/auth.api';
import { apiClient } from '../api/client';
import { telegramService } from '../services/telegram.service';

describe('AuthStore Telegram & Browser Authentication', () => {
  let mockStore: Record<string, string> = {};

  const mockLocalStorage = {
    getItem: (key: string) => mockStore[key] || null,
    setItem: (key: string, value: string) => {
      mockStore[key] = value;
    },
    removeItem: (key: string) => {
      delete mockStore[key];
    },
    clear: () => {
      mockStore = {};
    },
  };

  const mockUser: any = {
    id: 'user-uuid-1',
    telegramId: '12345678',
    globalRole: 'user',
    status: 'active',
    createdAt: '2026-11-22T00:00:00Z',
    updatedAt: '2026-11-22T00:00:00Z',
    profile: {
      displayName: 'Telegram Music Lover',
      username: 'tma_user',
    },
  };

  const mockAuthResponse = {
    accessToken: 'jwt-tma-token-xyz',
    expiresInSec: 900,
    user: mockUser,
  };

  beforeEach(() => {
    (globalThis as any).localStorage = mockLocalStorage;
    mockLocalStorage.clear();
    apiClient.setToken(null);
    useAuthStore.setState({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isLoading: false,
      initCompleted: false,
      error: null,
    });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    mockLocalStorage.clear();
    telegramService.destroy();
  });

  it('authenticates with Telegram initData when running inside TMA', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('query_id=mock_tma_query&hash=abc123');
    const loginSpy = vi.spyOn(authApi, 'loginWithTelegram').mockResolvedValue(mockAuthResponse);

    await useAuthStore.getState().initializeAuth();

    expect(loginSpy).toHaveBeenCalledWith('query_id=mock_tma_query&hash=abc123');
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.accessToken).toBe('jwt-tma-token-xyz');
    expect(state.user?.id).toBe('user-uuid-1');
    expect(state.initCompleted).toBe(true);
    expect(localStorage.getItem('afterhours_access_token')).toBe('jwt-tma-token-xyz');
  });

  it('deduplicates concurrent initializeAuth calls to prevent multiple auth requests', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('query_id=mock_tma_query&hash=abc123');
    const loginSpy = vi.spyOn(authApi, 'loginWithTelegram').mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve(mockAuthResponse),
            10,
          );
        }),
    );

    await Promise.all([
      useAuthStore.getState().initializeAuth(),
      useAuthStore.getState().initializeAuth(),
    ]);

    expect(loginSpy).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('halts and clears credentials when Telegram initData auth fails in TMA (no silent JWT fallback)', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('expired_or_invalid_init_data');
    vi.spyOn(telegramService, 'isTelegramMiniApp').mockReturnValue(true);
    vi.spyOn(authApi, 'loginWithTelegram').mockRejectedValue(new Error('Signature verification failed'));
    localStorage.setItem('afterhours_access_token', 'unrelated-foreign-jwt');
    const meSpy = vi.spyOn(authApi, 'getMe');

    await useAuthStore.getState().initializeAuth();

    // Verify getMe was NOT called to silently authenticate with unrelated stored JWT
    expect(meSpy).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.accessToken).toBeNull();
    expect(state.user).toBeNull();
    expect(state.error).toContain('Telegram authentication failed');
    expect(localStorage.getItem('afterhours_access_token')).toBeNull();
  });

  it('halts and clears credentials when running in TMA but initData is missing', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('');
    vi.spyOn(telegramService, 'isTelegramMiniApp').mockReturnValue(true);
    localStorage.setItem('afterhours_access_token', 'unrelated-foreign-jwt');
    const meSpy = vi.spyOn(authApi, 'getMe');

    await useAuthStore.getState().initializeAuth();

    expect(meSpy).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.accessToken).toBeNull();
    expect(state.user).toBeNull();
    expect(state.error).toContain('Telegram initialization data missing');
    expect(localStorage.getItem('afterhours_access_token')).toBeNull();
  });

  it('permits stored JWT session restoration in normal browser mode when Telegram is not present', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('');
    vi.spyOn(telegramService, 'isTelegramMiniApp').mockReturnValue(false);
    localStorage.setItem('afterhours_access_token', 'stored-valid-jwt');
    const meSpy = vi.spyOn(authApi, 'getMe').mockResolvedValue(mockUser);

    await useAuthStore.getState().initializeAuth();

    expect(meSpy).toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.accessToken).toBe('stored-valid-jwt');
    expect(state.user?.id).toBe('user-uuid-1');
  });

  it('initializes as unauthenticated when in standard browser without stored session', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('');
    vi.spyOn(telegramService, 'isTelegramMiniApp').mockReturnValue(false);
    vi.spyOn(authApi, 'getMe').mockRejectedValue(new Error('401 Unauthorized'));

    await useAuthStore.getState().initializeAuth();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.user).toBeNull();
    expect(state.accessToken).toBeNull();
    expect(state.initCompleted).toBe(true);
  });

  it('loginWithTelegram without arguments pulls initData from telegramService', async () => {
    vi.spyOn(telegramService, 'getInitData').mockReturnValue('auto_fetched_init_data');
    const loginSpy = vi.spyOn(authApi, 'loginWithTelegram').mockResolvedValue(mockAuthResponse);

    await useAuthStore.getState().loginWithTelegram();

    expect(loginSpy).toHaveBeenCalledWith('auto_fetched_init_data');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('logout removes stored token, resets apiClient, and clears auth state', async () => {
    localStorage.setItem('afterhours_access_token', 'active-token');
    apiClient.setToken('active-token');
    useAuthStore.setState({
      user: mockUser,
      accessToken: 'active-token',
      isAuthenticated: true,
      initCompleted: true,
    });
    vi.spyOn(authApi, 'logout').mockResolvedValue({ success: true } as any);

    await useAuthStore.getState().logout();

    expect(localStorage.getItem('afterhours_access_token')).toBeNull();
    expect(apiClient.getToken()).toBeNull();
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.user).toBeNull();
    expect(state.accessToken).toBeNull();
  });

  it('deduplicates concurrent logout calls so authApi.logout is invoked once', async () => {
    localStorage.setItem('afterhours_access_token', 'active-token');
    apiClient.setToken('active-token');
    useAuthStore.setState({
      user: mockUser,
      accessToken: 'active-token',
      isAuthenticated: true,
      initCompleted: true,
    });

    let resolveLogout!: (v: any) => void;
    const logoutSpy = vi.spyOn(authApi, 'logout').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogout = resolve;
        }),
    );

    const p1 = useAuthStore.getState().logout();
    const p2 = useAuthStore.getState().logout();
    await Promise.resolve();
    resolveLogout({ success: true });
    await Promise.all([p1, p2]);

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(localStorage.getItem('afterhours_access_token')).toBeNull();
  });
});
