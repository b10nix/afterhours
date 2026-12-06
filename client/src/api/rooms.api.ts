/**
 * Rooms REST API Client
 * Worker 3 Owned: Rooms & Realtime Transport
 */

import { apiClient } from './client';
import {
  CreateRoomDto,
  JamStateSnapshotDto,
  JoinRequestStatusSnapshotDto,
  JoinTwinResultDto,
  PendingJoinTwinResponseDto,
  PlaybackPlayDto,
  RoomDto,
  RoomJoinRequestDto,
  RoomPlaybackDto,
  TransferHostDto,
  TwinCodeTheme,
} from '../types/api.types';

export function isPendingJoinTwinResponse(
  result: JoinTwinResultDto | null | undefined,
): result is PendingJoinTwinResponseDto {
  return Boolean(result && typeof result === 'object' && 'joinStatus' in result && result.joinStatus === 'pending_approval');
}

export const roomsApi = {
  /**
   * Fetch active rooms, optionally filtered by privacy status
   */
  async getActiveRooms(isPrivate?: boolean): Promise<RoomDto[]> {
    const query = isPrivate !== undefined ? `?isPrivate=${isPrivate}` : '';
    return apiClient.get<RoomDto[]>(`/rooms${query}`);
  },

  /**
   * Fetch room details by UUID
   */
  async getRoomById(id: string): Promise<RoomDto> {
    return apiClient.get<RoomDto>(`/rooms/${id}`);
  },

  /**
   * Fetch current user's active listening room
   */
  async getUserActiveRoom(): Promise<RoomDto | null> {
    return apiClient.get<RoomDto | null>('/rooms/user/active');
  },

  /**
   * Create a new listening room
   */
  async createRoom(dto: CreateRoomDto): Promise<RoomDto> {
    return apiClient.post<RoomDto>('/rooms', dto);
  },

  /**
   * Join a private Twin by invite code or phrase
   */
  async joinByInvite(inviteCode: string): Promise<JoinTwinResultDto> {
    return apiClient.post<JoinTwinResultDto>('/rooms/join', { inviteCode });
  },

  /**
   * Join or reconnect to an active Twin
   */
  async joinRoom(id: string, inviteCode?: string): Promise<JoinTwinResultDto> {
    return apiClient.post<JoinTwinResultDto>(`/rooms/${id}/join`, inviteCode ? { inviteCode } : {});
  },

  /**
   * Poll requester's own custom-phrase join request status
   */
  async getMyJoinRequestStatus(requestId: string): Promise<JoinRequestStatusSnapshotDto> {
    return apiClient.get<JoinRequestStatusSnapshotDto>(`/rooms/join-requests/${requestId}`);
  },

  /**
   * List pending custom-phrase join requests (Host only)
   */
  async getJoinRequests(roomId: string): Promise<RoomJoinRequestDto[]> {
    return apiClient.get<RoomJoinRequestDto[]>(`/rooms/${roomId}/join-requests`);
  },

  /**
   * Approve a pending custom-phrase join request (Host only)
   */
  async approveJoinRequest(roomId: string, requestId: string): Promise<RoomJoinRequestDto> {
    return apiClient.post<RoomJoinRequestDto>(`/rooms/${roomId}/join-requests/${requestId}/approve`);
  },

  /**
   * Decline a pending custom-phrase join request (Host only)
   */
  async rejectJoinRequest(roomId: string, requestId: string): Promise<RoomJoinRequestDto> {
    return apiClient.post<RoomJoinRequestDto>(`/rooms/${roomId}/join-requests/${requestId}/reject`);
  },

  /**
   * Regenerate Twin invite phrase/code and reset expiration (host only)
   */
  async regenerateInvite(
    id: string,
    inviteTtlSec?: number,
    options?: { codeTheme?: TwinCodeTheme; customCode?: string },
  ): Promise<RoomDto> {
    const body: Record<string, unknown> = {};
    if (inviteTtlSec) body.inviteTtlSec = inviteTtlSec;
    if (options?.codeTheme) body.codeTheme = options.codeTheme;
    if (options?.customCode) body.customCode = options.customCode;
    return apiClient.post<RoomDto>(`/rooms/${id}/invite/regenerate`, body);
  },

  /**
   * Remove a guest participant from the Jam (host only)
   */
  async removeMember(id: string, targetUserId: string): Promise<RoomDto> {
    return apiClient.delete<RoomDto>(`/rooms/${id}/members/${targetUserId}`);
  },

  /**
   * Leave listening room cleanly (only current member)
   */
  async leaveRoom(id: string): Promise<{ left: boolean; roomId: string }> {
    return apiClient.post<{ left: boolean; roomId: string }>(`/rooms/${id}/leave`);
  },

  /**
   * Transfer host role to another room member
   */
  async transferHost(id: string, targetUserId: string): Promise<RoomDto> {
    const body: TransferHostDto = { targetUserId };
    return apiClient.post<RoomDto>(`/rooms/${id}/transfer-host`, body);
  },

  /**
   * Atomically reclaim host role by room owner
   */
  async reclaimHost(id: string): Promise<RoomDto> {
    return apiClient.post<RoomDto>(`/rooms/${id}/reclaim-host`);
  },

  /**
   * Close and delete room (owner only)
   */
  async closeRoom(id: string): Promise<RoomDto> {
    return apiClient.delete<RoomDto>(`/rooms/${id}`);
  },

  /**
   * Fetch authoritative Jam playback and queue snapshot
   */
  async getJamState(id: string): Promise<JamStateSnapshotDto> {
    return apiClient.get<JamStateSnapshotDto>(`/rooms/${id}/state`);
  },

  /**
   * Start audio playback with allowed source or trackId
   */
  async startPlayback(id: string, dto: PlaybackPlayDto): Promise<RoomPlaybackDto> {
    return apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/play`, dto);
  },

  /**
   * Pause stream playback authoritatively
   */
  async pausePlayback(id: string, expectedRevision?: number): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/pause`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/pause`);
  },

  /**
   * Resume paused stream playback
   */
  async resumePlayback(id: string, expectedRevision?: number): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/resume`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/resume`);
  },

  /**
   * Seek stream playback in room
   */
  async seekPlayback(
    id: string,
    positionMs: number,
    expectedRevision?: number,
  ): Promise<RoomPlaybackDto> {
    return apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/seek`, {
      positionMs,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    });
  },

  /**
   * Atomically skip to next track in Jam queue
   */
  async skipPlayback(id: string, expectedRevision?: number): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/skip`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/skip`);
  },

  /**
   * Atomically return to previous track in Jam
   */
  async previousPlayback(id: string, expectedRevision?: number): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/previous`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/previous`);
  },

  /**
   * Atomically dequeue and play a specific queue item
   */
  async playQueueItem(
    id: string,
    itemId: string,
    expectedRevision?: number,
  ): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/queue/${itemId}/play`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/queue/${itemId}/play`);
  },

  /**
   * Stop audio playback
   */
  async stopPlayback(id: string, expectedRevision?: number): Promise<RoomPlaybackDto> {
    return expectedRevision !== undefined
      ? apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/stop`, { expectedRevision })
      : apiClient.post<RoomPlaybackDto>(`/rooms/${id}/playback/stop`);
  },
};
