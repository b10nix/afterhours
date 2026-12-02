import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as path from 'path';
import { Repository } from 'typeorm';
import {
  AuditLog,
  Room,
  RoomStatus,
  Track,
  TrackLyrics,
  User,
} from '../database/entities';
import {
  LyricsExpectedMode,
  LyricsValidationReport,
  parseLyricsPayload,
  validateAndInspectLyrics,
} from '../lyrics/lrc-parser';
import { detectTrackLyricsFormat, LyricsService } from '../lyrics/lyrics.service';
import { LyricsFormat, NormalizedLyricsResponse } from '../lyrics/lyrics.types';
import {
  AdminAuditQueryDto,
  AdminLyricsListQueryDto,
  SaveAdminLyricsDto,
  ValidateAdminLyricsDto,
} from './dto/admin-lyrics.dto';

const ALLOWED_LYRICS_EXTENSIONS = new Set(['.lrc', '.elrc', '.txt']);

export interface AdminOverviewDto {
  totalUsers: number;
  totalTracks: number;
  storedLyricsCount: number;
  adminOverrideCount: number;
  enhancedCount: number;
  standardCount: number;
  plainCount: number;
  activeJamCount: number;
  generatedAt: string;
}

export interface AdminTrackLyricsListItemDto {
  trackId: string;
  title: string;
  artistName: string;
  albumTitle: string | null;
  coverUrl: string | null;
  durationMs: number;
  externalProvider: string | null;
  externalId: string | null;
  format: LyricsFormat;
  available: boolean;
  isAdminOverride: boolean;
  provider: string | null;
  updatedAt: string | null;
}

