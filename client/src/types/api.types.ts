/**
 * API Contract Interfaces & DTOs
 * Coordinator Owned & Frozen (Pre-Delegation)
 */

export interface SafeProfileDto {
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  favoriteGenres: string[];
  isPublic: boolean;
  currentlyListeningVisibility: 'public' | 'followers' | 'private';
}

export interface SafeUserDto {
  id: string;
  globalRole: 'user' | 'admin';
  status: 'active' | 'suspended';
  profile: SafeProfileDto;
  createdAt: string;
}

export interface AuthResponseDto {
  accessToken: string;
  expiresInSec: number;
  user: SafeUserDto;
}

export interface WsTicketDto {
  ticket: string; // 64-character lowercase hex token
  expiresInSec: number; // 60 seconds
  expiresAt: string; // ISO 8601 date string
}

export interface RoomHandoffQueueItemDto {
  trackId?: string;
  provider?: string;
  externalId?: string;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  durationMs?: number;
}

export interface RoomHandoffDto {
  transferPersonalPlayback?: boolean;
  deferPersonalStop?: boolean;
  trackId?: string;
  provider?: string;
  externalId?: string;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  durationMs?: number;
  positionMs?: number;
  isPlaying?: boolean;
  queue?: RoomHandoffQueueItemDto[];
}

export type TwinCodeTheme = 'mixed' | 'romantic' | 'cosmic' | 'late_night' | 'warm_memory';

export interface CreateRoomDto {
  title?: string;
  isPrivate?: boolean;
  maxMembers?: number;
  inviteTtlSec?: number;
  emptyTimeoutSec?: number;
  hostGraceSec?: number;
  handoff?: RoomHandoffDto;
  codeTheme?: TwinCodeTheme;
  customCode?: string;
}

export interface TransferHostDto {
  targetUserId: string;
}

export interface PlaybackPlayDto {
  sourceId?: string;
  trackId?: string;
  provider?: string;
  externalId?: string;
  seekPositionMs?: number;
  title?: string;
  artistName?: string;
  albumTitle?: string;
  coverUrl?: string;
  durationMs?: number;
  expectedRevision?: number;
}

export type CatalogProviderStatus = 'available' | 'disabled' | 'unavailable';

export interface CatalogSearchMetaDto {
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
}

export interface CatalogPagedResponseDto<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  providerStatus: CatalogProviderStatus;
  availabilityReason?: string;
}

export interface CatalogArtistCreditDto {
  id?: string | null;
  providerArtistId?: string | null;
  name: string;
  role: string;
}

export interface ArtistDto {
  id: string;
  provider?: string | null;
  providerArtistId?: string | null;
  name: string;
  nameNormalized: string;
  bio: string | null;
  artworkUrl: string | null;
  externalUrl?: string | null;
  verified?: boolean;
  fanCount?: number | null;
  albumCount?: number | null;
  availabilityState?: string;
  createdAt: string;
  tracks?: TrackDto[];
  topTracks?: TrackDto[];
  topTracksTotal?: number;
  topTracksHasMore?: boolean;
  albums?: AlbumDto[];
  singlesAndEps?: AlbumDto[];
  compilations?: AlbumDto[];
  allAlbums?: AlbumDto[];
  albumsHasMore?: boolean;
  providerStatus?: CatalogProviderStatus;
  availabilityReason?: string;
  isCachedFallback?: boolean;
  cachedAt?: string;
}

export interface AlbumDto {
  id: string;
  provider?: string | null;
  providerAlbumId?: string | null;
  title: string;
  titleNormalized: string;
  artistId: string | null;
  artist?: ArtistDto | null;
  artists?: CatalogArtistCreditDto[];
  albumType?: 'album' | 'single' | 'ep' | 'compilation' | 'unknown' | string;
  releaseDate?: string | null;
  coverUrl: string | null;
  releaseYear: number | null;
  trackCount: number;
  explicit?: boolean | null;
  externalUrl?: string | null;
  availabilityState?: string;
  createdAt: string;
  tracks?: TrackDto[];
  providerStatus?: CatalogProviderStatus;
  availabilityReason?: string;
  isCachedFallback?: boolean;
  cachedAt?: string;
}

export interface GenreDto {
  id: string;
  name: string;
  nameNormalized: string;
}

export type LyricsFormat = 'enhanced' | 'standard' | 'plain' | 'unavailable';

export type LyricsLookupStatus = 'found' | 'unavailable' | 'ambiguous' | 'error';

export interface LyricsWordSegmentDto {
  id?: string;
  text: string;
  timeMs?: number;
  timeSec?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  leadingSpace?: boolean | string;
  trailingSpace?: boolean | string;
}

