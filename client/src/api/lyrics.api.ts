import { apiClient } from './client';
import { LyricsAvailabilitySummaryDto, LyricsDto } from '../types/api.types';

export interface LyricsLookupHints {
  trackId?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  durationMs?: number;
  isrc?: string;
  provider?: string;
  externalId?: string;
  retry?: boolean;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildLyricsQuery(hints?: LyricsLookupHints): string {
  if (!hints) return '';
  const params = new URLSearchParams();
  if (hints.trackId) params.set('trackId', hints.trackId);
  if (hints.title) params.set('title', hints.title);
  if (hints.artist) params.set('artist', hints.artist);
  if (hints.album) params.set('album', hints.album);
  const durationMs =
    typeof hints.durationMs === 'number' && hints.durationMs > 0
      ? Math.round(hints.durationMs)
      : typeof hints.durationSec === 'number' && hints.durationSec > 0
        ? Math.round(hints.durationSec * 1000)
        : undefined;
  if (durationMs) params.set('durationMs', String(durationMs));
  if (hints.isrc) params.set('isrc', hints.isrc);
  if (hints.provider) params.set('provider', hints.provider);
  if (hints.externalId) params.set('externalId', hints.externalId);
  if (hints.retry) params.set('retry', 'true');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const lyricsApi = {
  async getLyrics(trackId: string, hints?: LyricsLookupHints): Promise<LyricsDto> {
    if (!UUID_REGEX.test(trackId)) {
      return this.lookupLyrics({ ...hints, trackId });
    }
    const qs = buildLyricsQuery(hints);
    return apiClient.get(`/tracks/${encodeURIComponent(trackId)}/lyrics${qs}`);
  },

  async lookupLyrics(hints: LyricsLookupHints): Promise<LyricsDto> {
    const qs = buildLyricsQuery(hints);
    return apiClient.get(`/lyrics/lookup${qs}`);
  },

  async getCachedAvailability(trackIds: string[]): Promise<LyricsAvailabilitySummaryDto[]> {
    if (trackIds.length === 0) return [];
    return apiClient.post('/lyrics/availability', { trackIds });
  },
};
