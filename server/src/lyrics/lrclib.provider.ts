import { Injectable, Logger } from '@nestjs/common';
import { ProviderLyricsCandidate } from './lyrics-matcher';

export interface ProviderLookupParams {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  isrc?: string | null;
}

export interface ProviderLookupOutcome {
  status: 'ok' | 'not_found' | 'error';
  exactCandidate?: ProviderLyricsCandidate;
  searchCandidates?: ProviderLyricsCandidate[];
  matchSource?: 'isrc' | 'metadata_duration' | 'metadata_search';
  errorMessage?: string;
}

@Injectable()
export class LrclibLyricsProvider {
  public readonly id = 'lrclib';
  private readonly logger = new Logger(LrclibLyricsProvider.name);
  private readonly userAgent = 'Afterhours-V2 (https://github.com/softmountain83732/afterhours)';

  public async lookup(params: ProviderLookupParams): Promise<ProviderLookupOutcome> {
    const title = (params.title || '').trim();
    const artist = (params.artist || '').trim();
    const album = (params.album || '').trim();
    const duration = params.durationSec && params.durationSec > 0 ? Math.round(params.durationSec) : 0;

    if (!title) {
      return { status: 'not_found' };
    }

    try {
      // 1. Direct exact get by normalized metadata + duration
      if (artist && artist.toLowerCase() !== 'unknown artist') {
        const getParams = new URLSearchParams();
        getParams.set('track_name', title);
        getParams.set('artist_name', artist);
        if (album) getParams.set('album_name', album);
        if (duration > 0) getParams.set('duration', String(duration));

        const getRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
          headers: { 'User-Agent': this.userAgent },
          signal: AbortSignal.timeout(6000),
        });

        if (getRes.ok) {
          const raw = await getRes.json();
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            return {
              status: 'ok',
              exactCandidate: raw as ProviderLyricsCandidate,
              matchSource: 'metadata_duration',
            };
          }
          return { status: 'error', errorMessage: 'Malformed provider response.' };
        }

        if (getRes.status >= 500 || getRes.status === 429) {
          return {
            status: 'error',
            errorMessage: `Lyrics provider temporarily unavailable (HTTP ${getRes.status}).`,
          };
        }
      }

      // 2. Fallback search query on LRCLIB when exact match returned 404 or artist missing
      const queryStr = `${artist && artist !== 'Unknown Artist' ? artist : ''} ${title}`.trim();
      const searchRes = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(queryStr)}`,
        {
          headers: { 'User-Agent': this.userAgent },
          signal: AbortSignal.timeout(6000),
        },
      );

      if (searchRes.ok) {
        const list = await searchRes.json();
        if (!Array.isArray(list)) {
          return { status: 'error', errorMessage: 'Malformed provider search response.' };
        }
        if (list.length === 0) {
          return { status: 'not_found' };
        }
        return {
          status: 'ok',
          searchCandidates: list as ProviderLyricsCandidate[],
          matchSource: 'metadata_search',
        };
      }

      if (searchRes.status === 404) {
        return { status: 'not_found' };
      }

      return {
        status: 'error',
        errorMessage: `Lyrics provider search failed (HTTP ${searchRes.status}).`,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`LRCLIB request error: ${msg}`);
      return {
        status: 'error',
        errorMessage: 'Lyrics service temporarily unreachable.',
      };
    }
  }
}
