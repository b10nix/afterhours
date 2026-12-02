import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { normalizeTrackMetadata } from '../common/title-cleaner';
import { Track, TrackLyrics } from '../database/entities';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { LrclibLyricsProvider } from './lrclib.provider';
import {
  LyricsExpectedMode,
  LyricsValidationReport,
  parseLyricsPayload,
  validateAndInspectLyrics,
} from './lrc-parser';
import { selectBestLyricsCandidate } from './lyrics-matcher';
import {
  LyricsAvailabilitySummary,
  LyricsFormat,
  LyricsLookupQuery,
  NormalizedLyricsResponse,
} from './lyrics.types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_CACHE_TTL_SEC = 86400; // 24 hours
const NEGATIVE_CACHE_TTL_SEC = 900; // 15 minutes for unavailable/ambiguous

export type LyricsResponse = NormalizedLyricsResponse;

@Injectable()
export class LyricsService {
  private readonly logger = new Logger(LyricsService.name);
  private readonly inFlightLookups = new Map<string, Promise<NormalizedLyricsResponse>>();
  private readonly localCache = new Map<
    string,
    { value: NormalizedLyricsResponse; expiresAt: number }
  >();

  constructor(
    @InjectRepository(TrackLyrics)
    private readonly lyricsRepo: Repository<TrackLyrics>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @Optional()
    private readonly lrclibProvider: LrclibLyricsProvider = new LrclibLyricsProvider(),
    @Optional()
    private readonly redisCache?: RedisCacheService,
  ) {}

  private buildCacheKey(keyPart: string): string {
    return `lyrics:v2:${keyPart}`;
  }

  private async getCached(cacheKey: string): Promise<NormalizedLyricsResponse | null> {
    if (this.redisCache) {
      const fromRedis = await this.redisCache.get<NormalizedLyricsResponse>(cacheKey).catch(() => null);
      if (fromRedis) return fromRedis;
    }

    const local = this.localCache.get(cacheKey);
    if (local) {
      if (Date.now() <= local.expiresAt) {
        return local.value;
      }
      this.localCache.delete(cacheKey);
    }
    return null;
  }

  private async setCached(
    cacheKey: string,
    payload: NormalizedLyricsResponse,
    ttlSec: number,
  ): Promise<void> {
    if (payload.status === 'error') {
      // Strictly never cache transient provider failures
      return;
    }

    if (this.redisCache) {
      await this.redisCache.set(cacheKey, payload, ttlSec).catch(() => {});
    }

    this.localCache.set(cacheKey, {
      value: payload,
      expiresAt: Date.now() + ttlSec * 1000,
    });
  }

  /**
   * Primary track lyrics entrypoint supporting both internal Catalog UUIDs
   * and external/metadata-assisted lookups (e.g. YouTube/Audius tracks in Solo or Jam).
   */
  public async getLyrics(
    trackId: string,
    hints: LyricsLookupQuery = {},
  ): Promise<NormalizedLyricsResponse> {
    const cleanId = (trackId || '').trim();
    const isUuid = UUID_REGEX.test(cleanId);

    if (!isUuid && !hints.title) {
      throw new NotFoundException(`Track with ID ${trackId} not found`);
    }

    const cacheKey = isUuid
      ? this.buildCacheKey(`track:${cleanId}`)
      : this.buildCacheKey(
          `meta:${cleanId}:${(hints.title || '').toLowerCase().trim()}:${(hints.artist || '').toLowerCase().trim()}`,
        );

    if (!hints.retry) {
      const cached = await this.getCached(cacheKey);
      if (cached) {
        return {
          ...cached,
          cache: {
            hit: true,
            layer: this.redisCache?.isUsingRedis() ? 'redis' : 'memory',
            cachedAt: cached.cache?.cachedAt || new Date().toISOString(),
          },
        };
      }
    }

    const existingFlight = this.inFlightLookups.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = this.resolveLyricsInternal(cleanId, isUuid, hints, cacheKey).finally(() => {
      this.inFlightLookups.delete(cacheKey);
    });
    this.inFlightLookups.set(cacheKey, promise);
    return promise;
  }

  public async lookupLyrics(query: LyricsLookupQuery): Promise<NormalizedLyricsResponse> {
    const id = query.trackId || (query.provider && query.externalId ? `${query.provider}:${query.externalId}` : 'lookup');
    return this.getLyrics(id, query);
  }

