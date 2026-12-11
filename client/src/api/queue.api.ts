import { apiClient } from './client';
import { RoomQueueItemDto, TrackDto } from '../types/api.types';

export interface AddToQueuePayload {
  trackId?: string;
  provider?: string;
  externalId?: string;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  durationMs?: number;
  position?: 'end' | 'next';
  allowDuplicate?: boolean;
  expectedRevision?: number;
}

export interface SmartQueueSuggestionDto {
  track: TrackDto;
  reason: string;
}

export const queueApi = {
  async getQueue(roomId: string): Promise<RoomQueueItemDto[]> {
    return apiClient.get(`/rooms/${roomId}/queue`);
  },

  async addToQueue(roomId: string, trackOrId: string | AddToQueuePayload): Promise<RoomQueueItemDto> {
    const body = typeof trackOrId === 'string' ? { trackId: trackOrId } : trackOrId;
    return apiClient.post(`/rooms/${roomId}/queue`, body);
  },

  async removeFromQueue(
    roomId: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<void> {
    const query =
      expectedRevision !== undefined ? `?expectedRevision=${expectedRevision}` : '';
    return apiClient.delete(`/rooms/${roomId}/queue/${itemId}${query}`);
  },

  async reorderQueue(
    roomId: string,
    itemId: string,
    targetPosition: number,
    expectedRevision?: number,
  ): Promise<RoomQueueItemDto[]> {
    return apiClient.post(`/rooms/${roomId}/queue/reorder`, {
      itemId,
      targetPosition,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  async moveToTop(
    roomId: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<RoomQueueItemDto[]> {
    return apiClient.post(`/rooms/${roomId}/queue/move-to-top`, {
      itemId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  async clearQueue(
    roomId: string,
    expectedRevision?: number,
  ): Promise<{ cleared: number; queue: RoomQueueItemDto[] }> {
    return apiClient.post(`/rooms/${roomId}/queue/clear`, {
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  async toggleSmartQueue(
    roomId: string,
    enabled: boolean,
    expectedRevision?: number,
  ): Promise<{ smartQueueEnabled: boolean; queue: RoomQueueItemDto[] }> {
    return apiClient.patch(`/rooms/${roomId}/queue/smart`, {
      enabled,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  async refreshSmartQueue(
    roomId: string,
    expectedRevision?: number,
  ): Promise<RoomQueueItemDto[]> {
    return apiClient.post(`/rooms/${roomId}/queue/smart/refresh`, {
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  async getPersonalSmartSuggestions(params: {
    currentTrackId?: string;
    seedArtist?: string;
    seedTitle?: string;
    excludeTrackIds?: string[];
    recentlyPlayedTrackIds?: string[];
    limit?: number;
  }): Promise<{ candidates: SmartQueueSuggestionDto[] }> {
    return apiClient.post('/me/queue/smart', params);
  },
};