export interface LyricsLineSegmentDto {
  text: string;
  timeMs?: number;
  timeSec?: number;
  endTimeMs?: number;
  words?: LyricsWordSegmentDto[];
}

export interface LyricsAvailabilitySummaryDto {
  trackId: string;
  format: LyricsFormat;
  available: boolean;
  cached: boolean;
}

export interface TrackDto {
  id: string;
  canonicalTrackId?: string;
  title: string;
  durationMs: number;
  artistName: string | null;
  albumTitle: string | null;
  coverUrl: string | null;
  artworkUrl?: string | null;
  filePath?: string;
  provider?: string | null;
  externalProvider?: string | null;
  externalId?: string | null;
  providerTrackId?: string | null;
  trackNumber?: number | null;
  trackPosition?: number | null;
  discNumber?: number | null;
  explicit?: boolean | null;
  isPlayable?: boolean;
  isPreviewOnly?: boolean;
  preferredTrackId?: string | null;
  preferredProvider?: string | null;
  preferredExternalId?: string | null;
  artistCredits?: CatalogArtistCreditDto[];
  lyricsFormat?: LyricsFormat | null;
  genreId: string | null;
  artistId: string | null;
  albumId: string | null;
  artist?: ArtistDto;
  album?: AlbumDto;
  genre?: GenreDto;
  createdAt?: string;
}

export interface RoomQueueItemDto {
  id: string;
  roomId: string;
  trackId: string;
  position: number;
  origin?: 'manual' | 'smart';
  smartReason?: string | null;
  addedById: string | null;
  createdAt: string;
  track?: TrackDto;
  addedBy?: SafeUserDto;
}

export interface PlaylistDto {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  isPublic: boolean;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
  user?: SafeUserDto;
  items?: PlaylistItemDto[];
}

export interface PlaylistItemDto {
  id: string;
  playlistId: string;
  trackId: string | null;
  position: number;
  titleOverride?: string | null;
  artistOverride?: string | null;
  isAvailable?: boolean;
  addedAt: string;
  track?: TrackDto | null;
}

export interface LyricsDto {
  trackId: string;
  plainLyrics: string | null;
  syncedLyrics: string | null;
  isSynced: boolean;
  provider: string;
  providerTrackId?: string | null;
  format?: LyricsFormat;
  status?: LyricsLookupStatus;
  language?: string | null;
  instrumental?: boolean;
  title?: string | null;
  artist?: string | null;
  durationMs?: number | null;
  segments?: LyricsLineSegmentDto[];
  tags?: {
    ti?: string;
    ar?: string;
    al?: string;
    by?: string;
    offsetMs?: number;
  };
  matchScore?: number;
  matchSource?: string;
  isAdminOverride?: boolean;
  updatedAt?: string;
  cache?: {
    hit: boolean;
    source: 'db' | 'redis' | 'memory' | 'provider' | 'none';
  };
  errorMessage?: string;
}

export interface VaultTrackItemDto {
  filename: string;
  sizeBytes: number;
  format: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  isImported: boolean;
  trackId?: string;
}

export interface ExternalTrackDto {
  id: string; // e.g. "youtube:dQw4w9WgXcQ"
  canonicalTrackId?: string;
  provider: string; // e.g. "youtube" (plus legacy "audius" for saved history)
  externalId: string;
  title: string;
  artistName: string | null;
  artistId?: string;
  albumTitle?: string | null;
  albumId?: string;
  durationMs: number;
  artworkUrl?: string | null;
  releaseDate?: string;
  metadataSource?: string | null;
  metadataConfidence?: number;
  sourceAttribution: string; // e.g. "YouTube"
  sourceProviders?: string[];
  isOfficialArtist?: boolean;
  isVerified?: boolean;
  views?: number;
  isPlayable: boolean;
  isAvailable: boolean;
  isPreviewOnly?: boolean;
  metadataAvailable?: boolean;
  hasFullTrackPlayback?: boolean;
  hasPreviewOnlyPlayback?: boolean;
  playbackVerified?: boolean;
  uploaderName?: string;
  playbackCapabilities?: {
    streamType: string;
    seekable: boolean;
  };
}

export interface ExternalPlaylistDto {
  id: string;
  provider: string;
  externalId: string;
  title: string;
  channelName: string;
  artworkUrl?: string;
  trackCount?: number;
  sourceAttribution: string;
}