  private async resolveLyricsInternal(
    cleanId: string,
    isUuid: boolean,
    hints: LyricsLookupQuery,
    cacheKey: string,
  ): Promise<NormalizedLyricsResponse> {
    let dbTrack: Track | null = null;

    if (isUuid) {
      // 1. Check DB TrackLyrics first:
      //    - Priority 1: Authoritative Admin overrides ALWAYS win even if retry=true.
      //    - Otherwise return DB cached lyrics when not explicitly retrying external lookup.
      const existing = await this.lyricsRepo.findOne({ where: { trackId: cleanId } });
      if (existing && (existing.isAdminOverride || !hints.retry)) {
        dbTrack = await this.trackRepo.findOne({
          where: { id: cleanId },
          relations: ['artist', 'album'],
        });
        const response = this.buildResponseFromEntity(existing, dbTrack, hints);
        await this.setCached(cacheKey, response, POSITIVE_CACHE_TTL_SEC);
        return response;
      }

      // 2. Load authoritative track metadata from catalog
      dbTrack = await this.trackRepo.findOne({
        where: { id: cleanId },
        relations: ['artist', 'album'],
      });
      if (!dbTrack && !hints.title) {
        throw new NotFoundException(`Track with ID ${cleanId} not found`);
      }
    }

    const rawTitle = dbTrack?.title || hints.title || '';
    const rawArtist = dbTrack?.artistName || dbTrack?.artist?.name || hints.artist || '';
    const album = dbTrack?.albumTitle || dbTrack?.album?.title || hints.album || '';
    const durationMs = dbTrack?.durationMs ?? (hints.durationSec ? Math.round(hints.durationSec * 1000) : null);
    const durationSec = durationMs && durationMs > 0 ? Math.round(durationMs / 1000) : 0;
    const isrc = dbTrack?.isrc || hints.isrc || null;

    const norm = normalizeTrackMetadata(rawTitle, rawArtist);
    const providerOutcome = await this.lrclibProvider.lookup({
      title: norm.title,
      artist: norm.primaryArtist,
      album,
      durationSec,
      isrc,
    });

    if (providerOutcome.status === 'error') {
      return {
        trackId: cleanId,
        provider: this.lrclibProvider.id,
        format: 'unavailable',
        status: 'error',
        instrumental: false,
        title: norm.title || rawTitle,
        artist: norm.artist || rawArtist,
        durationMs,
        isSynced: false,
        plainLyrics: null,
        syncedLyrics: null,
        segments: [],
        matchSource: 'none',
        errorMessage: providerOutcome.errorMessage || 'Lyrics service temporarily unavailable.',
      };
    }

    const candidates = providerOutcome.exactCandidate
      ? [providerOutcome.exactCandidate]
      : providerOutcome.searchCandidates || [];

    const matchResult = selectBestLyricsCandidate({
      candidates,
      targetTitle: norm.title,
      targetArtist: norm.primaryArtist,
      targetAlbum: album,
      targetDurationSec: durationSec,
      targetIsrc: isrc,
    });

    if (matchResult.status !== 'matched' || !matchResult.selected) {
      const unavailableResponse: NormalizedLyricsResponse = {
        trackId: cleanId,
        provider: this.lrclibProvider.id,
        format: 'unavailable',
        status: matchResult.status === 'ambiguous' ? 'ambiguous' : 'unavailable',
        instrumental: false,
        title: norm.title || rawTitle,
        artist: norm.artist || rawArtist,
        durationMs,
        isSynced: false,
        plainLyrics: null,
        syncedLyrics: null,
        segments: [],
        matchSource: 'none',
        cache: {
          hit: false,
          layer: 'provider',
          cachedAt: new Date().toISOString(),
        },
      };
      await this.setCached(cacheKey, unavailableResponse, NEGATIVE_CACHE_TTL_SEC);
      return unavailableResponse;
    }

    const winner = matchResult.selected.candidate;
    const plainLyrics = winner.plainLyrics || null;
    const syncedLyrics = winner.syncedLyrics || null;
    const parsed = parseLyricsPayload({
      syncedLyrics,
      plainLyrics,
      durationMs,
    });
    const isSynced = parsed.format === 'enhanced' || parsed.format === 'standard';
    const providerTrackId = winner.id ? String(winner.id) : null;

    if (isUuid && dbTrack && (plainLyrics || syncedLyrics)) {
      try {
        const existingRecord = await this.lyricsRepo.findOne({ where: { trackId: cleanId } });
        if (existingRecord?.isAdminOverride) {
          // Strict source priority: external provider refresh must never overwrite Admin-curated lyrics
          const adminResponse = this.buildResponseFromEntity(existingRecord, dbTrack, hints);
          await this.setCached(cacheKey, adminResponse, POSITIVE_CACHE_TTL_SEC);
          return adminResponse;
        }
        if (existingRecord) {
          existingRecord.plainLyrics = plainLyrics;
          existingRecord.syncedLyrics = syncedLyrics;
          existingRecord.isSynced = isSynced;
          existingRecord.provider = this.lrclibProvider.id;
          existingRecord.providerTrackId = providerTrackId;
          existingRecord.isAdminOverride = false;
          await this.lyricsRepo.save(existingRecord);
        } else {
          const record = this.lyricsRepo.create({
            trackId: cleanId,
            plainLyrics,
            syncedLyrics,
            isSynced,
            provider: this.lrclibProvider.id,
            providerTrackId,
            isAdminOverride: false,
          });
          await this.lyricsRepo.save(record);
        }
      } catch (cacheErr: unknown) {
        const msg = cacheErr instanceof Error ? cacheErr.message : String(cacheErr);
        this.logger.warn(`Failed to persist lyrics for track ${cleanId}: ${msg}`);
      }
    }

    const finalResponse: NormalizedLyricsResponse = {
      trackId: cleanId,
      provider: this.lrclibProvider.id,
      providerTrackId,
      format: parsed.format,
      status: parsed.format === 'unavailable' ? 'unavailable' : 'found',
      language: winner.lang || null,
      instrumental: Boolean(winner.instrumental),
      title: norm.title || rawTitle,
      artist: norm.artist || rawArtist,
      durationMs,
      isSynced,
      plainLyrics,
      syncedLyrics,
      segments: parsed.segments,
      tags: parsed.tags,
      matchScore: matchResult.selected.score,
      matchSource: providerOutcome.matchSource || 'metadata_search',
      cache: {
        hit: false,
        layer: 'provider',
        cachedAt: new Date().toISOString(),
      },
    };

    const ttl = finalResponse.status === 'found' ? POSITIVE_CACHE_TTL_SEC : NEGATIVE_CACHE_TTL_SEC;
    await this.setCached(cacheKey, finalResponse, ttl);
    return finalResponse;
  }

