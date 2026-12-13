/**
 * Music Provider Interfaces & Normalized Domain Models
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 */

export interface ProviderCapabilities {
  canSearchTracks: boolean;
  canSearchArtists: boolean;
  canSearchAlbums: boolean;
  canGetTrackDetails: boolean;
  canStream: boolean;
  canSeek: boolean;
  requiresAuth: boolean;
  supportsFullTrackPlayback?: boolean;
  metadataOnly?: boolean;
}

export interface NormalizedTrack {
  id: string; // Composite ID, e.g. "youtube:dQw4w9WgXcQ"
  provider: string; // e.g. "youtube"
  externalId: string; // e.g. "dQw4w9WgXcQ"
  title: string;
  artistName: string;
  uploaderName?: string;
  artistId?: string;
  artists?: string[];
  albumTitle?: string;
  albumId?: string;
  durationMs: number;
  artworkUrl?: string;
  releaseDate?: string;
  isrc?: string;
  explicit?: boolean;
  sourceAttribution: string; // e.g. "YouTube"
  sourceProviders?: string[]; // Merged provider attributions when deduplicated
  isOfficialArtist?: boolean;
  isVerified?: boolean;
  views?: number;
  isPlayable: boolean;
  isAvailable: boolean;
  isPreviewOnly?: boolean;
  metadataAvailable?: boolean;
  hasFullTrackPlayback?: boolean;
  hasPreviewOnlyPlayback?: boolean;
  playbackVerified?: boolean;
  playbackCapabilities: {
    streamType: 'direct_url' | 'stream' | 'none';
    seekable: boolean;
  };
}

export interface ExternalPlaylistResult {
  id: string;
  provider: string;
  externalId: string;
  title: string;
  channelName: string;
  artworkUrl?: string;
  trackCount?: number;
  sourceAttribution: string;
}

export type ExternalSearchProviderFilter =
  | 'all'
  | 'local'
  | 'deezer'
  | 'soundcloud'
  | 'youtube';

export type ProviderSearchStatus =
  | 'ok'
  | 'disabled'
  | 'auth_error'
  | 'rate_limited'
  | 'timeout'
  | 'zero_results'
  | 'error';

export interface ProviderSearchTelemetry {
  provider: string;
  enabled: boolean;
  status: ProviderSearchStatus;
  durationMs: number;
  rawCount: number;
  normalizedCount: number;
  deduplicatedCount: number;
  finalCount: number;
  omittedReason?: string;
}

export interface ExternalDiscoveryResponse {
  tracks: NormalizedTrack[];
  playlists: ExternalPlaylistResult[];
  continuation?: string;
  providerTelemetry?: ProviderSearchTelemetry[];
}

export interface NormalizedArtist {
  id: string;
  provider: string;
  externalId: string;
  name: string;
  bio?: string;
  artworkUrl?: string;
  externalUrl?: string;
  albumCount?: number;
  fanCount?: number;
  verified?: boolean;
  sourceAttribution: string;
}

export type NormalizedAlbumType = 'album' | 'single' | 'ep' | 'compilation' | 'unknown';

export interface NormalizedArtistCredit {
  id?: string;
  name: string;
  role?: 'primary' | 'featured' | 'album_artist' | 'contributor';
}

export interface NormalizedAlbumTrackItem extends NormalizedTrack {
  trackPosition: number;
  discNumber: number;
  artistCredits?: NormalizedArtistCredit[];
}

export interface NormalizedAlbum {
  id: string;
  provider: string;
  externalId: string;
  title: string;
  artistName?: string;
  artistId?: string;
  artists?: NormalizedArtistCredit[];
  artworkUrl?: string;
  externalUrl?: string;
  releaseDate?: string;
  releaseYear?: number;
  albumType?: NormalizedAlbumType;
  trackCount?: number;
  explicit?: boolean;
  tracks?: NormalizedAlbumTrackItem[];
  sourceAttribution: string;
}

export interface PagedCatalogResult<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface ResolvedPlaybackSource {
  sourceType: 'url' | 'file';
  uri: string;
  bitrateKbps?: number;
  seekable: boolean;
  durationMs?: number;
  isPreviewOnly?: boolean;
  headers?: Record<string, string>;
  expiresAt?: number;
  protocol?: string;
  ext?: string;
  codec?: string | null;
  isHls?: boolean;
}

export interface IMusicProvider {
  readonly id: string;
  readonly name: string;
  isEnabled(): boolean;
  getCapabilities(): ProviderCapabilities;
  searchTracks(query: string, limit?: number): Promise<NormalizedTrack[]>;
  searchArtists?(query: string, limit?: number, offset?: number): Promise<NormalizedArtist[]>;
  searchAlbums?(query: string, limit?: number, offset?: number): Promise<NormalizedAlbum[]>;
  getAlbumDetails?(externalId: string): Promise<NormalizedAlbum | null>;
  getAlbumTracks?(
    externalId: string,
    limit?: number,
    offset?: number,
  ): Promise<NormalizedAlbumTrackItem[]>;
  getArtistDetails?(externalId: string): Promise<NormalizedArtist | null>;
  getArtistTopTracks?(
    externalId: string,
    limit?: number,
    offset?: number,
  ): Promise<NormalizedTrack[]>;
  getArtistAlbums?(
    externalId: string,
    limit?: number,
    offset?: number,
  ): Promise<NormalizedAlbum[]>;
  getTrackDetails(externalId: string): Promise<NormalizedTrack | null>;
  resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource | null>;
}
