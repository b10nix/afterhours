import { apiClient } from './client';

export interface AdminAuthStatusDto {
  passwordConfigured: boolean;
}

export interface AdminAuthMeDto {
  authenticated: boolean;
  authMethod: 'telegram' | 'web_admin';
  passwordConfigured: boolean;
  sessionId: string | null;
}

export interface AdminLoginResponseDto {
  authenticated: boolean;
  authMethod: 'web_admin';
  csrfToken: string;
  expiresAt: string;
}

export interface AdminWebSessionItemDto {
  id: string;
  isCurrent: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  lastSeenAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export const adminAuthApi = {
  async getStatus(): Promise<AdminAuthStatusDto> {
    return apiClient.get('/admin/auth/status');
  },

  async getMe(): Promise<AdminAuthMeDto> {
    return apiClient.get('/admin/auth/me');
  },

  async login(password: string): Promise<AdminLoginResponseDto> {
    const res = await apiClient.post<AdminLoginResponseDto>('/admin/auth/login', {
      password,
    });
    if (res?.csrfToken) {
      apiClient.setAdminCsrfToken(res.csrfToken);
    }
    return res;
  },

  async bootstrap(
    password: string,
    confirmPassword: string,
  ): Promise<{ configured: true; passwordVersion: number }> {
    return apiClient.post('/admin/auth/bootstrap', { password, confirmPassword });
  },

  async changePassword(
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
  ): Promise<{ rotated: true; passwordVersion: number; reloginRequired: boolean }> {
    return apiClient.post('/admin/auth/change-password', {
      currentPassword,
      newPassword,
      confirmPassword,
    });
  },

  async logout(): Promise<{ loggedOut: true }> {
    const res = await apiClient.post<{ loggedOut: true }>('/admin/auth/logout', {});
    apiClient.setAdminCsrfToken(null);
    return res;
  },

  async listSessions(): Promise<{ sessions: AdminWebSessionItemDto[] }> {
    return apiClient.get('/admin/auth/sessions');
  },

  async revokeOtherSessions(): Promise<{ revokedCount: number }> {
    return apiClient.post('/admin/auth/sessions/revoke-others', {});
  },
};
