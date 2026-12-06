import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  OnModuleDestroy,
  BeforeApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn, execFile, ChildProcess } from 'child_process';
import { performance } from 'perf_hooks';
import {
  AudioSourceDescriptor,
  AudioStreamState,
  AudioStreamingDiagnosticsSummary,
  CachedInitSegment,
  IAudioService,
} from './interfaces/audio-stream.interface';
import { Mp4BoxParser } from './mp4-box-parser';
import { ActiveStreamRegistry } from '../storage/active-stream.registry';
import { PlaybackPerformanceMetricsService } from '../storage/playback-performance-metrics.service';
import { VpsSettingsService } from '../vps-settings/vps-settings.service';
import {
  buildBinaryAudioFrame,
  AudioFrameFlags,
} from '../rooms/gateway/ws-types';

interface RegisteredListener {
  id: string;
  callback: (chunk: Buffer) => void;
  synced: boolean;
}

interface RoomAudioState {
  roomId: string;
  ffmpegProcess: ChildProcess | null;
  parser: Mp4BoxParser | null;
  streamGeneration: number;
  sequenceNumber: number;
  isPlaying: boolean;
  isPaused: boolean;
  intentionalStop: boolean;
  cachedInitSegment: CachedInitSegment | null;
  listeners: Map<string, RegisteredListener>;
  bitrateKbps: number;
  hotCacheEntryId: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  ffmpegPid: number | null;
  ffmpegArgsSummary: string | null;
  initSegmentAtMs: number | null;
  firstMediaFragmentAtMs: number | null;
  ffmpegStartupMs: number | null;
  firstFrameMs: number | null;
  fragmentCount?: number;
  lastFragmentAtMs?: number | null;
  maxFragmentGapMs?: number;
  lastFragmentSizeBytes?: number;
  sessionType?: 'personal' | 'jam';
  idleGraceTimer?: ReturnType<typeof setTimeout> | null;
  audioCopyActive?: boolean;
}

export interface ActiveStreamMonitorItem {
  roomId: string;
  sessionType: 'personal' | 'jam';
  pid: number | null;
  streamGeneration: number;
  bitrateKbps: number;
  isPlaying: boolean;
  isPaused: boolean;
  isStuck: boolean;
  stuckReason: string | null;
  startedAt: number | null;
  uptimeMs: number;
  lastActivityAt: number | null;
  initSegmentAtMs: number | null;
  firstMediaFragmentAtMs: number | null;
  hotCacheEntryId: string | null;
  listenerCount: number;
  commandSummary: string | null;
}

export interface AudioStreamDiagnostics {
  roomId: string;
  streamGeneration: number;
  startedAt: number | null;
  initSegmentAtMs: number | null;
  firstMediaFragmentAtMs: number | null;
  ffmpegStartupMs: number | null;
  firstFrameMs: number | null;
  fragmentCount?: number;
  lastFragmentAtMs?: number | null;
  maxFragmentGapMs?: number;
  lastFragmentSizeBytes?: number;
  sessionType?: 'personal' | 'jam';
  audioCopyActive?: boolean;
}

const DEFAULT_PERSONAL_IDLE_GRACE_MS = 45_000;
const DEFAULT_READRATE_INITIAL_BURST_SEC = 4;
const MAX_DIAG_SAMPLES = 128;

/**
 * AudioService
 *
 * Implements IAudioService for Milestone 3.
 * Spawns single-output AAC fMP4 FFmpeg processes with real-time pacing (-re),
 * parses ftyp+moov (initSegment) and moof+mdat (mediaFragments) via Mp4BoxParser,
 * manages stream generations, cached init segments, backpressure-aware listener callbacks,
 * and enforces VPS encoder concurrency quotas.
 */
