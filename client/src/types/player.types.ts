/**
 * Player State & Playback Contracts
 * Coordinator Owned & Frozen (Pre-Delegation)
 */

export type PlaybackState =
  | 'idle'
  | 'resolving'
  | 'loading'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'stopped'
  | 'reconnecting'
  | 'resynchronizing'
  | 'error';

export type AudioEngineType =
  | 'mse'
  | 'mms'
  | 'direct'
  | 'native-experimental'
  | 'unsupported';

export interface AudioMetadata {
  id?: string;
  trackId?: string;
  canonicalTrackId?: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  durationSec?: number;
  isLiveStream?: boolean;
  provider?: string;
  externalId?: string;
}

export interface PlayerTelemetry {
  bufferedEndSec: number;
  bufferedRanges?: Array<[number, number]>;
  currentPlayheadSec: number;
  driftSec: number;
  bufferHealthRatio: number;
  activeGeneration: number;
  engineType: AudioEngineType;
  measuredDriftMs?: number;
  expectedPositionSec?: number;
  startupSkewMs?: number;
  clockOffsetMs?: number;
  rttMs?: number;
  driftCorrectionCount?: number;
  lastDriftAction?: 'none' | 'rate_nudge' | 'seek' | 'resync';
  transitionLatencyMs?: number;
  underrunCount?: number;
  totalBufferingMs?: number;
  longestStallMs?: number;
  unexpectedRegressionCount?: number;
  lastFragmentIntervalMs?: number;
  rateNudgeCount?: number;
  seekCorrectionCount?: number;
  resyncCount?: number;
  bufferedAheadSec?: number;
}

export interface QueueItem {
  id: string;
  canonicalTrackId?: string;
  queueItemId?: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  durationSec?: number;
  durationMs?: number;
  provider?: string;
  externalId?: string;
  isPlayable?: boolean;
  addedByUserId?: string;
  addedByName?: string;
  addedByAvatarUrl?: string;
  origin?: 'manual' | 'smart';
  smartReason?: string | null;
}