@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackLyrics)
    private readonly lyricsRepo: Repository<TrackLyrics>,
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(AuditLog)
    private readonly auditLogRepo: Repository<AuditLog>,
    private readonly lyricsService: LyricsService,
  ) {}

  public validateLyricsFilename(filename?: string): string | null {
    if (!filename) return null;
    const trimmed = filename.trim();
    if (!trimmed) return null;

    // Reject path traversal or directory components strictly
    if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
      throw new BadRequestException('Invalid filename: directory separators and path traversal are not allowed.');
    }

    const base = path.basename(trimmed);
    const ext = path.extname(base).toLowerCase();
    if (!ALLOWED_LYRICS_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        `Unsupported file extension "${ext || 'none'}". Allowed extensions: .lrc, .elrc, .txt.`,
      );
    }
    return base;
  }

  public async getOverview(): Promise<AdminOverviewDto> {
    const [totalUsers, totalTracks, lyricsRows, activeJamCount] = await Promise.all([
      this.userRepo.count(),
      this.trackRepo.count(),
      this.lyricsRepo.find(),
      this.roomRepo
        .createQueryBuilder('room')
        .where('room.status != :closed', { closed: RoomStatus.Closed })
        .getCount(),
    ]);

    let adminOverrideCount = 0;
    let enhancedCount = 0;
    let standardCount = 0;
    let plainCount = 0;

    for (const row of lyricsRows) {
      if (row.isAdminOverride) adminOverrideCount += 1;
      const fmt = detectTrackLyricsFormat(row);
      if (fmt === 'enhanced') enhancedCount += 1;
      else if (fmt === 'standard') standardCount += 1;
      else if (fmt === 'plain') plainCount += 1;
    }

    return {
      totalUsers,
      totalTracks,
      storedLyricsCount: lyricsRows.length,
      adminOverrideCount,
      enhancedCount,
      standardCount,
      plainCount,
      activeJamCount,
      generatedAt: new Date().toISOString(),
    };
  }

  public async listLyricsCatalog(query: AdminLyricsListQueryDto): Promise<{
    items: AdminTrackLyricsListItemDto[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = (query.search || '').trim().toLowerCase();
    const formatFilter = query.format || 'all';
    const availabilityFilter = query.availability || 'all';

    const qb = this.trackRepo
      .createQueryBuilder('track')
      .leftJoinAndSelect('track.artist', 'artist')
      .leftJoinAndSelect('track.album', 'album')
      .leftJoinAndSelect('track.lyrics', 'lyrics')
      .leftJoinAndSelect('track.sources', 'source')
      .orderBy('track.createdAt', 'DESC');

    if (search.length > 0) {
      qb.where(
        '(LOWER(track.title) LIKE :q OR LOWER(COALESCE(track.artistName, \'\')) LIKE :q OR LOWER(COALESCE(source.externalId, \'\')) LIKE :q OR LOWER(COALESCE(artist.name, \'\')) LIKE :q)',
        { q: `%${search}%` },
      );
    }

    const tracks = await qb.getMany();
    const mapped: AdminTrackLyricsListItemDto[] = [];

    for (const track of tracks) {
      const format = detectTrackLyricsFormat(track.lyrics) ?? 'unavailable';
      const available = format !== 'unavailable';
      const isAdminOverride = Boolean(track.lyrics?.isAdminOverride);

      if (formatFilter !== 'all' && format !== formatFilter) {
        continue;
      }
      if (availabilityFilter === 'available' && !available) continue;
      if (availabilityFilter === 'missing' && available) continue;
      if (availabilityFilter === 'admin_override' && !isAdminOverride) continue;

      const primarySource = Array.isArray(track.sources) && track.sources.length > 0 ? track.sources[0] : null;
      mapped.push({
        trackId: track.id,
        title: track.title,
        artistName: track.artistName || track.artist?.name || 'Unknown Artist',
        albumTitle: track.albumTitle || track.album?.title || null,
        coverUrl: track.coverUrl || null,
        durationMs: track.durationMs,
        externalProvider: primarySource?.provider || null,
        externalId: primarySource?.externalId || null,
        format,
        available,
        isAdminOverride,
        provider: track.lyrics?.provider || null,
        updatedAt:
          track.lyrics?.updatedAt?.toISOString?.() ||
          track.lyrics?.cachedAt?.toISOString?.() ||
          null,
      });
    }

    const total = mapped.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const items = mapped.slice(offset, offset + limit);

    return { items, total, page, limit, totalPages };
  }

  public async getTrackLyricsDetail(trackId: string): Promise<{
    track: {
      id: string;
      title: string;
      artistName: string;
      albumTitle: string | null;
      coverUrl: string | null;
      durationMs: number;
      externalProvider: string | null;
      externalId: string | null;
    };
    lyrics: NormalizedLyricsResponse | null;
    rawEditableContent: string;
    isAdminOverride: boolean;
    sourceLabel: string;
    format: LyricsFormat;
    updatedAt: string | null;
    updatedBy: { id: string; username: string | null; displayName: string | null } | null;
    validation: LyricsValidationReport | null;
    recentAudit: Array<{
      id: string;
      action: string;
      actorUserId: string | null;
      actorLabel: string;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>;
  }> {
    const track = await this.trackRepo.findOne({
      where: { id: trackId },
      relations: ['artist', 'album', 'lyrics', 'lyrics.updatedBy', 'lyrics.updatedBy.profile', 'sources'],
    });
    if (!track) {
      throw new NotFoundException(`Track ${trackId} not found`);
    }

    const existing = track.lyrics || null;
    const rawEditableContent = existing?.syncedLyrics || existing?.plainLyrics || '';
    const format: LyricsFormat = existing
      ? detectTrackLyricsFormat(existing) ?? 'unavailable'
      : 'unavailable';

    const response = existing
      ? this.lyricsService.buildResponseFromEntity(existing, track)
      : null;

    const validation =
      rawEditableContent.trim().length > 0
        ? validateAndInspectLyrics({
            rawContent: rawEditableContent,
            expectedMode: 'auto',
            durationMs: track.durationMs,
          })
        : null;

    const recentAudit = await this.getAuditHistory({ trackId, limit: 15 });
    const primarySource = Array.isArray(track.sources) && track.sources.length > 0 ? track.sources[0] : null;

    return {
      track: {
        id: track.id,
        title: track.title,
        artistName: track.artistName || track.artist?.name || 'Unknown Artist',
        albumTitle: track.albumTitle || track.album?.title || null,
        coverUrl: track.coverUrl || null,
        durationMs: track.durationMs,
        externalProvider: primarySource?.provider || null,
        externalId: primarySource?.externalId || null,
      },
      lyrics: response,
      rawEditableContent,
      isAdminOverride: Boolean(existing?.isAdminOverride),
      sourceLabel: existing?.isAdminOverride
        ? 'Admin Curated'
        : existing
          ? `External (${existing.provider || 'lrclib'})`
          : 'Not Cached / Unavailable',
      format,
      updatedAt:
        existing?.updatedAt?.toISOString?.() ||
        existing?.cachedAt?.toISOString?.() ||
        null,
      updatedBy: existing?.updatedBy
        ? {
            id: existing.updatedBy.id,
            username: existing.updatedBy.profile?.username || null,
            displayName: existing.updatedBy.profile?.displayName || null,
          }
        : null,
      validation,
      recentAudit: recentAudit.items,
    };
  }

  public async validateLyrics(dto: ValidateAdminLyricsDto): Promise<{
    validation: Omit<LyricsValidationReport, 'parsed' | 'normalizedContent'>;
    previewDto: NormalizedLyricsResponse;
  }> {
    const safeFilename = this.validateLyricsFilename(dto.filename);
    let track: Track | null = null;
    if (dto.trackId) {
      track = await this.trackRepo.findOne({
        where: { id: dto.trackId },
        relations: ['artist', 'album'],
      });
    }

    const durationMs = dto.durationMs ?? track?.durationMs ?? null;
    const report = validateAndInspectLyrics({
      rawContent: dto.content,
      expectedMode: (dto.expectedMode || 'auto') as LyricsExpectedMode,
      durationMs,
    });

    if (safeFilename) {
      const ext = path.extname(safeFilename).toLowerCase();
      if (ext === '.txt' && (report.detectedFormat === 'enhanced' || report.detectedFormat === 'standard')) {
        report.warnings.push(`Uploaded as ${safeFilename}, but valid LRC timestamps were detected and preserved.`);
      }
    }

    const previewDto: NormalizedLyricsResponse = {
      trackId: track?.id || dto.trackId || 'preview',
      provider: 'admin',
      providerTrackId: null,
      format: report.detectedFormat,
      status: report.detectedFormat === 'unavailable' ? 'unavailable' : 'found',
      instrumental: false,
      title: track?.title || 'Preview Track',
      artist: track?.artistName || track?.artist?.name || 'Preview Artist',
      durationMs,
      isSynced: report.detectedFormat === 'enhanced' || report.detectedFormat === 'standard',
      plainLyrics: report.plainLyrics,
      syncedLyrics: report.syncedLyrics,
      segments: report.parsed.segments,
      tags: report.parsed.tags,
      matchSource: 'admin_override',
      isAdminOverride: true,
    };

    return {
      validation: {
        valid: report.valid,
        detectedFormat: report.detectedFormat,
        lineCount: report.lineCount,
        syncedLineCount: report.syncedLineCount,
        wordTimestampCount: report.wordTimestampCount,
        errors: report.errors,
        warnings: report.warnings,
        summaryLines: report.summaryLines,
        syncedLyrics: report.syncedLyrics,
        plainLyrics: report.plainLyrics,
      },
      previewDto,
    };
  }

  public async saveOrReplaceLyrics(params: {
    trackId: string;
    dto: SaveAdminLyricsDto;
    adminUserId: string;
    sourceAction?: 'upload' | 'edit';
  }): Promise<{
    action: 'create' | 'edit' | 'replace';
    lyrics: NormalizedLyricsResponse;
    validation: Omit<LyricsValidationReport, 'parsed' | 'normalizedContent'>;
  }> {
    const safeFilename = this.validateLyricsFilename(params.dto.filename);
    const saved = await this.lyricsService.saveAdminLyrics({
      trackId: params.trackId,
      rawContent: params.dto.content,
      expectedMode: (params.dto.expectedMode || 'auto') as LyricsExpectedMode,
      adminUserId: params.adminUserId,
    });

    const auditAction =
      params.sourceAction === 'edit' && saved.action === 'replace'
        ? 'edit'
        : saved.action;

    await this.recordAudit({
      actorUserId: params.adminUserId,
      action: `admin_lyrics_${auditAction}`,
      trackId: params.trackId,
      metadata: {
        format: saved.validation.detectedFormat,
        lineCount: saved.validation.lineCount,
        wordTimestampCount: saved.validation.wordTimestampCount,
        warningCount: saved.validation.warnings.length,
        ...(safeFilename ? { filename: safeFilename } : {}),
      },
    });

    return {
      action: auditAction,
      lyrics: saved.response,
      validation: {
        valid: saved.validation.valid,
        detectedFormat: saved.validation.detectedFormat,
        lineCount: saved.validation.lineCount,
        syncedLineCount: saved.validation.syncedLineCount,
        wordTimestampCount: saved.validation.wordTimestampCount,
        errors: saved.validation.errors,
        warnings: saved.validation.warnings,
        summaryLines: saved.validation.summaryLines,
        syncedLyrics: saved.validation.syncedLyrics,
        plainLyrics: saved.validation.plainLyrics,
      },
    };
  }

  public async refreshExternalLyrics(
    trackId: string,
    adminUserId: string,
  ): Promise<{
    preservedAdminOverride: boolean;
    externalStatus: 'found' | 'unavailable' | 'ambiguous' | 'error';
    externalFormat: LyricsFormat;
    message: string;
    lyrics: NormalizedLyricsResponse;
  }> {
    const result = await this.lyricsService.refreshExternalLyricsAdmin(trackId);
    await this.recordAudit({
      actorUserId: adminUserId,
      action: 'admin_lyrics_refresh',
      trackId,
      metadata: {
        format: result.lyrics.format,
        externalStatus: result.externalStatus,
        externalFormat: result.externalFormat,
        preservedAdminOverride: result.preservedAdminOverride,
      },
    });
    return result;
  }

  public async deleteAdminOverride(
    trackId: string,
    adminUserId: string,
  ): Promise<{
    deleted: boolean;
    trackId: string;
    fallbackLyrics: NormalizedLyricsResponse | null;
  }> {
    await this.lyricsService.deleteAdminOverride(trackId);

    await this.recordAudit({
      actorUserId: adminUserId,
      action: 'admin_lyrics_delete',
      trackId,
      metadata: {
        format: 'unavailable',
      },
    });

    let fallbackLyrics: NormalizedLyricsResponse | null = null;
    try {
      fallbackLyrics = await this.lyricsService.getLyrics(trackId, { retry: true });
    } catch {
      fallbackLyrics = null;
    }

    return {
      deleted: true,
      trackId,
      fallbackLyrics,
    };
  }

  public async getAuditHistory(query: AdminAuditQueryDto): Promise<{
    items: Array<{
      id: string;
      action: string;
      actorUserId: string | null;
      actorLabel: string;
      targetId: string | null;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>;
  }> {
    const limit = Math.min(100, Math.max(1, query.limit ?? 30));
    const qb = this.auditLogRepo
      .createQueryBuilder('audit')
      .leftJoinAndSelect('audit.actor', 'actor')
      .leftJoinAndSelect('actor.profile', 'profile')
      .where('audit.targetType = :targetType', { targetType: 'track_lyrics' })
      .orderBy('audit.createdAt', 'DESC')
      .take(limit);

    if (query.trackId) {
      qb.andWhere('audit.targetId = :trackId', { trackId: query.trackId.trim() });
    }

    const rows = await qb.getMany();
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorUserId: row.actorUserId,
        actorLabel:
          row.actor?.profile?.displayName ||
          row.actor?.profile?.username ||
          (row.actorUserId ? `Admin (${row.actorUserId.slice(0, 8)})` : 'Admin'),
        targetId: row.targetId,
        metadata: row.metadata || {},
        createdAt: row.createdAt?.toISOString?.() || new Date().toISOString(),
      })),
    };
  }

  private async recordAudit(params: {
    actorUserId: string;
    action: string;
    trackId: string;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    const entry = this.auditLogRepo.create({
      actorUserId: params.actorUserId,
      action: params.action,
      targetType: 'track_lyrics',
      targetId: params.trackId,
      metadata: params.metadata,
    });
    await this.auditLogRepo.save(entry);
  }
}
