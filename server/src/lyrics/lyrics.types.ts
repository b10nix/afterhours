export type LyricsFormat = 'enhanced' | 'standard' | 'plain' | 'unavailable';

export type LyricsLookupStatus = 'found' | 'unavailable' | 'ambiguous' | 'error';

export interface LyricsWordSegment {
  id: string;
  text: string;
  leadingSpace: string;
  trailingSpace: string;
  timeMs: number;
  timeSec: number;
}

export interface LyricsLineSegment {
  id: string;
  timeMs: number | null;
  timeSec: number | null;
  endTimeMs?: number | null;
  endTimeSec?: number | null;
  text: string;
  words?: LyricsWordSegment[];
}

export interface LyricsMetadataTags {
  title?: string;
  artist?: string;
  album?: string;
  by?: string;
  offsetMs?: number;
}

export interface NormalizedLyricsResponse {
  trackId: string;
  provider: string;
  providerTrackId?: string | null;
  format: LyricsFormat;
  status: LyricsLookupStatus;
  language?: string | null;
  instrumental: boolean;
  title: string;
  artist: string;
  durationMs: number | null;
  isSynced: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
  segments: LyricsLineSegment[];
  tags?: LyricsMetadataTags;
  matchScore?: number;
  matchSource?:
    | 'exact_id'
    | 'isrc'
    | 'metadata_duration'
    | 'metadata_search'
    | 'db_cache'
    | 'admin_override'
    | 'none';
  isAdminOverride?: boolean;
  updatedAt?: string;
  cache?: {
    hit: boolean;
    layer: 'memory' | 'redis' | 'database' | 'provider';
    cachedAt: string;
  };
  errorMessage?: string;
}

export interface LyricsLookupQuery {
  trackId?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  isrc?: string;
  provider?: string;
  externalId?: string;
  retry?: boolean;
}

export interface LyricsAvailabilitySummary {
  trackId: string;
  format: LyricsFormat;
  available: boolean;
  cached: boolean;
}
