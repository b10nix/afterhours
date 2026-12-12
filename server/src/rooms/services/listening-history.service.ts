import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ListeningHistory,
  ListeningHistorySourceMode,
  PersonalPlayback,
  RoomMember,
  RoomPlayback,
  Track,
} from '../../database/entities';
import { VpsSettingsService } from '../../vps-settings/vps-settings.service';
import type { JamTrackSummary } from './rooms-playback.service';

export interface ListeningHistoryItemDto {
  id: string;
  trackId: string;
  canonicalTrackId: string | null;
  title: string;
  artistName: string | null;
  albumTitle: string | null;
  coverUrl: string | null;
  durationMs: number;
  provider: string | null;
  externalId: string | null;
  sourceMode: ListeningHistorySourceMode;
  roomId: string | null;
  playedAt: string;
  isPlayable: boolean;
}

export interface ListeningHistoryResponseDto {
  items: ListeningHistoryItemDto[];
  total: number;
}

export interface ConfirmPlaybackHistoryInput {
  mode: ListeningHistorySourceMode;
  streamGeneration: number;
  trackId?: string;
  roomId?: string;
}

export interface ConfirmPlaybackHistoryResult {
  recorded: boolean;
  item: ListeningHistoryItemDto | null;
}

export interface RecordConfirmedPlaybackInput {
  userId: string;
  playbackSessionKey: string;
  sourceMode: ListeningHistorySourceMode;
  roomId?: string | null;
  track?: Track | null;
  trackId?: string | null;
  canonicalTrackId?: string | null;
  title?: string | null;
  artistName?: string | null;
  albumTitle?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  provider?: string | null;
  externalId?: string | null;
  playedAt?: Date;
}

function isUniqueViolationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: string; driverError?: { code?: string } };
  return record.code === '23505' || record.driverError?.code === '23505';
}

