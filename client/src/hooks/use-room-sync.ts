/**
 * Room Realtime Synchronization Hook
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import { useCallback, useEffect } from 'react';
import { isPendingJoinTwinResponse, roomsApi } from '../api/rooms.api';
import { playbackService } from '../services/playback.service';
import { roomSocket } from '../realtime/room-socket';
import { useRoomStore } from '../stores/room.store';
import { useAuthStore } from '../stores/auth.store';
import { useUiStore } from '../stores/ui.store';
import { IAudioFrameConsumer, WsEvent } from '../types';

export function useRoomSync(
  roomId: string | undefined,
  audioConsumer?: IAudioFrameConsumer | null,
) {
  const room = useRoomStore((s) => s.room);
  const members = useRoomStore((s) => s.members);
  const onlineUserIds = useRoomStore((s) => s.onlineUserIds);
  const listenerCount = useRoomStore((s) => s.listenerCount);
  const chatMessages = useRoomStore((s) => s.chatMessages);
  const playbackState = useRoomStore((s) => s.playbackState);
  const rawConnectionStatus = useRoomStore((s) => s.connectionStatus);
  const wsAuthJoined = useRoomStore((s) => s.wsAuthJoined);
  const isJoined = useRoomStore((s) => s.isJoined);
  const isLoading = useRoomStore((s) => s.isLoading);
  const error = useRoomStore((s) => s.error);
  const isHostFromStore = useRoomStore((s) => s.isHost);
  const isOwnerFromStore = useRoomStore((s) => s.isOwner);
  const currentUser = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const authInitCompleted = useAuthStore((s) => s.initCompleted);

  const connectionStatus =
    rawConnectionStatus === 'connected'
      ? wsAuthJoined && isJoined
        ? 'connected'
        : 'connecting'
      : rawConnectionStatus;

  // Reactively compute host/owner privileges strictly from Jam identity
  const isHost = Boolean(
    isHostFromStore ||
    (room && currentUser && (room.hostId === currentUser.id || (!room.hostId && room.ownerId === currentUser.id)))
  );
  const isOwner = Boolean(
    isOwnerFromStore ||
    (room && currentUser && room.ownerId === currentUser.id)
  );

  const {
    setRoom,
    setLoading,
    setError,
    setConnectionStatus,
    addChatMessage,
    handleUserJoined,
    handleUserLeft,
    handleHostChanged,
    handleHostDisconnected,
    handleHostReconnected,
    setListenerCount,
    setJoined,
    reset,
  } = useRoomStore();

  // Fresh HTTP fetch + authoritative membership persistence
  const fetchRoom = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      let roomData = await roomsApi.getRoomById(id);
      if (useAuthStore.getState().isAuthenticated) {
        try {
          const joinRes = await roomsApi.joinRoom(id);
          if (!isPendingJoinTwinResponse(joinRes)) {
            roomData = joinRes;
          }
        } catch (joinErr: any) {
          console.warn('[useRoomSync] REST joinRoom failed:', joinErr);
        }
      }
      setRoom(roomData);
      useUiStore.getState().setActiveRoom(roomData.id, roomData.title);

      // Reconcile authoritative Jam snapshot via revision gating so stale REST never overwrites newer WS state
      const snapshot = await roomsApi.getJamState(roomData.id).catch(() => null);
      if (snapshot) {
        playbackService.applyAuthoritativeJamState(snapshot, { source: 'rest_fetch' });
      } else {
        await playbackService.fetchAndSyncRoomQueue(roomData.id);
      }
    } catch (err: any) {
      console.error('[useRoomSync] Failed to fetch room:', err);
      setError(err?.message || 'Failed to load room details');
    } finally {
      setLoading(false);
    }
  }, [setLoading, setError, setRoom]);

  // Wire Worker 2 audio consumer if provided
  useEffect(() => {
    if (audioConsumer !== undefined) {
      roomSocket.setAudioConsumer(audioConsumer);
    }
  }, [audioConsumer]);

  // Connect and sync room session
  useEffect(() => {
    if (!roomId) {
      reset();
      return;
    }

    if (!isAuthenticated) {
      if (authInitCompleted) {
        setLoading(false);
        setError('Please sign in to connect to this private Twin.');
      }
      return;
    }

    let isMounted = true;

    // 1. Initial HTTP room fetch
    void fetchRoom(roomId);

    // 2. Join binary WebSocket session without clobbering active Personal->Room handoff transitions
    const isSameConnectingOrActive =
      roomSocket.getRoomId() === roomId && !roomSocket.isPersonal();
    if (!isSameConnectingOrActive) {
      void roomSocket.joinRoom(roomId, { autoPlay: false });
    }

    // 3. Subscribe to presence/chat/membership socket events (playback & queue handled solely by RootLayout -> PlaybackService)
    let prevWsStatus = roomSocket.getStatus();
    setConnectionStatus(prevWsStatus);
    const unsubStatus = roomSocket.onStatusChange((status) => {
      if (!isMounted) return;
      setConnectionStatus(status);
      if (status === 'connected' && prevWsStatus !== 'connected') {
        void roomsApi
          .getJamState(roomId)
          .then((snapshot) => {
            if (isMounted) {
              playbackService.applyAuthoritativeJamState(snapshot, { source: 'ws_reconnect' });
            }
          })
          .catch(() => {});
      }
      prevWsStatus = status;
    });

    const unsubChat = roomSocket.onChat((msg) => {
      if (isMounted) addChatMessage(msg);
    });

    const unsubListeners = roomSocket.onListenerCount((count) => {
      if (isMounted) setListenerCount(count);
    });

    const unsubSystem = roomSocket.onSystemEvent((event, data) => {
      if (!isMounted) return;

      switch (event) {
        case WsEvent.UserJoined:
          if (data?.userId) {
            handleUserJoined(data.userId);
            if (roomId) {
              void roomsApi.getRoomById(roomId).then((fresh) => {
                if (isMounted) setRoom(fresh);
              }).catch(() => {});
            }
          }
          break;

        case WsEvent.UserLeft:
          if (data?.userId) {
            handleUserLeft(data.userId);
            if (roomId) {
              void roomsApi.getRoomById(roomId).then((fresh) => {
                if (isMounted) setRoom(fresh);
              }).catch(() => {});
            }
          }
          break;

        case WsEvent.MembersUpdated:
          if (Array.isArray(data?.members)) {
            useRoomStore.getState().setMembers(data.members);
          }
          break;

        case WsEvent.HostChanged:
          if (data?.hostId || data?.newHostId) {
            handleHostChanged(data.hostId || data.newHostId);
          }
          break;

        case WsEvent.HostDisconnected:
          if (data?.hostId) {
            handleHostDisconnected(data.hostId);
          }
          break;

        case WsEvent.HostReconnected:
          if (data?.userId) {
            handleHostReconnected(data.userId);
          }
          break;

        case WsEvent.RoomJoined:
          if (isMounted) {
            setJoined(true);
          }
          break;

        default:
          break;
      }
    });

    return () => {
      isMounted = false;
      // Preserve active Room Mode membership & room WS connection across navigation
      // (leaving /rooms/:id to browse Discover/Search/Library stays in Room Mode until Leave Room)
      unsubStatus();
      unsubChat();
      unsubListeners();
      unsubSystem();
    };
  }, [
    roomId,
    isAuthenticated,
    authInitCompleted,
    fetchRoom,
    setLoading,
    setError,
    setRoom,
    setConnectionStatus,
    addChatMessage,
    setListenerCount,
    handleUserJoined,
    handleUserLeft,
    handleHostChanged,
    handleHostDisconnected,
    handleHostReconnected,
    reset,
  ]);

  // Realtime action dispatches
  const sendChat = useCallback((message: string) => {
    return roomSocket.sendChat(message);
  }, []);

  const sendReaction = useCallback((emoji: string) => {
    return roomSocket.sendReaction(emoji);
  }, []);

  const setListening = useCallback((listening: boolean) => {
    return roomSocket.setListening(listening);
  }, []);

  const requestResync = useCallback(() => {
    return roomSocket.requestResync();
  }, []);

  return {
    room,
    members,
    onlineUserIds,
    listenerCount,
    chatMessages,
    playbackState,
    connectionStatus,
    isLoading,
    error,
    isHost,
    isOwner,
    refreshRoom: () => roomId && fetchRoom(roomId),
    sendChat,
    sendReaction,
    setListening,
    requestResync,
  };
}
