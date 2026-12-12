import { apiClient } from './client';
import type {
  ConfirmPlaybackHistoryPayload,
  ConfirmPlaybackHistoryResult,
  ListeningHistoryResponseDto,
} from '../types/api.types';

export const historyApi = {
  async getRecentlyPlayed(limit = 30): Promise<ListeningHistoryResponseDto> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return apiClient.get<ListeningHistoryResponseDto>(`/me/history?limit=${safeLimit}`);
  },

  async confirmPlaybackStart(
    payload: ConfirmPlaybackHistoryPayload,
  ): Promise<ConfirmPlaybackHistoryResult> {
    return apiClient.post<ConfirmPlaybackHistoryResult>('/me/history/confirm', payload);
  },
};