  /**
   * Lightweight cached availability check for track lists (Discover, Search, Library, Queue).
   * Never triggers external provider HTTP calls.
   */
  public async getCachedAvailability(trackIds: string[]): Promise<LyricsAvailabilitySummary[]> {
    const cleanIds = Array.from(
      new Set((trackIds || []).map((id) => (id || '').trim()).filter(Boolean)),
    ).slice(0, 100);
    if (cleanIds.length === 0) return [];

    const uuidIds = cleanIds.filter((id) => UUID_REGEX.test(id));
    const dbRows =
      uuidIds.length > 0
        ? await this.lyricsRepo.find({ where: { trackId: In(uuidIds) } })
        : [];
    const dbMap = new Map<string, TrackLyrics>();
    for (const row of dbRows) {
      dbMap.set(row.trackId, row);
    }

    const results: LyricsAvailabilitySummary[] = [];
    for (const id of cleanIds) {
      const cached = await this.getCached(this.buildCacheKey(`track:${id}`));
      if (cached) {
        results.push({
          trackId: id,
          format: cached.format,
          available: cached.format !== 'unavailable',
          cached: true,
        });
        continue;
      }

      const row = dbMap.get(id);
      if (row) {
        const parsed = parseLyricsPayload({
          syncedLyrics: row.syncedLyrics,
          plainLyrics: row.plainLyrics,
        });
        results.push({
          trackId: id,
          format: parsed.format,
          available: parsed.format !== 'unavailable',
          cached: true,
        });
        continue;
      }

      results.push({
        trackId: id,
        format: 'unavailable',
        available: false,
        cached: false,
      });
    }

    return results;
  }

