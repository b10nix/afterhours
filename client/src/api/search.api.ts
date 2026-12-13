import { apiClient } from './client';
import { CatalogSearchResultDto, ExternalTrackDto } from '../types/api.types';

export type SearchCategoryParam = 'all' | 'songs' | 'tracks' | 'albums' | 'artists';
export type SearchProviderFilter = 'all' | 'local' | 'deezer' | 'soundcloud' | 'youtube';

export interface EnrichedCanonicalSnapshotDto {
  canonicalTrackId: string;
  title: string;
  artistName: string;
  artists: string[];
  albumTitle: string | null;
  artworkUrl: string | null;
  releaseDate: string | null;
  isrc: string | null;
  explicit: boolean | null;
  durationMs: number;
  metadataSource: string | null;
  metadataConfidence: number;
}

export const searchApi = {
  async search(
    query: string,
    limit = 20,
    continuation?: string,
    category: SearchCategoryParam = 'all',
    page = 1,
    signal?: AbortSignal,
    mode?: 'fast' | 'full',
    provider?: SearchProviderFilter,
  ): Promise<CatalogSearchResultDto> {
    const encoded = encodeURIComponent(query.trim());
    const contParam = continuation
      ? `&continuation=${encodeURIComponent(continuation)}`
      : '';
    const catParam = category && category !== 'all' ? `&category=${encodeURIComponent(category)}` : '';
    const pageParam = page > 1 ? `&page=${page}` : '';
    const modeParam = mode === 'fast' ? '&mode=fast' : '';
    const providerParam =
      provider && provider !== 'all' ? `&provider=${encodeURIComponent(provider)}` : '';
    const url = `/search?q=${encoded}&limit=${limit}${catParam}${pageParam}${contParam}${modeParam}${providerParam}`;
    return signal ? apiClient.get(url, { signal }) : apiClient.get(url);
  },

  async getRelated(
    videoId: string,
    limit = 12,
  ): Promise<{ tracks: ExternalTrackDto[] }> {
    const encoded = encodeURIComponent(videoId.trim());
    return apiClient.get(`/search/related?videoId=${encoded}&limit=${limit}`);
  },

  async getEnrichment(
    ids: string[],
    signal?: AbortSignal,
  ): Promise<{ tracks: EnrichedCanonicalSnapshotDto[] }> {
    const clean = Array.from(new Set((ids || []).map((id) => id.trim()).filter(Boolean))).slice(
      0,
      30,
    );
    if (clean.length === 0) {
      return { tracks: [] };
    }
    const url = `/search/enrichment?ids=${encodeURIComponent(clean.join(','))}`;
    return signal ? apiClient.get(url, { signal }) : apiClient.get(url);
  },
};
