import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AudioService } from '../../audio/audio.service';
import { PersonalPlayback, Track } from '../../database/entities';
import { RoomsPlaybackService } from './rooms-playback.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { WsEvent } from '../gateway/ws-types';

@Injectable()
export class PersonalPlaybackService {
  private readonly logger = new Logger(PersonalPlaybackService.name);
  private readonly activeRequests = new Map<string, number>();

  constructor(
    @InjectRepository(PersonalPlayback)
    private readonly personalPlaybackRepository: Repository<PersonalPlayback>,
    @InjectRepository(Track)
    private readonly trackRepository: Repository<Track>,
    private readonly audioService: AudioService,
    private readonly wsBroadcaster: WsBroadcasterService,
    @Inject(forwardRef(() => RoomsPlaybackService))
    private readonly roomsPlaybackService: RoomsPlaybackService,
  ) {}

  public async startPlayback(
    userId: string,
    trackId?: string,
    provider?: string,
    externalId?: string,
    seekPositionMs?: number,
    title?: string,
    artistName?: string,
    albumTitle?: string,
    coverUrl?: string,
    durationMs?: number,
  ): Promise<PersonalPlayback> {
    const t0 = Date.now();
    const trackTarget = trackId ? `trackId=${trackId}` : `${provider}:${externalId}`;
    this.logger.log(`[PersonalPlayback] [T2] Received startPlayback for user ${userId} (${trackTarget})`);

    if (!userId) {
      throw new BadRequestException('User ID is required');
    }
    if (!trackId && (!provider || !externalId)) {
      throw new BadRequestException('Either trackId or provider and externalId is required');
    }

    // 1. Authoritative track replacement & request sequence ownership:
    // Invalidate any in-flight playback requests for this user session and immediately stop previous audio.
    const requestSeq = (this.activeRequests.get(userId) || 0) + 1;
    this.activeRequests.set(userId, requestSeq);

    // Stop previous audio stream immediately so the old track never continues playing during resolution.
    this.audioService.stopStream(userId);

    // 2. Resolve track and audio source via shared resolver
    let resolved: { track: Track; source: any };
    try {
      resolved = await this.roomsPlaybackService.resolveTrackAudioSource({
        trackId,
        provider,
        externalId,
        seekPositionMs,
        title,
        artistName,
        albumTitle,
        coverUrl,
        durationMs,
      });
    } catch (err: unknown) {
      // If resolution failed, ensure user playback is not left in an orphaned playing state
      await this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
      throw err;
    }

    // 3. Race cancellation: Verify this request is still the latest active playback request for this user
    if (this.activeRequests.get(userId) !== requestSeq) {
      this.logger.log(
        `[PersonalPlayback] Discarding stale resolution for user ${userId} (reqSeq=${requestSeq} vs active=${this.activeRequests.get(userId)})`,
      );
      throw new BadRequestException('Playback request superseded by a newer track selection');
    }

    const { track, source } = resolved;
    const tSource = Date.now();
    this.logger.log(
      `[PersonalPlayback] [T4] Source resolved at +${tSource - t0}ms for "${track.title}" (type=${source.sourceType})`,
    );

    // 4. Find or create PersonalPlayback entity
    let playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback) {
      playback = this.personalPlaybackRepository.create({
        userId,
        trackId: track.id,
        isPlaying: false,
        basePositionMs: seekPositionMs || 0,
        playbackRate: 1.0,
        streamGeneration: 1,
        version: 1,
      });
    }

    const nextGeneration = (playback.streamGeneration || 1) + 1;
    playback.trackId = track.id;
    playback.track = track;
    playback.isPlaying = true;
    playback.streamGeneration = nextGeneration;
    playback.startedAt = new Date();
    playback.basePositionMs = seekPositionMs || 0;

    await this.personalPlaybackRepository.save(playback);

