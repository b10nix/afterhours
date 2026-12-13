import {
  BadRequestException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  extractBaseSongIdentity,
  isSameUnderlyingSong,
  type BaseSongIdentity,
} from '../../common/title-cleaner';
import { createPlaybackHttpException } from '../../rooms/playback-error.util';
import { RedisCacheService } from '../cache/redis-cache.service';
import {
  IMusicProvider,
  NormalizedAlbum,
  NormalizedAlbumTrackItem,
  NormalizedAlbumType,
  NormalizedArtist,
  NormalizedArtistCredit,
  NormalizedTrack,
  PagedCatalogResult,
  ProviderCapabilities,
  ResolvedPlaybackSource,
} from '../interfaces/music-provider.interface';

export type DeezerErrorReason =
  | 'rate_limited'
  | 'timeout'
  | 'region_restricted'
  | 'provider_unavailable'
  | 'invalid_id';

export class DeezerCatalogError extends Error {
  constructor(
    public readonly reason: DeezerErrorReason,
    message: string,
    public readonly statusCode: number = 503,
  ) {
    super(message);
    this.name = 'DeezerCatalogError';
  }
}

export type DeezerCredentialState =
  | 'not_configured'
  | 'configured'
  | 'auth_verified'
  | 'invalid'
  | 'expired_or_unavailable'
  | 'unknown';

export interface DeezerArlStatus {
  configured: boolean;
  syntacticallyValid: boolean;
  sha256Prefix: string | null;
  updatedAt: string | null;
  credentialState?: DeezerCredentialState;
  lastVerification?: DeezerVerificationResult | null;
}

export interface DeezerVerificationResult {
  provider: 'deezer';
  credentialPresent: boolean;
  syntacticallyValid: boolean;
  authVerified: boolean;
  providerReachable: boolean;
  searchFunctional: boolean;
  playbackFunctional: boolean;
  status: 'healthy' | 'valid_public_only' | 'invalid' | 'expired' | 'unavailable';
  checkedAt: string;
  latencyMs: number;
  errorCategory: string;
  details: string;
}

export interface DeezerSimilarRecommendation {
  artistName: string;
  trackName: string;
  deezerTrackId?: string;
  deezerArtistId?: string;
  durationMs?: number;
  source: 'deezer_radio' | 'deezer_seed_top' | 'deezer_related';
}

export interface DeezerRecommendationOptions {
  artistId?: string | null;
  maxSeedArtistTracks?: number;
  maxPerRelatedArtist?: number;
  minDistinctArtists?: number;
  maxRelatedArtistsToFetch?: number;
}

export const DEEZER_REC_CACHE_TTLS_SEC = {
  ARTIST_ID: 24 * 3600,
  ARTIST_ID_MISS: 15 * 60,
  ARTIST_RADIO: 6 * 3600,
  RELATED_ARTISTS: 24 * 3600,
  RELATED_TOP_TRACKS: 12 * 3600,
  FINAL_RECOMMENDATIONS: 6 * 3600,
} as const;

const DEEZER_REC_DEFAULTS = {
  MAX_SEED_ARTIST_TRACKS: 3,
  MAX_PER_RELATED_ARTIST: 2,
  MIN_DISTINCT_ARTISTS: 3,
  MAX_RELATED_ARTISTS: 5,
  RELATED_CONCURRENCY: 2,
  ARTIST_ERROR_COOLDOWN_MS: 5 * 60_000,
} as const;

interface DeezerApiErrorPayload {
  type?: string;
  message?: string;
  code?: number;
}

interface DeezerApiArtist {
  id: number | string;
  name?: string;
  link?: string;
  picture_xl?: string;
  picture_big?: string;
  picture_medium?: string;
  nb_album?: number;
  nb_fan?: number;
  role?: string;
}

interface DeezerApiAlbum {
  id: number | string;
  title?: string;
  link?: string;
  cover_xl?: string;
  cover_big?: string;
  cover_medium?: string;
  release_date?: string;
  record_type?: string;
  nb_tracks?: number;
  explicit_lyrics?: boolean;
  artist?: DeezerApiArtist;
  contributors?: DeezerApiArtist[];
  tracks?: { data?: DeezerApiTrack[] };
  error?: DeezerApiErrorPayload;
}

interface DeezerApiTrack {
  id: number;
  title?: string;
  duration?: number;
  preview?: string;
  readable?: boolean;
  isrc?: string;
  explicit_lyrics?: boolean;
  release_date?: string;
  track_position?: number;
  disk_number?: number;
  link?: string;
  contributors?: Array<{ id?: number | string; name?: string; role?: string }>;
  artist?: DeezerApiArtist;
  album?: { id?: number | string; title?: string; cover_xl?: string; cover_big?: string; cover_medium?: string };
}

interface DeezerApiListResponse<T> {
  data?: T[];
  total?: number;
  next?: string;
  error?: DeezerApiErrorPayload;
}

