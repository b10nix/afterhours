/**
 * Authentication HTTP API Client
 * Worker 1 Owned: Shell & Design System
 */

import { apiClient } from './client';
import { AuthResponseDto, SafeUserDto, WsTicketDto } from '../types/api.types';

export interface DevLoginParams {
  username?: string;
  role?: 'user' | 'admin';
}

export const authApi = {
  /**
   * Authenticate Telegram user via Mini App initData
   * POST /api/auth/telegram
   */
  async loginWithTelegram(initData: string): Promise<AuthResponseDto> {
    const res = await apiClient.post<AuthResponseDto>('/auth/telegram', { initData });
    if (res?.accessToken) {
      apiClient.setToken(res.accessToken);
    }
    return res;
  },

  /**
   * Development-only authentication bypass (strictly disabled in production)
   * POST /api/auth/dev
   */
  async loginWithDev(username: string = 'dev_user', role: 'user' | 'admin' = 'user'): Promise<AuthResponseDto> {
    const res = await apiClient.post<AuthResponseDto>('/auth/dev', { username, role });
    if (res?.accessToken) {
      apiClient.setToken(res.accessToken);
    }
    return res;
  },

  /**
   * Retrieve currently authenticated user profile
   * GET /api/auth/me
   */
  async getMe(): Promise<SafeUserDto> {
    return apiClient.get<SafeUserDto>('/auth/me');
  },

  /**
   * Revoke current session and clear auth cookie
   * POST /api/auth/logout
   */
  async logout(): Promise<{ message: string }> {
    try {
      return await apiClient.post<{ message: string }>('/auth/logout');
    } finally {
      apiClient.setToken(null);
    }
  },

  /**
   * Generate single-use cryptographic ticket for binary WebSocket connection (60s TTL)
   * POST /api/auth/ws-ticket
   */
  async createWsTicket(): Promise<WsTicketDto> {
    return apiClient.post<WsTicketDto>('/auth/ws-ticket');
  },
};
