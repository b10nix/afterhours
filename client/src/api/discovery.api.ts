import { apiClient } from './client';
import type { TrackDto } from '../types/api.types';

export type DiscoverySongSource = 'lastfm' | 'custom';
export type DiscoveryAlbumSource = 'lastfm_tags' | 'custom';

export interface CustomDiscoverySongItem {
  id: string;
  trackId: string;
  order: number;
  enabled: boolean;
  description?: string | null;
  artworkUrl?: string | null;
}

export interface CustomDiscoveryAlbumItem {
  id: string;
  title: string;
  artistName: string;
  artworkUrl?: string | null;
  trackIds: string[];
  order: number;
  enabled: boolean;
  description?: string | null;
}

export interface DiscoveryConfig {
  trendingSongs: {
    source: DiscoverySongSource;
    lastfmMode: 'global' | 'country';
    country: string;
    limit: number;
    customItems: CustomDiscoverySongItem[];
  };
  trendingAlbums: {
    source: DiscoveryAlbumSource;
    tags: string[];
    limit: number;
    customItems: CustomDiscoveryAlbumItem[];
  };
  lastfm: {
    enabled: boolean;
    refreshIntervalMinutes: number;
    publicApprovalConfirmed: boolean;
    attributionText: string;
  };
}

export interface DiscoverySongDto {
  id: string;
  trackId: string | null;
  title: string;
  artistName: string;
  albumTitle?: string | null;
  rank: number;
  listeners?: number | null;
  durationMs?: number | null;
  artworkUrl?: string | null;
  description?: string | null;
  source: DiscoverySongSource;
  isPlayable: boolean;
  lastfmUrl?: string | null;
  attribution?: string | null;
}

export interface DiscoveryAlbumDto {
  id: string;
  title: string;
  artistName: string;
  rank: number;
  artworkUrl?: string | null;
  description?: string | null;
  source: DiscoveryAlbumSource;
  tag?: string | null;
  tagLabel?: string | null;
  lastfmUrl?: string | null;
  attribution?: string | null;
  trackCount: number;
  playableTrackCount: number;
  isPlayable: boolean;
  trackIds?: string[];
}

export interface DiscoveryViewDto {
  isPublished: boolean;
  isPreview: boolean;
  publishedAt: string | null;
  songsSource: DiscoverySongSource;
  albumsSource: DiscoveryAlbumSource;
  trendingSongs: DiscoverySongDto[];
  trendingAlbums: DiscoveryAlbumDto[];
  attribution: {
    usesLastFm: boolean;
    text: string;
    url: string;
  };
  warnings: string[];
}

export interface LastFmStatusDto {
  configured: boolean;
  enabled: boolean;
  publicApprovalConfirmed: boolean;
  cacheStatus: 'idle' | 'fresh' | 'error';
  lastSuccessfulRefreshAt: string | null;
  lastError: string | null;
}

export interface AdminDiscoveryConfigResponse {
  draft: DiscoveryConfig;
  published: DiscoveryConfig | null;
  isPublished: boolean;
  publishedAt: string | null;
  lastfmStatus: LastFmStatusDto;
}

export const discoveryApi = {
  async getPublicDiscovery(): Promise<DiscoveryViewDto> {
    return apiClient.get('/discovery');
  },

  async resolveTrack(payload: {
    trackId?: string | null;
    artistName: string;
    trackName: string;
  }): Promise<TrackDto> {
    return apiClient.post('/discovery/resolve-track', payload);
  },

  async getAlbumTracklist(params: {
    customAlbumId?: string;
    albumTitle?: string;
    artistName?: string;
  }): Promise<{
    title: string;
    artistName: string;
    tracks: TrackDto[];
    isPlayable: boolean;
  }> {
    const qs = new URLSearchParams();
    if (params.customAlbumId) qs.set('customAlbumId', params.customAlbumId);
    if (params.albumTitle) qs.set('albumTitle', params.albumTitle);
    if (params.artistName) qs.set('artistName', params.artistName);
    return apiClient.get(`/discovery/album-tracks?${qs.toString()}`);
  },
};

export const adminDiscoveryApi = {
  async getConfig(): Promise<AdminDiscoveryConfigResponse> {
    return apiClient.get('/admin/discovery/config');
  },

  async saveDraft(config: DiscoveryConfig): Promise<{
    draft: DiscoveryConfig;
    lastfmStatus: LastFmStatusDto;
  }> {
    return apiClient.put('/admin/discovery/draft', config);
  },

  async previewDraft(config: DiscoveryConfig): Promise<DiscoveryViewDto> {
    return apiClient.post('/admin/discovery/preview', config);
  },

  async refreshCache(config: DiscoveryConfig): Promise<DiscoveryViewDto> {
    return apiClient.post('/admin/discovery/refresh-cache', config);
  },

  async publish(config?: DiscoveryConfig): Promise<{
    published: DiscoveryConfig;
    publishedAt: string;
    view: DiscoveryViewDto;
  }> {
    return apiClient.post('/admin/discovery/publish', config || {});
  },

  async unpublish(): Promise<{ isPublished: boolean }> {
    return apiClient.post('/admin/discovery/unpublish');
  },

  async restore(): Promise<{ draft: DiscoveryConfig }> {
    return apiClient.post('/admin/discovery/restore');
  },

  async searchCatalogTracks(q = '', limit = 20): Promise<TrackDto[]> {
    const qs = new URLSearchParams({ q, limit: String(limit) });
    return apiClient.get(`/admin/discovery/catalog-tracks?${qs.toString()}`);
  },

  async uploadArtwork(dataUrl: string): Promise<{ artworkUrl: string }> {
    return apiClient.post('/admin/discovery/artwork', { dataUrl });
  },
};