function clampString(value: string | null | undefined, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

@Injectable()
export class ListeningHistoryService {
  private readonly logger = new Logger(ListeningHistoryService.name);

  constructor(
    @InjectRepository(ListeningHistory)
    private readonly listeningHistoryRepository: Repository<ListeningHistory>,
    @InjectRepository(PersonalPlayback)
    private readonly personalPlaybackRepository: Repository<PersonalPlayback>,
    @InjectRepository(RoomPlayback)
    private readonly roomPlaybackRepository: Repository<RoomPlayback>,
    @InjectRepository(RoomMember)
    private readonly roomMemberRepository: Repository<RoomMember>,
    @InjectRepository(Track)
    private readonly trackRepository: Repository<Track>,
    @Optional() private readonly vpsSettingsService?: VpsSettingsService,
  ) {}

  public buildDedupeTrackKey(params: {
    canonicalTrackId?: string | null;
    trackId?: string | null;
    provider?: string | null;
    externalId?: string | null;
  }): string | null {
    const canonical = clampString(params.canonicalTrackId, 64);
    if (canonical) return `canonical:${canonical}`;
    const trackId = clampString(params.trackId, 64);
    if (trackId) return `track:${trackId}`;
    const provider = clampString(params.provider, 32)?.toLowerCase();
    const externalId = clampString(params.externalId, 96);
    if (provider && externalId) return `ext:${provider}:${externalId}`.slice(0, 128);
    return null;
  }

  public buildSessionKey(
    mode: ListeningHistorySourceMode,
    scopeId: string,
    streamGeneration: number,
    dedupeTrackKey: string,
  ): string {
    return `${mode}:${scopeId}:${streamGeneration}:${dedupeTrackKey}`.slice(0, 160);
  }

  private isHistoryEnabled(): boolean {
    const config = this.vpsSettingsService?.getActiveConfig?.();
    if (config && config.features && config.features.listening_history_enabled === false) {
      return false;
    }
    return true;
  }

  private extractTrackMetadata(
    track: Track | null | undefined,
    fallback?: {
      canonicalTrackId?: string | null;
      title?: string | null;
      artistName?: string | null;
      albumTitle?: string | null;
      coverUrl?: string | null;
      durationMs?: number | null;
      provider?: string | null;
      externalId?: string | null;
    },
  ): {
    canonicalTrackId: string | null;
    trackId: string | null;
    title: string | null;
    artistName: string | null;
    albumTitle: string | null;
    coverUrl: string | null;
    durationMs: number;
    provider: string | null;
    externalId: string | null;
  } {
    const primarySource = Array.isArray(track?.sources) && track.sources.length > 0
      ? [...track.sources].sort((a, b) => (a.priority ?? 1) - (b.priority ?? 1))[0]
      : null;

    const canonicalTrackId =
      clampString(track?.canonicalTrackId, 64) ??
      clampString(track?.canonicalTrack?.id, 64) ??
      clampString(fallback?.canonicalTrackId, 64);
    const trackId = clampString(track?.id, 64);
    const title =
      clampString(track?.title, 255) ??
      clampString(fallback?.title, 255);
    const artistName =
      clampString(track?.artistName, 255) ??
      clampString(track?.artist?.name, 255) ??
      clampString(fallback?.artistName, 255);
    const albumTitle =
      clampString(track?.albumTitle, 255) ??
      clampString(track?.album?.title, 255) ??
      clampString(fallback?.albumTitle, 255);
    const coverUrl =
      clampString(track?.coverUrl, 2000) ??
      clampString(fallback?.coverUrl, 2000);
    const rawDuration = track?.durationMs ?? fallback?.durationMs ?? 0;
    const durationMs =
      typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.round(rawDuration)
        : 0;
    const provider =
      clampString(primarySource?.provider, 64) ??
      clampString(fallback?.provider, 64);
    const externalId =
      clampString(primarySource?.externalId, 255) ??
      clampString(fallback?.externalId, 255);

    return {
      canonicalTrackId,
      trackId,
      title,
      artistName,
      albumTitle,
      coverUrl,
      durationMs,
      provider,
      externalId,
    };
  }

  private toDto(row: ListeningHistory): ListeningHistoryItemDto {
    const resolvedTrackId = row.trackId || row.canonicalTrackId || '';
    const resolvedCanonicalId = row.canonicalTrackId || row.track?.canonicalTrackId || null;
    const resolvedTitle = row.title || row.track?.title || 'Untitled Track';
    const resolvedArtist =
      row.artistName ||
      row.track?.artistName ||
      null;
    const resolvedAlbum =
      row.albumTitle ||
      row.track?.albumTitle ||
      null;
    const resolvedCover =
      row.coverUrl ||
      row.track?.coverUrl ||
      row.canonicalTrack?.artworkUrl ||
      null;
    const resolvedDuration =
      row.durationMs > 0
        ? row.durationMs
        : row.track?.durationMs ?? row.canonicalTrack?.durationMs ?? 0;

    return {
      id: row.id,
      trackId: resolvedTrackId,
      canonicalTrackId: resolvedCanonicalId,
      title: resolvedTitle,
      artistName: resolvedArtist,
      albumTitle: resolvedAlbum,
      coverUrl: resolvedCover,
      durationMs: resolvedDuration,
      provider: row.provider,
      externalId: row.externalId,
      sourceMode: row.sourceMode,
      roomId: row.roomId,
      playedAt: row.playedAt instanceof Date ? row.playedAt.toISOString() : String(row.playedAt),
      isPlayable: true,
    };
  }

  public async recordConfirmedPlayback(
    input: RecordConfirmedPlaybackInput,
  ): Promise<ListeningHistoryItemDto | null> {
    if (!this.isHistoryEnabled()) {
      return null;
    }

    const userId = clampString(input.userId, 64);
    const playbackSessionKey = clampString(input.playbackSessionKey, 160);
    if (!userId || !playbackSessionKey) {
      return null;
    }

    let resolvedTrack = input.track ?? null;
    if (!resolvedTrack && input.trackId) {
      resolvedTrack = await this.trackRepository.findOne({
        where: { id: input.trackId },
        relations: ['artist', 'album', 'canonicalTrack', 'sources'],
      });
    }

    const meta = this.extractTrackMetadata(resolvedTrack, {
      canonicalTrackId: input.canonicalTrackId,
      title: input.title,
      artistName: input.artistName,
      albumTitle: input.albumTitle,
      coverUrl: input.coverUrl,
      durationMs: input.durationMs,
      provider: input.provider,
      externalId: input.externalId,
    });

    const dedupeTrackKey = this.buildDedupeTrackKey({
      canonicalTrackId: meta.canonicalTrackId,
      trackId: meta.trackId ?? input.trackId,
      provider: meta.provider,
      externalId: meta.externalId,
    });

    if (!dedupeTrackKey || !meta.title) {
      return null;
    }

    const existing = await this.listeningHistoryRepository.findOne({
      where: { userId, playbackSessionKey },
    });
    if (existing) {
      return this.toDto(existing);
    }

    const entity = this.listeningHistoryRepository.create({
      userId,
      canonicalTrackId: meta.canonicalTrackId,
      trackId: meta.trackId ?? clampString(input.trackId, 64),
      dedupeTrackKey,
      playbackSessionKey,
      sourceMode: input.sourceMode,
      roomId: clampString(input.roomId, 64),
      title: meta.title,
      artistName: meta.artistName,
      albumTitle: meta.albumTitle,
      coverUrl: meta.coverUrl,
      durationMs: meta.durationMs,
      provider: meta.provider,
      externalId: meta.externalId,
      playedAt: input.playedAt ?? new Date(),
    });

    try {
      const saved = await this.listeningHistoryRepository.save(entity);
      return this.toDto(saved);
    } catch (err: unknown) {
      if (isUniqueViolationError(err)) {
        const duplicate = await this.listeningHistoryRepository.findOne({
          where: { userId, playbackSessionKey },
        });
        if (duplicate) {
          return this.toDto(duplicate);
        }
      }
      throw err;
    }
  }

  public async confirmPlaybackStart(
    userId: string,
    dto: ConfirmPlaybackHistoryInput,
  ): Promise<ConfirmPlaybackHistoryResult> {
    if (!userId) {
      throw new BadRequestException('User ID is required');
    }

    if (!Number.isFinite(dto.streamGeneration) || dto.streamGeneration <= 0) {
      return { recorded: false, item: null };
    }

    if (dto.mode === 'personal') {
      const playback = await this.personalPlaybackRepository.findOne({
        where: { userId },
        relations: ['track', 'track.artist', 'track.album', 'track.canonicalTrack', 'track.sources'],
      });

      if (
        !playback ||
        !playback.isPlaying ||
        !playback.trackId ||
        !playback.track ||
        playback.streamGeneration !== dto.streamGeneration
      ) {
        return { recorded: false, item: null };
      }

      if (
        dto.trackId &&
        dto.trackId !== playback.trackId &&
        dto.trackId !== playback.track.canonicalTrackId
      ) {
        return { recorded: false, item: null };
      }

      const dedupeTrackKey = this.buildDedupeTrackKey({
        canonicalTrackId: playback.track.canonicalTrackId,
        trackId: playback.track.id,
      });
      if (!dedupeTrackKey) {
        return { recorded: false, item: null };
      }

      const playbackSessionKey = this.buildSessionKey(
        'personal',
        userId,
        playback.streamGeneration,
        dedupeTrackKey,
      );

      const item = await this.recordConfirmedPlayback({
        userId,
        playbackSessionKey,
        sourceMode: 'personal',
        track: playback.track,
        trackId: playback.track.id,
        canonicalTrackId: playback.track.canonicalTrackId,
        playedAt: playback.startedAt ?? new Date(),
      });

      return { recorded: Boolean(item), item };
    }

    if (dto.mode === 'twin') {
      const roomId = clampString(dto.roomId, 64);
      if (!roomId) {
        return { recorded: false, item: null };
      }

      const member = await this.roomMemberRepository.findOne({
        where: { roomId, userId },
      });
      if (!member) {
        return { recorded: false, item: null };
      }

      const playback = await this.roomPlaybackRepository.findOne({
        where: { roomId },
        relations: ['track', 'track.artist', 'track.album', 'track.canonicalTrack', 'track.sources'],
      });

      if (
        !playback ||
        !playback.isPlaying ||
        playback.status !== 'playing' ||
        !playback.trackId ||
        !playback.track ||
        playback.streamGeneration !== dto.streamGeneration
      ) {
        return { recorded: false, item: null };
      }

      if (
        dto.trackId &&
        dto.trackId !== playback.trackId &&
        dto.trackId !== playback.track.canonicalTrackId
      ) {
        return { recorded: false, item: null };
      }

      const dedupeTrackKey = this.buildDedupeTrackKey({
        canonicalTrackId: playback.track.canonicalTrackId,
        trackId: playback.track.id,
      });
      if (!dedupeTrackKey) {
        return { recorded: false, item: null };
      }

      const playbackSessionKey = this.buildSessionKey(
        'twin',
        roomId,
        playback.streamGeneration,
        dedupeTrackKey,
      );

      const item = await this.recordConfirmedPlayback({
        userId,
        playbackSessionKey,
        sourceMode: 'twin',
        roomId,
        track: playback.track,
        trackId: playback.track.id,
        canonicalTrackId: playback.track.canonicalTrackId,
        playedAt: playback.startedAt ?? new Date(),
      });

      return { recorded: Boolean(item), item };
    }

    return { recorded: false, item: null };
  }

  public async recordTwinTransitionParticipants(params: {
    roomId: string;
    streamGeneration: number;
    trackId: string;
    participantUserIds: string[];
    trackSummary?: JamTrackSummary | null;
    playedAt?: Date;
  }): Promise<void> {
    if (!this.isHistoryEnabled()) {
      return;
    }

    const roomId = clampString(params.roomId, 64);
    const trackId = clampString(params.trackId, 64);
    if (!roomId || !trackId || !Number.isFinite(params.streamGeneration) || params.streamGeneration <= 0) {
      return;
    }

    const uniqueUserIds = Array.from(
      new Set(
        params.participantUserIds
          .map((id) => clampString(id, 64))
          .filter((id): id is string => Boolean(id)),
      ),
    );
    if (uniqueUserIds.length === 0) {
      return;
    }

    const track = await this.trackRepository.findOne({
      where: { id: trackId },
      relations: ['artist', 'album', 'canonicalTrack', 'sources'],
    });
    if (!track) {
      return;
    }

    const dedupeTrackKey = this.buildDedupeTrackKey({
      canonicalTrackId: track.canonicalTrackId,
      trackId: track.id,
      provider: params.trackSummary?.externalProvider ?? null,
      externalId: params.trackSummary?.externalId ?? null,
    });
    if (!dedupeTrackKey) {
      return;
    }

    const playbackSessionKey = this.buildSessionKey(
      'twin',
      roomId,
      params.streamGeneration,
      dedupeTrackKey,
    );

    for (const participantUserId of uniqueUserIds) {
      try {
        await this.recordConfirmedPlayback({
          userId: participantUserId,
          playbackSessionKey,
          sourceMode: 'twin',
          roomId,
          track,
          trackId: track.id,
          canonicalTrackId: track.canonicalTrackId,
          title: params.trackSummary?.title ?? track.title,
          artistName: params.trackSummary?.artistName ?? params.trackSummary?.artist ?? track.artistName,
          albumTitle: params.trackSummary?.albumTitle ?? params.trackSummary?.album ?? track.albumTitle,
          coverUrl: params.trackSummary?.coverUrl ?? track.coverUrl,
          durationMs: params.trackSummary?.durationMs ?? track.durationMs,
          provider: params.trackSummary?.externalProvider ?? null,
          externalId: params.trackSummary?.externalId ?? null,
          playedAt: params.playedAt ?? new Date(),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to persist Twin listening history for user=${participantUserId} room=${roomId}: ${msg}`,
        );
      }
    }
  }

  public async getUserRecentlyPlayed(
    userId: string,
    rawLimit = 30,
  ): Promise<ListeningHistoryResponseDto> {
    if (!userId) {
      throw new BadRequestException('User ID is required');
    }

    const parsedLimit = Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 30;
    const limit = Math.max(1, Math.min(100, parsedLimit));

    const rows = await this.listeningHistoryRepository.find({
      where: { userId },
      relations: ['track', 'canonicalTrack'],
      order: { playedAt: 'DESC' },
      take: Math.min(limit * 4, 400),
    });

    const seenTrackKeys = new Set<string>();
    const items: ListeningHistoryItemDto[] = [];

    for (const row of rows) {
      const effectiveKey =
        row.canonicalTrackId
          ? `canonical:${row.canonicalTrackId}`
          : row.dedupeTrackKey;
      if (seenTrackKeys.has(effectiveKey)) {
        continue;
      }
      seenTrackKeys.add(effectiveKey);
      items.push(this.toDto(row));
      if (items.length >= limit) {
        break;
      }
    }

    return {
      items,
      total: items.length,
    };
  }
}