@Injectable()
export class AudioService
  implements IAudioService, OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger(AudioService.name);
  private readonly rooms = new Map<string, RoomAudioState>();
  private destroyed = false;
  private probeProcess: ChildProcess | null = null;
  private supportsReadrateInitialBurstFlag = false;
  private readrateInitialBurstSec = DEFAULT_READRATE_INITIAL_BURST_SEC;
  private allowAudioCopyEnabled = false;
  private personalIdleGraceMs = DEFAULT_PERSONAL_IDLE_GRACE_MS;

  private spawnCount = 0;
  private readonly spawnDurationsMs: number[] = [];
  private initSegmentCount = 0;
  private readonly ffmpegStartupDurationsMs: number[] = [];
  private totalFragmentCount = 0;
  private readonly fragmentIntervalsMs: number[] = [];
  private abnormalExitCount = 0;
  private graceReapedCount = 0;
  private readonly cleanupDurationsMs: number[] = [];
  private audioCopyStreamsCount = 0;
  private transcodedStreamsCount = 0;

  constructor(
    private readonly vpsSettingsService: VpsSettingsService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly activeStreamRegistry?: ActiveStreamRegistry,
    @Optional() private readonly perfMetrics?: PlaybackPerformanceMetricsService,
  ) {
    const burstEnv = Number(
      this.configService?.get<number>('streaming.readrateInitialBurstSec') ??
        process.env.STREAMING_READRATE_INITIAL_BURST_SEC ??
        DEFAULT_READRATE_INITIAL_BURST_SEC,
    );
    if (Number.isFinite(burstEnv) && burstEnv >= 0 && burstEnv <= 15) {
      this.readrateInitialBurstSec = burstEnv;
    }

    const graceEnv = Number(
      this.configService?.get<number>('streaming.personalIdleGraceMs') ??
        process.env.PERSONAL_IDLE_GRACE_MS ??
        DEFAULT_PERSONAL_IDLE_GRACE_MS,
    );
    if (Number.isFinite(graceEnv) && graceEnv >= 50 && graceEnv <= 600_000) {
      this.personalIdleGraceMs = graceEnv;
    }

    const copyConfig = this.configService?.get<boolean>('streaming.allowAudioCopy');
    this.allowAudioCopyEnabled =
      copyConfig !== undefined
        ? Boolean(copyConfig)
        : process.env.STREAMING_ALLOW_AUDIO_COPY === 'true';
  }

  public async onModuleInit(): Promise<void> {
    await this.probeFfmpegCapabilities();
  }

  public async probeFfmpegCapabilities(): Promise<boolean> {
    if (this.destroyed || typeof execFile !== 'function') {
      return false;
    }

    const ffmpegBin =
      process.env.FFMPEG_PATH ||
      this.configService?.get<string>('streaming.ffmpegPath') ||
      'ffmpeg';

    return new Promise((resolve) => {
      try {
        const proc = execFile(
          ffmpegBin,
          ['-h', 'full'],
          { timeout: 3000, maxBuffer: 16 * 1024 * 1024 },
          (err, stdout) => {
            this.probeProcess = null;
            if (this.destroyed || err || !stdout) {
              resolve(false);
              return;
            }
            const supported = stdout.includes('readrate_initial_burst');
            this.supportsReadrateInitialBurstFlag = supported;
            resolve(supported);
          },
        );
        this.probeProcess = proc;
        proc.unref?.();
      } catch {
        this.probeProcess = null;
        resolve(false);
      }
    });
  }

  public supportsReadrateInitialBurst(): boolean {
    return this.supportsReadrateInitialBurstFlag;
  }

  public setPersonalIdleGraceMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.personalIdleGraceMs = ms;
    }
  }

  public markSessionType(roomId: string, sessionType: 'personal' | 'jam'): void {
    const room = this.getOrCreateRoom(roomId);
    room.sessionType = sessionType;
    if (sessionType === 'jam') {
      this.clearPersonalIdleGraceTimer(room);
    }
  }

  /**
   * Starts an FFmpeg streaming process for a room.
   */
  public async startStream(
    roomId: string,
    source: AudioSourceDescriptor,
    onTrackEnd: () => void,
    onTrackStart?: () => void,
    onError?: (err: Error) => void,
    targetGeneration?: number,
  ): Promise<void> {
    if (!roomId) {
      throw new Error('Room ID is required to start audio stream');
    }
    if (!source || !source.uri) {
      throw new Error('Source URI is required to start audio stream');
    }

    const config = this.vpsSettingsService.getActiveConfig();
    const maxEncoders = config?.streaming?.max_active_room_encoders ?? 5;
    const currentEncoders = this.getActiveEncoderCount();
    const existing = this.rooms.get(roomId);
    const isAlreadyEncoding =
      existing?.isPlaying && existing?.ffmpegProcess !== null;

    if (!isAlreadyEncoding && currentEncoders >= maxEncoders) {
      throw new Error(
        `Active room encoder limit reached (${maxEncoders})`,
      );
    }

    // Stop and clean up any existing process for this room
    if (existing) {
      this.clearPersonalIdleGraceTimer(existing);
      if (existing.ffmpegProcess) {
        existing.intentionalStop = true;
        this.killProcess(existing.ffmpegProcess);
        existing.ffmpegProcess = null;
      }
      if (existing.hotCacheEntryId) {
        this.activeStreamRegistry?.release(existing.hotCacheEntryId);
        existing.hotCacheEntryId = null;
      }
      if (existing.parser) {
        existing.parser.reset();
        existing.parser = null;
      }
      existing.cachedInitSegment = null;
      existing.streamGeneration =
        targetGeneration !== undefined ? targetGeneration : existing.streamGeneration + 1;
      existing.sequenceNumber = 0;
      existing.intentionalStop = false;
      for (const listener of existing.listeners.values()) {
        listener.synced = false;
      }
    }

    const room = this.getOrCreateRoom(roomId);
    this.clearPersonalIdleGraceTimer(room);
    if (source.sessionType) {
      room.sessionType = source.sessionType;
    } else if (!room.sessionType && roomId.startsWith('personal:')) {
      room.sessionType = 'personal';
    }
    if (!existing) {
      room.streamGeneration = targetGeneration !== undefined ? targetGeneration : 1;
    } else if (targetGeneration !== undefined) {
      room.streamGeneration = targetGeneration;
    }

    const generation = room.streamGeneration;
    const bitrate =
      source.bitrateKbps ||
      config?.streaming?.room_audio_bitrate ||
      128;

    room.bitrateKbps = bitrate;
    room.hotCacheEntryId = source.hotCacheEntryId || null;
    if (room.hotCacheEntryId) {
      this.activeStreamRegistry?.acquire(room.hotCacheEntryId);
    }
    room.isPlaying = true;
    room.isPaused = false;
    room.intentionalStop = false;
    room.startedAt = Date.now();
    room.lastActivityAt = room.startedAt;
    room.ffmpegPid = null;
    room.ffmpegArgsSummary = null;
    room.initSegmentAtMs = null;
    room.firstMediaFragmentAtMs = null;
    room.ffmpegStartupMs = null;
    room.firstFrameMs = null;
    room.fragmentCount = 0;
    room.lastFragmentAtMs = null;
    room.maxFragmentGapMs = 0;
    room.lastFragmentSizeBytes = 0;

    const parser = new Mp4BoxParser();
    room.parser = parser;

    let firstStdoutChunk = true;
    let firstMediaFragmentEmitted = false;
    let trackStartFired = false;
    parser.on('initSegment', (initSegment: Buffer) => {
      const currentRoom = this.rooms.get(roomId);
      if (!currentRoom || currentRoom.streamGeneration !== generation) return;

      const now = Date.now();
      const elapsed = currentRoom.startedAt ? now - currentRoom.startedAt : 0;
      if (currentRoom.initSegmentAtMs === null) {
        currentRoom.initSegmentAtMs = now;
        currentRoom.ffmpegStartupMs = elapsed;
        this.initSegmentCount += 1;
        this.pushSample(this.ffmpegStartupDurationsMs, elapsed);
        this.perfMetrics?.recordTiming('playbackStartupMs', elapsed);
      }
      this.logger.log(
        `[AudioService room=${roomId}] [T7] InitSegment ready at +${elapsed}ms (${initSegment.length} bytes)`,
      );

      currentRoom.cachedInitSegment = {
        streamGeneration: generation,
        buffer: initSegment,
        createdAt: Date.now(),
      };

      const frame = buildBinaryAudioFrame(
        roomId,
        generation,
        0,
        AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
        initSegment,
      );

      for (const listener of currentRoom.listeners.values()) {
        try {
          listener.callback(frame);
          listener.synced = true;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Failed to dispatch initSegment to listener ${listener.id}: ${msg}`,
          );
        }
      }

      if (onTrackStart && !trackStartFired) {
        trackStartFired = true;
        try {
          onTrackStart();
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`onTrackStart callback threw an error: ${msg}`);
        }
      }
    });

    parser.on('mediaFragment', (fragment: Buffer) => {
      const currentRoom = this.rooms.get(roomId);
      if (!currentRoom || currentRoom.streamGeneration !== generation) return;
      if (currentRoom.isPaused) return;

      if (!firstMediaFragmentEmitted) {
        firstMediaFragmentEmitted = true;
        const now = Date.now();
        const elapsed = currentRoom.startedAt ? now - currentRoom.startedAt : 0;
        if (currentRoom.firstMediaFragmentAtMs === null) {
          currentRoom.firstMediaFragmentAtMs = now;
          currentRoom.firstFrameMs = elapsed;
          this.perfMetrics?.recordTiming('firstSegmentMs', elapsed);
        }
        this.logger.log(
          `[AudioService room=${roomId}] [T8] First mediaFragment ready at +${elapsed}ms (${fragment.length} bytes)`,
        );
      }

      const fragNow = Date.now();
      if (currentRoom.lastFragmentAtMs) {
        const gapMs = fragNow - currentRoom.lastFragmentAtMs;
        this.pushSample(this.fragmentIntervalsMs, gapMs);
        if (gapMs > (currentRoom.maxFragmentGapMs ?? 0)) {
          currentRoom.maxFragmentGapMs = gapMs;
        }
      }
      this.totalFragmentCount += 1;
      currentRoom.lastFragmentAtMs = fragNow;
      currentRoom.fragmentCount = (currentRoom.fragmentCount ?? 0) + 1;
      currentRoom.lastFragmentSizeBytes = fragment.length;

      currentRoom.sequenceNumber = (currentRoom.sequenceNumber + 1) >>> 0;
      const frame = buildBinaryAudioFrame(
        roomId,
        generation,
        currentRoom.sequenceNumber,
        AudioFrameFlags.IsMediaFragment,
        fragment,
      );

      for (const listener of currentRoom.listeners.values()) {
        if (listener.synced) {
          try {
            listener.callback(frame);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(
              `Failed to dispatch mediaFragment to listener ${listener.id}: ${msg}`,
            );
          }
        }
      }
    });

    parser.on('error', (err: Error) => {
      this.logger.warn(`Mp4BoxParser error for room ${roomId}: ${err.message}`);
    });

    const useAudioCopy = this.canRemuxAudioCopy(source);
    room.audioCopyActive = useAudioCopy;
    if (useAudioCopy) {
      this.audioCopyStreamsCount += 1;
    } else {
      this.transcodedStreamsCount += 1;
    }

    const args = this.buildFfmpegArgs(source, bitrate);

    const ffmpegBin =
      process.env.FFMPEG_PATH ||
      this.configService?.get<string>('streaming.ffmpegPath') ||
      'ffmpeg';

    const spawnStartedAt = performance.now();
    const child = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const spawnDurationMs = Math.max(0, Number((performance.now() - spawnStartedAt).toFixed(3)));
    this.spawnCount += 1;
    this.pushSample(this.spawnDurationsMs, spawnDurationMs);
    room.ffmpegProcess = child;
    room.ffmpegPid = child.pid ?? null;
    room.ffmpegArgsSummary = this.sanitizeStderr(`${ffmpegBin} ${args.join(' ')}`).slice(0, 240);

    child.stdout.on('data', (chunk: Buffer) => {
      const activeRoom = this.rooms.get(roomId);
      if (activeRoom && activeRoom.streamGeneration === generation) {
        activeRoom.lastActivityAt = Date.now();
      }
      if (firstStdoutChunk) {
        firstStdoutChunk = false;
        const currentRoom = this.rooms.get(roomId);
        const elapsed = currentRoom?.startedAt ? Date.now() - currentRoom.startedAt : 0;
        this.logger.log(
          `[AudioService room=${roomId}] [T6] First FFmpeg stdout bytes received at +${elapsed}ms (${chunk.length} bytes)`,
        );
      }
      parser.push(chunk);
    });

    let lastStderrTail = '';
    child.stderr.on('data', (data: Buffer) => {
      const sanitized = this.sanitizeStderr(data.toString());
      lastStderrTail = (lastStderrTail + sanitized).slice(-1024);
      this.logger.debug(`[FFmpeg room=${roomId}] ${sanitized}`);
    });

    child.on('error', (err: Error) => {
      this.logger.error(`FFmpeg process error for room ${roomId}: ${err.message}`);
      const r = this.rooms.get(roomId);
      if (r && r.streamGeneration === generation) {
        this.clearPersonalIdleGraceTimer(r);
        if (!r.intentionalStop) {
          this.abnormalExitCount += 1;
        }
        r.isPlaying = false;
        r.ffmpegProcess = null;
        if (r.hotCacheEntryId) {
          this.activeStreamRegistry?.release(r.hotCacheEntryId);
          r.hotCacheEntryId = null;
        }
      }
      onError?.(err);
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      const r = this.rooms.get(roomId);
      if (!r || r.streamGeneration !== generation) return;

      const wasIntentional = r.intentionalStop;
      this.clearPersonalIdleGraceTimer(r);
      r.isPlaying = false;
      r.ffmpegProcess = null;
      if (r.hotCacheEntryId) {
        this.activeStreamRegistry?.release(r.hotCacheEntryId);
        r.hotCacheEntryId = null;
      }

      if (!wasIntentional && code === 0) {
        try {
          onTrackEnd();
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(`onTrackEnd threw an error: ${msg}`);
        }
      } else if (!wasIntentional) {
        this.abnormalExitCount += 1;
        const httpStatusMatch = lastStderrTail.match(/HTTP error (\d{3})/i);
        const httpHint = httpStatusMatch ? ` (HTTP ${httpStatusMatch[1]})` : '';
        const stderrSummary = lastStderrTail.trim().replace(/\s+/g, ' ').slice(-400);
        const stderrHint = stderrSummary ? ` | stderr=${stderrSummary}` : '';
        this.logger.warn(
          `FFmpeg process exited abnormally with code ${code}, signal ${signal}${httpHint} for room ${roomId}${stderrHint}`,
        );
        const err = new Error(`FFmpeg exited with code ${code}, signal ${signal}${httpHint}`);
        if (httpStatusMatch) {
          (err as any).httpStatus = parseInt(httpStatusMatch[1], 10);
        }
        onError?.(err);
      }
    });
  }

  /**
   * Stops playback and terminates FFmpeg immediately.
   */
  public stopStream(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const cleanupStartedAt = performance.now();
    this.clearPersonalIdleGraceTimer(room);
    room.intentionalStop = true;
    room.isPlaying = false;
    room.isPaused = false;
    room.startedAt = null;
    room.audioCopyActive = false;

    if (room.ffmpegProcess) {
      this.killProcess(room.ffmpegProcess);
      room.ffmpegProcess = null;
    }
    if (room.hotCacheEntryId) {
      this.activeStreamRegistry?.release(room.hotCacheEntryId);
      room.hotCacheEntryId = null;
    }

    if (room.parser) {
      room.parser.reset();
      room.parser = null;
    }

    room.cachedInitSegment = null;
    room.streamGeneration += 1;
    room.sequenceNumber = 0;

    for (const listener of room.listeners.values()) {
      listener.synced = false;
    }

    const cleanupMs = Math.max(0, Number((performance.now() - cleanupStartedAt).toFixed(3)));
    this.pushSample(this.cleanupDurationsMs, cleanupMs);
  }

  /**
   * Temporarily pauses stream broadcast to listeners.
   */
  public pauseStream(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (room) {
      room.isPaused = true;
    }
  }

  /**
   * Resumes stream broadcast to listeners.
   */
  public resumeStream(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (room) {
      room.isPaused = false;
    }
  }

  /**
   * Registers a binary audio callback for a room listener.
   * If an initialization segment is already cached for the current active stream generation,
   * it is immediately dispatched to the listener, and the listener is marked synced upon success.
   */
  public addListener(
    roomId: string,
    listenerId: string,
    callback: (chunk: Buffer) => void,
  ): void {
    const room = this.getOrCreateRoom(roomId);
    this.clearPersonalIdleGraceTimer(room);
    const listener: RegisteredListener = {
      id: listenerId,
      callback,
      synced: false,
    };
    room.listeners.set(listenerId, listener);

    // If stream is active and an initialization segment is already available for current generation:
    if (
      room.isPlaying &&
      room.cachedInitSegment &&
      room.cachedInitSegment.streamGeneration === room.streamGeneration
    ) {
      try {
        const frame = buildBinaryAudioFrame(
          roomId,
          room.streamGeneration,
          0,
          AudioFrameFlags.IsInitSegment,
          room.cachedInitSegment.buffer,
        );
        listener.callback(frame);
        listener.synced = true;
      } catch (err: unknown) {
        listener.synced = false;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to dispatch cached initSegment to late listener ${listenerId}: ${msg}`,
        );
      }
    }
  }

  /**
   * Removes a registered listener.
   */
  public removeListener(roomId: string, listenerId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    room.listeners.delete(listenerId);
    if (
      room.listeners.size === 0 &&
      room.isPlaying &&
      this.isPersonalRoom(room)
    ) {
      this.schedulePersonalIdleGraceReap(room);
    }
  }

  /**
   * Marks a listener as needing resynchronization.
   */
  public unsyncListener(roomId: string, listenerId: string): void {
    const room = this.rooms.get(roomId);
    if (room) {
      const listener = room.listeners.get(listenerId);
      if (listener) {
        listener.synced = false;
      }
    }
  }

  /**
   * Marks a listener as synchronized (e.g. after resync flushes to socket).
   */
  public syncListener(roomId: string, listenerId: string): void {
    const room = this.rooms.get(roomId);
    if (room) {
      const listener = room.listeners.get(listenerId);
      if (listener) {
        listener.synced = true;
      }
    }
  }

  /**
   * Sends the cached init segment to the listener; returns true if synced.
   */
  public resyncListener(roomId: string, listenerId: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room || !room.cachedInitSegment) {
      return false;
    }
    const listener = room.listeners.get(listenerId);
    if (!listener) {
      return false;
    }

    const frame = buildBinaryAudioFrame(
      roomId,
      room.streamGeneration,
      0,
      AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
      room.cachedInitSegment.buffer,
    );

    try {
      listener.callback(frame);
      listener.synced = true;
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to resync listener ${listenerId}: ${msg}`);
      return false;
    }
  }

  /**
   * Retrieves the cached fMP4 init segment (ftyp + moov).
   */
  public getInitSegment(roomId: string): Buffer | null {
    const room = this.rooms.get(roomId);
    return room?.cachedInitSegment?.buffer ?? null;
  }

  /**
   * Gets active room streaming diagnostic info.
   */
  public getStreamState(roomId: string): AudioStreamState | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    return {
      roomId: room.roomId,
      isPlaying: room.isPlaying && !room.isPaused,
      codec: 'aac',
      bitrateKbps: room.bitrateKbps,
      startedAt: room.startedAt,
      hasInitSegment: room.cachedInitSegment !== null,
      listenerCount: room.listeners.size,
      streamGeneration: room.streamGeneration,
    };
  }

  /**
   * Returns startup & first-frame timing diagnostics for the active room stream.
   */
  public getStreamDiagnostics(roomId: string): AudioStreamDiagnostics | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    return {
      roomId: room.roomId,
      streamGeneration: room.streamGeneration,
      startedAt: room.startedAt,
      initSegmentAtMs: room.initSegmentAtMs,
      firstMediaFragmentAtMs: room.firstMediaFragmentAtMs,
      ffmpegStartupMs: room.ffmpegStartupMs,
      firstFrameMs: room.firstFrameMs,
      fragmentCount: room.fragmentCount ?? 0,
      lastFragmentAtMs: room.lastFragmentAtMs ?? null,
      maxFragmentGapMs: room.maxFragmentGapMs ?? 0,
      lastFragmentSizeBytes: room.lastFragmentSizeBytes ?? 0,
      sessionType: this.getRoomSessionType(room),
      audioCopyActive: Boolean(room.audioCopyActive),
    };
  }

  public getStreamingDiagnosticsSummary(): AudioStreamingDiagnosticsSummary {
    return {
      supportsReadrateInitialBurst: this.supportsReadrateInitialBurstFlag,
      readrateInitialBurstSec: this.readrateInitialBurstSec,
      allowAudioCopyEnabled: this.allowAudioCopyEnabled,
      personalIdleGraceMs: this.personalIdleGraceMs,
      spawnCount: this.spawnCount,
      avgSpawnDurationMs: this.computeAvg(this.spawnDurationsMs),
      maxSpawnDurationMs: this.computeMax(this.spawnDurationsMs),
      initSegmentCount: this.initSegmentCount,
      avgFfmpegStartupMs: this.computeAvg(this.ffmpegStartupDurationsMs),
      maxFfmpegStartupMs: this.computeMax(this.ffmpegStartupDurationsMs),
      fragmentCount: this.totalFragmentCount,
      avgFragmentIntervalMs: this.computeAvg(this.fragmentIntervalsMs),
      p95FragmentIntervalMs: this.computePercentile(this.fragmentIntervalsMs, 0.95),
      maxFragmentIntervalMs: this.computeMax(this.fragmentIntervalsMs),
      abnormalExitCount: this.abnormalExitCount,
      graceReapedCount: this.graceReapedCount,
      avgCleanupDurationMs: this.computeAvg(this.cleanupDurationsMs),
      maxCleanupDurationMs: this.computeMax(this.cleanupDurationsMs),
      audioCopyStreamsCount: this.audioCopyStreamsCount,
      transcodedStreamsCount: this.transcodedStreamsCount,
    };
  }

  /**
   * Destroys all audio state, listeners, and processes for a closed room.
   */
  public destroyRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    this.clearPersonalIdleGraceTimer(room);
    this.stopStream(roomId);
    room.listeners.clear();
    this.rooms.delete(roomId);
  }

  /**
   * Returns current count of actively encoding rooms.
   */
  public getActiveEncoderCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) {
      if (room.isPlaying && room.ffmpegProcess !== null) {
        count++;
      }
    }
    return count;
  }

  /**
   * NestJS lifecycle hook on module destruction.
   */
  public onModuleDestroy(): void {
    this.shutdown();
  }

  /**
   * NestJS lifecycle hook before application shutdown.
   */
  public beforeApplicationShutdown(): void {
    this.shutdown();
  }

  private shutdown(): void {
    this.destroyed = true;
    if (this.probeProcess && !this.probeProcess.killed) {
      try {
        this.probeProcess.kill('SIGTERM');
      } catch {}
      this.probeProcess = null;
    }
    this.logger.log('Shutting down AudioService, terminating all room streams...');
    for (const roomId of Array.from(this.rooms.keys())) {
      this.destroyRoom(roomId);
    }
  }

  private getOrCreateRoom(roomId: string): RoomAudioState {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = {
        roomId,
        ffmpegProcess: null,
        parser: null,
        streamGeneration: 0,
        sequenceNumber: 0,
        isPlaying: false,
        isPaused: false,
        intentionalStop: false,
        cachedInitSegment: null,
        listeners: new Map(),
        bitrateKbps: 128,
        hotCacheEntryId: null,
        startedAt: null,
        initSegmentAtMs: null,
        firstMediaFragmentAtMs: null,
        lastActivityAt: null,
        ffmpegPid: null,
        ffmpegArgsSummary: null,
        ffmpegStartupMs: null,
        firstFrameMs: null,
        fragmentCount: 0,
        lastFragmentAtMs: null,
        maxFragmentGapMs: 0,
        lastFragmentSizeBytes: 0,
        sessionType: roomId.startsWith('personal:') ? 'personal' : undefined,
        idleGraceTimer: null,
        audioCopyActive: false,
      };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  public getActiveStreamsSnapshot(now = Date.now()): ActiveStreamMonitorItem[] {
    const items: ActiveStreamMonitorItem[] = [];
    for (const room of this.rooms.values()) {
      const hasProcess =
        room.ffmpegProcess !== null &&
        !room.ffmpegProcess.killed &&
        room.ffmpegProcess.exitCode === null;
      if (!room.isPlaying && !hasProcess) {
        continue;
      }

      const startedAt = room.startedAt;
      const uptimeMs = startedAt ? Math.max(0, now - startedAt) : 0;
      let isStuck = false;
      let stuckReason: string | null = null;

      if (room.isPlaying && !room.isPaused && hasProcess && startedAt) {
        if (room.firstMediaFragmentAtMs === null && now - startedAt > 20_000) {
          isStuck = true;
          stuckReason = 'No initial media fragment emitted within 20s';
        } else if (room.lastActivityAt !== null && now - room.lastActivityAt > 30_000) {
          isStuck = true;
          stuckReason = 'No FFmpeg stdout activity for over 30s';
        }
      }

      items.push({
        roomId: room.roomId,
        sessionType: this.getRoomSessionType(room),
        pid: room.ffmpegProcess?.pid ?? room.ffmpegPid ?? null,
        streamGeneration: room.streamGeneration,
        bitrateKbps: room.bitrateKbps,
        isPlaying: room.isPlaying,
        isPaused: room.isPaused,
        isStuck,
        stuckReason,
        startedAt,
        uptimeMs,
        lastActivityAt: room.lastActivityAt,
        initSegmentAtMs: room.initSegmentAtMs,
        firstMediaFragmentAtMs: room.firstMediaFragmentAtMs,
        hotCacheEntryId: room.hotCacheEntryId,
        listenerCount: room.listeners.size,
        commandSummary: room.ffmpegArgsSummary,
      });
    }
    return items;
  }

  public forceStopOwnedProcess(
    pid: number,
    reason?: string,
  ): {
    stopped: true;
    pid: number;
    roomId: string;
    sessionType: 'personal' | 'jam';
    reason: string | null;
  } {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new NotFoundException(`No active app-owned FFmpeg process found for PID ${pid}`);
    }

    const now = Date.now();
    const snapshot = this.getActiveStreamsSnapshot(now);
    const match = snapshot.find((item) => item.pid === pid);
    if (!match) {
      throw new NotFoundException(
        `PID ${pid} is not an active app-owned FFmpeg process`,
      );
    }

    if (!match.isStuck) {
      throw new ConflictException(
        `Refusing to terminate healthy active FFmpeg process PID ${pid} for ${match.roomId}; only stuck processes may be force-stopped.`,
      );
    }

    const room = this.rooms.get(match.roomId);
    if (!room || !room.ffmpegProcess) {
      throw new NotFoundException(`FFmpeg process PID ${pid} is no longer running`);
    }

    this.clearPersonalIdleGraceTimer(room);
    room.intentionalStop = true;
    room.isPlaying = false;
    room.isPaused = false;
    this.killProcess(room.ffmpegProcess);
    room.ffmpegProcess = null;
    room.ffmpegPid = null;
    if (room.hotCacheEntryId) {
      this.activeStreamRegistry?.release(room.hotCacheEntryId);
      room.hotCacheEntryId = null;
    }
    room.streamGeneration += 1;

    this.logger.warn(
      `Admin force-stopped stuck FFmpeg PID ${pid} (${match.roomId})${reason ? `: ${reason}` : ''}`,
    );

    return {
      stopped: true,
      pid,
      roomId: match.roomId,
      sessionType: match.sessionType,
      reason: reason?.trim() || null,
    };
  }

  public canRemuxAudioCopy(
    source: AudioSourceDescriptor,
    allowAudioCopyOverride?: boolean,
  ): boolean {
    const enabled =
      allowAudioCopyOverride ??
      source.allowAudioCopy ??
      this.allowAudioCopyEnabled;
    if (!enabled) return false;
    if (source.sourceType !== 'file') return false;
    if (/^https?:\/\//i.test(source.uri)) return false;

    const cleanPath = source.uri.split('?')[0].split('#')[0];
    const ext = cleanPath.includes('.')
      ? cleanPath.split('.').pop()?.toLowerCase()
      : undefined;
    const container = source.container?.toLowerCase() ?? ext;
    if (container !== 'm4a' && container !== 'mp4') return false;

    if (source.codec?.toLowerCase() !== 'aac') return false;
    if (source.sampleRateHz !== 48000) return false;
    if (source.channels !== 2) return false;
    return true;
  }

  /**
   * Builds FFmpeg input and fMP4 output arguments for a given AudioSourceDescriptor.
   */
  public buildFfmpegArgs(
    source: AudioSourceDescriptor,
    bitrate: number,
    options?: {
      enableInitialBurst?: boolean;
      allowAudioCopy?: boolean;
    },
  ): string[] {
    const args: string[] = [];
    const isUrl = source.sourceType === 'url' || /^https?:\/\//i.test(source.uri);
    const isR2Url = isUrl && source.storageBackend === 'cloudflare_r2';
    if (isUrl) {
      args.push(
        '-reconnect',
        '1',
        ...(isR2Url ? ['-seekable', '1'] : ['-reconnect_at_eof', '1']),
        '-reconnect_on_network_error',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        '-reconnect_max_retries',
        '3',
        '-rw_timeout',
        '10000000',
      );
      if (source.headers && Object.keys(source.headers).length > 0) {
        const headerStr = Object.entries(source.headers)
          .map(([k, v]) => `${k}: ${v}\r\n`)
          .join('');
        args.push('-headers', headerStr);
      }
    }
    if (source.seekPositionMs && source.seekPositionMs > 0) {
      args.push('-ss', (source.seekPositionMs / 1000).toFixed(3));
    }
    args.push('-re');
    const enableBurst =
      options?.enableInitialBurst ?? this.supportsReadrateInitialBurstFlag;
    if (enableBurst && this.readrateInitialBurstSec > 0) {
      args.push('-readrate_initial_burst', String(this.readrateInitialBurstSec));
    }
    args.push('-i', source.uri);

    const codecArgs = this.canRemuxAudioCopy(source, options?.allowAudioCopy)
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-b:a', `${bitrate}k`, '-ar', '48000', '-ac', '2'];

    args.push(
      '-vn',
      '-map',
      '0:a:0',
      ...codecArgs,
      '-movflags',
      'empty_moov+default_base_moof',
      '-frag_duration',
      '200000',
      '-flush_packets',
      '1',
      '-f',
      'mp4',
      'pipe:1',
    );
    return args;
  }

  private getRoomSessionType(room: RoomAudioState): 'personal' | 'jam' {
    if (room.sessionType) return room.sessionType;
    return room.roomId.startsWith('personal:') ? 'personal' : 'jam';
  }

  private isPersonalRoom(room: RoomAudioState): boolean {
    return this.getRoomSessionType(room) === 'personal';
  }

  private clearPersonalIdleGraceTimer(room: RoomAudioState): void {
    if (room.idleGraceTimer) {
      clearTimeout(room.idleGraceTimer);
      room.idleGraceTimer = null;
    }
  }

  private schedulePersonalIdleGraceReap(room: RoomAudioState): void {
    this.clearPersonalIdleGraceTimer(room);
    if (this.destroyed || this.personalIdleGraceMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      const current = this.rooms.get(room.roomId);
      if (!current) return;
      current.idleGraceTimer = null;
      if (
        this.destroyed ||
        current.listeners.size > 0 ||
        !current.isPlaying ||
        !this.isPersonalRoom(current)
      ) {
        return;
      }
      this.graceReapedCount += 1;
      this.logger.log(
        `[AudioService room=${current.roomId}] Personal stream had 0 listeners for ${this.personalIdleGraceMs}ms — stopping idle FFmpeg`,
      );
      this.stopStream(current.roomId);
    }, this.personalIdleGraceMs);
    timer.unref?.();
    room.idleGraceTimer = timer;
  }

  private pushSample(samples: number[], value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    samples.push(value);
    if (samples.length > MAX_DIAG_SAMPLES) {
      samples.shift();
    }
  }

  private computeAvg(samples: number[]): number {
    if (samples.length === 0) return 0;
    const sum = samples.reduce((acc, v) => acc + v, 0);
    return Number((sum / samples.length).toFixed(2));
  }

  private computeMax(samples: number[]): number {
    if (samples.length === 0) return 0;
    return Number(Math.max(...samples).toFixed(2));
  }

  private computePercentile(samples: number[], ratio: number): number {
    if (samples.length === 0) return 0;
    const sorted = [...samples].sort((a, b) => a - b);
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(ratio * sorted.length) - 1),
    );
    return Number(sorted[idx].toFixed(2));
  }

  /**
   * Redacts presigned URL query parameters and credentials from FFmpeg stderr output.
   */
  public sanitizeStderr(raw: string): string {
    return raw.replace(/(https?:\/\/[^\s'"<>]+?)\?[^\s'"<>]+/gi, '$1?[REDACTED]');
  }

  private killProcess(proc: ChildProcess | null): void {
    if (!proc || proc.killed) return;
    try {
      proc.stdout?.removeAllListeners();
      proc.stderr?.removeAllListeners();
      proc.removeAllListeners('close');
      proc.removeAllListeners('error');
      proc.kill('SIGTERM');

      const p = proc;
      setTimeout(() => {
        if (!p.killed && p.exitCode === null) {
          try {
            p.kill('SIGKILL');
          } catch {}
        }
      }, 1000).unref();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Error terminating FFmpeg process: ${msg}`);
    }
  }
}