  public buildResponseFromEntity(
    entity: TrackLyrics,
    dbTrack: Track | null,
    hints: LyricsLookupQuery = {},
  ): NormalizedLyricsResponse {
    const cleanId = entity.trackId;
    const title = dbTrack?.title || hints.title || '';
    const artist = dbTrack?.artistName || dbTrack?.artist?.name || hints.artist || '';
    const durationMs = dbTrack?.durationMs || (hints.durationSec ? Math.round(hints.durationSec * 1000) : null);

    const parsed = parseLyricsPayload({
      syncedLyrics: entity.syncedLyrics,
      plainLyrics: entity.plainLyrics,
      durationMs,
    });

    const isAdmin = Boolean(entity.isAdminOverride);
    return {
      trackId: cleanId,
      provider: entity.provider || (isAdmin ? 'admin' : 'lrclib'),
      providerTrackId: entity.providerTrackId,
      format: parsed.format,
      status: parsed.format === 'unavailable' ? 'unavailable' : 'found',
      instrumental: false,
      title,
      artist,
      durationMs,
      isSynced: parsed.format === 'enhanced' || parsed.format === 'standard',
      plainLyrics: entity.plainLyrics,
      syncedLyrics: entity.syncedLyrics,
      segments: parsed.segments,
      tags: parsed.tags,
      matchSource: isAdmin ? 'admin_override' : 'db_cache',
      isAdminOverride: isAdmin,
      updatedAt: entity.updatedAt?.toISOString?.() || entity.cachedAt?.toISOString?.(),
      cache: {
        hit: true,
        layer: 'database',
        cachedAt: (entity.updatedAt || entity.cachedAt)?.toISOString?.() || new Date().toISOString(),
      },
    };
  }

  public async invalidateTrackCache(
    trackId: string,
    hints?: { title?: string | null; artist?: string | null },
  ): Promise<void> {
    const cleanId = (trackId || '').trim();
    if (!cleanId) return;

    const trackKey = this.buildCacheKey(`track:${cleanId}`);
    this.localCache.delete(trackKey);

    const metaPrefix = this.buildCacheKey(`meta:${cleanId}:`);
    for (const key of Array.from(this.localCache.keys())) {
      if (key.startsWith(metaPrefix)) {
        this.localCache.delete(key);
      }
    }

    if (this.redisCache) {
      await this.redisCache.del(trackKey).catch(() => {});
      if (hints?.title) {
        const metaKey = this.buildCacheKey(
          `meta:${cleanId}:${(hints.title || '').toLowerCase().trim()}:${(hints.artist || '').toLowerCase().trim()}`,
        );
        await this.redisCache.del(metaKey).catch(() => {});
      }
    }
  }

  public async saveAdminLyrics(params: {
    trackId: string;
    rawContent: string;
    expectedMode?: LyricsExpectedMode;
    adminUserId: string;
  }): Promise<{
    entity: TrackLyrics;
    response: NormalizedLyricsResponse;
    validation: LyricsValidationReport;
    action: 'create' | 'edit' | 'replace';
  }> {
    const track = await this.trackRepo.findOne({
      where: { id: params.trackId },
      relations: ['artist', 'album'],
    });
    if (!track) {
      throw new NotFoundException(`Track ${params.trackId} not found`);
    }

    const validation = validateAndInspectLyrics({
      rawContent: params.rawContent,
      expectedMode: params.expectedMode ?? 'auto',
      durationMs: track.durationMs,
    });

    if (!validation.valid) {
      throw new BadRequestException({
        message: validation.errors[0] || 'Lyrics validation failed',
        errors: validation.errors,
        warnings: validation.warnings,
      });
    }

    const existing = await this.lyricsRepo.findOne({ where: { trackId: track.id } });
    const action: 'create' | 'edit' | 'replace' = !existing
      ? 'create'
      : existing.isAdminOverride
        ? 'edit'
        : 'replace';

    const isSynced =
      validation.detectedFormat === 'enhanced' || validation.detectedFormat === 'standard';

    let saved: TrackLyrics;
    if (existing) {
      existing.plainLyrics = validation.plainLyrics;
      existing.syncedLyrics = validation.syncedLyrics;
      existing.isSynced = isSynced;
      existing.provider = 'admin';
      existing.providerTrackId = null;
      existing.isAdminOverride = true;
      existing.updatedByUserId = params.adminUserId;
      existing.cachedAt = new Date();
      saved = await this.lyricsRepo.save(existing);
    } else {
      const created = this.lyricsRepo.create({
        trackId: track.id,
        plainLyrics: validation.plainLyrics,
        syncedLyrics: validation.syncedLyrics,
        isSynced,
        provider: 'admin',
        providerTrackId: null,
        isAdminOverride: true,
        updatedByUserId: params.adminUserId,
      });
      saved = await this.lyricsRepo.save(created);
    }

    await this.invalidateTrackCache(track.id, {
      title: track.title,
      artist: track.artistName || track.artist?.name || '',
    });

    const response = this.buildResponseFromEntity(saved, track);
    return { entity: saved, response, validation, action };
  }