    // 5. Start FFmpeg process via AudioService
    const t5 = Date.now();
    this.logger.log(`[PersonalPlayback] [T5] Spawning FFmpeg at +${t5 - t0}ms for gen=${nextGeneration}`);
    try {
      this.audioService.markSessionType?.(userId, 'personal');
      await this.audioService.startStream(
        userId,
        source,
        () => {
          this.handleTrackEnd(userId, nextGeneration).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.error(`Error handling personal track end for user ${userId}: ${msg}`);
          });
        },
        () => {
          this.logger.log(
            `Personal audio stream generation ${nextGeneration} started for user ${userId} ("${track.title}") at +${Date.now() - t0}ms`,
          );
        },
        (streamErr: Error) => {
          if (this.roomsPlaybackService.canRecoverExpiredR2Url?.(streamErr, source, 0)) {
            void this.attemptR2PersonalRecovery(userId, track, nextGeneration);
            return;
          }
          this.logger.error(`Personal audio stream error for user ${userId}: ${streamErr.message}`);
          this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
          this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
            roomId: userId,
            sessionId: userId,
            streamGeneration: nextGeneration,
            trackId: track.id,
            title: track.title,
            artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
            album: track.albumTitle || (track.album as any)?.title || null,
            coverUrl: track.coverUrl,
            durationMs: track.durationMs,
            isPlaying: false,
            state: 'error',
            reason: 'error',
            error: streamErr.message,
            isPersonal: true,
          });
        },
      );
    } catch (err: unknown) {
      playback.isPlaying = false;
      await this.personalPlaybackRepository.save(playback);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to start personal audio stream for user ${userId}: ${msg}`);
      throw new InternalServerErrorException(`Failed to start audio stream: ${msg}`);
    }

    // 5. Broadcast playback state to user's WebSocket session
    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: nextGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
      album: track.albumTitle || (track.album as any)?.title || null,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'user_play',
      startedAt: playback.startedAt.toISOString(),
      basePositionMs: playback.basePositionMs || 0,
      isPersonal: true,
    });

    playback.track = track;
    return playback;
  }

  public async pausePlayback(userId: string): Promise<PersonalPlayback> {
    // Invalidate any in-flight start/seek requests
    this.activeRequests.set(userId, (this.activeRequests.get(userId) || 0) + 1);

    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback || !playback.isPlaying) {
      return playback || this.personalPlaybackRepository.create({ userId, isPlaying: false });
    }

    const now = Date.now();
    const elapsed = (playback.basePositionMs || 0) + (playback.startedAt ? now - playback.startedAt.getTime() : 0);
    playback.basePositionMs = Math.max(0, elapsed);
    playback.isPlaying = false;
    playback.startedAt = null;

    await this.personalPlaybackRepository.save(playback);

    // Cleanly stop FFmpeg process
    this.audioService.stopStream(userId);

    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: playback.streamGeneration,
      trackId: playback.trackId,
      title: playback.track?.title,
      artist: playback.track?.artistName || (playback.track?.artist as any)?.name,
      isPlaying: false,
      state: 'paused',
      reason: 'paused',
      basePositionMs: playback.basePositionMs,
      startedAt: null,
      isPersonal: true,
    });

    this.logger.log(`Personal playback paused for user ${userId} at ${playback.basePositionMs}ms`);
    return playback;
  }

  public async resumePlayback(userId: string): Promise<PersonalPlayback> {
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback) {
      throw new NotFoundException('No active personal playback session to resume');
    }

    if (playback.isPlaying) {
      return playback;
    }

    if (!playback.trackId) {
      throw new BadRequestException('No track loaded in personal playback');
    }

    const requestSeq = (this.activeRequests.get(userId) || 0) + 1;
    this.activeRequests.set(userId, requestSeq);
    this.audioService.stopStream(userId);

    const { track, source } = await this.roomsPlaybackService.resolveTrackAudioSource({
      trackId: playback.trackId,
      seekPositionMs: playback.basePositionMs,
    });

    if (this.activeRequests.get(userId) !== requestSeq) {
      throw new BadRequestException('Resume superseded by a newer track selection');
    }

    const nextGeneration = (playback.streamGeneration || 1) + 1;
    playback.isPlaying = true;
    playback.streamGeneration = nextGeneration;
    playback.startedAt = new Date();

    await this.personalPlaybackRepository.save(playback);

    try {
      this.audioService.markSessionType?.(userId, 'personal');
      await this.audioService.startStream(
        userId,
        source,
        () => {
          this.handleTrackEnd(userId, nextGeneration).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.error(`Error handling track end for user ${userId}: ${msg}`);
          });
        },
        () => {
          this.logger.log(
            `Resumed personal audio stream generation ${nextGeneration} for user ${userId} at ${playback.basePositionMs}ms`,
          );
        },
        (streamErr: Error) => {
          if (this.roomsPlaybackService.canRecoverExpiredR2Url?.(streamErr, source, 0)) {
            void this.attemptR2PersonalRecovery(userId, track, nextGeneration);
            return;
          }
          this.logger.error(`Personal audio stream error on resume for user ${userId}: ${streamErr.message}`);
          this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
          this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
            roomId: userId,
            sessionId: userId,
            streamGeneration: nextGeneration,
            trackId: track.id,
            title: track.title,
            artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
            album: track.albumTitle || (track.album as any)?.title || null,
            coverUrl: track.coverUrl,
            durationMs: track.durationMs,
            isPlaying: false,
            state: 'error',
            reason: 'error',
            error: streamErr.message,
            isPersonal: true,
          });
        },
      );
    } catch (err: unknown) {
      playback.isPlaying = false;
      await this.personalPlaybackRepository.save(playback);
      const msg = err instanceof Error ? err.message : String(err);
      throw new InternalServerErrorException(`Failed to resume audio stream: ${msg}`);
    }

    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: nextGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name,
      album: track.albumTitle || (track.album as any)?.title,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'resumed',
      startedAt: playback.startedAt.toISOString(),
      basePositionMs: playback.basePositionMs,
      isPersonal: true,
    });

    playback.track = track;
    return playback;
  }

  public async seekPlayback(userId: string, positionMs: number): Promise<PersonalPlayback> {
    if (!userId) {
      throw new BadRequestException('User ID is required');
    }

    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback || !playback.trackId) {
      throw new NotFoundException('No active personal playback session to seek');
    }

    const clampedPositionMs = Math.max(0, Math.round(positionMs || 0));
    const targetPositionMs = playback.track?.durationMs
      ? Math.min(clampedPositionMs, playback.track.durationMs)
      : clampedPositionMs;

    this.logger.log(
      `[PersonalPlayback] Seeking to ${targetPositionMs}ms for user ${userId} track "${playback.track?.title}"`,
    );

    const requestSeq = (this.activeRequests.get(userId) || 0) + 1;
    this.activeRequests.set(userId, requestSeq);
    this.audioService.stopStream(userId);

    // 1. Resolve audio source with seekPositionMs
    const { track, source } = await this.roomsPlaybackService.resolveTrackAudioSource({
      trackId: playback.trackId,
      seekPositionMs: targetPositionMs,
    });

    if (this.activeRequests.get(userId) !== requestSeq) {
      throw new BadRequestException('Seek superseded by a newer track selection');
    }

    // 2. Increment stream generation and update playback state
    const nextGeneration = (playback.streamGeneration || 1) + 1;
    playback.isPlaying = true;
    playback.streamGeneration = nextGeneration;
    playback.startedAt = new Date();
    playback.basePositionMs = targetPositionMs;

    await this.personalPlaybackRepository.save(playback);

    try {
      this.audioService.markSessionType?.(userId, 'personal');
      await this.audioService.startStream(
        userId,
        source,
        () => {
          this.handleTrackEnd(userId, nextGeneration).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.error(`Error handling track end for user ${userId}: ${msg}`);
          });
        },
        () => {
          this.logger.log(
            `Seeked personal audio stream generation ${nextGeneration} for user ${userId} to ${targetPositionMs}ms`,
          );
        },
        (streamErr: Error) => {
          if (this.roomsPlaybackService.canRecoverExpiredR2Url?.(streamErr, source, 0)) {
            void this.attemptR2PersonalRecovery(userId, track, nextGeneration);
            return;
          }
          this.logger.error(`Personal audio stream error on seek for user ${userId}: ${streamErr.message}`);
          this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
          this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
            roomId: userId,
            sessionId: userId,
            streamGeneration: nextGeneration,
            trackId: track.id,
            title: track.title,
            artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
            album: track.albumTitle || (track.album as any)?.title || null,
            coverUrl: track.coverUrl,
            durationMs: track.durationMs,
            isPlaying: false,
            state: 'error',
            reason: 'error',
            error: streamErr.message,
            isPersonal: true,
          });
        },
      );
    } catch (err: unknown) {
      playback.isPlaying = false;
      await this.personalPlaybackRepository.save(playback);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to seek personal audio stream for user ${userId}: ${msg}`);
      throw new InternalServerErrorException(`Failed to seek audio stream: ${msg}`);
    }

    // 3. Broadcast seek playback state
    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: nextGeneration,
      trackId: track.id,
      title: track.title,
      artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
      album: track.albumTitle || (track.album as any)?.title || null,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      isPlaying: true,
      state: 'playing',
      reason: 'seek',
      startedAt: playback.startedAt.toISOString(),
      basePositionMs: targetPositionMs,
      isPersonal: true,
    });

    playback.track = track;
    return playback;
  }

  public async stopPlayback(userId: string): Promise<PersonalPlayback> {
    this.activeRequests.set(userId, (this.activeRequests.get(userId) || 0) + 1);
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    this.audioService.stopStream(userId);

    if (playback) {
      playback.isPlaying = false;
      playback.startedAt = null;
      playback.basePositionMs = 0;
      await this.personalPlaybackRepository.save(playback);

      this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
        roomId: userId,
        sessionId: userId,
        streamGeneration: playback.streamGeneration,
        trackId: playback.trackId,
        isPlaying: false,
        state: 'stopped',
        reason: 'stopped',
        basePositionMs: 0,
        startedAt: null,
        isPersonal: true,
      });

      return playback;
    }

    return this.personalPlaybackRepository.create({ userId, isPlaying: false, basePositionMs: 0 });
  }

  public async getPlayback(userId: string): Promise<PersonalPlayback | null> {
    return this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });
  }

  public async isOwner(targetId: string, userId: string): Promise<boolean> {
    return targetId === userId;
  }

  private async handleTrackEnd(userId: string, generation: number): Promise<void> {
    const playback = await this.personalPlaybackRepository.findOne({
      where: { userId },
      relations: ['track', 'track.artist', 'track.album'],
    });

    if (!playback || playback.streamGeneration !== generation) return;

    playback.isPlaying = false;
    playback.startedAt = null;
    playback.basePositionMs = 0;
    await this.personalPlaybackRepository.save(playback);

    this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
      roomId: userId,
      sessionId: userId,
      streamGeneration: generation,
      trackId: playback.trackId,
      isPlaying: false,
      state: 'ended',
      reason: 'ended',
      basePositionMs: 0,
      startedAt: null,
      isPersonal: true,
    });
  }

  private async attemptR2PersonalRecovery(
    userId: string,
    track: Track,
    generation: number,
  ): Promise<void> {
    try {
      const playback = await this.personalPlaybackRepository.findOne({ where: { userId } });
      if (!playback || !playback.isPlaying || playback.streamGeneration !== generation) {
        return;
      }

      const elapsed = playback.startedAt
        ? Math.max(0, Date.now() - playback.startedAt.getTime())
        : 0;
      const resumePositionMs = Math.round((playback.basePositionMs || 0) + elapsed);

      const resolved = await this.roomsPlaybackService.resolveTrackAudioSource({
        trackId: track.id,
        seekPositionMs: resumePositionMs,
      });

      this.logger.warn(
        `Recovering expired R2 presigned URL for personal playback user=${userId} track=${track.id} at ${resumePositionMs}ms (retry=1)`,
      );

      this.audioService.markSessionType?.(userId, 'personal');
      await this.audioService.startStream(
        userId,
        resolved.source,
        () => {
          this.handleTrackEnd(userId, generation).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.error(`Error handling personal track end for user ${userId}: ${msg}`);
          });
        },
        undefined,
        (retryErr: Error) => {
          this.logger.error(
            `Personal audio stream error after R2 URL refresh for user ${userId}: ${retryErr.message}`,
          );
          this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
          this.wsBroadcaster.broadcastSystem(userId, WsEvent.PlaybackState, {
            roomId: userId,
            sessionId: userId,
            streamGeneration: generation,
            trackId: track.id,
            title: track.title,
            artist: track.artistName || (track.artist as any)?.name || 'Unknown Artist',
            album: track.albumTitle || (track.album as any)?.title || null,
            coverUrl: track.coverUrl,
            durationMs: track.durationMs,
            isPlaying: false,
            state: 'error',
            reason: 'error',
            error: retryErr.message,
            isPersonal: true,
          });
        },
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Personal R2 URL recovery failed for user ${userId}: ${msg}`);
      this.personalPlaybackRepository.update({ userId }, { isPlaying: false }).catch(() => {});
    }
  }
}
