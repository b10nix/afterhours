import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { In, Repository } from 'typeorm';
import { CanonicalCatalogService } from '../catalog/canonical-catalog.service';
import {
  Playlist,
  Track,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { YouTubeProvider } from '../providers/adapters/youtube.provider';
import { PlaylistsService } from './playlists.service';
import {
  PlaylistTrackMatchResult,
  PlaylistTrackMatcherService,
  PlaylistTrackMatchStatus,
} from './playlist-track-matcher.service';
import {
  ExtractedPlaylist,
  PlaylistSourcePlatform,
  PlaylistUrlExtractorService,
} from './playlist-url-extractor.service';

export type M3uMatchStatus =
  | 'exact_match'
  | 'strong_match'
  | 'needs_review'
  | 'unmatched'
  | 'unavailable';

export interface ParsedM3uEntry {
  position: number;
  rawLine: string;
  rawLocation: string;
  displayTitle: string;
  artist: string | null;
  title: string;
  durationSec: number | null;
  sourceType: 'youtube' | 'afterhours_track' | 'local_path' | 'remote_url' | 'unknown';
  recognizedProvider: string | null;
  recognizedExternalId: string | null;
  recognizedTrackId: string | null;
  isDuplicate: boolean;
  errorReason?: string | null;
}

export interface M3uMatchCandidate {
  trackId: string | null;
  title: string;
  artistName: string;
  albumTitle: string | null;
  durationMs: number;
  coverUrl: string | null;
  provider: string;
  externalId: string | null;
  score: number;
  matchReason: string;
}

export interface M3uPreviewEntry {
  position: number;
  displayTitle: string;
  artist: string | null;
  title: string;
  durationSec: number | null;
  isDuplicate: boolean;
  status: M3uMatchStatus;
  confidence: number;
  selectedTrackId: string | null;
  selectedCandidate: M3uMatchCandidate | null;
  candidates: M3uMatchCandidate[];
  reason: string;
}

export interface M3uImportPreviewDto {
  filename: string;
  detectedTitle: string | null;
  totalEntries: number;
  entries: M3uPreviewEntry[];
}

export interface ConfirmM3uImportEntryInput {
  position: number;
  trackId?: string | null;
  provider?: string | null;
  externalId?: string | null;
  title?: string;
  artistName?: string | null;
  durationMs?: number;
  coverUrl?: string | null;
  exclude?: boolean;
}

export type PlaylistImportJobStage =
  | 'extracting'
  | 'matching'
  | 'resolving'
  | 'creating'
  | 'completed'
  | 'failed';

export type PlaylistImportJobStatus = 'active' | 'completed' | 'failed';

export interface PlaylistImportTrackProgressDto {
  position: number;
  playlistItemId: string | null;
  title: string;
  artist: string;
  durationMs: number;
  status: 'pending' | PlaylistTrackMatchStatus;
  provider: string | null;
  externalId: string | null;
  trackId: string | null;
  matchTier: string | null;
  matchMethod: string | null;
  confidence: number;
  reason: string;
  isDuplicate: boolean;
}

export interface PlaylistImportJobSnapshotDto {
  jobId: string;
  userId: string;
  sourceUrl: string;
  platform: PlaylistSourcePlatform;
  stage: PlaylistImportJobStage;
  status: PlaylistImportJobStatus;
  playlistTitle: string | null;
  playlistDescription: string | null;
  coverUrl: string | null;
  playlistId: string | null;
  idempotencyKey: string | null;
  workerInstanceId: string;
  ownershipEpoch?: number;
  lastHeartbeatAt: string;
  isComplete?: boolean;
  truncated?: boolean;
  sourceTrackCount?: number | null;
  warnings?: string[];
  totalTracks: number;
  processedTracks: number;
  summary: {
    youtubeMatched: number;
    fallbackMatched: number;
    unmatched: number;
    failed: number;
  };
  tracks: PlaylistImportTrackProgressDto[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const IMPORT_JOB_TTL_MS = 6 * 60 * 60_000;
const IMPORT_JOB_TTL_SEC = 6 * 60 * 60;
const IMPORT_IDEMPOTENCY_TTL_SEC = 15 * 60;
const IMPORT_HEARTBEAT_INTERVAL_MS = 12_000;
const IMPORT_JOB_LOCK_TTL_SEC = 120;
const IMPORT_SLOT_TTL_SEC = 180;
const IMPORT_STALE_HEARTBEAT_MS = 45_000;
const IMPORT_MATCH_PERMIT_TTL_SEC = 45;
const IMPORT_MATCH_PERMIT_WAIT_TIMEOUT_MS = 90_000;
const IMPORT_JOB_MAX_IN_MEMORY = 200;

/**
 * Conservative capacity bounds chosen to protect single/multi-instance VPS CPU
 * and external provider rate limits while keeping Personal and Twin playback responsive.
 */
export const MAX_GLOBAL_ACTIVE_IMPORTS = 2;
export const MAX_USER_ACTIVE_IMPORTS = 1;
export const GLOBAL_IMPORT_MATCH_CONCURRENCY = 3;

const GLOBAL_IMPORT_SLOTS_KEY = 'playlist_import:slots:global';
const GLOBAL_MATCH_PERMITS_KEY = 'playlist_import:match_permits:global';
const JOB_CACHE_PREFIX = 'playlist_import:job:';
const JOB_LOCK_PREFIX = 'playlist_import:job_lock:';
const IDEMP_KEY_PREFIX = 'playlist_import:idemp:';

interface ActiveExecutionLease {
  jobId: string;
  userId: string;
  executionToken: string;
  lockToken: string;
  slotMember: string;
  lockKey: string;
  abortController: AbortController;
  lost: boolean;
  stopped: boolean;
  heartbeatInFlight: boolean;
  heartbeatTimer?: NodeJS.Timeout;
  activePermitTokens: Set<string>;
  lastProgressFlushAt: number;
}

const MAX_M3U_CHARS = 1024 * 1024; // 1 MB plain-text playlist limit
const VERSION_QUALIFIERS = [
  'live',
  'remix',
  'acoustic',
  'instrumental',
  'cover',
  'sped up',
  'slowed',
  'remastered',
  'remaster',
];

function extractVersionTokens(text: string): Set<string> {
  const lower = (text || '').toLowerCase();
  const found = new Set<string>();
  for (const q of VERSION_QUALIFIERS) {
    const re = new RegExp(`\\b${q.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(lower)) {
      found.add(q === 'remaster' ? 'remastered' : q);
    }
  }
  return found;
}

function safeDecodePercent(raw: string): string {
  if (!raw || !raw.includes('%')) return raw || '';
  // Single-pass decode of valid %XX byte sequences only; never double-decodes (%2520 -> %20)
  // and never throws URIError on malformed sequences like %ZZ, %E0%A4%A, or %%%.
  return raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq);
    } catch {
      return seq.replace(/%[0-9A-Fa-f]{2}/g, (single) => {
        const code = parseInt(single.slice(1), 16);
        if (code >= 0x20 && code <= 0x7e) {
          return String.fromCharCode(code);
        }
        return ' ';
      });
    }
  });
}

function cleanPercentNoise(raw: string): string {
  return (raw || '')
    .replace(/%{2,}/g, ' ')
    .replace(/(?<=[\p{L}\p{N}])%(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDisplayLabel(raw: string, stripExtension = true): string {
  let out = safeDecodePercent(raw || '');
  if (stripExtension) {
    out = out.replace(/\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|alac|aiff|webm|mp4)$/i, '');
  }
  out = out.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return out;
}

function normalizeText(raw: string): string {
  return cleanPercentNoise(safeDecodePercent(raw || ''))
    .toLowerCase()
    .replace(/[\(\)\[\]\{\}]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccard(a: string, b: string): number {
  const setA = new Set(normalizeText(a).split(' ').filter(Boolean));
  const setB = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractYouTubeVideoId(location: string): string | null {
  const trimmed = (location || '').trim();
  const ytWatch = trimmed.match(/(?:youtube\.com\/watch\?[^\s]*v=|music\.youtube\.com\/watch\?[^\s]*v=)([A-Za-z0-9_-]{11})/);
  if (ytWatch) return ytWatch[1];
  const ytShort = trimmed.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (ytShort) return ytShort[1];
  const ytUri = trimmed.match(/^youtube:([A-Za-z0-9_-]{11})$/i);
  if (ytUri) return ytUri[1];
  return null;
}

function extractAfterhoursTrackId(location: string): string | null {
  const trimmed = (location || '').trim();
  const match = trimmed.match(
    /(?:afterhours:track:|\/tracks\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  return match ? match[1] : null;
}

function splitArtistAndTitle(display: string): { artist: string | null; title: string; cleanDisplay: string } {
  const normalized = normalizeDisplayLabel(display, true);
  const spacedDashMatch = normalized.match(/\s+[-–—]\s+/);
  if (spacedDashMatch && spacedDashMatch.index !== undefined && spacedDashMatch.index > 0) {
    const artist = cleanPercentNoise(normalized.slice(0, spacedDashMatch.index));
    const title = cleanPercentNoise(
      normalized.slice(spacedDashMatch.index + spacedDashMatch[0].length),
    );
    if (artist && title) {
      return { artist, title, cleanDisplay: `${artist} - ${title}` };
    }
  }

  // Fallback for filenames using repeated percent signs as separator (e.g. "Song Name %%% Artist")
  const percentSepMatch = normalized.match(/\s+%{2,}\s+/);
  if (percentSepMatch && percentSepMatch.index !== undefined && percentSepMatch.index > 0) {
    const left = cleanPercentNoise(normalized.slice(0, percentSepMatch.index));
    const right = cleanPercentNoise(
      normalized.slice(percentSepMatch.index + percentSepMatch[0].length),
    );
    if (left && right) {
      return { artist: left, title: right, cleanDisplay: `${left} - ${right}` };
    }
  }

  const cleaned = cleanPercentNoise(normalized);
  return { artist: null, title: cleaned, cleanDisplay: cleaned };
}

@Injectable()
export class PlaylistImportService implements OnModuleDestroy {
  private readonly logger = new Logger(PlaylistImportService.name);
  private readonly instanceId = crypto.randomUUID();
  private destroyed = false;
  private readonly importJobs = new Map<string, PlaylistImportJobSnapshotDto>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly activeJobPromises = new Map<string, Promise<PlaylistImportJobSnapshotDto>>();
  private readonly activeLeases = new Map<string, ActiveExecutionLease>();

  // Configurable operational bounds (overridable in controlled tests without changing production defaults)
  private heartbeatIntervalMs = IMPORT_HEARTBEAT_INTERVAL_MS;
  private jobLockTtlSec = IMPORT_JOB_LOCK_TTL_SEC;
  private slotTtlSec = IMPORT_SLOT_TTL_SEC;
  private matchPermitTtlSec = IMPORT_MATCH_PERMIT_TTL_SEC;
  private matchPermitWaitTimeoutMs = IMPORT_MATCH_PERMIT_WAIT_TIMEOUT_MS;
  private progressFlushIntervalMs = 1_000;

  // Local per-instance backpressure queue; strict global cap of 3 is enforced by Redis ZSET
  private activeMatchPermits = 0;
  private readonly matchPermitQueue: Array<() => void> = [];

  constructor(
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    private readonly playlistsService: PlaylistsService,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly urlExtractor?: PlaylistUrlExtractorService,
    @Optional() private readonly trackMatcher?: PlaylistTrackMatcherService,
    @Optional() private readonly canonicalCatalog?: CanonicalCatalogService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  public async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    for (const [jobId, lease] of Array.from(this.activeLeases.entries())) {
      lease.stopped = true;
      if (lease.heartbeatTimer) {
        clearInterval(lease.heartbeatTimer);
        lease.heartbeatTimer = undefined;
      }
      lease.abortController.abort();
      const job = this.importJobs.get(jobId) ?? (await this.loadRawJobSnapshot(jobId).catch(() => null));
      if (job && job.status === 'active') {
        job.status = 'failed';
        job.stage = 'failed';
        job.error = 'Import was interrupted by server shutdown. You can safely retry.';
        await this.persistFencedJobSnapshot(job, lease).catch(() => {});
      }
      await this.releaseJobExecutionLease(jobId, lease).catch(() => {});
    }
    this.activeJobPromises.clear();
  }

  private sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(
        new ConflictException({
          code: 'IMPORT_OWNERSHIP_LOST',
          message: 'Import execution ownership was lost before matching.',
          retryable: true,
        }),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(
          new ConflictException({
            code: 'IMPORT_OWNERSHIP_LOST',
            message: 'Import execution ownership was lost before matching.',
            retryable: true,
          }),
        );
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async withGlobalMatchPermit<T>(
    lease: ActiveExecutionLease,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertOwnership(lease);

    // Local fast-path permit queue per worker instance
    while (this.activeMatchPermits >= GLOBAL_IMPORT_MATCH_CONCURRENCY) {
      this.assertOwnership(lease);
      await new Promise<void>((resolve) => {
        this.matchPermitQueue.push(resolve);
      });
    }
    this.activeMatchPermits += 1;

    const permitToken = `${lease.executionToken}:${crypto.randomUUID()}`;
    let acquiredDistributed = false;

    try {
      if (this.cache) {
        const startedWait = Date.now();
        let attempt = 0;
        while (!acquiredDistributed) {
          this.assertOwnership(lease);
          acquiredDistributed = await this.cache.acquireZsetPermit({
            key: GLOBAL_MATCH_PERMITS_KEY,
            maxPermits: GLOBAL_IMPORT_MATCH_CONCURRENCY,
            member: permitToken,
            ttlSec: this.matchPermitTtlSec,
          });
          if (acquiredDistributed) break;

          if (Date.now() - startedWait >= this.matchPermitWaitTimeoutMs) {
            throw new HttpException(
              {
                code: 'IMPORT_CAPACITY_EXCEEDED',
                message: 'Track matching queue is temporarily full. Please retry shortly.',
                retryable: true,
              },
              HttpStatus.TOO_MANY_REQUESTS,
            );
          }
          attempt += 1;
          const waitMs = Math.min(200, 20 + attempt * 15) + Math.floor(Math.random() * 15);
          await this.sleepWithAbort(waitMs, lease.abortController.signal);
        }
        lease.activePermitTokens.add(permitToken);
      }

      this.assertOwnership(lease);
      return await fn();
    } finally {
      lease.activePermitTokens.delete(permitToken);
      if (this.cache && acquiredDistributed) {
        await this.cache
          .releaseZsetPermit({ key: GLOBAL_MATCH_PERMITS_KEY, member: permitToken })
          .catch(() => {});
      }
      this.activeMatchPermits = Math.max(0, this.activeMatchPermits - 1);
      const next = this.matchPermitQueue.shift();
      if (next) next();
    }
  }

  public parseM3uContent(
    rawContent: string,
  ): { detectedTitle: string | null; entries: ParsedM3uEntry[] } {
    if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
      throw new BadRequestException('Playlist file is empty.');
    }
    if (rawContent.length > MAX_M3U_CHARS) {
      throw new BadRequestException('Playlist file exceeds 1 MB text limit.');
    }

    // Strip UTF-8 BOM and normalize line endings
    const normalized = rawContent
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');

    // Reject HLS streaming manifests explicitly
    if (
      /#EXT-X-TARGETDURATION/i.test(normalized) ||
      /#EXT-X-STREAM-INF/i.test(normalized) ||
      /#EXT-X-MEDIA-SEQUENCE/i.test(normalized)
    ) {
      throw new BadRequestException(
        'HLS streaming manifests are not supported. Upload a track-list M3U or M3U8 playlist.',
      );
    }

    const lines = normalized.split('\n');
    let detectedTitle: string | null = null;
    let pendingExtInf: { durationSec: number | null; displayTitle: string } | null = null;
    const entries: ParsedM3uEntry[] = [];
    const seenKeys = new Set<string>();

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      if (line.toUpperCase().startsWith('#EXTM3U')) {
        continue;
      }

      if (line.toUpperCase().startsWith('#PLAYLIST:')) {
        const titleVal = line.slice('#PLAYLIST:'.length).trim();
        if (titleVal) detectedTitle = titleVal;
        continue;
      }

      if (line.toUpperCase().startsWith('#EXTINF:')) {
        const body = line.slice('#EXTINF:'.length);
        const commaIdx = body.indexOf(',');
        const durRaw = commaIdx >= 0 ? body.slice(0, commaIdx).trim() : body.trim();
        const durNum = parseInt(durRaw, 10);
        const durationSec = Number.isFinite(durNum) && durNum > 0 ? durNum : null;
        const displayTitle = commaIdx >= 0 ? body.slice(commaIdx + 1).trim() : '';
        pendingExtInf = { durationSec, displayTitle };
        continue;
      }

      // Skip any other comments
      if (line.startsWith('#')) {
        continue;
      }

      // Location line
      const ytId = extractYouTubeVideoId(line);
      const ahTrackId = extractAfterhoursTrackId(line);
      let sourceType: ParsedM3uEntry['sourceType'] = 'unknown';
      let recognizedProvider: string | null = null;
      let recognizedExternalId: string | null = null;
      let recognizedTrackId: string | null = null;
      let errorReason: string | null = null;

      if (ytId) {
        sourceType = 'youtube';
        recognizedProvider = 'youtube';
        recognizedExternalId = ytId;
      } else if (ahTrackId) {
        sourceType = 'afterhours_track';
        recognizedTrackId = ahTrackId;
      } else if (/^https?:\/\//i.test(line)) {
        sourceType = 'remote_url';
        errorReason = 'Arbitrary remote URLs are not fetched for security reasons.';
      } else {
        // Local/relative file path — NEVER read from server disk! Use basename only for display fallback.
        sourceType = 'local_path';
      }

      let rawDisplayTitle = pendingExtInf?.displayTitle || '';
      if (!rawDisplayTitle) {
        if (sourceType === 'local_path') {
          const base = line.split(/[/\\]/).pop() || line;
          rawDisplayTitle = base;
        } else {
          rawDisplayTitle = line;
        }
      }

      const { artist, title, cleanDisplay } = splitArtistAndTitle(rawDisplayTitle);
      const displayTitle = cleanDisplay;
      const dedupeKey = recognizedExternalId
        ? `yt:${recognizedExternalId}`
        : recognizedTrackId
          ? `tr:${recognizedTrackId}`
          : `${normalizeText(artist || '')}|${normalizeText(title)}`;
      const isDuplicate = dedupeKey.length > 1 && seenKeys.has(dedupeKey);
      if (dedupeKey.length > 1) {
        seenKeys.add(dedupeKey);
      }

      entries.push({
        position: entries.length,
        rawLine: line,
        rawLocation: line,
        displayTitle: displayTitle || `Track ${entries.length + 1}`,
        artist,
        title: title || displayTitle || `Track ${entries.length + 1}`,
        durationSec: pendingExtInf?.durationSec ?? null,
        sourceType,
        recognizedProvider,
        recognizedExternalId,
        recognizedTrackId,
        isDuplicate,
        errorReason,
      });

      pendingExtInf = null;
    }

    if (entries.length === 0) {
      throw new BadRequestException('No playlist entries found in the uploaded M3U/M3U8 file.');
    }

    return { detectedTitle, entries };
  }

  public async previewM3uImport(payload: {
    content: string;
    filename?: string;
  }): Promise<M3uImportPreviewDto> {
    const filename = (payload.filename || 'playlist.m3u8').trim();
    const { detectedTitle, entries } = this.parseM3uContent(payload.content);

    // Load catalog tracks with active sources for deterministic matching (bounded)
    const catalogTracks = await this.trackRepo.find({
      relations: ['sources'],
      take: 500,
      order: { createdAt: 'DESC' },
    });

    const previewEntries: M3uPreviewEntry[] = [];
    for (const entry of entries) {
      const matched = await this.matchEntry(entry, catalogTracks);
      previewEntries.push(matched);
    }

    return {
      filename,
      detectedTitle,
      totalEntries: previewEntries.length,
      entries: previewEntries,
    };
  }

  private async matchEntry(
    entry: ParsedM3uEntry,
    catalogTracks: Track[],
  ): Promise<M3uPreviewEntry> {
    if (entry.sourceType === 'remote_url') {
      return {
        position: entry.position,
        displayTitle: entry.displayTitle,
        artist: entry.artist,
        title: entry.title,
        durationSec: entry.durationSec,
        isDuplicate: entry.isDuplicate,
        status: 'unavailable',
        confidence: 0,
        selectedTrackId: null,
        selectedCandidate: null,
        candidates: [],
        reason: entry.errorReason || 'Arbitrary remote URLs are not supported.',
      };
    }

    // Priority 1: Exact recognized Afterhours Track ID or YouTube externalId
    if (entry.recognizedTrackId) {
      const exactTrack =
        catalogTracks.find((t) => t.id === entry.recognizedTrackId) ||
        (await this.trackRepo.findOne({ where: { id: entry.recognizedTrackId } }));
      if (exactTrack) {
        const cand = this.toCandidate(exactTrack, 'catalog', null, 1.0, 'Exact catalog track ID');
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'exact_match',
          confidence: 1.0,
          selectedTrackId: exactTrack.id,
          selectedCandidate: cand,
          candidates: [cand],
          reason: 'Matched exact canonical track ID.',
        };
      }
    }

    if (entry.recognizedProvider === 'youtube' && entry.recognizedExternalId) {
      const sourceMatch = await this.trackSourceRepo.findOne({
        where: {
          provider: 'youtube',
          externalId: entry.recognizedExternalId,
        },
        relations: ['track'],
      });
      if (sourceMatch?.track) {
        const cand = this.toCandidate(
          sourceMatch.track,
          'youtube',
          entry.recognizedExternalId,
          1.0,
          'Exact YouTube source ID in catalog',
        );
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'exact_match',
          confidence: 1.0,
          selectedTrackId: sourceMatch.track.id,
          selectedCandidate: cand,
          candidates: [cand],
          reason: 'Matched exact YouTube source in catalog.',
        };
      }
    }

    // Priority 2 & 3: Catalog Artist + Title matching (never title-only, preserves version qualifiers)
    // Supports both "Artist - Song" and "Song - Artist" orientations when both sides match confidently.
    const entryTitleNorm = normalizeText(entry.title);
    const entryArtistNorm = normalizeText(entry.artist || '');
    const entryTitleVersions = extractVersionTokens(entry.title);
    const entryArtistVersions = extractVersionTokens(entry.artist || '');

    const scoredCatalog: M3uMatchCandidate[] = [];
    if (entryArtistNorm && entryTitleNorm) {
      for (const track of catalogTracks) {
        const trackTitleNorm = normalizeText(track.title);
        const trackArtistNorm = normalizeText(track.artistName || '');
        if (!trackArtistNorm) continue;

        const trackVersions = extractVersionTokens(track.title);
        let bestScore = 0;
        let bestReason = '';

        // Orientation A: Artist - Song
        const artistSim = tokenJaccard(entryArtistNorm, trackArtistNorm);
        const titleSim = tokenJaccard(entryTitleNorm, trackTitleNorm);
        const directVersionsMatch =
          entryTitleVersions.size === trackVersions.size &&
          Array.from(entryTitleVersions).every((v) => trackVersions.has(v));
        if (artistSim >= 0.5 && titleSim >= 0.5 && directVersionsMatch) {
          const directScore = Number((artistSim * 0.45 + titleSim * 0.55).toFixed(2));
          if (directScore >= 0.72) {
            bestScore = directScore;
            bestReason = directScore >= 0.95 ? 'Exact Artist + Title match' : 'Strong Artist + Title match';
          }
        }

        // Orientation B: Song - Artist (only when both artist & title match with high confidence)
        const swappedArtistSim = tokenJaccard(entryTitleNorm, trackArtistNorm);
        const swappedTitleSim = tokenJaccard(entryArtistNorm, trackTitleNorm);
        const swappedVersionsMatch =
          entryArtistVersions.size === trackVersions.size &&
          Array.from(entryArtistVersions).every((v) => trackVersions.has(v));
        if (swappedArtistSim >= 0.6 && swappedTitleSim >= 0.6 && swappedVersionsMatch) {
          const swappedScore = Number((swappedArtistSim * 0.45 + swappedTitleSim * 0.55).toFixed(2));
          if (swappedScore >= 0.78 && swappedScore > bestScore) {
            bestScore = swappedScore;
            bestReason = swappedScore >= 0.95 ? 'Exact Title - Artist match' : 'Strong Title - Artist match';
          }
        }

        if (bestScore > 0) {
          scoredCatalog.push(
            this.toCandidate(
              track,
              track.sources?.[0]?.provider || 'catalog',
              track.sources?.[0]?.externalId ?? null,
              bestScore,
              bestReason,
            ),
          );
        }
      }
      scoredCatalog.sort((a, b) => b.score - a.score);
    }

    if (scoredCatalog.length > 0) {
      const top = scoredCatalog[0];
      const second = scoredCatalog[1];
      const isAmbiguous = Boolean(second && Math.abs(top.score - second.score) < 0.08);

      if (isAmbiguous) {
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'needs_review',
          confidence: top.score,
          selectedTrackId: null,
          selectedCandidate: null,
          candidates: scoredCatalog.slice(0, 5),
          reason: 'Multiple similar catalog matches found; please select one.',
        };
      }

      return {
        position: entry.position,
        displayTitle: entry.displayTitle,
        artist: entry.artist,
        title: entry.title,
        durationSec: entry.durationSec,
        isDuplicate: entry.isDuplicate,
        status: top.score >= 0.95 ? 'exact_match' : 'strong_match',
        confidence: top.score,
        selectedTrackId: top.trackId,
        selectedCandidate: top,
        candidates: scoredCatalog.slice(0, 5),
        reason: top.matchReason,
      };
    }

    // Priority 4: YouTube search fallback if artist + title are available
    if (this.youtubeProvider && entryArtistNorm && entryTitleNorm) {
      try {
        const ytResults = await this.youtubeProvider.searchTracks(
          `${entry.artist} ${entry.title}`,
          5,
        );
        const ytCandidates: M3uMatchCandidate[] = [];
        for (const yt of ytResults) {
          const ytArtistSim = tokenJaccard(entryArtistNorm, yt.artistName || '');
          const ytTitleSim = tokenJaccard(entryTitleNorm, yt.title || '');
          if (ytArtistSim < 0.45 || ytTitleSim < 0.5) continue;
          const score = Number((ytArtistSim * 0.45 + ytTitleSim * 0.55).toFixed(2));
          if (score >= 0.68) {
            ytCandidates.push({
              trackId: null,
              title: yt.title,
              artistName: yt.artistName || entry.artist || 'Unknown Artist',
              albumTitle: yt.albumTitle ?? null,
              durationMs: yt.durationMs || 0,
              coverUrl: yt.artworkUrl ?? null,
              provider: 'youtube',
              externalId: yt.externalId,
              score,
              matchReason: 'YouTube search candidate (requires confirmation)',
            });
          }
        }
        if (ytCandidates.length > 0) {
          ytCandidates.sort((a, b) => b.score - a.score);
          return {
            position: entry.position,
            displayTitle: entry.displayTitle,
            artist: entry.artist,
            title: entry.title,
            durationSec: entry.durationSec,
            isDuplicate: entry.isDuplicate,
            status: 'needs_review',
            confidence: ytCandidates[0].score,
            selectedTrackId: null,
            selectedCandidate: null,
            candidates: ytCandidates.slice(0, 5),
            reason: 'External YouTube candidates found; review and confirm before import.',
          };
        }
      } catch (err: any) {
        this.logger.debug(`M3U YouTube lookup skipped: ${err?.message || err}`);
      }
    }

    return {
      position: entry.position,
      displayTitle: entry.displayTitle,
      artist: entry.artist,
      title: entry.title,
      durationSec: entry.durationSec,
      isDuplicate: entry.isDuplicate,
      status: 'unmatched',
      confidence: 0,
      selectedTrackId: null,
      selectedCandidate: null,
      candidates: [],
      reason: entry.artist
        ? 'No high-confidence match found in catalog.'
        : 'Missing artist metadata; cannot safely match by title alone.',
    };
  }

  private toCandidate(
    track: Track,
    provider: string,
    externalId: string | null,
    score: number,
    matchReason: string,
  ): M3uMatchCandidate {
    return {
      trackId: track.id,
      title: track.title,
      artistName: track.artistName || 'Unknown Artist',
      albumTitle: track.albumTitle ?? null,
      durationMs: track.durationMs || 0,
      coverUrl: track.coverUrl ?? null,
      provider,
      externalId,
      score,
      matchReason,
    };
  }

  public async confirmM3uImport(
    userId: string,
    payload: {
      title: string;
      description?: string;
      isPublic?: boolean;
      coverBase64?: string;
      coverMimeType?: string;
      coverFilename?: string;
      entries: ConfirmM3uImportEntryInput[];
    },
  ): Promise<{ playlist: Playlist; importedCount: number; excludedCount: number }> {
    const cleanTitle = (payload.title || '').trim();
    if (!cleanTitle) {
      throw new BadRequestException('Playlist title is required.');
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const ordered = [...(payload.entries || [])].sort((a, b) => a.position - b.position);
    const resolvedTrackIds: string[] = [];
    let excludedCount = 0;

    for (const item of ordered) {
      if (item.exclude) {
        excludedCount += 1;
        continue;
      }
      if (item.trackId) {
        if (!UUID_RE.test(item.trackId)) {
          throw new BadRequestException(
            `Invalid trackId format at entry position ${item.position}: expected canonical UUID.`,
          );
        }
        resolvedTrackIds.push(item.trackId);
      } else if (item.provider === 'youtube' && item.externalId) {
        // Materialize or find canonical Track for confirmed YouTube candidate
        const existingSrc = await this.trackSourceRepo.findOne({
          where: { provider: 'youtube', externalId: item.externalId },
        });
        if (existingSrc?.trackId) {
          resolvedTrackIds.push(existingSrc.trackId);
        } else {
          const createdTrack = await this.trackRepo.save(
            this.trackRepo.create({
              title: (item.title || 'YouTube Track').slice(0, 255),
              artistName: (item.artistName || 'YouTube').slice(0, 255),
              durationMs: Math.max(0, Math.round(item.durationMs || 0)),
              coverUrl: item.coverUrl || null,
              metadataStatus: 'verified',
            }),
          );
          await this.trackSourceRepo.save(
            this.trackSourceRepo.create({
              trackId: createdTrack.id,
              sourceType: TrackSourceType.External,
              provider: 'youtube',
              externalId: item.externalId,
              priority: 10,
              status: TrackSourceStatus.Active,
            }),
          );
          resolvedTrackIds.push(createdTrack.id);
        }
      } else {
        excludedCount += 1;
      }
    }

    const playlist = await this.playlistsService.createPlaylist(userId, {
      title: cleanTitle,
      description: payload.description,
      isPublic: payload.isPublic,
      trackIds: resolvedTrackIds,
    });

    if (payload.coverBase64) {
      await this.playlistsService.uploadPlaylistCover(playlist.id, userId, {
        dataBase64: payload.coverBase64,
        mimeType: payload.coverMimeType,
        filename: payload.coverFilename,
      });
    }

    const fullPlaylist = await this.playlistsService.getPlaylistById(playlist.id, userId);
    return {
      playlist: fullPlaylist,
      importedCount: resolvedTrackIds.length,
      excludedCount,
    };
  }

  private pruneOldJobs(): void {
    const now = Date.now();
    for (const [id, job] of this.importJobs.entries()) {
      if (now - new Date(job.updatedAt).getTime() > IMPORT_JOB_TTL_MS) {
        this.importJobs.delete(id);
      }
    }
    while (this.importJobs.size > IMPORT_JOB_MAX_IN_MEMORY) {
      const oldestKey = this.importJobs.keys().next().value;
      if (!oldestKey) break;
      this.importJobs.delete(oldestKey);
    }
  }

  private cloneJobSnapshot(job: PlaylistImportJobSnapshotDto): PlaylistImportJobSnapshotDto {
    return {
      ...job,
      summary: { ...job.summary },
      warnings: Array.isArray(job.warnings) ? [...job.warnings] : [],
      tracks: job.tracks.map((t) => ({ ...t })),
    };
  }

  private recomputeSummary(job: PlaylistImportJobSnapshotDto): void {
    let youtubeMatched = 0;
    let fallbackMatched = 0;
    let unmatched = 0;
    let failed = 0;
    let processed = 0;

    for (const t of job.tracks) {
      if (t.status === 'pending') continue;
      processed += 1;
      if (t.status === 'youtube_matched') youtubeMatched += 1;
      else if (t.status === 'fallback_matched') fallbackMatched += 1;
      else if (t.status === 'unmatched') unmatched += 1;
      else if (t.status === 'failed') failed += 1;
    }

    job.processedTracks = processed;
    job.summary = { youtubeMatched, fallbackMatched, unmatched, failed };
    job.updatedAt = new Date().toISOString();
  }

  private createOwnershipLostException(): ConflictException {
    return new ConflictException({
      code: 'IMPORT_OWNERSHIP_LOST',
      message: 'Import execution lease was lost before completion. You can safely retry.',
      retryable: true,
    });
  }

  private isOwnershipLostError(err: unknown): boolean {
    if (err instanceof ConflictException) {
      const resp = err.getResponse() as { code?: string };
      if (resp?.code === 'IMPORT_OWNERSHIP_LOST') return true;
    }
    return false;
  }

  private assertOwnership(lease: ActiveExecutionLease): void {
    if (lease.lost || lease.abortController.signal.aborted) {
      throw this.createOwnershipLostException();
    }
  }

  private async persistFencedJobSnapshot(
    job: PlaylistImportJobSnapshotDto,
    lease: ActiveExecutionLease,
  ): Promise<boolean> {
    if (lease.lost) return false;
    const nowIso = new Date().toISOString();
    job.updatedAt = nowIso;
    job.lastHeartbeatAt = nowIso;
    const snapshotCopy = this.cloneJobSnapshot(job);

    if (this.cache) {
      const ok = await this.cache.saveFencedSnapshot(
        lease.lockKey,
        lease.lockToken,
        `${JOB_CACHE_PREFIX}${job.jobId}`,
        snapshotCopy,
        IMPORT_JOB_TTL_SEC,
      );
      if (!ok) {
        lease.lost = true;
        lease.abortController.abort();
        return false;
      }
    }

    this.importJobs.set(job.jobId, snapshotCopy);
    return true;
  }

  private async loadRawJobSnapshot(jobId: string): Promise<PlaylistImportJobSnapshotDto | null> {
    if (this.cache) {
      const fromCache = await this.cache.getCoordinationJson<PlaylistImportJobSnapshotDto>(
        `${JOB_CACHE_PREFIX}${jobId}`,
      );
      if (fromCache) {
        this.importJobs.set(jobId, fromCache);
        return this.cloneJobSnapshot(fromCache);
      }
      return null;
    }
    const local = this.importJobs.get(jobId);
    return local ? this.cloneJobSnapshot(local) : null;
  }

  private buildIdempStorageKey(userId: string, token: string): string {
    const digest = crypto
      .createHash('sha256')
      .update(`${userId}:${token}`)
      .digest('hex')
      .slice(0, 32);
    return `${IDEMP_KEY_PREFIX}${userId}:${digest}`;
  }

  private buildUserSlotKey(userId: string): string {
    return `playlist_import:slots:user:${userId}`;
  }

  private async acquireJobExecutionLease(
    userId: string,
    jobId: string,
  ): Promise<ActiveExecutionLease> {
    const executionToken = crypto.randomUUID();
    const lockToken = `${this.instanceId}:${executionToken}`;
    const lockKey = `${JOB_LOCK_PREFIX}${jobId}`;
    const slotMember = `${jobId}:${executionToken}`;

    if (this.cache) {
      const lockAcquired = await this.cache.setIfNotExists(
        lockKey,
        { token: lockToken },
        this.jobLockTtlSec,
      );
      if (!lockAcquired) {
        throw new ConflictException({
          code: 'IMPORT_JOB_IN_PROGRESS',
          message: 'This playlist import job is already being processed.',
          retryable: true,
        });
      }

      try {
        const slotResult = await this.cache.acquireImportCapacityLeases({
          globalKey: GLOBAL_IMPORT_SLOTS_KEY,
          userKey: this.buildUserSlotKey(userId),
          globalMax: MAX_GLOBAL_ACTIVE_IMPORTS,
          userMax: MAX_USER_ACTIVE_IMPORTS,
          member: slotMember,
          ttlSec: this.slotTtlSec,
        });

        if (slotResult === 'user_limit') {
          throw new HttpException(
            {
              code: 'IMPORT_CAPACITY_EXCEEDED',
              message:
                'You already have a playlist import in progress. Please wait for it to finish.',
              retryable: true,
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        if (slotResult === 'global_limit') {
          throw new HttpException(
            {
              code: 'IMPORT_CAPACITY_EXCEEDED',
              message:
                'Server import queue is currently busy. Please try again in a moment.',
              retryable: true,
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      } catch (err) {
        await this.cache.releaseLock(lockKey, lockToken).catch(() => {});
        throw err;
      }
    } else {
      if (this.activeLeases.has(jobId)) {
        throw new ConflictException({
          code: 'IMPORT_JOB_IN_PROGRESS',
          message: 'This playlist import job is already being processed.',
          retryable: true,
        });
      }
      const activeTotal = this.activeLeases.size;
      const activeForUser = Array.from(this.activeLeases.values()).filter(
        (l) => l.userId === userId,
      ).length;
      if (activeForUser >= MAX_USER_ACTIVE_IMPORTS) {
        throw new HttpException(
          {
            code: 'IMPORT_CAPACITY_EXCEEDED',
            message:
              'You already have a playlist import in progress. Please wait for it to finish.',
            retryable: true,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (activeTotal >= MAX_GLOBAL_ACTIVE_IMPORTS) {
        throw new HttpException(
          {
            code: 'IMPORT_CAPACITY_EXCEEDED',
            message:
              'Server import queue is currently busy. Please try again in a moment.',
            retryable: true,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const lease: ActiveExecutionLease = {
      jobId,
      userId,
      executionToken,
      lockToken,
      slotMember,
      lockKey,
      abortController: new AbortController(),
      lost: false,
      stopped: false,
      heartbeatInFlight: false,
      activePermitTokens: new Set<string>(),
      lastProgressFlushAt: 0,
    };
    this.activeLeases.set(jobId, lease);
    return lease;
  }

  private startJobHeartbeat(job: PlaylistImportJobSnapshotDto, lease: ActiveExecutionLease): void {
    if (lease.heartbeatTimer) {
      clearInterval(lease.heartbeatTimer);
    }
    lease.heartbeatTimer = setInterval(() => {
      void this.runHeartbeatTick(job, lease);
    }, this.heartbeatIntervalMs);
    lease.heartbeatTimer.unref?.();
  }

  private async runHeartbeatTick(
    job: PlaylistImportJobSnapshotDto,
    lease: ActiveExecutionLease,
  ): Promise<void> {
    if (lease.stopped || lease.lost || lease.heartbeatInFlight) {
      return;
    }
    lease.heartbeatInFlight = true;
    try {
      await this.refreshJobLease(job, lease);
    } catch (err: unknown) {
      // Redis error or unavailable during heartbeat MUST be treated as lost ownership
      lease.lost = true;
      lease.abortController.abort();
      this.logger.warn(
        `Heartbeat failed for playlist import job=${job.jobId}; aborting execution safely: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      lease.heartbeatInFlight = false;
    }
  }

  private async refreshJobLease(
    job: PlaylistImportJobSnapshotDto,
    lease: ActiveExecutionLease,
  ): Promise<void> {
    this.assertOwnership(lease);

    if (this.cache) {
      const lockOk = await this.cache.refreshLock(
        lease.lockKey,
        lease.lockToken,
        this.jobLockTtlSec,
      );
      if (!lockOk) {
        lease.lost = true;
        lease.abortController.abort();
        throw this.createOwnershipLostException();
      }

      const slotsOk = await this.cache.renewImportCapacityLeases({
        globalKey: GLOBAL_IMPORT_SLOTS_KEY,
        userKey: this.buildUserSlotKey(lease.userId),
        member: lease.slotMember,
        ttlSec: this.slotTtlSec,
      });
      if (!slotsOk) {
        lease.lost = true;
        lease.abortController.abort();
        throw this.createOwnershipLostException();
      }

      const activePermits = Array.from(lease.activePermitTokens);
      if (activePermits.length > 0) {
        await this.cache.renewZsetPermits({
          key: GLOBAL_MATCH_PERMITS_KEY,
          members: activePermits,
          ttlSec: this.matchPermitTtlSec,
        });
      }
    }

    const saved = await this.persistFencedJobSnapshot(job, lease);
    if (!saved) {
      throw this.createOwnershipLostException();
    }
    lease.lastProgressFlushAt = Date.now();
  }

  private async flushMatchProgress(
    job: PlaylistImportJobSnapshotDto,
    lease: ActiveExecutionLease,
    force = false,
  ): Promise<void> {
    if (lease.lost || lease.stopped) return;
    const elapsed = Date.now() - lease.lastProgressFlushAt;
    if (!force && elapsed < this.progressFlushIntervalMs) {
      return;
    }
    lease.lastProgressFlushAt = Date.now();
    await this.persistFencedJobSnapshot(job, lease);
  }

  private async releaseJobExecutionLease(
    jobId: string,
    lease: ActiveExecutionLease,
  ): Promise<void> {
    lease.stopped = true;
    if (lease.heartbeatTimer) {
      clearInterval(lease.heartbeatTimer);
      lease.heartbeatTimer = undefined;
    }
    if (this.activeLeases.get(jobId)?.executionToken === lease.executionToken) {
      this.activeLeases.delete(jobId);
    }

    if (this.cache) {
      for (const token of Array.from(lease.activePermitTokens)) {
        await this.cache
          .releaseZsetPermit({ key: GLOBAL_MATCH_PERMITS_KEY, member: token })
          .catch(() => {});
      }
      lease.activePermitTokens.clear();

      await this.cache
        .releaseImportCapacityLeases({
          globalKey: GLOBAL_IMPORT_SLOTS_KEY,
          userKey: this.buildUserSlotKey(lease.userId),
          member: lease.slotMember,
        })
        .catch(() => {});

      await this.cache.releaseLock(lease.lockKey, lease.lockToken).catch(() => {});
    }
  }

  private async recoverIfInterrupted(
    job: PlaylistImportJobSnapshotDto,
  ): Promise<PlaylistImportJobSnapshotDto> {
    const isActiveStage =
      job.status === 'active' ||
      job.stage === 'extracting' ||
      job.stage === 'matching' ||
      job.stage === 'resolving' ||
      job.stage === 'creating';

    if (!isActiveStage) {
      return job;
    }

    const activePromise = this.activeJobPromises.get(job.jobId);
    const localLease = this.activeLeases.get(job.jobId);
    if (activePromise && localLease && !localLease.lost && !localLease.stopped) {
      return job;
    }

    const lockKey = `${JOB_LOCK_PREFIX}${job.jobId}`;
    if (this.cache) {
      // Fail closed if Redis is configured but unavailable
      const currentLockToken = await this.cache.inspectLockToken(lockKey);
      if (currentLockToken !== null) {
        // Another healthy worker holds a valid Redis lease; do NOT mark failed even if heartbeat lag > 45s
        return job;
      }

      const failedSnapshot: PlaylistImportJobSnapshotDto = this.cloneJobSnapshot(job);
      failedSnapshot.status = 'failed';
      failedSnapshot.stage = 'failed';
      failedSnapshot.error =
        'Import was interrupted or its execution lease expired. Click Retry to resume cleanly.';
      failedSnapshot.updatedAt = new Date().toISOString();

      const wrote = await this.cache.saveSnapshotIfLockMissing(
        lockKey,
        `${JOB_CACHE_PREFIX}${job.jobId}`,
        failedSnapshot,
        IMPORT_JOB_TTL_SEC,
      );
      if (wrote) {
        this.importJobs.set(job.jobId, failedSnapshot);
        return failedSnapshot;
      }
      // Race: a worker just acquired the lock between inspect and write; re-read authoritative state
      const fresh = await this.loadRawJobSnapshot(job.jobId);
      return fresh ?? job;
    }

    // No cache configured (in-memory single-process mode): dead if no active local promise
    if (!activePromise) {
      job.status = 'failed';
      job.stage = 'failed';
      job.error = 'Import was interrupted by a server restart. Click Retry to resume cleanly.';
      job.updatedAt = new Date().toISOString();
      this.importJobs.set(job.jobId, this.cloneJobSnapshot(job));
    }

    return job;
  }

  private async waitForRemoteJobCompletion(
    jobId: string,
    initialSnapshot: PlaylistImportJobSnapshotDto,
  ): Promise<PlaylistImportJobSnapshotDto> {
    let latest = initialSnapshot;
    const maxWaitMs = Math.max(60_000, this.matchPermitWaitTimeoutMs * 2);
    const deadline = Date.now() + maxWaitMs;
    while (latest.status === 'active' && !this.destroyed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
      const raw = await this.loadRawJobSnapshot(jobId);
      if (!raw) {
        break;
      }
      latest = await this.recoverIfInterrupted(raw);
    }
    return this.cloneJobSnapshot(latest);
  }

  public async startUrlImport(
    userId: string,
    payload: {
      url: string;
      title?: string;
      description?: string;
      isPublic?: boolean;
      idempotencyKey?: string;
      waitForCompletion?: boolean;
    },
  ): Promise<PlaylistImportJobSnapshotDto> {
    if (!this.urlExtractor || !this.trackMatcher) {
      throw new BadRequestException('URL playlist import services are unavailable.');
    }

    const detected = this.urlExtractor.detectPlaylistPlatform(payload.url);
    const idempToken = payload.idempotencyKey?.trim()
      ? `key:${payload.idempotencyKey.trim()}`
      : `url:${detected.normalizedUrl}`;
    const idempStorageKey = this.buildIdempStorageKey(userId, idempToken);

    const resolveExistingIdempotentJob = async (): Promise<PlaylistImportJobSnapshotDto | null> => {
      let existingJobId: string | null = null;
      if (this.cache) {
        const rec = await this.cache.getCoordinationJson<{ jobId?: string }>(idempStorageKey);
        existingJobId = rec?.jobId ?? null;
      } else {
        existingJobId = this.idempotencyIndex.get(idempStorageKey) ?? null;
      }
      if (!existingJobId) return null;

      const existing = await this.loadRawJobSnapshot(existingJobId);
      if (!existing) return null;
      const recovered = await this.recoverIfInterrupted(existing);

      if (
        recovered.status !== 'failed' &&
        Date.now() - Date.parse(recovered.createdAt) < IMPORT_IDEMPOTENCY_TTL_SEC * 1000
      ) {
        if (payload.waitForCompletion) {
          if (this.activeJobPromises.has(existingJobId)) {
            return this.activeJobPromises.get(existingJobId)!;
          }
          if (recovered.status === 'active') {
            return this.waitForRemoteJobCompletion(existingJobId, recovered);
          }
        }
        return this.cloneJobSnapshot(recovered);
      }
      return null;
    };

    const existingBeforeClaim = await resolveExistingIdempotentJob();
    if (existingBeforeClaim) {
      return existingBeforeClaim;
    }

    this.pruneOldJobs();
    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    if (this.cache) {
      let claimed = await this.cache.setIfNotExists(
        idempStorageKey,
        { jobId },
        IMPORT_IDEMPOTENCY_TTL_SEC,
      );
      if (!claimed) {
        for (let attempt = 0; attempt < 25 && !this.destroyed; attempt++) {
          const winner = await resolveExistingIdempotentJob();
          if (winner) {
            return winner;
          }

          const rec = await this.cache.getCoordinationJson<{ jobId?: string }>(idempStorageKey);
          if (!rec?.jobId) {
            claimed = await this.cache.setIfNotExists(
              idempStorageKey,
              { jobId },
              IMPORT_IDEMPOTENCY_TTL_SEC,
            );
            if (claimed) break;
          } else {
            const snap = await this.loadRawJobSnapshot(rec.jobId);
            const failedPrior = snap ? (await this.recoverIfInterrupted(snap)).status === 'failed' : false;
            const orphanedNoSnapshot =
              !snap &&
              attempt >= 20 &&
              !(await this.cache.inspectLockToken(`${JOB_LOCK_PREFIX}${rec.jobId}`));
            if (failedPrior || orphanedNoSnapshot) {
              const latestRec = await this.cache.getCoordinationJson<{ jobId?: string }>(idempStorageKey);
              if (latestRec?.jobId === rec.jobId) {
                await this.cache.del(idempStorageKey);
                claimed = await this.cache.setIfNotExists(
                  idempStorageKey,
                  { jobId },
                  IMPORT_IDEMPOTENCY_TTL_SEC,
                );
                if (claimed) break;
              }
            }
          }

          await new Promise((r) => setTimeout(r, 20));
        }

        if (!claimed) {
          const winner = await resolveExistingIdempotentJob();
          if (winner) {
            return winner;
          }
          throw new ConflictException({
            code: 'IMPORT_ALREADY_IN_PROGRESS',
            message: 'Another identical playlist import claim is still initializing. Please retry.',
            retryable: true,
          });
        }
      }
    }

    this.idempotencyIndex.set(idempStorageKey, jobId);

    let lease: ActiveExecutionLease;
    try {
      lease = await this.acquireJobExecutionLease(userId, jobId);
    } catch (err) {
      if (this.cache) {
        const cur = await this.cache.getCoordinationJson<{ jobId?: string }>(idempStorageKey).catch(() => null);
        if (cur?.jobId === jobId) {
          await this.cache.del(idempStorageKey).catch(() => {});
        }
      }
      if (this.idempotencyIndex.get(idempStorageKey) === jobId) {
        this.idempotencyIndex.delete(idempStorageKey);
      }
      throw err;
    }

    const job: PlaylistImportJobSnapshotDto = {
      jobId,
      userId,
      sourceUrl: detected.normalizedUrl,
      platform: detected.platform,
      stage: 'extracting',
      status: 'active',
      playlistTitle: payload.title?.trim() || null,
      playlistDescription: payload.description?.trim() || null,
      coverUrl: null,
      playlistId: null,
      idempotencyKey: idempToken,
      workerInstanceId: this.instanceId,
      ownershipEpoch: 1,
      lastHeartbeatAt: nowIso,
      isComplete: true,
      truncated: false,
      sourceTrackCount: null,
      warnings: [],
      totalTracks: 0,
      processedTracks: 0,
      summary: {
        youtubeMatched: 0,
        fallbackMatched: 0,
        unmatched: 0,
        failed: 0,
      },
      tracks: [],
      error: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      const persisted = await this.persistFencedJobSnapshot(job, lease);
      if (!persisted) {
        throw this.createOwnershipLostException();
      }
    } catch (err) {
      await this.releaseJobExecutionLease(jobId, lease);
      throw err;
    }

    const execution = this.executeUrlImportJob(job, payload, lease).finally(async () => {
      this.activeJobPromises.delete(jobId);
      await this.releaseJobExecutionLease(jobId, lease);
    });
    this.activeJobPromises.set(jobId, execution);

    if (payload.waitForCompletion) {
      return execution;
    }

    // Attach error handler on detached background execution so ownership loss or shutdown aborts never cause unhandledRejection
    execution.catch((err: unknown) => {
      if (!this.isOwnershipLostError(err)) {
        this.logger.warn(
          `Background import job=${jobId} ended with error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });

    await Promise.resolve();
    return this.cloneJobSnapshot(job);
  }

  public async getImportJob(
    userId: string,
    jobId: string,
  ): Promise<PlaylistImportJobSnapshotDto> {
    const job = await this.loadRawJobSnapshot(jobId);
    if (!job) {
      throw new NotFoundException(`Import job "${jobId}" not found.`);
    }
    if (job.userId !== userId) {
      throw new ForbiddenException('You do not have access to this import job.');
    }
    const recovered = await this.recoverIfInterrupted(job);
    return this.cloneJobSnapshot(recovered);
  }

  public async retryImportJob(
    userId: string,
    jobId: string,
  ): Promise<PlaylistImportJobSnapshotDto> {
    if (!this.trackMatcher || !this.urlExtractor) {
      throw new BadRequestException('Playlist import services are unavailable.');
    }

    const loaded = await this.loadRawJobSnapshot(jobId);
    if (!loaded) {
      throw new NotFoundException(`Import job "${jobId}" not found.`);
    }
    if (loaded.userId !== userId) {
      throw new ForbiddenException('You do not have access to this import job.');
    }

    const job = await this.recoverIfInterrupted(loaded);
    const lease = await this.acquireJobExecutionLease(userId, jobId);
    this.startJobHeartbeat(job, lease);

    const retryExecution = (async () => {
      try {
        this.assertOwnership(lease);
        job.workerInstanceId = this.instanceId;
        job.ownershipEpoch = (job.ownershipEpoch ?? 1) + 1;
        job.status = 'active';
        job.error = null;

        // Reconcile durable PostgreSQL playlist if crash occurred after DB commit before Redis snapshot saved playlistId
        if (!job.playlistId) {
          const durablePlaylist = await this.playlistsService
            .findImportedPlaylistByJobId?.(job.jobId, userId)
            .catch(() => null);
          if (durablePlaylist) {
            job.playlistId = durablePlaylist.id;
            const byPosition = new Map(
              (durablePlaylist.items || []).map((it) => [it.position, it]),
            );
            for (const entry of job.tracks) {
              const existingItem = byPosition.get(entry.position);
              if (existingItem) {
                entry.playlistItemId = existingItem.id;
                if (existingItem.trackId) {
                  entry.trackId = existingItem.trackId;
                }
              }
            }
          }
        }

        // Case 1: Job died before tracks were extracted
        if (job.tracks.length === 0) {
          return await this.executeUrlImportJob(
            job,
            {
              url: job.sourceUrl,
              title: job.playlistTitle ?? undefined,
              description: job.playlistDescription ?? undefined,
            },
            lease,
          );
        }

        const targets = job.tracks.filter(
          (t) =>
            t.status === 'pending' ||
            t.status === 'unmatched' ||
            t.status === 'failed' ||
            (!job.playlistId && !t.trackId && (t.status === 'youtube_matched' || t.status === 'fallback_matched')),
        );

        const matchTargets = job.tracks.filter(
          (t) => t.status === 'pending' || t.status === 'unmatched' || t.status === 'failed',
        );

        if (matchTargets.length > 0) {
          this.assertOwnership(lease);
          job.stage = 'matching';
          await this.refreshJobLease(job, lease);

          const matchResults = new Map<number, PlaylistTrackMatchResult>();
          let cursor = 0;

          const worker = async () => {
            while (cursor < matchTargets.length) {
              this.assertOwnership(lease);
              const entry = matchTargets[cursor++];
              await this.withGlobalMatchPermit(lease, async () => {
                this.assertOwnership(lease);
                try {
                  const matched = await this.trackMatcher!.matchTrack(
                    {
                      position: entry.position,
                      title: entry.title,
                      artist: entry.artist,
                      durationMs: entry.durationMs,
                    },
                    job.platform,
                  );
                  this.assertOwnership(lease);
                  matchResults.set(entry.position, matched);
                  entry.status = matched.status;
                  entry.provider = matched.provider;
                  entry.externalId = matched.externalId;
                  entry.matchTier = matched.matchTier;
                  entry.matchMethod = matched.matchMethod;
                  entry.confidence = matched.confidence;
                  entry.reason = matched.reason;
                } catch (err: unknown) {
                  if (this.isOwnershipLostError(err)) throw err;
                  entry.status = 'failed';
                  entry.reason =
                    err instanceof Error ? err.message : 'Retry failed for this track';
                }
                this.recomputeSummary(job);
                await this.flushMatchProgress(job, lease);
              });
            }
          };

          await Promise.all(
            Array.from(
              { length: Math.min(GLOBAL_IMPORT_MATCH_CONCURRENCY, matchTargets.length) },
              () => worker(),
            ),
          );
          await this.flushMatchProgress(job, lease, true);

          this.assertOwnership(lease);
          job.stage = 'resolving';
          await this.refreshJobLease(job, lease);

          const trackCache = new Map<string, string>();
          for (const entry of matchTargets) {
            this.assertOwnership(lease);
            const matched = matchResults.get(entry.position);
            if (
              matched &&
              (matched.status === 'youtube_matched' || matched.status === 'fallback_matched') &&
              matched.provider &&
              matched.externalId
            ) {
              const persistedId = await this.materializeMatchedTrack(matched, trackCache);
              entry.trackId = persistedId;
              if (job.playlistId && entry.playlistItemId) {
                this.assertOwnership(lease);
                await this.playlistsService.updateImportedPlaylistItem(
                  job.playlistId,
                  userId,
                  entry.playlistItemId,
                  {
                    trackId: persistedId,
                    titleOverride: null,
                    artistOverride: null,
                    isAvailable: true,
                  },
                );
              }
            }
          }
        }

        // Case 2: Interrupted before playlist entity was created — finalize idempotently via importJobId
        if (!job.playlistId && targets.length >= 0) {
          this.assertOwnership(lease);
          job.stage = 'resolving';
          await this.refreshJobLease(job, lease);
          const trackCache = new Map<string, string>();
          const itemsInput: Array<{
            trackId: string | null;
            titleOverride?: string | null;
            artistOverride?: string | null;
            isAvailable: boolean;
          }> = [];

          for (const entry of job.tracks) {
            this.assertOwnership(lease);
            if (
              (entry.status === 'youtube_matched' || entry.status === 'fallback_matched') &&
              entry.provider &&
              entry.externalId &&
              !entry.trackId
            ) {
              entry.trackId = await this.materializeMatchedTrack(
                {
                  position: entry.position,
                  originalTitle: entry.title,
                  originalArtist: entry.artist,
                  originalDurationMs: entry.durationMs,
                  status: entry.status,
                  provider: entry.provider as any,
                  externalId: entry.externalId,
                  matchedTitle: entry.title,
                  matchedArtist: entry.artist,
                  durationMs: entry.durationMs,
                  artworkUrl: null,
                  matchTier: (entry.matchTier as any) ?? 'high_confidence',
                  matchMethod: entry.matchMethod ?? 'retry_materialize',
                  confidence: entry.confidence,
                  reason: entry.reason,
                },
                trackCache,
              );
            }
            if (entry.trackId) {
              itemsInput.push({
                trackId: entry.trackId,
                titleOverride: null,
                artistOverride: null,
                isAvailable: true,
              });
            } else {
              itemsInput.push({
                trackId: null,
                titleOverride: entry.title.slice(0, 255),
                artistOverride: entry.artist.slice(0, 255),
                isAvailable: false,
              });
            }
          }

          this.assertOwnership(lease);
          job.stage = 'creating';
          await this.refreshJobLease(job, lease);

          const createdPlaylist = await this.playlistsService.createImportedPlaylist(userId, {
            title: job.playlistTitle || 'Imported Playlist',
            description: job.playlistDescription || undefined,
            coverUrl: job.coverUrl,
            isPublic: true,
            importJobId: job.jobId,
            items: itemsInput,
          });
          job.playlistId = createdPlaylist.id;
          for (let i = 0; i < job.tracks.length; i++) {
            job.tracks[i].playlistItemId = createdPlaylist.items?.[i]?.id ?? null;
          }
        }

        this.assertOwnership(lease);
        job.status = 'completed';
        job.stage = 'completed';
        this.recomputeSummary(job);
        const completedSaved = await this.persistFencedJobSnapshot(job, lease);
        if (!completedSaved) {
          throw this.createOwnershipLostException();
        }
        return this.cloneJobSnapshot(job);
      } catch (err: unknown) {
        if (lease.lost || this.isOwnershipLostError(err)) {
          this.logger.warn(
            `Aborted stale retry write for job=${job.jobId}: ownership was lost.`,
          );
          if (err instanceof HttpException) throw err;
          throw this.createOwnershipLostException();
        }
        job.status = 'failed';
        job.stage = 'failed';
        job.error = err instanceof Error ? err.message : 'Retry failed unexpectedly.';
        await this.persistFencedJobSnapshot(job, lease).catch(() => {});
        return this.cloneJobSnapshot(job);
      }
    })().finally(async () => {
      this.activeJobPromises.delete(jobId);
      await this.releaseJobExecutionLease(jobId, lease);
    });

    this.activeJobPromises.set(jobId, retryExecution);
    return retryExecution;
  }

  private async executeUrlImportJob(
    job: PlaylistImportJobSnapshotDto,
    payload: {
      url: string;
      title?: string;
      description?: string;
      isPublic?: boolean;
    },
    lease: ActiveExecutionLease,
  ): Promise<PlaylistImportJobSnapshotDto> {
    this.startJobHeartbeat(job, lease);
    try {
      this.assertOwnership(lease);
      // Stage 1: Extract playlist metadata and ordered tracks
      job.status = 'active';
      job.stage = 'extracting';
      await this.refreshJobLease(job, lease);

      const extracted: ExtractedPlaylist = await this.urlExtractor!.extractPlaylist(
        payload.url,
        { signal: lease.abortController.signal },
      );

      this.assertOwnership(lease);
      job.playlistTitle =
        payload.title?.trim() || extracted.title || 'Imported Playlist';
      job.playlistDescription =
        payload.description?.trim() ||
        extracted.description ||
        `Imported from ${extracted.platform.replace('_', ' ')} (${extracted.sourceUrl})`;
      job.coverUrl = extracted.coverUrl ?? null;
      job.isComplete = extracted.isComplete !== false;
      job.truncated = Boolean(extracted.truncated);
      job.sourceTrackCount = extracted.sourceTrackCount ?? null;
      job.warnings = Array.isArray(extracted.warnings) ? [...extracted.warnings] : [];
      job.totalTracks = extracted.tracks.length;

      // Track duplicate occurrences by normalized original title + artist while keeping order intact
      const seenTrackKeys = new Set<string>();
      job.tracks = extracted.tracks.map((item) => {
        const dupKey = `${item.title.toLowerCase()}::${item.artist.toLowerCase()}`;
        const isDuplicate = seenTrackKeys.has(dupKey);
        seenTrackKeys.add(dupKey);
        return {
          position: item.position,
          playlistItemId: null,
          title: item.title,
          artist: item.artist,
          durationMs: item.durationMs || 0,
          status: 'pending',
          provider: null,
          externalId: null,
          trackId: null,
          matchTier: null,
          matchMethod: null,
          confidence: 0,
          reason: 'Queued for matching',
          isDuplicate,
        };
      });

      // Stage 2: Match tracks concurrently (bounded by distributed Redis ZSET global semaphore of 3)
      this.assertOwnership(lease);
      job.stage = 'matching';
      await this.refreshJobLease(job, lease);

      const matchResults: Array<PlaylistTrackMatchResult | null> = new Array(
        extracted.tracks.length,
      ).fill(null);
      let cursor = 0;

      const worker = async () => {
        while (cursor < extracted.tracks.length) {
          this.assertOwnership(lease);
          const idx = cursor++;
          const rawItem = extracted.tracks[idx];
          const progressRow = job.tracks[idx];
          await this.withGlobalMatchPermit(lease, async () => {
            this.assertOwnership(lease);
            try {
              const res = await this.trackMatcher!.matchTrack(
                rawItem,
                extracted.platform,
              );
              this.assertOwnership(lease);
              matchResults[idx] = res;
              progressRow.status = res.status;
              progressRow.provider = res.provider;
              progressRow.externalId = res.externalId;
              progressRow.matchTier = res.matchTier;
              progressRow.matchMethod = res.matchMethod;
              progressRow.confidence = res.confidence;
              progressRow.reason = res.reason;
            } catch (err: unknown) {
              if (this.isOwnershipLostError(err)) throw err;
              const safeMsg =
                err instanceof Error ? err.message : 'Unexpected matching error';
              progressRow.status = 'failed';
              progressRow.reason = safeMsg;
              this.logger.warn(
                `Track #${idx + 1} "${rawItem.title}" failed during playlist import: ${safeMsg}`,
              );
            }
            this.recomputeSummary(job);
            await this.flushMatchProgress(job, lease);
          });
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(GLOBAL_IMPORT_MATCH_CONCURRENCY, Math.max(1, extracted.tracks.length)) },
          () => worker(),
        ),
      );
      await this.flushMatchProgress(job, lease, true);

      // Stage 3: Persist/resolve playable Track entities (reusing duplicate keys)
      this.assertOwnership(lease);
      job.stage = 'resolving';
      await this.refreshJobLease(job, lease);

      const materializedCache = new Map<string, string>();
      const playlistItemsInput: Array<{
        trackId: string | null;
        titleOverride?: string | null;
        artistOverride?: string | null;
        isAvailable: boolean;
      }> = [];

      for (let i = 0; i < extracted.tracks.length; i++) {
        this.assertOwnership(lease);
        const rawItem = extracted.tracks[i];
        const progressRow = job.tracks[i];
        const matched = matchResults[i];

        if (
          matched &&
          (matched.status === 'youtube_matched' || matched.status === 'fallback_matched') &&
          matched.provider &&
          matched.externalId
        ) {
          try {
            const persistedTrackId = await this.materializeMatchedTrack(
              matched,
              materializedCache,
            );
            progressRow.trackId = persistedTrackId;
            playlistItemsInput.push({
              trackId: persistedTrackId,
              titleOverride: null,
              artistOverride: null,
              isAvailable: true,
            });
            continue;
          } catch (err: unknown) {
            progressRow.status = 'failed';
            progressRow.reason =
              err instanceof Error ? err.message : 'Failed to save matched track';
          }
        }

        // Preserve unmatched/failed track visibly at exact position without faking playability
        playlistItemsInput.push({
          trackId: null,
          titleOverride: rawItem.title.slice(0, 255),
          artistOverride: rawItem.artist.slice(0, 255),
          isAvailable: false,
        });
      }

      // Stage 4: Create Playlist + PlaylistItems idempotently via importJobId in exact order
      this.assertOwnership(lease);
      job.stage = 'creating';
      await this.refreshJobLease(job, lease);

      const createdPlaylist = await this.playlistsService.createImportedPlaylist(
        job.userId,
        {
          title: job.playlistTitle || 'Imported Playlist',
          description: job.playlistDescription || undefined,
          coverUrl: job.coverUrl,
          isPublic: payload.isPublic !== undefined ? payload.isPublic : true,
          importJobId: job.jobId,
          items: playlistItemsInput,
        },
      );

      job.playlistId = createdPlaylist.id;
      for (let i = 0; i < job.tracks.length; i++) {
        job.tracks[i].playlistItemId = createdPlaylist.items?.[i]?.id ?? null;
      }

      this.assertOwnership(lease);
      job.status = 'completed';
      job.stage = 'completed';
      this.recomputeSummary(job);
      const completedSaved = await this.persistFencedJobSnapshot(job, lease);
      if (!completedSaved) {
        throw this.createOwnershipLostException();
      }
      return this.cloneJobSnapshot(job);
    } catch (err: unknown) {
      if (lease.lost || this.isOwnershipLostError(err)) {
        this.logger.warn(
          `Aborted stale execution write for job=${job.jobId}: ownership was lost.`,
        );
        if (err instanceof HttpException) throw err;
        throw this.createOwnershipLostException();
      }
      const msg =
        err instanceof Error ? err.message : 'Playlist import failed unexpectedly.';
      job.status = 'failed';
      job.stage = 'failed';
      job.error = msg;
      await this.persistFencedJobSnapshot(job, lease).catch(() => {});
      return this.cloneJobSnapshot(job);
    }
  }

  private async materializeMatchedTrack(
    matched: PlaylistTrackMatchResult,
    cache: Map<string, string>,
  ): Promise<string> {
    if (matched.legacyTrackId) {
      return matched.legacyTrackId;
    }

    const provider = (matched.provider || '').toLowerCase();
    const externalId = (matched.externalId || '').trim();
    const key = `${provider}:${externalId}`;
    const inMemoryId = cache.get(key);
    if (inMemoryId) {
      return inMemoryId;
    }

    const existingSource = await this.trackSourceRepo.findOne({
      where: { provider, externalId },
    });

    let trackId = existingSource?.trackId ?? null;
    const finalTitle = (matched.matchedTitle || matched.originalTitle || 'Imported Track').slice(
      0,
      255,
    );
    const finalArtist = (
      matched.matchedArtist ||
      matched.originalArtist ||
      'Unknown Artist'
    ).slice(0, 255);
    const finalDurationMs = Math.max(
      0,
      Math.round(matched.durationMs || matched.originalDurationMs || 0),
    );

    let canonicalTrackId = matched.canonicalTrackId ?? null;

    if (!trackId) {
      const createdTrack = await this.trackRepo.save(
        this.trackRepo.create({
          title: finalTitle,
          artistName: finalArtist,
          durationMs: finalDurationMs,
          coverUrl: matched.artworkUrl || null,
          canonicalTrackId,
          metadataStatus: 'verified',
        }),
      );
      await this.trackSourceRepo.save(
        this.trackSourceRepo.create({
          trackId: createdTrack.id,
          sourceType: TrackSourceType.External,
          provider,
          externalId,
          priority: provider === 'youtube' ? 10 : 8,
          status: TrackSourceStatus.Active,
        }),
      );
      trackId = createdTrack.id;
    }

    // Link TrackAsset.legacyTrackId cleanly now that the Track row exists
    if (this.canonicalCatalog && provider !== 'telegram_vault') {
      const upserted = await this.canonicalCatalog
        .upsertProviderTrackAsset({
          provider,
          providerTrackId: externalId,
          legacyTrackId: trackId,
          title: finalTitle,
          artistName: finalArtist,
          durationMs: finalDurationMs,
          artworkUrl: matched.artworkUrl,
          availabilityState: TrackAssetAvailabilityState.Available,
          playbackCapability: TrackAssetPlaybackCapability.Stream,
        })
        .catch(() => null);
      if (upserted && !canonicalTrackId) {
        canonicalTrackId = upserted.canonicalTrack.id;
        await this.trackRepo.update?.({ id: trackId }, { canonicalTrackId })?.catch?.(() => {});
      }
    }

    // Reuse pre-resolved stream source in Redis cache to avoid duplicate yt-dlp extraction on first play
    if (this.cache && matched.resolvedSource?.uri && !matched.resolvedSource.isPreviewOnly) {
      const streamKey = RedisCacheService.getStreamKey(provider, externalId);
      await this.cache
        .set(streamKey, matched.resolvedSource, provider === 'youtube' ? 120 : 600)
        .catch(() => {});
    }

    cache.set(key, trackId);
    return trackId;
  }
}
