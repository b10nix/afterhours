import { apiClient } from './client';
import {
  AlbumDto,
  ArtistDto,
  CatalogPagedResponseDto,
  GenreDto,
  TrackDto,
} from '../types/api.types';

export const catalogApi = {
  async getTracks(page = 1, limit = 20): Promise<{ data: TrackDto[]; total: number; page: number; limit: number }> {
    return apiClient.get(`/tracks?page=${page}&limit=${limit}`);
  },

  async getTrack(id: string): Promise<TrackDto> {
    return apiClient.get(`/tracks/${id}`);
  },

  async getArtists(page = 1, limit = 20): Promise<{ data: ArtistDto[]; total: number; page: number; limit: number }> {
    return apiClient.get(`/artists?page=${page}&limit=${limit}`);
  },

  async searchArtists(
    query: string,
    page = 1,
    limit = 20,
  ): Promise<CatalogPagedResponseDto<ArtistDto>> {
    const encoded = encodeURIComponent((query || '').trim());
    return apiClient.get(`/artists/search?q=${encoded}&page=${page}&limit=${limit}`);
  },

  async getArtist(id: string): Promise<ArtistDto> {
    return apiClient.get(`/artists/${encodeURIComponent(id)}`);
  },

  async getArtistTopTracks(
    id: string,
    page = 1,
    limit = 20,
  ): Promise<CatalogPagedResponseDto<TrackDto>> {
    return apiClient.get(`/artists/${encodeURIComponent(id)}/top-tracks?page=${page}&limit=${limit}`);
  },

  async getArtistAlbums(
    id: string,
    page = 1,
    limit = 20,
    type?: 'album' | 'single' | 'ep' | 'compilation',
  ): Promise<CatalogPagedResponseDto<AlbumDto>> {
    const typeParam = type ? `&type=${encodeURIComponent(type)}` : '';
    return apiClient.get(
      `/artists/${encodeURIComponent(id)}/albums?page=${page}&limit=${limit}${typeParam}`,
    );
  },

  async getAlbums(page = 1, limit = 20): Promise<{ data: AlbumDto[]; total: number; page: number; limit: number }> {
    return apiClient.get(`/albums?page=${page}&limit=${limit}`);
  },

  async searchAlbums(
    query: string,
    page = 1,
    limit = 20,
  ): Promise<CatalogPagedResponseDto<AlbumDto>> {
    const encoded = encodeURIComponent((query || '').trim());
    return apiClient.get(`/albums/search?q=${encoded}&page=${page}&limit=${limit}`);
  },

  async getAlbum(id: string): Promise<AlbumDto> {
    return apiClient.get(`/albums/${encodeURIComponent(id)}`);
  },

  async getAlbumTracks(
    id: string,
    page = 1,
    limit = 50,
  ): Promise<CatalogPagedResponseDto<TrackDto>> {
    return apiClient.get(`/albums/${encodeURIComponent(id)}/tracks?page=${page}&limit=${limit}`);
  },

  async getGenres(): Promise<GenreDto[]> {
    return apiClient.get('/genres');
  },

  async resolveCanonicalTrack(
    canonicalTrackId: string,
    bypassCache = false,
  ): Promise<FullTrackResolutionDto> {
    return apiClient.post(`/catalog/canonical/${encodeURIComponent(canonicalTrackId)}/resolve`, {
      bypassCache,
    });
  },

  async resolveCanonicalBatch(
    canonicalTrackIds: string[],
  ): Promise<{ results: FullTrackResolutionDto[] }> {
    return apiClient.post('/catalog/resolve-batch', { canonicalTrackIds });
  },
};

export type FullTrackResolutionStatus =
  | 'resolved'
  | 'preview_only'
  | 'metadata_only'
  | 'unavailable'
  | 'temporarily_unavailable'
  | 'provider_restricted'
  | 'provider_disabled';

export interface FullTrackResolutionDto {
  canonicalTrackId: string;
  status: FullTrackResolutionStatus;
  playable: boolean;
  isPreviewOnly: boolean;
  preferredTrackId: string | null;
  preferredProvider: string | null;
  preferredExternalId: string | null;
  sourceKind: 'vault' | 'hot_cache' | 'provider' | null;
  reason: string;
  cached: boolean;
}
