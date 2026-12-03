import { apiClient } from './client';
import { CatalogSearchResultDto, ExternalTrackDto } from '../types/api.types';

export type SearchCategoryParam = 'all' | 'songs' | 'tracks' | 'albums' | 'artists';

export const searchApi = {
  async search(
    query: string,
    limit = 20,
    continuation?: string,
    category: SearchCategoryParam = 'all',
    page = 1,
    signal?: AbortSignal,
  ): Promise<CatalogSearchResultDto> {
    const encoded = encodeURIComponent(query.trim());
    const contParam = continuation
      ? `&continuation=${encodeURIComponent(continuation)}`
      : '';
    const catParam = category && category !== 'all' ? `&category=${encodeURIComponent(category)}` : '';
    const pageParam = page > 1 ? `&page=${page}` : '';
    const url = `/search?q=${encoded}&limit=${limit}${catParam}${pageParam}${contParam}`;
    return signal ? apiClient.get(url, { signal }) : apiClient.get(url);
  },

  async getRelated(
    videoId: string,
    limit = 12,
  ): Promise<{ tracks: ExternalTrackDto[] }> {
    const encoded = encodeURIComponent(videoId.trim());
    return apiClient.get(`/search/related?videoId=${encoded}&limit=${limit}`);
  },
};