@Injectable()
export class DeezerProvider implements IMusicProvider {
  public readonly id = 'deezer';
  public readonly name = 'Deezer';
  private readonly logger = new Logger(DeezerProvider.name);
  private readonly enabled: boolean;
  private readonly timeoutMs = 8000;
  private lastVerification: DeezerVerificationResult | null = null;
  private cachedAvailability: {
    value: { available: boolean; country?: string; reason?: string };
    expiresAtMs: number;
  } | null = null;
  private publicRecommendCooldownUntilMs = 0;
  private readonly recommendErrorCooldowns = new Map<string, number>();
  private readonly inFlightRecommend = new Map<string, Promise<DeezerSimilarRecommendation[]>>();
  private readonly memoryRecCache = new Map<
    string,
    { value: unknown; expiresAtMs: number }
  >();

  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly redisCache?: RedisCacheService,
  ) {
    this.enabled = this.configService?.get<boolean>('deezer.enabled', true) ?? true;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getCapabilities(): ProviderCapabilities {
    return {
      canSearchTracks: true,
      canSearchArtists: true,
      canSearchAlbums: true,
      canGetTrackDetails: true,
      canStream: true,
      canSeek: true,
      requiresAuth: false,
    };
  }

  public getSecretsDir(): string {
    const dataDir = this.configService?.get<string>('storage.dataDir', '/app/data') || '/app/data';
    return path.join(dataDir, 'secrets');
  }

  public getEncryptedArlPath(): string {
    return path.join(this.getSecretsDir(), 'deezer.arl.enc');
  }

  private getArlStatusRaw(): Omit<DeezerArlStatus, 'credentialState' | 'lastVerification'> {
    const encPath = this.getEncryptedArlPath();
    if (!fs.existsSync(encPath)) {
      return {
        configured: false,
        syntacticallyValid: false,
        sha256Prefix: null,
        updatedAt: null,
      };
    }

    try {
      const stat = fs.statSync(encPath);
      const decrypted = this.readDecryptedArl();
      const valid = this.isArlSyntacticallyValid(decrypted);
      return {
        configured: Boolean(decrypted),
        syntacticallyValid: valid,
        sha256Prefix: decrypted
          ? crypto.createHash('sha256').update(decrypted).digest('hex').slice(0, 8)
          : null,
        updatedAt: stat.mtime.toISOString(),
      };
    } catch {
      return {
        configured: false,
        syntacticallyValid: false,
        sha256Prefix: null,
        updatedAt: null,
      };
    }
  }

  public getArlStatus(): DeezerArlStatus {
    const raw = this.getArlStatusRaw();
    return {
      ...raw,
      credentialState: this.getCredentialState(raw),
      lastVerification: this.lastVerification,
    };
  }

  public saveEncryptedArl(rawArl: string): DeezerArlStatus {
    const trimmed = typeof rawArl === 'string' ? rawArl.trim() : '';
    if (!this.isArlSyntacticallyValid(trimmed)) {
      throw new BadRequestException(
        'Invalid Deezer ARL format (expected 24-512 printable non-whitespace characters).',
      );
    }

    const secretsDir = this.getSecretsDir();
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(secretsDir, 0o700);
    } catch {}

    const targetPath = this.getEncryptedArlPath();
    const tempPath = `${targetPath}.tmp.${crypto.randomBytes(8).toString('hex')}`;
    const payload = this.encryptString(trimmed);

    try {
      fs.writeFileSync(tempPath, payload, { encoding: 'utf-8', mode: 0o600 });
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {}
      fs.renameSync(tempPath, targetPath);
      try {
        fs.chmodSync(targetPath, 0o600);
      } catch {}
    } catch (err: unknown) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      throw err;
    }

    this.lastVerification = null;
    this.logger.log('Updated encrypted Deezer ARL credential');
    return this.getArlStatus();
  }

  public deleteArl(): DeezerArlStatus {
    const targetPath = this.getEncryptedArlPath();
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
      this.logger.warn('Deleted encrypted Deezer ARL credential');
    }
    this.lastVerification = null;
    return this.getArlStatus();
  }

  public async searchTracks(query: string, limit = 15): Promise<NormalizedTrack[]> {
    const q = (query || '').trim();
    if (!q) return [];

    const take = Math.min(Math.max(1, limit), 25);
    const url = `https://api.deezer.com/search/track?q=${encodeURIComponent(q)}&limit=${take}`;
    const data = await this.fetchJson<DeezerApiListResponse<DeezerApiTrack>>(url);
    const tracks = Array.isArray(data?.data) ? data.data : [];

    return tracks.map((t) => this.normalizeTrack(t));
  }

  public async checkCatalogAvailability(): Promise<{
    available: boolean;
    country?: string;
    reason?: string;
  }> {
    if (!this.isEnabled()) {
      return { available: false, reason: 'disabled' };
    }
    if (this.cachedAvailability && this.cachedAvailability.expiresAtMs > Date.now()) {
      return this.cachedAvailability.value;
    }

    try {
      const infos = await this.fetchJson<{ open?: boolean; country?: string }>(
        'https://api.deezer.com/infos',
      );
      const result = {
        available: infos?.open !== false,
        country: infos?.country,
        ...(infos?.open === false ? { reason: 'region_restricted' } : {}),
      };
      // Cache valid API responses briefly (60s); never cache network/error states
      this.cachedAvailability = {
        value: result,
        expiresAtMs: Date.now() + 60_000,
      };
      return result;
    } catch (err: unknown) {
      const reason =
        err instanceof DeezerCatalogError ? err.reason : 'provider_unavailable';
      return { available: false, reason };
    }
  }

  public async searchAlbums(
    query: string,
    limit = 20,
    offset = 0,
  ): Promise<NormalizedAlbum[]> {
    const paged = await this.searchAlbumsPaged(query, limit, offset);
    return paged.items;
  }

  public async searchAlbumsPaged(
    query: string,
    limit = 20,
    offset = 0,
  ): Promise<PagedCatalogResult<NormalizedAlbum>> {
    const q = (query || '').trim();
    const take = Math.min(Math.max(1, limit), 50);
    const cleanOffset = Math.max(0, offset);
    if (!q) {
      return { items: [], total: 0, offset: cleanOffset, limit: take, hasMore: false };
    }

    const url = `https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&index=${cleanOffset}&limit=${take}`;
    const data = await this.fetchJson<DeezerApiListResponse<DeezerApiAlbum>>(url);
    const raw = Array.isArray(data?.data) ? data.data : [];
    const items = raw.map((a) => this.normalizeAlbum(a));
    const total = Number.isFinite(data?.total) ? Number(data.total) : items.length + cleanOffset;
    const hasMore = Boolean(data?.next) || cleanOffset + items.length < total;
    return { items, total, offset: cleanOffset, limit: take, hasMore };
  }

  public async searchArtists(
    query: string,
    limit = 20,
    offset = 0,
  ): Promise<NormalizedArtist[]> {
    const paged = await this.searchArtistsPaged(query, limit, offset);
    return paged.items;
  }

  public async searchArtistsPaged(
    query: string,
    limit = 20,
    offset = 0,
  ): Promise<PagedCatalogResult<NormalizedArtist>> {
    const q = (query || '').trim();
    const take = Math.min(Math.max(1, limit), 50);
    const cleanOffset = Math.max(0, offset);
    if (!q) {
      return { items: [], total: 0, offset: cleanOffset, limit: take, hasMore: false };
    }

    const url = `https://api.deezer.com/search/artist?q=${encodeURIComponent(q)}&index=${cleanOffset}&limit=${take}`;
    const data = await this.fetchJson<DeezerApiListResponse<DeezerApiArtist>>(url);
    const raw = Array.isArray(data?.data) ? data.data : [];
    const items = raw.map((a) => this.normalizeArtist(a));
    const total = Number.isFinite(data?.total) ? Number(data.total) : items.length + cleanOffset;
    const hasMore = Boolean(data?.next) || cleanOffset + items.length < total;
    return { items, total, offset: cleanOffset, limit: take, hasMore };
  }

  public async getAlbumDetails(externalId: string): Promise<NormalizedAlbum | null> {
    const cleanId = (externalId || '').trim();
    if (!/^\d+$/.test(cleanId)) {
      return null;
    }

    const data = await this.fetchJsonAllowNotFound<DeezerApiAlbum>(
      `https://api.deezer.com/album/${cleanId}`,
    );
    if (!data || !data.id) return null;

    const album = this.normalizeAlbum(data);
    let rawTracks = Array.isArray(data.tracks?.data) ? data.tracks!.data! : [];

    // If album tracklist is truncated in the album payload, fetch paginated tracklist
    if (
      typeof data.nb_tracks === 'number' &&
      data.nb_tracks > rawTracks.length &&
      rawTracks.length < 100
    ) {
      try {
        const extra = await this.fetchJson<DeezerApiListResponse<DeezerApiTrack>>(
          `https://api.deezer.com/album/${cleanId}/tracks?index=0&limit=100`,
        );
        if (Array.isArray(extra?.data) && extra.data.length > rawTracks.length) {
          rawTracks = extra.data;
        }
      } catch {
        // Keep partial tracklist if secondary pagination fails
      }
    }

    album.tracks = rawTracks.map((t, idx) =>
      this.normalizeAlbumTrack(t, idx + 1, {
        id: album.externalId,
        title: album.title,
        artworkUrl: album.artworkUrl,
        releaseDate: album.releaseDate,
        artistName: album.artistName,
        artistId: album.artistId,
      }),
    );
    return album;
  }

  public async getAlbumTracks(
    externalId: string,
    limit = 100,
    offset = 0,
  ): Promise<NormalizedAlbumTrackItem[]> {
    const cleanId = (externalId || '').trim();
    if (!/^\d+$/.test(cleanId)) {
      return [];
    }
    const take = Math.min(Math.max(1, limit), 100);
    const cleanOffset = Math.max(0, offset);
    const data = await this.fetchJsonAllowNotFound<DeezerApiListResponse<DeezerApiTrack>>(
      `https://api.deezer.com/album/${cleanId}/tracks?index=${cleanOffset}&limit=${take}`,
    );
    const raw = Array.isArray(data?.data) ? data!.data! : [];
    return raw.map((t, idx) => this.normalizeAlbumTrack(t, cleanOffset + idx + 1));
  }

  public async getArtistDetails(externalId: string): Promise<NormalizedArtist | null> {
    const cleanId = (externalId || '').trim();
    if (!/^\d+$/.test(cleanId)) {
      return null;
    }
    const data = await this.fetchJsonAllowNotFound<DeezerApiArtist & { error?: DeezerApiErrorPayload }>(
      `https://api.deezer.com/artist/${cleanId}`,
    );
    if (!data || !data.id) return null;
    return this.normalizeArtist(data);
  }

  public async getArtistTopTracks(
    externalId: string,
    limit = 25,
    offset = 0,
  ): Promise<NormalizedTrack[]> {
    const paged = await this.getArtistTopTracksPaged(externalId, limit, offset);
    return paged.items;
  }

  public async getArtistTopTracksPaged(
    externalId: string,
    limit = 25,
    offset = 0,
  ): Promise<PagedCatalogResult<NormalizedTrack>> {
    const cleanId = (externalId || '').trim();
    const take = Math.min(Math.max(1, limit), 50);
    const cleanOffset = Math.max(0, offset);
    if (!/^\d+$/.test(cleanId)) {
      return { items: [], total: 0, offset: cleanOffset, limit: take, hasMore: false };
    }
    const data = await this.fetchJsonAllowNotFound<DeezerApiListResponse<DeezerApiTrack>>(
      `https://api.deezer.com/artist/${cleanId}/top?index=${cleanOffset}&limit=${take}`,
    );
    const raw = Array.isArray(data?.data) ? data!.data! : [];
    const items = raw.map((t) => this.normalizeTrack(t));
    const total = Number.isFinite(data?.total) ? Number(data!.total) : items.length + cleanOffset;
    const hasMore = Boolean(data?.next) || cleanOffset + items.length < total;
    return { items, total, offset: cleanOffset, limit: take, hasMore };
  }

  public async getArtistAlbums(
    externalId: string,
    limit = 25,
    offset = 0,
  ): Promise<NormalizedAlbum[]> {
    const paged = await this.getArtistAlbumsPaged(externalId, limit, offset);
    return paged.items;
  }

  public async getArtistAlbumsPaged(
    externalId: string,
    limit = 25,
    offset = 0,
  ): Promise<PagedCatalogResult<NormalizedAlbum>> {
    const cleanId = (externalId || '').trim();
    const take = Math.min(Math.max(1, limit), 50);
    const cleanOffset = Math.max(0, offset);
    if (!/^\d+$/.test(cleanId)) {
      return { items: [], total: 0, offset: cleanOffset, limit: take, hasMore: false };
    }
    const data = await this.fetchJsonAllowNotFound<DeezerApiListResponse<DeezerApiAlbum>>(
      `https://api.deezer.com/artist/${cleanId}/albums?index=${cleanOffset}&limit=${take}`,
    );
    const raw = Array.isArray(data?.data) ? data!.data! : [];
    const items = raw.map((a) => this.normalizeAlbum(a));
    const total = Number.isFinite(data?.total) ? Number(data!.total) : items.length + cleanOffset;
    const hasMore = Boolean(data?.next) || cleanOffset + items.length < total;
    return { items, total, offset: cleanOffset, limit: take, hasMore };
  }

  /**
   * Keyless Deezer public catalog recommendation engine used by Smart Queue.
   * Never returns playable audio URLs (Deezer 30s previews are never treated as full-length audio).
   */
  public async findArtistIdByName(artistName: string): Promise<string | null> {
    const cleanName = (artistName || '').trim();
    if (!cleanName || !this.isEnabled()) return null;

    const normTarget = this.normalizeRecommendationKey(cleanName);
    if (!normTarget) return null;

    const cacheKey = `deezer:rec:v1:artist-id:${normTarget}`;
    const cached = await this.getRecCached<{ artistId: string | null }>(cacheKey);
    if (cached !== null) {
      return cached.artistId;
    }

    if (this.isRecommendationCoolingDown(`lookup:${normTarget}`)) {
      return null;
    }

    try {
      const url = `https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanName)}&limit=8`;
      const res = await this.fetchJsonPublicRecommendation<DeezerApiListResponse<DeezerApiArtist>>(
        url,
        `lookup:${normTarget}`,
      );
      if (!res.ok) {
        return null;
      }

      const artists = Array.isArray(res.data?.data) ? res.data.data : [];
      if (artists.length === 0) {
        await this.setRecCached(
          cacheKey,
          { artistId: null },
          DEEZER_REC_CACHE_TTLS_SEC.ARTIST_ID_MISS,
        );
        return null;
      }

      const normNoLeadingThe = normTarget.replace(/^the\s+/, '');
      const exactMatches = artists.filter((a) => {
        const candNorm = this.normalizeRecommendationKey(a.name || '');
        if (!candNorm) return false;
        return (
          candNorm === normTarget ||
          (normNoLeadingThe.length >= 2 &&
            candNorm.replace(/^the\s+/, '') === normNoLeadingThe)
        );
      });

      if (exactMatches.length === 0) {
        await this.setRecCached(
          cacheKey,
          { artistId: null },
          DEEZER_REC_CACHE_TTLS_SEC.ARTIST_ID_MISS,
        );
        return null;
      }

      let chosen: DeezerApiArtist | null = null;
      if (exactMatches.length === 1) {
        chosen = exactMatches[0];
      } else {
        const ranked = [...exactMatches].sort(
          (a, b) => Number(b.nb_fan ?? 0) - Number(a.nb_fan ?? 0),
        );
        const topFans = Number(ranked[0]?.nb_fan ?? 0);
        const secondFans = Number(ranked[1]?.nb_fan ?? 0);
        if (topFans >= 1000 && topFans >= secondFans * 3) {
          chosen = ranked[0];
        }
      }

      const artistId = chosen?.id ? String(chosen.id) : null;
      await this.setRecCached(
        cacheKey,
        { artistId },
        artistId
          ? DEEZER_REC_CACHE_TTLS_SEC.ARTIST_ID
          : DEEZER_REC_CACHE_TTLS_SEC.ARTIST_ID_MISS,
      );
      return artistId;
    } catch (err: unknown) {
      this.logger.debug(
        `[DeezerRecommend] Artist lookup failed for "${cleanName}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  public async getArtistRadio(
    artistId: string,
    limit = 20,
  ): Promise<DeezerSimilarRecommendation[]> {
    const cleanId = (artistId || '').trim();
    if (!/^\d+$/.test(cleanId) || !this.isEnabled()) return [];

    const take = Math.min(Math.max(1, limit), 25);
    const cacheKey = `deezer:rec:v1:radio:${cleanId}`;
    const cached = await this.getRecCached<DeezerSimilarRecommendation[]>(cacheKey);
    if (cached !== null) {
      return cached.slice(0, take);
    }

    if (this.isRecommendationCoolingDown(`radio:${cleanId}`)) return [];

    try {
      const res = await this.fetchJsonPublicRecommendation<DeezerApiListResponse<DeezerApiTrack>>(
        `https://api.deezer.com/artist/${cleanId}/radio?limit=25`,
        `radio:${cleanId}`,
      );
      if (!res.ok) return [];
      const rows = Array.isArray(res.data?.data) ? res.data.data : [];
      const mapped = this.mapPublicRecommendTracks(rows, 'deezer_radio');
      if (mapped.length > 0) {
        await this.setRecCached(
          cacheKey,
          mapped,
          DEEZER_REC_CACHE_TTLS_SEC.ARTIST_RADIO,
        );
      }
      return mapped.slice(0, take);
    } catch (err: unknown) {
      this.logger.debug(
        `[DeezerRecommend] /artist/${cleanId}/radio unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  public async getRelatedArtists(
    artistId: string,
    limit = 6,
  ): Promise<Array<{ id: string; name: string }>> {
    const cleanId = (artistId || '').trim();
    if (!/^\d+$/.test(cleanId) || !this.isEnabled()) return [];

    const take = Math.min(Math.max(1, limit), 10);
    const cacheKey = `deezer:rec:v1:related:${cleanId}`;
    const cached = await this.getRecCached<Array<{ id: string; name: string }>>(cacheKey);
    if (cached !== null) {
      return cached.slice(0, take);
    }

    if (this.isRecommendationCoolingDown(`related:${cleanId}`)) return [];

    try {
      const res = await this.fetchJsonPublicRecommendation<DeezerApiListResponse<DeezerApiArtist>>(
        `https://api.deezer.com/artist/${cleanId}/related?limit=10`,
        `related:${cleanId}`,
      );
      if (!res.ok) return [];
      const rows = Array.isArray(res.data?.data) ? res.data.data : [];
      const mapped = rows
        .map((a) => ({
          id: a?.id ? String(a.id) : '',
          name: (a?.name || '').trim(),
        }))
        .filter((a) => /^\d+$/.test(a.id) && Boolean(a.name));
      if (mapped.length > 0) {
        await this.setRecCached(
          cacheKey,
          mapped,
          DEEZER_REC_CACHE_TTLS_SEC.RELATED_ARTISTS,
        );
      }
      return mapped.slice(0, take);
    } catch (err: unknown) {
      this.logger.debug(
        `[DeezerRecommend] /artist/${cleanId}/related unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  public async getArtistTopTracksForRecommendations(
    artistId: string,
    limit = 5,
    sourceTag: 'deezer_seed_top' | 'deezer_related' = 'deezer_related',
  ): Promise<DeezerSimilarRecommendation[]> {
    const cleanId = (artistId || '').trim();
    if (!/^\d+$/.test(cleanId) || !this.isEnabled()) return [];

    const take = Math.min(Math.max(1, limit), 10);
    const cacheKey = `deezer:rec:v1:top:${cleanId}`;
    const cached = await this.getRecCached<DeezerSimilarRecommendation[]>(cacheKey);
    if (cached !== null) {
      return cached.slice(0, take).map((item) => ({ ...item, source: sourceTag }));
    }

    if (this.isRecommendationCoolingDown(`top:${cleanId}`)) return [];

    try {
      const res = await this.fetchJsonPublicRecommendation<DeezerApiListResponse<DeezerApiTrack>>(
        `https://api.deezer.com/artist/${cleanId}/top?limit=10`,
        `top:${cleanId}`,
      );
      if (!res.ok) return [];
      const rows = Array.isArray(res.data?.data) ? res.data.data : [];
      const mapped = this.mapPublicRecommendTracks(rows, sourceTag);
      if (mapped.length > 0) {
        await this.setRecCached(
          cacheKey,
          mapped,
          DEEZER_REC_CACHE_TTLS_SEC.RELATED_TOP_TRACKS,
        );
      }
      return mapped.slice(0, take);
    } catch (err: unknown) {
      this.logger.debug(
        `[DeezerRecommend] /artist/${cleanId}/top unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  public async getSimilarTrackRecommendations(
    artistName: string,
    excludeTitle?: string,
    limit = 15,
    options?: DeezerRecommendationOptions,
  ): Promise<DeezerSimilarRecommendation[]> {
    const cleanArtist = (artistName || '').trim();
    const explicitArtistId =
      options?.artistId && /^\d+$/.test(options.artistId.trim())
        ? options.artistId.trim()
        : null;
    if ((!cleanArtist && !explicitArtistId) || !this.isEnabled()) return [];

    const artistId = explicitArtistId || (await this.findArtistIdByName(cleanArtist));
    if (!artistId) {
      return [];
    }

    const take = Math.min(Math.max(1, limit), 25);
    const seedIdentity = excludeTitle
      ? extractBaseSongIdentity(excludeTitle, cleanArtist)
      : null;
    const normExcludeBase = seedIdentity?.normalizedBaseTitle || this.normalizeRecommendationKey(excludeTitle || '');
    const normSeedArtist = seedIdentity?.normalizedPrimaryArtist || this.normalizeRecommendationKey(cleanArtist);

    const maxSeedArtistTracks = Math.max(
      0,
      options?.maxSeedArtistTracks ?? DEEZER_REC_DEFAULTS.MAX_SEED_ARTIST_TRACKS,
    );
    const maxPerRelatedArtist = Math.max(
      1,
      options?.maxPerRelatedArtist ?? DEEZER_REC_DEFAULTS.MAX_PER_RELATED_ARTIST,
    );
    const minDistinctArtists = Math.max(
      1,
      options?.minDistinctArtists ?? DEEZER_REC_DEFAULTS.MIN_DISTINCT_ARTISTS,
    );
    const maxRelatedArtistsToFetch = Math.min(
      Math.max(1, options?.maxRelatedArtistsToFetch ?? DEEZER_REC_DEFAULTS.MAX_RELATED_ARTISTS),
      8,
    );

    const setCacheKey = `smartqueue:v2:deezer:rec:${artistId}:${normExcludeBase || '_'}:s${maxSeedArtistTracks}:r${maxPerRelatedArtist}`;
    const cachedSet = await this.getRecCached<DeezerSimilarRecommendation[]>(setCacheKey);
    if (cachedSet !== null) {
      return cachedSet.slice(0, take);
    }

    const inflight = this.inFlightRecommend.get(setCacheKey);
    if (inflight) {
      const shared = await inflight;
      return shared.slice(0, take);
    }

    const runPromise = (async (): Promise<DeezerSimilarRecommendation[]> => {
      const radioTracks = await this.getArtistRadio(artistId, Math.max(take * 2, 20));
      const distinctNonSeedInRadio = new Set<string>();
      const distinctSeedTrackKeys = new Set<string>();
      let radioNonSeedCount = 0;

      for (const item of radioTracks) {
        const candId = extractBaseSongIdentity(item.trackName, item.artistName);
        if (!candId.normalizedPrimaryArtist || !candId.normalizedBaseTitle) continue;
        if (seedIdentity && isSameUnderlyingSong(seedIdentity, candId)) {
          continue;
        }
        if (this.isSameArtistRecommendation(item, artistId, normSeedArtist)) {
          distinctSeedTrackKeys.add(candId.normalizedBaseTitle);
        } else {
          distinctNonSeedInRadio.add(candId.normalizedPrimaryArtist);
          radioNonSeedCount += 1;
        }
      }

      const rawCandidates: DeezerSimilarRecommendation[] = [...radioTracks];

      const needsRelatedSupplement =
        radioTracks.length < take ||
        distinctNonSeedInRadio.size < minDistinctArtists ||
        radioNonSeedCount < Math.min(take, Math.max(3, minDistinctArtists));

      if (needsRelatedSupplement && Date.now() >= this.publicRecommendCooldownUntilMs) {
        const related = await this.getRelatedArtists(artistId, maxRelatedArtistsToFetch);
        const targets = related.slice(0, maxRelatedArtistsToFetch);
        const relatedTrackLists = await this.mapWithBoundedConcurrency(
          targets,
          DEEZER_REC_DEFAULTS.RELATED_CONCURRENCY,
          async (rel) => {
            if (Date.now() < this.publicRecommendCooldownUntilMs) return [];
            return this.getArtistTopTracksForRecommendations(rel.id, 4, 'deezer_related');
          },
        );
        for (const tops of relatedTrackLists) {
          rawCandidates.push(...tops);
        }
      }

      // Also fetch seed artist's own top tracks when distinct seed tracks < maxSeedArtistTracks
      if (
        maxSeedArtistTracks > 0 &&
        distinctSeedTrackKeys.size < maxSeedArtistTracks &&
        Date.now() >= this.publicRecommendCooldownUntilMs
      ) {
        const seedTopTracks = await this.getArtistTopTracksForRecommendations(
          artistId,
          Math.max(maxSeedArtistTracks * 2, 6),
          'deezer_seed_top',
        );
        rawCandidates.push(...seedTopTracks);
      }

      const deduped = this.deduplicateAndExcludeSeed(
        rawCandidates,
        seedIdentity,
        normSeedArtist,
        normExcludeBase,
      );
      const diversified = this.diversifyAndInterleaveRecommendations(
        deduped,
        artistId,
        normSeedArtist,
        Math.max(take, 20),
        maxSeedArtistTracks,
        maxPerRelatedArtist,
      );

      if (diversified.length > 0) {
        await this.setRecCached(
          setCacheKey,
          diversified,
          DEEZER_REC_CACHE_TTLS_SEC.FINAL_RECOMMENDATIONS,
        );
      }

      return diversified;
    })().finally(() => {
      if (this.inFlightRecommend.get(setCacheKey) === runPromise) {
        this.inFlightRecommend.delete(setCacheKey);
      }
    });

    this.inFlightRecommend.set(setCacheKey, runPromise);
    const result = await runPromise;
    return result.slice(0, take);
  }

  private normalizeRecommendationKey(raw: string): string {
    return String(raw || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private isSameArtistRecommendation(
    item: DeezerSimilarRecommendation,
    seedArtistId: string,
    normSeedArtist: string,
  ): boolean {
    if (item.deezerArtistId && seedArtistId && item.deezerArtistId === seedArtistId) {
      return true;
    }
    const itemArtistNorm = this.normalizeRecommendationKey(item.artistName);
    return Boolean(normSeedArtist && itemArtistNorm && itemArtistNorm === normSeedArtist);
  }

  private deduplicateAndExcludeSeed(
    candidates: DeezerSimilarRecommendation[],
    seedIdentity: BaseSongIdentity | null,
    normSeedArtist: string,
    normExcludeTitle: string,
  ): DeezerSimilarRecommendation[] {
    const deduped: DeezerSimilarRecommendation[] = [];
    const seenTrackIds = new Set<string>();
    const seenBaseIdentities: BaseSongIdentity[] = [];

    for (const item of candidates) {
      const candIdentity = extractBaseSongIdentity(item.trackName, item.artistName);
      const normA = candIdentity.normalizedPrimaryArtist || this.normalizeRecommendationKey(item.artistName);
      const normT = candIdentity.normalizedBaseTitle || this.normalizeRecommendationKey(item.trackName);
      if (!normA || !normT) continue;

      if (seedIdentity && isSameUnderlyingSong(seedIdentity, candIdentity)) {
        continue;
      }
      if (normExcludeTitle && normSeedArtist && normA === normSeedArtist && normT === normExcludeTitle) {
        continue;
      }
      if (item.deezerTrackId && seenTrackIds.has(item.deezerTrackId)) continue;
      if (seenBaseIdentities.some((seen) => isSameUnderlyingSong(seen, candIdentity))) {
        continue;
      }
      if (item.deezerTrackId) seenTrackIds.add(item.deezerTrackId);
      seenBaseIdentities.push(candIdentity);
      deduped.push(item);
    }

    return deduped;
  }

  private diversifyAndInterleaveRecommendations(
    candidates: DeezerSimilarRecommendation[],
    seedArtistId: string,
    normSeedArtist: string,
    limit: number,
    maxSeedArtistTracks: number,
    maxPerRelatedArtist: number,
  ): DeezerSimilarRecommendation[] {
    const seedBucket: DeezerSimilarRecommendation[] = [];
    const relatedBuckets = new Map<string, DeezerSimilarRecommendation[]>();

    for (const item of candidates) {
      if (this.isSameArtistRecommendation(item, seedArtistId, normSeedArtist)) {
        if (!item.deezerTrackId || !seedBucket.some((s) => s.deezerTrackId === item.deezerTrackId)) {
          seedBucket.push(item);
        }
      } else {
        const artistKey =
          extractBaseSongIdentity(item.trackName, item.artistName).normalizedPrimaryArtist ||
          this.normalizeRecommendationKey(item.artistName);
        if (!relatedBuckets.has(artistKey)) {
          relatedBuckets.set(artistKey, []);
        }
        relatedBuckets.get(artistKey)!.push(item);
      }
    }

    // Prefer studio (non-alternate) seed tracks ahead of remixes/live versions of distinct songs
    seedBucket.sort((a, b) => {
      const aAlt = extractBaseSongIdentity(a.trackName, a.artistName).isAlternateVersion ? 1 : 0;
      const bAlt = extractBaseSongIdentity(b.trackName, b.artistName).isAlternateVersion ? 1 : 0;
      return aAlt - bAlt;
    });

    const cappedSeed = seedBucket.slice(0, maxSeedArtistTracks);
    const picked: DeezerSimilarRecommendation[] = [];
    const pickedTrackKeys = new Set<string>();
    const addPicked = (item: DeezerSimilarRecommendation): boolean => {
      if (picked.length >= limit) return false;
      const candId = extractBaseSongIdentity(item.trackName, item.artistName);
      const key = item.deezerTrackId || candId.dedupeKey || `${item.artistName}|${item.trackName}`;
      if (pickedTrackKeys.has(key)) return false;
      pickedTrackKeys.add(key);
      picked.push(item);
      return true;
    };

    const artistKeys = Array.from(relatedBuckets.keys());
    let seedIdx = 0;

    for (let round = 0; round < maxPerRelatedArtist && picked.length < limit; round++) {
      for (let i = 0; i < artistKeys.length && picked.length < limit; i++) {
        const bucket = relatedBuckets.get(artistKeys[i])!;
        if (round < bucket.length) {
          addPicked(bucket[round]);
        }
        // Interleave seed-artist tracks periodically alongside related artists
        if (seedIdx < cappedSeed.length && (round === 0 || i % 2 === 1) && picked.length < limit) {
          if (i % 2 === 0 || artistKeys.length <= 2) {
            addPicked(cappedSeed[seedIdx++]);
          }
        }
      }
      if (seedIdx < cappedSeed.length && picked.length < limit) {
        addPicked(cappedSeed[seedIdx++]);
      }
    }

    while (seedIdx < cappedSeed.length && picked.length < limit) {
      addPicked(cappedSeed[seedIdx++]);
    }

    return picked;
  }

  private async mapWithBoundedConcurrency<T, R>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
  ): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIdx = 0;
    const workerCount = Math.min(Math.max(1, concurrency), items.length);

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIdx < items.length) {
          const idx = nextIdx++;
          results[idx] = await worker(items[idx]);
        }
      }),
    );

    return results;
  }

  private isRecommendationCoolingDown(cooldownKey: string): boolean {
    const now = Date.now();
    if (now < this.publicRecommendCooldownUntilMs) return true;
    const artistUntil = this.recommendErrorCooldowns.get(cooldownKey);
    if (artistUntil && now < artistUntil) return true;
    if (artistUntil && now >= artistUntil) {
      this.recommendErrorCooldowns.delete(cooldownKey);
    }
    return false;
  }

  private setArtistErrorCooldown(cooldownKey?: string): void {
    if (!cooldownKey) return;
    this.setBoundedCache(
      this.recommendErrorCooldowns,
      cooldownKey,
      Date.now() + DEEZER_REC_DEFAULTS.ARTIST_ERROR_COOLDOWN_MS,
      300,
    );
  }

  private async getRecCached<T>(key: string): Promise<T | null> {
    if (this.redisCache) {
      try {
        const hit = await this.redisCache.get<T>(key);
        if (hit !== null && hit !== undefined) {
          return hit;
        }
      } catch {
        // Fall through to in-memory cache
      }
    }
    const entry = this.memoryRecCache.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      this.memoryRecCache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private async setRecCached<T>(key: string, value: T, ttlSec: number): Promise<void> {
    if (this.redisCache) {
      try {
        await this.redisCache.set(key, value, ttlSec);
        return;
      } catch {
        // Fall through to in-memory cache
      }
    }
    this.setBoundedCache(
      this.memoryRecCache,
      key,
      {
        value,
        expiresAtMs: Date.now() + Math.max(1, ttlSec) * 1000,
      },
      300,
    );
  }

  private mapPublicRecommendTracks(
    rows: DeezerApiTrack[],
    source: 'deezer_radio' | 'deezer_seed_top' | 'deezer_related',
  ): DeezerSimilarRecommendation[] {
    const mapped: DeezerSimilarRecommendation[] = [];
    for (const t of rows) {
      if (!t || t.readable === false) continue;
      const trackName = (t.title || '').trim();
      const artistName = (t.artist?.name || '').trim();
      if (!trackName || !artistName) continue;
      mapped.push({
        artistName,
        trackName,
        ...(t.id ? { deezerTrackId: String(t.id) } : {}),
        ...(t.artist?.id ? { deezerArtistId: String(t.artist.id) } : {}),
        ...(typeof t.duration === 'number' && t.duration > 0
          ? { durationMs: Math.round(t.duration * 1000) }
          : {}),
        source,
      });
    }
    return mapped;
  }

  private setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, maxSize = 200): void {
    if (map.size >= maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, value);
  }

  private async fetchJsonPublicRecommendation<T extends { error?: DeezerApiErrorPayload }>(
    url: string,
    cooldownKey?: string,
  ): Promise<{ ok: true; data: T } | { ok: false }> {
    if (Date.now() < this.publicRecommendCooldownUntilMs) {
      return { ok: false };
    }
    if (cooldownKey && this.isRecommendationCoolingDown(cooldownKey)) {
      return { ok: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 6000));
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
      });

      if (response.status === 429) {
        const retryAfterRaw = response.headers?.get?.('retry-after');
        const retrySec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        const cooldownMs =
          Number.isFinite(retrySec) && retrySec > 0
            ? Math.min(retrySec * 1000, 300_000)
            : 30_000;
        this.publicRecommendCooldownUntilMs = Date.now() + cooldownMs;
        this.logger.warn(
          `[DeezerRecommend] Rate limited (429); backing off for ${Math.round(cooldownMs / 1000)}s`,
        );
        return { ok: false };
      }

      if (response.status === 403 || response.status === 404 || !response.ok) {
        this.setArtistErrorCooldown(cooldownKey);
        return { ok: false };
      }

      let json: T | null = null;
      try {
        json = (await response.json()) as T;
      } catch {
        this.setArtistErrorCooldown(cooldownKey);
        return { ok: false };
      }

      if (json && typeof json === 'object' && json.error) {
        const code = Number(json.error.code ?? 0);
        if (code === 4) {
          this.publicRecommendCooldownUntilMs = Date.now() + 30_000;
        } else {
          this.setArtistErrorCooldown(cooldownKey);
        }
        return { ok: false };
      }

      if (!json || typeof json !== 'object') {
        this.setArtistErrorCooldown(cooldownKey);
        return { ok: false };
      }

      return { ok: true, data: json };
    } catch {
      this.setArtistErrorCooldown(cooldownKey);
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  public async getTrackDetails(externalId: string): Promise<NormalizedTrack | null> {
    const cleanId = (externalId || '').trim();
    if (!/^\d+$/.test(cleanId)) {
      return null;
    }

    try {
      const t = await this.fetchJson<DeezerApiTrack & { error?: unknown }>(
        `https://api.deezer.com/track/${cleanId}`,
      );
      if (!t || t.error || !t.id) return null;
      return this.normalizeTrack(t);
    } catch {
      return null;
    }
  }

  public async resolvePlayback(externalId: string): Promise<ResolvedPlaybackSource> {
    const cleanId = (externalId || '').trim();
    if (!/^\d+$/.test(cleanId)) {
      throw new BadRequestException('Invalid Deezer track ID.');
    }

    const track = await this.fetchJsonAllowNotFound<
      DeezerApiTrack & { error?: DeezerApiErrorPayload }
    >(`https://api.deezer.com/track/${cleanId}`);

    if (!track || track.error || !track.id) {
      throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: track?.error?.message || `Deezer track "${cleanId}" is unavailable.`,
        retryable: false,
        provider: 'deezer',
      });
    }

    // Legitimate preview/stream resolution without DRM bypass — explicitly marked preview-only
    if (track.preview && /^https?:\/\//i.test(track.preview)) {
      return {
        sourceType: 'url',
        uri: track.preview,
        bitrateKbps: 128,
        seekable: true,
        durationMs: 30_000,
        isPreviewOnly: true,
      };
    }

    throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
      code: 'NO_PLAYABLE_SOURCE',
      message: 'Deezer full-track playback is not available for this track without licensed stream access.',
      retryable: false,
      provider: 'deezer',
    });
  }

  public async downloadPreviewToFile(
    externalId: string,
    destPath: string,
  ): Promise<{
    ext: string;
    codec: string;
    container: string;
    bitrateKbps: number;
    durationMs?: number;
  }> {
    const resolved = await this.resolvePlayback(externalId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetch(resolved.uri, { signal: controller.signal });
      if (!resp.ok || !resp.body) {
        throw new Error(`Deezer preview download failed with HTTP ${resp.status}`);
      }
      const { pipeline } = await import('stream/promises');
      const { Readable } = await import('stream');
      await pipeline(Readable.fromWeb(resp.body as any), fs.createWriteStream(destPath));
      const stat = await fs.promises.stat(destPath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error('Deezer preview download produced an empty file');
      }
      return {
        ext: '.mp3',
        codec: 'mp3',
        container: 'mp3',
        bitrateKbps: resolved.bitrateKbps || 128,
        durationMs: resolved.durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async verifyConnectionAndArl(): Promise<DeezerVerificationResult> {
    const startedAt = Date.now();
    const checkedAt = new Date().toISOString();
    const arlStatus = this.getArlStatus();
    let providerReachable = false;
    let searchFunctional = false;
    let playbackFunctional = false;
    let authVerified = false;
    let errorCategory = 'none';
    let details = '';

    const finish = (res: DeezerVerificationResult): DeezerVerificationResult => {
      this.lastVerification = res;
      return res;
    };

    try {
      const results = await this.searchTracks('daft punk', 1);
      providerReachable = true;
      searchFunctional = results.length > 0;
      playbackFunctional = results.some((r) => r.isPlayable);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errorCategory = msg.toLowerCase().includes('abort') ? 'timeout' : 'network_dns';
      return finish({
        provider: 'deezer',
        credentialPresent: arlStatus.configured,
        syntacticallyValid: arlStatus.syntacticallyValid,
        authVerified: false,
        providerReachable: false,
        searchFunctional: false,
        playbackFunctional: false,
        status: 'unavailable',
        checkedAt,
        latencyMs: Date.now() - startedAt,
        errorCategory,
        details: `Deezer public API unreachable: ${msg}`,
      });
    }

    if (!arlStatus.configured) {
      return finish({
        provider: 'deezer',
        credentialPresent: false,
        syntacticallyValid: false,
        authVerified: false,
        providerReachable,
        searchFunctional,
        playbackFunctional,
        status: 'valid_public_only',
        checkedAt,
        latencyMs: Date.now() - startedAt,
        errorCategory: searchFunctional ? 'none' : 'region_or_empty',
        details: searchFunctional
          ? 'Deezer public catalog search is healthy (no ARL configured).'
          : 'Deezer API is reachable, but public catalog search returned 0 tracks (possible regional restriction). No ARL configured.',
      });
    }

    const arl = this.readDecryptedArl();
    if (!arl || !this.isArlSyntacticallyValid(arl)) {
      return finish({
        provider: 'deezer',
        credentialPresent: true,
        syntacticallyValid: false,
        authVerified: false,
        providerReachable,
        searchFunctional,
        playbackFunctional,
        status: 'invalid',
        checkedAt,
        latencyMs: Date.now() - startedAt,
        errorCategory: 'invalid_credential',
        details: 'Stored Deezer ARL failed structural validation.',
      });
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const resp = await fetch(
          'https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData&input=3&api_version=1.0&api_token=null',
          {
            method: 'POST',
            headers: {
              Cookie: `arl=${arl}`,
              'Content-Type': 'application/json',
            },
            body: '{}',
            signal: controller.signal,
          },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          results?: { USER?: { USER_ID?: number } };
        };
        const userId = Number(json?.results?.USER?.USER_ID ?? 0);
        if (userId > 0) {
          authVerified = true;
          details = 'Deezer public catalog and ARL session verified.';
        } else {
          errorCategory = 'expired_credential';
          details = 'Deezer ARL session is expired or unrecognized (USER_ID=0). Public catalog search remains available.';
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errorCategory = msg.toLowerCase().includes('abort') ? 'timeout' : 'auth_check_failed';
      details = `Deezer ARL check failed (${msg}). Public catalog search remains available.`;
    }

    return finish({
      provider: 'deezer',
      credentialPresent: true,
      syntacticallyValid: true,
      authVerified,
      providerReachable,
      searchFunctional,
      playbackFunctional,
      status: authVerified ? 'healthy' : errorCategory === 'expired_credential' ? 'expired' : 'valid_public_only',
      checkedAt,
      latencyMs: Date.now() - startedAt,
      errorCategory,
      details,
    });
  }

  public getLastVerification(): DeezerVerificationResult | null {
    return this.lastVerification;
  }

  public getCredentialState(status?: Omit<DeezerArlStatus, 'credentialState' | 'lastVerification'>): DeezerCredentialState {
    const s = status ?? this.getArlStatusRaw();
    if (!s.configured) return 'not_configured';
    if (!s.syntacticallyValid) return 'invalid';
    const v = this.lastVerification;
    if (!v) return 'configured';
    if (v.authVerified) return 'auth_verified';
    if (v.status === 'invalid') return 'invalid';
    if (v.status === 'expired' || v.status === 'unavailable') return 'expired_or_unavailable';
    if (v.status === 'valid_public_only') return 'unknown';
    return 'configured';
  }

  private sanitizeArtworkOrLink(raw?: string | null): string | undefined {
    const val = (raw || '').trim();
    if (!val) return undefined;
    if (/^https?:\/\//i.test(val)) return val;
    return undefined;
  }

  private mapRecordType(recordType?: string | null): NormalizedAlbumType {
    const raw = (recordType || '').toLowerCase().trim();
    if (raw === 'album') return 'album';
    if (raw === 'single') return 'single';
    if (raw === 'ep') return 'ep';
    if (raw === 'compile' || raw === 'compilation') return 'compilation';
    return 'unknown';
  }

  private normalizeArtist(a: DeezerApiArtist): NormalizedArtist {
    const artwork = this.sanitizeArtworkOrLink(
      a.picture_xl || a.picture_big || a.picture_medium,
    );
    return {
      id: `deezer:${a.id}`,
      provider: 'deezer',
      externalId: String(a.id),
      name: (a.name || '').trim() || 'Unknown Artist',
      artworkUrl: artwork,
      externalUrl: this.sanitizeArtworkOrLink(a.link),
      albumCount: typeof a.nb_album === 'number' ? a.nb_album : undefined,
      fanCount: typeof a.nb_fan === 'number' ? a.nb_fan : undefined,
      sourceAttribution: 'Deezer',
    };
  }

  private normalizeAlbum(a: DeezerApiAlbum): NormalizedAlbum {
    const artwork = this.sanitizeArtworkOrLink(
      a.cover_xl || a.cover_big || a.cover_medium,
    );
    const releaseDate = (a.release_date || '').trim() || undefined;
    const releaseYearMatch = releaseDate?.match(/^(\d{4})/);
    const releaseYear = releaseYearMatch ? Number(releaseYearMatch[1]) : undefined;

    const credits: NormalizedArtistCredit[] = [];
    const seenCredit = new Set<string>();
    const addCredit = (id: string | undefined, name: string | undefined, role: NormalizedArtistCredit['role']) => {
      const cleanName = (name || '').trim();
      if (!cleanName) return;
      const key = `${cleanName.toLowerCase()}|${role || 'primary'}`;
      if (seenCredit.has(key)) return;
      seenCredit.add(key);
      credits.push({ id, name: cleanName, role });
    };

    if (a.artist?.name) {
      addCredit(a.artist.id ? String(a.artist.id) : undefined, a.artist.name, 'album_artist');
    }
    if (Array.isArray(a.contributors)) {
      for (const c of a.contributors) {
        const lowerRole = (c.role || '').toLowerCase();
        const role: NormalizedArtistCredit['role'] =
          lowerRole === 'featured' ? 'featured' : 'primary';
        addCredit(c.id ? String(c.id) : undefined, c.name, role);
      }
    }

    return {
      id: `deezer:${a.id}`,
      provider: 'deezer',
      externalId: String(a.id),
      title: (a.title || '').trim() || 'Unknown Album',
      artistName: a.artist?.name?.trim() || credits[0]?.name || undefined,
      artistId: a.artist?.id ? String(a.artist.id) : credits[0]?.id,
      artists: credits.length > 0 ? credits : undefined,
      artworkUrl: artwork,
      externalUrl: this.sanitizeArtworkOrLink(a.link),
      releaseDate,
      releaseYear: Number.isFinite(releaseYear) ? releaseYear : undefined,
      albumType: this.mapRecordType(a.record_type),
      trackCount: typeof a.nb_tracks === 'number' ? a.nb_tracks : undefined,
      explicit: typeof a.explicit_lyrics === 'boolean' ? a.explicit_lyrics : undefined,
      sourceAttribution: 'Deezer',
    };
  }

  private normalizeAlbumTrack(
    t: DeezerApiTrack,
    fallbackPos: number,
    albumFallback?: {
      id?: string;
      title?: string;
      artworkUrl?: string;
      releaseDate?: string;
      artistName?: string;
      artistId?: string;
    },
  ): NormalizedAlbumTrackItem {
    const base = this.normalizeTrack({
      ...t,
      artist:
        t.artist ||
        (albumFallback?.artistName
          ? { id: albumFallback.artistId || '', name: albumFallback.artistName }
          : undefined),
      album:
        t.album ||
        (albumFallback?.title
          ? {
              id: albumFallback.id,
              title: albumFallback.title,
              cover_xl: albumFallback.artworkUrl,
            }
          : undefined),
      release_date: t.release_date || albumFallback?.releaseDate,
    });

    const trackPosition =
      typeof t.track_position === 'number' && t.track_position > 0
        ? t.track_position
        : fallbackPos;
    const discNumber =
      typeof t.disk_number === 'number' && t.disk_number > 0 ? t.disk_number : 1;

    const artistCredits: NormalizedArtistCredit[] = [];
    const seen = new Set<string>();
    if (t.artist?.name) {
      const k = `${t.artist.name.toLowerCase()}|primary`;
      seen.add(k);
      artistCredits.push({
        id: t.artist.id ? String(t.artist.id) : undefined,
        name: t.artist.name.trim(),
        role: 'primary',
      });
    }
    if (Array.isArray(t.contributors)) {
      for (const c of t.contributors) {
        const clean = (c?.name || '').trim();
        if (!clean) continue;
        const lowerRole = (c.role || '').toLowerCase();
        const role: NormalizedArtistCredit['role'] =
          lowerRole === 'featured'
            ? 'featured'
            : lowerRole === 'main' ||
                lowerRole === 'primary' ||
                (base.artistName && clean.toLowerCase() === base.artistName.toLowerCase())
              ? 'primary'
              : 'featured';
        const k = `${clean.toLowerCase()}|${role}`;
        if (seen.has(k)) continue;
        seen.add(k);
        artistCredits.push({
          id: c.id ? String(c.id) : undefined,
          name: clean,
          role,
        });
      }
    }

    return {
      ...base,
      trackPosition,
      discNumber,
      artistCredits: artistCredits.length > 0 ? artistCredits : undefined,
    };
  }

  private normalizeTrack(t: DeezerApiTrack): NormalizedTrack {
    const cover =
      t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || undefined;
    // Deezer's public API only provides 30s previews; never mark preview-only tracks as full-length playable.
    const contributorNames = Array.isArray(t.contributors)
      ? t.contributors.map((c) => (c?.name || '').trim()).filter(Boolean)
      : [];
    const primaryArtist = t.artist?.name || contributorNames[0] || 'Unknown Artist';
    const artists = contributorNames.length > 0 ? contributorNames : [primaryArtist];
    return {
      id: `deezer:${t.id}`,
      provider: 'deezer',
      externalId: String(t.id),
      title: t.title || 'Unknown Title',
      artistName: primaryArtist,
      artistId: t.artist?.id ? String(t.artist.id) : undefined,
      artists,
      albumTitle: t.album?.title || undefined,
      albumId: t.album?.id ? String(t.album.id) : undefined,
      durationMs: Math.max(0, Number(t.duration ?? 0) * 1000),
      artworkUrl: cover,
      releaseDate: t.release_date || undefined,
      isrc: t.isrc || undefined,
      explicit: typeof t.explicit_lyrics === 'boolean' ? t.explicit_lyrics : undefined,
      sourceAttribution: 'Deezer',
      isPlayable: false,
      isAvailable: t.readable !== false,
      isPreviewOnly: true,
      playbackCapabilities: {
        streamType: 'none',
        seekable: false,
      },
    };
  }

  private isArlSyntacticallyValid(val: string | null): boolean {
    if (!val || typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (trimmed.length < 24 || trimmed.length > 512) return false;
    return /^[\x21-\x7e]+$/.test(trimmed);
  }

  private deriveEncryptionKey(): Buffer {
    const secret =
      this.configService?.get<string>('deezer.arlEncryptionKey') ||
      this.configService?.get<string>('auth.jwtSecret') ||
      process.env.JWT_SECRET ||
      'afterhours-dev-arl-key-fallback';
    return crypto.scryptSync(secret, 'afterhours-deezer-arl-salt-v1', 32);
  }

  private encryptString(plaintext: string): string {
    const key = this.deriveEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return JSON.stringify({
      v: 1,
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    });
  }

  private readDecryptedArl(): string | null {
    const encPath = this.getEncryptedArlPath();
    if (!fs.existsSync(encPath)) return null;
    const raw = fs.readFileSync(encPath, 'utf-8');
    const parsed = JSON.parse(raw) as { v: number; iv: string; tag: string; data: string };
    if (!parsed || parsed.v !== 1) return null;

    const key = this.deriveEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  private async fetchJsonAllowNotFound<T extends { error?: DeezerApiErrorPayload }>(
    url: string,
  ): Promise<T | null> {
    try {
      return await this.fetchJson<T>(url);
    } catch (err: unknown) {
      if (err instanceof DeezerCatalogError && err.statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
      });
      if (response.status === 429) {
        throw new DeezerCatalogError(
          'rate_limited',
          'Deezer API rate limit exceeded',
          429,
        );
      }
      if (!response.ok) {
        throw new DeezerCatalogError(
          'provider_unavailable',
          `HTTP ${response.status} ${response.statusText}`,
          response.status >= 500 ? 503 : response.status,
        );
      }
      const json = (await response.json()) as T & { error?: DeezerApiErrorPayload };
      if (json && typeof json === 'object' && json.error) {
        const code = Number(json.error.code ?? 0);
        const message = json.error.message || 'Deezer API error';
        if (code === 4) {
          throw new DeezerCatalogError('rate_limited', message, 429);
        }
        if (code === 800) {
          throw new DeezerCatalogError('invalid_id', message, 404);
        }
        throw new DeezerCatalogError('provider_unavailable', message, 502);
      }
      return json;
    } catch (err: unknown) {
      if (err instanceof DeezerCatalogError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (
        (err instanceof Error && err.name === 'AbortError') ||
        msg.toLowerCase().includes('abort') ||
        msg.toLowerCase().includes('timeout')
      ) {
        throw new DeezerCatalogError('timeout', `Deezer request timed out: ${msg}`, 504);
      }
      throw new DeezerCatalogError(
        'provider_unavailable',
        `Deezer API request failed: ${msg}`,
        503,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
