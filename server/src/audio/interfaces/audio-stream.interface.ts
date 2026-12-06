/**
 * Audio Pipeline Interfaces & Contracts
 * Milestone 3 — Audio Streaming Engine
 */

export interface AudioSourceDescriptor {
  sourceType: 'file' | 'url' | 'stream';
  uri: string;
  bitrateKbps?: number;
  seekPositionMs?: number;
  headers?: Record<string, string>;
  storageBackend?: string;
  storageKey?: string;
  expiresAtMs?: number;
  hotCacheEntryId?: string;
  codec?: string;
  container?: string;
  sampleRateHz?: number;
  channels?: number;
  sessionType?: 'personal' | 'jam';
  allowAudioCopy?: boolean;
}

export interface AudioStreamingDiagnosticsSummary {
  supportsReadrateInitialBurst: boolean;
  readrateInitialBurstSec: number;
  allowAudioCopyEnabled: boolean;
  personalIdleGraceMs: number;
  spawnCount: number;
  avgSpawnDurationMs: number;
  maxSpawnDurationMs: number;
  initSegmentCount: number;
  avgFfmpegStartupMs: number;
  maxFfmpegStartupMs: number;
  fragmentCount: number;
  avgFragmentIntervalMs: number;
  p95FragmentIntervalMs: number;
  maxFragmentIntervalMs: number;
  abnormalExitCount: number;
  graceReapedCount: number;
  avgCleanupDurationMs: number;
  maxCleanupDurationMs: number;
  audioCopyStreamsCount: number;
  transcodedStreamsCount: number;
}

export interface AudioStreamState {
  roomId: string;
  isPlaying: boolean;
  codec: string;
  bitrateKbps: number;
  startedAt: number | null;
  hasInitSegment: boolean;
  listenerCount: number;
  streamGeneration: number;
}

export interface CachedInitSegment {
  streamGeneration: number;
  buffer: Buffer;
  createdAt: number;
}

export interface IAudioService {
  /** Starts an FFmpeg streaming process for the room */
  startStream(
    roomId: string,
    source: AudioSourceDescriptor,
    onTrackEnd: () => void,
    onTrackStart?: () => void,
  ): Promise<void>;

  /** Stops playback and terminates FFmpeg immediately */
  stopStream(roomId: string): void;

  /** Temporarily pauses stream broadcast to listeners */
  pauseStream(roomId: string): void;

  /** Resumes stream broadcast to listeners */
  resumeStream(roomId: string): void;

  /** Registers a binary audio callback for a room listener */
  addListener(roomId: string, listenerId: string, callback: (chunk: Buffer) => void): void;

  /** Removes a registered listener */
  removeListener(roomId: string, listenerId: string): void;

  /** Marks a listener as needing resynchronization */
  unsyncListener(roomId: string, listenerId: string): void;

  /** Marks a listener as synchronized */
  syncListener(roomId: string, listenerId: string): void;

  /** Sends the cached init segment to the listener; returns true if synced */
  resyncListener(roomId: string, listenerId: string): boolean;

  /** Retrieves the cached fMP4 init segment (ftyp + moov) */
  getInitSegment(roomId: string): Buffer | null;

  /** Gets active room streaming diagnostic info */
  getStreamState(roomId: string): AudioStreamState | null;

  /** Destroys all audio state, listeners, and processes for a closed room */
  destroyRoom(roomId: string): void;

  /** Returns current count of actively encoding rooms */
  getActiveEncoderCount(): number;

  /** Explicitly classifies a room/session as personal or jam */
  markSessionType?(roomId: string, sessionType: 'personal' | 'jam'): void;

  /** Returns bounded rolling audio pipeline diagnostics */
  getStreamingDiagnosticsSummary?(): AudioStreamingDiagnosticsSummary;
}
