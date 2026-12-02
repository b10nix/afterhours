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

export function isForbiddenLastFmImageUrl(url?: string | null): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.includes('lastfm.freetls.fastly.net') ||
    lower.includes('last.fm') ||
    lower.includes('audioscrobbler.com')
  );
}

export function sanitizeApprovedArtworkUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || isForbiddenLastFmImageUrl(trimmed)) return null;
  if (
    trimmed.startsWith('/api/discovery/artwork/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  ) {
    return trimmed;
  }
  return null;
}

export function createDefaultDiscoveryConfig(): DiscoveryConfig {
  return {
    trendingSongs: {
      source: 'custom',
      lastfmMode: 'global',
      country: 'United States',
      limit: 12,
      customItems: [],
    },
    trendingAlbums: {
      source: 'custom',
      tags: ['indie', 'electronic', 'alternative', 'pop'],
      limit: 12,
      customItems: [],
    },
    lastfm: {
      enabled: true,
      refreshIntervalMinutes: 60,
      publicApprovalConfirmed: false,
      attributionText: 'Data provided by Last.fm',
    },
  };
}
