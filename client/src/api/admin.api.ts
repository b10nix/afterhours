import { apiClient } from './client';
import { LyricsDto, LyricsFormat } from '../types/api.types';

export interface AdminOverviewDto {
  totalUsers: number;
  totalTracks: number;
  storedLyricsCount: number;
  adminOverrideCount: number;
  enhancedCount: number;
  standardCount: number;
  plainCount: number;
  activeJamCount: number;
  generatedAt: string;
}

export interface AdminTrackLyricsListItemDto {
  trackId: string;
  title: string;
  artistName: string;
  albumTitle: string | null;
  coverUrl: string | null;
  durationMs: number;
  externalProvider: string | null;
  externalId: string | null;
  format: LyricsFormat;
  available: boolean;
  isAdminOverride: boolean;
  provider: string | null;
  updatedAt: string | null;
}

export interface AdminLyricsCatalogResponseDto {
  items: AdminTrackLyricsListItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AdminLyricsValidationDto {
  valid: boolean;
  detectedFormat: LyricsFormat;
  lineCount: number;
  syncedLineCount: number;
  wordTimestampCount: number;
  errors: string[];
  warnings: string[];
  summaryLines: string[];
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export interface AdminAuditItemDto {
  id: string;
  action: string;
  actorUserId: string | null;
  actorLabel: string;
  targetId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminTrackLyricsDetailDto {
  track: {
    id: string;
    title: string;
    artistName: string;
    albumTitle: string | null;
    coverUrl: string | null;
    durationMs: number;
    externalProvider: string | null;
    externalId: string | null;
  };
  lyrics: LyricsDto | null;
  rawEditableContent: string;
  isAdminOverride: boolean;
  sourceLabel: string;
  format: LyricsFormat;
  updatedAt: string | null;
  updatedBy: { id: string; username: string | null; displayName: string | null } | null;
  validation: AdminLyricsValidationDto | null;
  recentAudit: AdminAuditItemDto[];
}

export type AdminLyricsExpectedMode = 'auto' | 'enhanced' | 'standard' | 'plain';

export const adminApi = {
  async getOverview(): Promise<AdminOverviewDto> {
    return apiClient.get('/admin/overview');
  },

  async listLyricsCatalog(params: {
    search?: string;
    format?: string;
    availability?: string;
    page?: number;
    limit?: number;
  }): Promise<AdminLyricsCatalogResponseDto> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.format && params.format !== 'all') qs.set('format', params.format);
    if (params.availability && params.availability !== 'all') qs.set('availability', params.availability);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    return apiClient.get(`/admin/lyrics${queryStr ? `?${queryStr}` : ''}`);
  },

  async getTrackLyricsDetail(trackId: string): Promise<AdminTrackLyricsDetailDto> {
    return apiClient.get(`/admin/lyrics/${encodeURIComponent(trackId)}`);
  },

  async validateLyrics(payload: {
    content: string;
    expectedMode?: AdminLyricsExpectedMode;
    trackId?: string;
    durationMs?: number;
    filename?: string;
  }): Promise<{ validation: AdminLyricsValidationDto; previewDto: LyricsDto }> {
    return apiClient.post('/admin/lyrics/validate', payload);
  },

  async uploadLyrics(
    trackId: string,
    payload: {
      content: string;
      expectedMode?: AdminLyricsExpectedMode;
      filename?: string;
    },
  ): Promise<{ action: string; lyrics: LyricsDto; validation: AdminLyricsValidationDto }> {
    return apiClient.post(`/admin/lyrics/${encodeURIComponent(trackId)}/upload`, payload);
  },

  async replaceLyrics(
    trackId: string,
    payload: {
      content: string;
      expectedMode?: AdminLyricsExpectedMode;
      filename?: string;
    },
  ): Promise<{ action: string; lyrics: LyricsDto; validation: AdminLyricsValidationDto }> {
    return apiClient.put(`/admin/lyrics/${encodeURIComponent(trackId)}`, payload);
  },

  async refreshExternalLyrics(trackId: string): Promise<{
    preservedAdminOverride: boolean;
    externalStatus: 'found' | 'unavailable' | 'ambiguous' | 'error';
    externalFormat: LyricsFormat;
    message: string;
    lyrics: LyricsDto;
  }> {
    return apiClient.post(`/admin/lyrics/${encodeURIComponent(trackId)}/refresh`, {});
  },

  async deleteAdminOverride(trackId: string): Promise<{
    deleted: boolean;
    trackId: string;
    fallbackLyrics: LyricsDto | null;
  }> {
    return apiClient.delete(`/admin/lyrics/${encodeURIComponent(trackId)}`);
  },

  async getAuditHistory(params?: { trackId?: string; limit?: number }): Promise<{
    items: AdminAuditItemDto[];
  }> {
    const qs = new URLSearchParams();
    if (params?.trackId) qs.set('trackId', params.trackId);
    if (params?.limit) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    return apiClient.get(`/admin/lyrics/audit${queryStr ? `?${queryStr}` : ''}`);
  },
};