export interface CatalogSearchResultDto {
  query: string;
  tracks: TrackDto[];
  externalTracks?: ExternalTrackDto[];
  externalPlaylists?: ExternalPlaylistDto[];
  continuation?: string;
  artists: ArtistDto[];
  albums: AlbumDto[];
  artistsMeta?: CatalogSearchMetaDto;
  albumsMeta?: CatalogSearchMetaDto;
  rooms: RoomDto[];
  playlists: PlaylistDto[];
  providerTelemetry?: Array<{
    provider: string;
    enabled: boolean;
    status: string;
    durationMs: number;
    rawCount: number;
    normalizedCount: number;
    deduplicatedCount: number;
    finalCount: number;
    omittedReason?: string;
  }>;
}

export interface RoomPlaybackDto {
  roomId: string;
  trackId: string | null;
  track?: TrackDto | null;
  isPlaying: boolean;
  status?: 'idle' | 'loading' | 'playing' | 'paused' | 'stopped' | 'ended' | 'error';
  basePositionMs: number;
  startedAt: string | null;
  playbackRate: number;
  streamGeneration: number;
  revision?: number;
  updatedByUserId?: string | null;
  version: number;
  updatedAt: string;
}

import type { JamTransitionDiagnosticsDto, JamTransitionPhase } from './ws.types';

export interface JamStateSnapshotDto {
  jamId: string;
  roomId: string;
  sessionId: string;
  revision: number;
  streamGeneration: number;
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'stopped' | 'ended' | 'error';
  state?: string;
  isPlaying: boolean;
  trackId: string | null;
  track: {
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
  } | null;
  title?: string;
  artist?: string;
  album?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  basePositionMs: number;
  positionMs: number;
  startedAt: string | null;
  playbackRate: number;
  updatedByUserId: string | null;
  previousTrackCount: number;
  serverTimestampMs: number;
  transitionId?: string | null;
  transitionPhase?: JamTransitionPhase | null;
  startAtServerMs?: number | null;
  requiredUserIds?: string[];
  readyUserIds?: string[];
  timedOutUserIds?: string[];
  diagnostics?: JamTransitionDiagnosticsDto | null;
  queue?: RoomQueueItemDto[];
  smartQueueEnabled?: boolean;
}

export interface RoomMemberDto {
  id: string;
  roomId: string;
  userId: string;
  user?: SafeUserDto;
  role: 'owner' | 'host' | 'listener';
  optInHandover: boolean;
  joinedAt: string;
  lastSeenAt: string;
}

export interface RoomDto {
  id: string;
  ownerId: string;
  owner?: SafeUserDto;
  hostId: string | null;
  host?: SafeUserDto | null;
  title: string;
  inviteCode: string;
  isCustomInvite?: boolean;
  inviteUrl?: string | null;
  inviteUrlError?: string | null;
  inviteExpiresAt?: string | null;
  isPrivate: boolean;
  maxMembers: number;
  status: 'active' | 'idle' | 'closed';
  emptyTimeoutSec: number;
  hostGraceSec: number;
  hostDisconnectedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  members?: RoomMemberDto[];
  playback?: RoomPlaybackDto;
  handoffResult?: {
    status: 'playing' | 'paused' | 'idle' | 'failed';
    basePositionMs?: number;
    error?: string;
  };
}

export interface PendingJoinTwinResponseDto {
  joinStatus: 'pending_approval';
  requestId: string;
  roomId: string;
  expiresAt: string;
}

export type JoinTwinResultDto = RoomDto | PendingJoinTwinResponseDto;

export interface RoomJoinRequestDto {
  id: string;
  roomId: string;
  requesterUserId: string;
  requester?: SafeUserDto;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
  expiresAt: string;
  createdAt: string;
}

export interface JoinRequestStatusSnapshotDto {
  requestId: string;
  roomId: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
  expiresAt: string;
  room?: RoomDto;
}

export type ListeningHistorySourceMode = 'personal' | 'twin';

export interface ListeningHistoryItemDto {
  id: string;
  trackId: string;
  canonicalTrackId?: string | null;
  title: string;
  artistName: string | null;
  albumTitle: string | null;
  coverUrl: string | null;
  durationMs: number;
  provider?: string | null;
  externalId?: string | null;
  sourceMode: ListeningHistorySourceMode;
  roomId?: string | null;
  playedAt: string;
  isPlayable?: boolean;
}

export interface ListeningHistoryResponseDto {
  items: ListeningHistoryItemDto[];
  total: number;
}

export interface ConfirmPlaybackHistoryPayload {
  mode: ListeningHistorySourceMode;
  streamGeneration: number;
  trackId?: string;
  roomId?: string;
}

export interface ConfirmPlaybackHistoryResult {
  recorded: boolean;
  item: ListeningHistoryItemDto | null;
}

export interface ApiErrorResponse {
  statusCode: number;
  message: string | string[];
  error?: string;
}
