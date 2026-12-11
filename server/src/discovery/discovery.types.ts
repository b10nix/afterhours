export type DiscoverySongSource = 'custom';
export type DiscoveryAlbumSource = 'custom';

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
    limit: number;
    customItems: CustomDiscoverySongItem[];
  };
  trendingAlbums: {
    source: DiscoveryAlbumSource;
    limit: number;
    customItems: CustomDiscoveryAlbumItem[];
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
  warnings: string[];
}

export function sanitizeApprovedArtworkUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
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
      limit: 12,
      customItems: [],
    },
    trendingAlbums: {
      source: 'custom',
      limit: 12,
      customItems: [],
    },
  };
}
