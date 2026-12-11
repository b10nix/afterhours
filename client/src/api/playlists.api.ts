import { apiClient } from './client';
import { PlaylistDto, PlaylistItemDto } from '../types/api.types';

export interface CreatePlaylistInput {
  title: string;
  description?: string;
  isPublic?: boolean;
  initialTrackId?: string;
  trackIds?: string[];
}

export interface UpdatePlaylistInput {
  title?: string;
  description?: string;
  isPublic?: boolean;
}

export interface M3uMatchCandidateDto {
  trackId: string | null;
  title: string;
  artistName: string;
  albumTitle: string | null;
  durationMs: number;
  coverUrl: string | null;
  provider: string;
  externalId: string | null;
  score: number;
  matchReason: string;
}

export interface M3uPreviewEntryDto {
  position: number;
  displayTitle: string;
  artist: string | null;
  title: string;
  durationSec: number | null;
  isDuplicate: boolean;
  status: 'exact_match' | 'strong_match' | 'needs_review' | 'unmatched' | 'unavailable';
  confidence: number;
  selectedTrackId: string | null;
  selectedCandidate: M3uMatchCandidateDto | null;
  candidates: M3uMatchCandidateDto[];
  reason: string;
}

export interface M3uImportPreviewDto {
  filename: string;
  detectedTitle: string | null;
  totalEntries: number;
  entries: M3uPreviewEntryDto[];
}

export type PlaylistImportJobStage =
  | 'extracting'
  | 'matching'
  | 'resolving'
  | 'creating'
  | 'completed'
  | 'failed';

export interface PlaylistImportTrackProgressDto {
  position: number;
  playlistItemId?: string | null;
  title: string;
  artist: string;
  durationMs: number;
  status: 'pending' | 'youtube_matched' | 'fallback_matched' | 'unmatched' | 'failed';
  provider: string | null;
  externalId: string | null;
  trackId: string | null;
  matchTier: string | null;
  matchMethod: string | null;
  confidence: number;
  reason: string;
  isDuplicate: boolean;
}

export interface PlaylistImportJobSnapshotDto {
  jobId: string;
  userId: string;
  sourceUrl: string;
  platform: 'youtube' | 'spotify' | 'apple_music';
  stage: PlaylistImportJobStage;
  status?: 'active' | 'completed' | 'failed';
  playlistTitle: string | null;
  playlistDescription: string | null;
  coverUrl: string | null;
  playlistId: string | null;
  isComplete?: boolean;
  truncated?: boolean;
  sourceTrackCount?: number | null;
  warnings?: string[];
  totalTracks: number;
  processedTracks: number;
  summary: {
    youtubeMatched: number;
    fallbackMatched: number;
    unmatched: number;
    failed: number;
  };
  tracks: PlaylistImportTrackProgressDto[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StartUrlImportPayload {
  url: string;
  title?: string;
  description?: string;
  isPublic?: boolean;
  idempotencyKey?: string;
}

export const playlistsApi = {
  async getUserPlaylists(): Promise<PlaylistDto[]> {
    return apiClient.get('/playlists');
  },

  async getPublicPlaylists(page = 1, limit = 20): Promise<{ data: PlaylistDto[]; total: number }> {
    return apiClient.get(`/playlists/public?page=${page}&limit=${limit}`);
  },

  async getPlaylist(id: string): Promise<PlaylistDto> {
    return apiClient.get(`/playlists/${id}`);
  },

  async createPlaylist(dto: CreatePlaylistInput): Promise<PlaylistDto> {
    return apiClient.post('/playlists', dto);
  },

  async updatePlaylist(id: string, dto: UpdatePlaylistInput): Promise<PlaylistDto> {
    return apiClient.patch(`/playlists/${id}`, dto);
  },

  async deletePlaylist(id: string): Promise<{ success: boolean }> {
    return apiClient.delete(`/playlists/${id}`);
  },

  async addTrackToPlaylist(playlistId: string, trackId: string): Promise<PlaylistItemDto> {
    return apiClient.post(`/playlists/${playlistId}/tracks`, { trackId });
  },

  async removeTrackFromPlaylist(playlistId: string, itemId: string): Promise<void> {
    return apiClient.delete(`/playlists/${playlistId}/tracks/${itemId}`);
  },

  async reorderPlaylistTracks(playlistId: string, itemId: string, targetPosition: number): Promise<PlaylistItemDto[]> {
    return apiClient.post(`/playlists/${playlistId}/reorder`, { itemId, targetPosition });
  },

  async uploadCover(
    playlistId: string,
    payload: { dataBase64: string; mimeType?: string; filename?: string },
  ): Promise<PlaylistDto> {
    return apiClient.post(`/playlists/${playlistId}/cover`, payload);
  },

  async removeCover(playlistId: string): Promise<PlaylistDto> {
    return apiClient.delete(`/playlists/${playlistId}/cover`);
  },

  async previewM3uImport(payload: {
    content: string;
    filename?: string;
  }): Promise<M3uImportPreviewDto> {
    return apiClient.post('/playlists/import/m3u/preview', payload);
  },

  async confirmM3uImport(payload: {
    title: string;
    description?: string;
    isPublic?: boolean;
    coverBase64?: string;
    coverMimeType?: string;
    coverFilename?: string;
    entries: Array<{
      position: number;
      trackId?: string | null;
      provider?: string | null;
      externalId?: string | null;
      title?: string;
      artistName?: string | null;
      durationMs?: number;
      coverUrl?: string | null;
      exclude?: boolean;
    }>;
  }): Promise<{ playlist: PlaylistDto; importedCount: number; excludedCount: number }> {
    return apiClient.post('/playlists/import/m3u/confirm', payload);
  },

  async startUrlImport(payload: StartUrlImportPayload): Promise<PlaylistImportJobSnapshotDto> {
    return apiClient.post('/playlists/import/url', payload);
  },

  async getImportJob(jobId: string): Promise<PlaylistImportJobSnapshotDto> {
    return apiClient.get(`/playlists/import/jobs/${encodeURIComponent(jobId)}`);
  },

  async retryImportJob(jobId: string): Promise<PlaylistImportJobSnapshotDto> {
    return apiClient.post(`/playlists/import/jobs/${encodeURIComponent(jobId)}/retry`);
  },
};
