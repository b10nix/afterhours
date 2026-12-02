/**
 * Room Realtime & Presence State Store (Zustand)
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import { create } from 'zustand';
import {
  ChatMessagePayload,
  PlaybackStateEventPayload,
  RoomDto,
  RoomMemberDto,
} from '../types';
import { WsConnectionStatus } from '../realtime/ws-client';
import { useAuthStore } from './auth.store';

export interface ChatMessageItem {
  id: string;
  userId?: string;
  senderName?: string;
  message: string;
  timestamp: string;
  isSystem?: boolean;
}

interface RoomState {
  room: RoomDto | null;
  members: RoomMemberDto[];
  onlineUserIds: string[];
  listenerCount: number;
  chatMessages: ChatMessageItem[];
  playbackState: PlaybackStateEventPayload | null;
  lastRevision: number;
  lastQueueRevision: number;
  clockOffsetMs: number;
  rttMs: number;
  connectionStatus: WsConnectionStatus;
  wsAuthJoined: boolean;
  isLoading: boolean;
  error: string | null;
  isJoined: boolean;

  // Computed state getters
  isHost: boolean;
  isOwner: boolean;

  // Actions
  setRoom: (room: RoomDto | null) => void;
  setJoined: (isJoined: boolean) => void;
  setWsAuthJoined: (wsAuthJoined: boolean) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setConnectionStatus: (status: WsConnectionStatus) => void;
  setMembers: (members: RoomMemberDto[]) => void;
  setListenerCount: (count: number) => void;
  setClockSync: (clockOffsetMs: number, rttMs: number) => void;
  setPlaybackState: (
    state: PlaybackStateEventPayload,
    options?: { force?: boolean },
  ) => boolean;
  acceptQueueRevision: (revision?: number, force?: boolean) => boolean;
  addChatMessage: (msg: ChatMessagePayload) => void;
  addSystemMessage: (text: string) => void;
  handleUserJoined: (userId: string) => void;
  handleUserLeft: (userId: string) => void;
  handleHostChanged: (newHostId: string) => void;
  handleHostDisconnected: (hostId: string) => void;
  handleHostReconnected: (userId: string) => void;
  reset: () => void;
}

const initialRoomState = {
  room: null,
  members: [],
  onlineUserIds: [],
  listenerCount: 0,
  chatMessages: [],
  playbackState: null,
  lastRevision: 0,
  lastQueueRevision: 0,
  clockOffsetMs: 0,
  rttMs: 0,
  connectionStatus: 'disconnected' as WsConnectionStatus,
  wsAuthJoined: false,
  isLoading: false,
  error: null,
  isJoined: false,
  isHost: false,
  isOwner: false,
};

export const useRoomStore = create<RoomState>((set, get) => ({
  ...initialRoomState,

  setJoined: (isJoined: boolean) => set({ isJoined }),
  setWsAuthJoined: (wsAuthJoined: boolean) => set({ wsAuthJoined }),

  setRoom: (room: RoomDto | null) => {
    const prev = get();
    const user = useAuthStore.getState().user;
    const currentUserId = user?.id;
    const isOwner = Boolean(room && currentUserId && room.ownerId === currentUserId);
    const isHost = Boolean(
      room &&
        currentUserId &&
        (room.hostId === currentUserId || (!room.hostId && room.ownerId === currentUserId)),
    );
    const isDifferentRoom = Boolean(room && prev.room && room.id !== prev.room.id) || !room;
    const incomingRev = room?.playback?.revision;
    const canApplyPlayback =
      Boolean(room?.playback) &&
      (isDifferentRoom ||
        prev.lastRevision === 0 ||
        (typeof incomingRev === 'number' && incomingRev >= prev.lastRevision));

    set({
      room,
      isOwner,
      isHost,
      isJoined: room ? prev.isJoined : false,
      wsAuthJoined: isDifferentRoom ? false : prev.wsAuthJoined,
      members: room?.members || (isDifferentRoom ? [] : prev.members),
      listenerCount: room?.members?.length || (isDifferentRoom ? 0 : prev.listenerCount),
      lastRevision: isDifferentRoom
        ? incomingRev ?? 0
        : typeof incomingRev === 'number' && incomingRev > prev.lastRevision
          ? incomingRev
          : prev.lastRevision,
      lastQueueRevision: isDifferentRoom ? 0 : prev.lastQueueRevision,
      playbackState:
        canApplyPlayback && room?.playback
          ? {
              roomId: room.id,
              jamId: room.id,
              revision: room.playback.revision,
              streamGeneration: room.playback.streamGeneration,
              trackId: room.playback.trackId ?? undefined,
              isPlaying: room.playback.isPlaying,
              status: room.playback.status,
              title: room.playback.track?.title ?? undefined,
              artist:
                room.playback.track?.artistName ??
                room.playback.track?.artist?.name ??
                undefined,
              album:
                room.playback.track?.albumTitle ??
                room.playback.track?.album?.title ??
                undefined,
              coverUrl: room.playback.track?.coverUrl ?? undefined,
              durationMs: room.playback.track?.durationMs ?? undefined,
              track: room.playback.track
                ? {
                    id: room.playback.track.id,
                    title: room.playback.track.title,
                    artist:
                      room.playback.track.artistName ??
                      room.playback.track.artist?.name ??
                      undefined,
                    artistName:
                      room.playback.track.artistName ??
                      room.playback.track.artist?.name ??
                      undefined,
                    album:
                      room.playback.track.albumTitle ??
                      room.playback.track.album?.title ??
                      null,
                    albumTitle:
                      room.playback.track.albumTitle ??
                      room.playback.track.album?.title ??
                      null,
                    coverUrl: room.playback.track.coverUrl ?? null,
                    durationMs: room.playback.track.durationMs ?? null,
                    externalProvider: room.playback.track.externalProvider ?? null,
                    externalId: room.playback.track.externalId ?? null,
                  }
                : undefined,
              basePositionMs: room.playback.basePositionMs,
              startedAt: room.playback.startedAt ?? undefined,
              playbackRate: room.playback.playbackRate,
              updatedByUserId: room.playback.updatedByUserId,
            }
          : isDifferentRoom
            ? null
            : prev.playbackState,
    });
  },

  setLoading: (isLoading: boolean) => set({ isLoading }),

  setError: (error: string | null) => set({ error }),

  setConnectionStatus: (connectionStatus: WsConnectionStatus) => set({ connectionStatus }),

  setMembers: (members: RoomMemberDto[]) => {
    const currentUserId = useAuthStore.getState().user?.id;
    const room = get().room;
    const isOwner = Boolean(room && currentUserId && room.ownerId === currentUserId);
    const isHost = Boolean(room && currentUserId && room.hostId === currentUserId);

    set({
      members,
      isOwner,
      isHost,
    });
  },

  setListenerCount: (listenerCount: number) => set({ listenerCount }),

  setClockSync: (clockOffsetMs: number, rttMs: number) => {
    set({ clockOffsetMs, rttMs });
  },

  setPlaybackState: (
    state: PlaybackStateEventPayload,
    options?: { force?: boolean },
  ): boolean => {
    const prev = get();
    const force = Boolean(options?.force);
    const incomingRev = typeof state.revision === 'number' ? state.revision : undefined;
    const incomingGen =
      typeof state.streamGeneration === 'number' ? state.streamGeneration : undefined;
    const prevGen =
      typeof prev.playbackState?.streamGeneration === 'number'
        ? prev.playbackState.streamGeneration
        : undefined;
    const isSameRoom = !prev.playbackState?.roomId || prev.playbackState.roomId === state.roomId;

    if (!force && isSameRoom) {
      // Reject strictly older stream generations on the same room
      if (incomingGen !== undefined && prevGen !== undefined && prevGen > 0 && incomingGen < prevGen) {
        return false;
      }

      // Reject strictly older revisions on the same room
      if (incomingRev !== undefined && prev.lastRevision > 0 && incomingRev < prev.lastRevision) {
        return false;
      }

      // Reject unexplained backward position jumps on the same active track & generation
      const isIntentionalBackward =
        state.reason === 'seek' ||
        state.reason === 'restart' ||
        state.reason === 'resync' ||
        state.reason === 'track_change';
      if (
        !isIntentionalBackward &&
        prev.playbackState?.isPlaying &&
        state.isPlaying &&
        prev.playbackState?.trackId &&
        state.trackId === prev.playbackState.trackId &&
        incomingGen !== undefined &&
        prevGen !== undefined &&
        incomingGen === prevGen &&
        (incomingRev === undefined || incomingRev <= prev.lastRevision)
      ) {
        const nowMs = Date.now();
        const prevStartMs =
          typeof prev.playbackState.startAtServerMs === 'number'
            ? prev.playbackState.startAtServerMs
            : prev.playbackState.startedAt
              ? new Date(prev.playbackState.startedAt).getTime()
              : NaN;
        const incStartMs =
          typeof state.startAtServerMs === 'number'
            ? state.startAtServerMs
            : state.startedAt
              ? new Date(state.startedAt).getTime()
              : NaN;
        const prevPosMs =
          (prev.playbackState.basePositionMs ?? 0) +
          (Number.isFinite(prevStartMs) ? Math.max(0, nowMs - prevStartMs) : 0);
        const incPosMs =
          (state.basePositionMs ?? 0) +
          (Number.isFinite(incStartMs) ? Math.max(0, nowMs - incStartMs) : 0);

        if (incPosMs + 1500 < prevPosMs) {
          return false;
        }
      }

      if (
        incomingRev !== undefined &&
        prev.lastRevision > 0 &&
        incomingRev === prev.lastRevision &&
        prev.playbackState?.streamGeneration === state.streamGeneration &&
        prev.playbackState?.isPlaying === state.isPlaying &&
        prev.playbackState?.status === state.status &&
        prev.playbackState?.transitionPhase === state.transitionPhase &&
        prev.playbackState?.transitionId === state.transitionId &&
        prev.playbackState?.startAtServerMs === state.startAtServerMs &&
        prev.playbackState?.trackId === state.trackId
      ) {
        return false;
      }
    }

    const nextRevision =
      incomingRev !== undefined
        ? isSameRoom
          ? Math.max(prev.lastRevision, incomingRev)
          : incomingRev
        : isSameRoom
          ? prev.lastRevision
          : 0;

    set({
      lastRevision: nextRevision,
      playbackState: {
        ...(isSameRoom ? prev.playbackState : {}),
        ...state,
      },
    });
    return true;
  },

  acceptQueueRevision: (revision?: number, force = false): boolean => {
    if (typeof revision !== 'number') {
      return true;
    }
    const prev = get();
    if (!force && prev.lastQueueRevision > 0 && revision < prev.lastQueueRevision) {
      return false;
    }
    set({
      lastQueueRevision: Math.max(prev.lastQueueRevision, revision),
      lastRevision: Math.max(prev.lastRevision, revision),
    });
    return true;
  },

  addChatMessage: (msg: ChatMessagePayload) => {
    const chatItem: ChatMessageItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: msg.senderId,
      senderName: msg.senderName,
      message: msg.message,
      timestamp: msg.timestamp || new Date().toISOString(),
      isSystem: false,
    };

    set((state) => ({
      chatMessages: [...state.chatMessages.slice(-200), chatItem], // keep last 200
    }));
  },

  addSystemMessage: (text: string) => {
    const chatItem: ChatMessageItem = {
      id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      message: text,
      timestamp: new Date().toISOString(),
      isSystem: true,
    };

    set((state) => ({
      chatMessages: [...state.chatMessages.slice(-200), chatItem],
    }));
  },

  handleUserJoined: (userId: string) => {
    set((state) => {
      const exists = state.onlineUserIds.includes(userId);
      const onlineUserIds = exists ? state.onlineUserIds : [...state.onlineUserIds, userId];
      return {
        onlineUserIds,
        listenerCount: Math.max(state.listenerCount, onlineUserIds.length),
      };
    });
    get().addSystemMessage(`A member joined the room`);
  },

  handleUserLeft: (userId: string) => {
    set((state) => {
      const onlineUserIds = state.onlineUserIds.filter((id) => id !== userId);
      return {
        onlineUserIds,
        listenerCount: Math.max(0, state.listenerCount - 1),
      };
    });
    get().addSystemMessage(`A member left the room`);
  },

  handleHostChanged: (newHostId: string) => {
    const currentUserId = useAuthStore.getState().user?.id;
    set((state) => {
      if (!state.room) return state;
      const updatedRoom: RoomDto = {
        ...state.room,
        hostId: newHostId,
        hostDisconnectedAt: null,
      };
      return {
        room: updatedRoom,
        isHost: Boolean(currentUserId && currentUserId === newHostId),
      };
    });
    get().addSystemMessage(`Host role transferred to ${newHostId.slice(0, 8)}`);
  },

  handleHostDisconnected: (hostId: string) => {
    get().addSystemMessage(`Host (${hostId.slice(0, 8)}) disconnected! Grace period started.`);
  },

  handleHostReconnected: (userId: string) => {
    get().addSystemMessage(`Host (${userId.slice(0, 8)}) reconnected!`);
  },

  reset: () => set(initialRoomState),
}));
