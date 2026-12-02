import { apiClient } from './client';

export interface AdminUserListItemDto {
  id: string;
  globalRole: 'user' | 'admin';
  status: 'active' | 'suspended';
  isSuspended: boolean;
  suspensionReason: string | null;
  suspendedAt: string | null;
  createdAt: string;
  updatedAt: string;
  telegramUserId: string | null;
  authProviders: string[];
  profile: {
    username: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    isPublic: boolean;
  };
  activeSessionsCount: number;
  lastSessionAt: string | null;
}

export interface AdminUserSessionSummaryDto {
  id: string;
  isRevoked: boolean;
  revokedAt: string | null;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AdminUserDetailDto extends AdminUserListItemDto {
  suspendedByUserId: string | null;
  stats: {
    playlistsCount: number;
    roomsOwnedCount: number;
    activeSessionsCount: number;
  };
  sessions: AdminUserSessionSummaryDto[];
}

export interface AdminUsersListResponseDto {
  items: AdminUserListItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export const adminUsersApi = {
  async listUsers(params: {
    search?: string;
    status?: 'all' | 'active' | 'suspended';
    role?: 'all' | 'user' | 'admin';
    page?: number;
    limit?: number;
  }): Promise<AdminUsersListResponseDto> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status) qs.set('status', params.status);
    if (params.role) qs.set('role', params.role);
    if (params.page !== undefined) qs.set('page', String(params.page));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    return apiClient.get<AdminUsersListResponseDto>(
      `/admin/users${queryStr ? `?${queryStr}` : ''}`,
    );
  },

  async getUserDetail(userId: string): Promise<AdminUserDetailDto> {
    return apiClient.get<AdminUserDetailDto>(`/admin/users/${userId}`);
  },

  async suspendUser(userId: string, reason: string): Promise<AdminUserDetailDto> {
    return apiClient.post<AdminUserDetailDto>(`/admin/users/${userId}/suspend`, {
      reason,
    });
  },

  async reactivateUser(userId: string, reason?: string): Promise<AdminUserDetailDto> {
    return apiClient.post<AdminUserDetailDto>(`/admin/users/${userId}/reactivate`, {
      reason,
    });
  },

  async revokeSessions(
    userId: string,
  ): Promise<{ revokedSessions: number; disconnectedWs: number }> {
    return apiClient.post<{ revokedSessions: number; disconnectedWs: number }>(
      `/admin/users/${userId}/revoke-sessions`,
      {},
    );
  },
};