  public async deleteAdminOverride(trackId: string): Promise<{ deleted: boolean; track: Track }> {
    const track = await this.trackRepo.findOne({
      where: { id: trackId },
      relations: ['artist', 'album'],
    });
    if (!track) {
      throw new NotFoundException(`Track ${trackId} not found`);
    }

    const existing = await this.lyricsRepo.findOne({ where: { trackId } });
    if (!existing || !existing.isAdminOverride) {
      throw new NotFoundException(`No Admin lyrics override exists for track ${trackId}`);
    }

    await this.lyricsRepo.delete({ id: existing.id });
    await this.invalidateTrackCache(trackId, {
      title: track.title,
      artist: track.artistName || track.artist?.name || '',
    });

    return { deleted: true, track };
  }

  public async refreshExternalLyricsAdmin(trackId: string): Promise<{
    preservedAdminOverride: boolean;
    externalStatus: 'found' | 'unavailable' | 'ambiguous' | 'error';
    externalFormat: LyricsFormat;
    message: string;
    lyrics: NormalizedLyricsResponse;
  }> {
    const track = await this.trackRepo.findOne({
      where: { id: trackId },
      relations: ['artist', 'album'],
    });
    if (!track) {
      throw new NotFoundException(`Track ${trackId} not found`);
    }

    const existing = await this.lyricsRepo.findOne({ where: { trackId } });
    if (existing?.isAdminOverride) {
      // Check external provider WITHOUT overwriting Admin override
      const norm = normalizeTrackMetadata(track.title, track.artistName || track.artist?.name || '');
      const providerOutcome = await this.lrclibProvider.lookup({
        title: norm.title,
        artist: norm.primaryArtist,
        album: track.albumTitle || track.album?.title || '',
        durationSec: track.durationMs ? Math.round(track.durationMs / 1000) : 0,
        isrc: track.isrc || null,
      });

      let externalStatus: 'found' | 'unavailable' | 'ambiguous' | 'error' = 'unavailable';
      let externalFormat: LyricsFormat = 'unavailable';
      if (providerOutcome.status === 'error') {
        externalStatus = 'error';
      } else {
        const candidates = providerOutcome.exactCandidate
          ? [providerOutcome.exactCandidate]
          : providerOutcome.searchCandidates || [];
        const match = selectBestLyricsCandidate({
          candidates,
          targetTitle: norm.title,
          targetArtist: norm.primaryArtist,
          targetAlbum: track.albumTitle || track.album?.title || '',
          targetDurationSec: track.durationMs ? Math.round(track.durationMs / 1000) : 0,
          targetIsrc: track.isrc || null,
        });
        if (match.status === 'matched' && match.selected) {
          const parsed = parseLyricsPayload({
            syncedLyrics: match.selected.candidate.syncedLyrics,
            plainLyrics: match.selected.candidate.plainLyrics,
            durationMs: track.durationMs,
          });
          externalFormat = parsed.format;
          externalStatus = parsed.format === 'unavailable' ? 'unavailable' : 'found';
        } else if (match.status === 'ambiguous') {
          externalStatus = 'ambiguous';
        }
      }

      const currentAdminResponse = this.buildResponseFromEntity(existing, track);
      return {
        preservedAdminOverride: true,
        externalStatus,
        externalFormat,
        message:
          'Admin-curated lyrics override preserved and was NOT overwritten. Delete the Admin override first to switch back to external provider lyrics.',
        lyrics: currentAdminResponse,
      };
    }

    await this.invalidateTrackCache(trackId, {
      title: track.title,
      artist: track.artistName || track.artist?.name || '',
    });

    const fresh = await this.getLyrics(trackId, { retry: true });
    return {
      preservedAdminOverride: false,
      externalStatus: fresh.status,
      externalFormat: fresh.format,
      message:
        fresh.status === 'found'
          ? `Refreshed external lyrics from ${fresh.provider} (${fresh.format}).`
          : fresh.status === 'error'
            ? fresh.errorMessage || 'External lyrics provider temporarily failed.'
            : 'No matching external lyrics found for this track.',
      lyrics: fresh,
    };
  }
}

export function detectTrackLyricsFormat(lyrics?: TrackLyrics | null): LyricsFormat | null {
  if (!lyrics) return null;
  const parsed = parseLyricsPayload({
    syncedLyrics: lyrics.syncedLyrics,
    plainLyrics: lyrics.plainLyrics,
  });
  return parsed.format === 'unavailable' ? null : parsed.format;
}
