/**
 * Personal Playback REST API Client
 * Milestone 5.3 Personal Listening Mode
 */

import { apiClient } from './client';
import { RoomPlaybackDto } from '../types/api.types';

export interface PersonalPlaybackDto extends RoomPlaybackDto {
  userId?: string;
  transportMode?: 'direct' | 'mse';
  streamUrl?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  storageBackend?: string;
}

export interface StartPersonalPlaybackPayload {
  trackId?: string;
  provider?: string;
  externalId?: string;
  seekPositionMs?: number;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string | null;
  durationMs?: number;
}

export const personalPlaybackApi = {
  /**
   * Start personal playback of a catalog track or external provider track
   */
  async startPlayback(
    target: string | StartPersonalPlaybackPayload,
  ): Promise<PersonalPlaybackDto> {
    const payload =
      typeof target === 'string' ? { trackId: target } : target;
    return apiClient.post<PersonalPlaybackDto>('/me/playback/play', payload);
  },

  /**
   * Pause personal playback
   */
  async pausePlayback(positionMs?: number): Promise<PersonalPlaybackDto> {
    return apiClient.post<PersonalPlaybackDto>(
      '/me/playback/pause',
      typeof positionMs === 'number' && Number.isFinite(positionMs)
        ? { positionMs: Math.max(0, Math.round(positionMs)) }
        : undefined,
    );
  },

  /**
   * Resume personal playback
   */
  async resumePlayback(): Promise<PersonalPlaybackDto> {
    return apiClient.post<PersonalPlaybackDto>('/me/playback/resume');
  },

  /**
   * Seek personal playback to target offset in milliseconds
   */
  async seekPlayback(positionMs: number): Promise<PersonalPlaybackDto> {
    return apiClient.post<PersonalPlaybackDto>('/me/playback/seek', { positionMs });
  },

  /**
   * Stop personal playback
   */
  async stopPlayback(): Promise<PersonalPlaybackDto> {
    return apiClient.post<PersonalPlaybackDto>('/me/playback/stop');
  },

  /**
   * Get current personal playback state
   */
  async getPlayback(): Promise<PersonalPlaybackDto | null> {
    return apiClient.get<PersonalPlaybackDto | null>('/me/playback');
  },
};
