/**
 * WebSocket Protocol & Binary Framing Types
 * Coordinator Owned & Frozen (Pre-Delegation)
 */

export const PROTOCOL_VERSION = 0x01;

export enum WsOpCode {
  AuthHandshake = 0x00,
  Audio = 0x01,
  Chat = 0x02,
  System = 0x03,
  Heartbeat = 0x04,
  Resync = 0x05,
  ListenerStatus = 0x06,
  Reaction = 0x07,
  PingMeasure = 0x08,
  ResyncWait = 0x09,
}

export enum AudioFrameFlags {
  None = 0x00,
  IsInitSegment = 0x01,
  IsMediaFragment = 0x02,
  Discontinuity = 0x04,
}

export enum WsCloseCode {
  Normal = 1000,
  Unauthorized = 4001,
  ProtocolError = 4002,
  HeartbeatTimeout = 4003,
  RoomNotFound = 4004,
  Banned = 4005,
  DuplicateSession = 4006,
  JoinedOtherRoom = 4007,
  BufferOverflow = 4008,
  MessageTooBig = 4009,
}

export enum WsEvent {
  RoomJoined = 'room:joined',
  RoomEnded = 'room:ended',
  MemberRemoved = 'room:member_removed',
  MembersUpdated = 'room:members_updated',
  PlaybackState = 'room:playback_state',
  StreamReady = 'room:stream_ready',
  QueueUpdated = 'room:queue_updated',
  HostDisconnected = 'room:host_disconnected',
  HostReconnected = 'room:host_reconnected',
  HostChanged = 'room:host_changed',
  UserJoined = 'room:user_joined',
  UserLeft = 'room:user_left',
  ResyncRequired = 'room:resync_required',
  JoinRequestPending = 'room:join_request_pending',
  JoinRequestResolved = 'room:join_request_resolved',
  Error = 'room:error',
}

export interface DecodedAudioFrame {
  version: number;
  opCode: number;
  flags: number;
  isInitSegment: boolean;
  isMediaFragment: boolean;
  isDiscontinuity: boolean;
  roomId: string;
  streamGeneration: number;
  sequenceNumber: number;
  payloadLength: number;
  payload: Uint8Array;
}

export interface ControlMessagePayload<T = unknown> {
  event: WsEvent | string;
  data?: T;
}

export interface ChatMessagePayload {
  message: string;
  senderId?: string;
  senderName?: string;
  timestamp?: string;
}

export interface ListenerStatusPayload {
  listening: boolean;
}

export interface ReactionPayload {
  emoji: string;
  senderId?: string;
}

export type PlaybackTransitionReason =
  | 'paused'
  | 'resumed'
  | 'ended'
  | 'stopped'
  | 'track_change'
  | 'error'
  | 'reconnect'
  | 'resync';

export interface JamTrackSummary {
  id?: string;
  title: string;
  artist?: string;
  artistName?: string;
  album?: string | null;
  albumTitle?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  externalProvider?: string | null;
  externalId?: string | null;
}

export type JamTransitionPhase =
  | 'announcing'
  | 'resolving'
  | 'preparing'
  | 'ready'
  | 'scheduled'
  | 'playing'
  | 'failed'
  | 'superseded'
  | 'cancelled';

export interface JamTransitionDiagnosticsDto {
  transitionId: string;
  roomId: string;
  generation: number;
  revision: number;
  reason: string;
  createdAtServerMs: number;
  announcementBroadcastAtMs?: number;
  announcementLatencyMs?: number;
  sourceResolutionStartedAtMs?: number;
  sourceResolutionCompletedAtMs?: number;
  sourceResolutionMs?: number;
  ffmpegSpawnedAtMs?: number;
  ffmpegStartupMs?: number;
  firstFrameAtMs?: number;
  firstFrameMs?: number;
  readyAtServerMs?: number;
  scheduledStartAtServerMs?: number;
  leadTimeMs?: number;
  requiredUserIds: string[];
  readyUserIds: string[];
  clientReadyAtMs: Record<string, number>;
  phase: JamTransitionPhase;
  timedOutUserIds?: string[];
  error?: string;
}

export interface PlaybackStateEventPayload {
  roomId: string;
  jamId?: string;
  sessionId?: string;
  revision?: number;
  streamGeneration: number;
  trackId?: string | null;
  track?: JamTrackSummary | null;
  sourceId?: string;
  title?: string;
  artist?: string;
  album?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  isPlaying: boolean;
  status?: 'idle' | 'loading' | 'resolving' | 'buffering' | 'playing' | 'paused' | 'ended' | 'stopped' | 'error';
  state?: 'idle' | 'loading' | 'resolving' | 'buffering' | 'playing' | 'paused' | 'ended' | 'stopped' | 'error';
  reason?: PlaybackTransitionReason | string;
  startedAt?: string | null;
  basePositionMs?: number;
  positionMs?: number;
  playbackRate?: number;
  updatedByUserId?: string | null;
  previousTrackCount?: number;
  serverTimestampMs?: number;
  transitionId?: string | null;
  transitionPhase?: JamTransitionPhase | null;
  startAtServerMs?: number | null;
  requiredUserIds?: string[];
  readyUserIds?: string[];
  timedOutUserIds?: string[];
  diagnostics?: JamTransitionDiagnosticsDto | null;
  isPersonal?: boolean;
  error?: string;
}

export interface PingMeasurePayload {
  seq?: number;
  timestamp?: number;
  clientSentAt?: number;
  serverTimestampMs?: number;
}

/**
 * Contract boundary between Worker 3 (Realtime Transport)
 * and Worker 2 (Audio Engine)
 */
export interface IAudioFrameConsumer {
  pushAudioFrame(frame: DecodedAudioFrame): void;
  handleDiscontinuity(streamGeneration: number): void;
  resetStream(streamGeneration: number): void;
}
