import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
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

  constructor(@Optional() private readonly configService?: ConfigService) {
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
      throw new BadRequestException(
        track?.error?.message || `Deezer track "${cleanId}" is unavailable.`,
      );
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

    throw new BadRequestException(
      'Deezer full-track playback is not available for this track without licensed stream access.',
    );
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
    const playable = Boolean(t.preview && t.readable !== false);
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
      isPlayable: playable,
      isAvailable: t.readable !== false,
      isPreviewOnly: Boolean(t.preview),
      playbackCapabilities: {
        streamType: playable ? 'direct_url' : 'none',
        seekable: playable,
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
