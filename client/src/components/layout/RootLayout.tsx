/**
 * Root Application Layout
 * Milestone 4.1 Aurora Glass Redesign
 * Ambient nocturnal lighting mesh, floating Liquid Glass navigation & persistent player
 */

import { useEffect, useRef, FC, ReactNode } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/auth.store';
import { useThemeStore } from '../../stores/theme.store';
import { useUiStore } from '../../stores/ui.store';
import { usePlayerStore } from '../../stores/player.store';
import { useQueueStore } from '../../stores/queue.store';
import { useRoomStore } from '../../stores/room.store';
import { useMobileKeyboard } from '../../hooks/use-mobile-keyboard';
import { roomSocket } from '../../realtime/room-socket';
import { roomsApi } from '../../api/rooms.api';
import { playbackService } from '../../services/playback.service';
import { searchApi } from '../../api/search.api';
import { audioEngine } from '../../audio';
import { parseJamStartParam, parseTrackStartParam, telegramService } from '../../services/telegram.service';
import { catalogApi } from '../../api/catalog.api';
import { WsEvent, PlaybackStateEventPayload } from '../../types';
import { TopBar } from './TopBar';
import { BottomNav } from './BottomNav';
import { Sidebar } from './Sidebar';
import { TelegramBackButton } from '../telegram/TelegramBackButton';
import { TelegramLoginModal } from '../telegram/TelegramLoginModal';
import { ThemeOnboardingModal } from '../theme/ThemeOnboardingModal';
import { Toaster } from '../common/Toaster';
import { MiniPlayer, FullPlayer, PlayerErrorBoundary } from '../player';

export interface RootLayoutProps {
  children?: ReactNode;
}

export const RootLayout: FC<RootLayoutProps> = ({ children }) => {
  const { initializeAuth, isAuthenticated, initCompleted, user } = useAuthStore();
  const evaluateThemeOnboarding = useThemeStore((s) => s.evaluateOnboarding);
  const { activeModal, closeModal, isMobileKeyboardOpen } = useUiStore();
  const navigate = useNavigate();
  const location = useLocation();
  const isAdminRoute = location.pathname === '/admin' || location.pathname.startsWith('/admin/');
  const consumedStartParamRef = useRef<string | null>(null);

  useMobileKeyboard();

  useEffect(() => {
    initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    evaluateThemeOnboarding(isAuthenticated, initCompleted);
  }, [isAuthenticated, initCompleted, evaluateThemeOnboarding]);

  // Handle Telegram Main Mini App start_param deep links (?startapp=jam_<INVITE_CODE> or track_<TRACK_ID>) once per launch
  useEffect(() => {
    if (!initCompleted) return;
    const rawStartParam = telegramService.getStartParam();
    if (!rawStartParam) return;

    const inviteCode = parseJamStartParam(rawStartParam);
    const trackId = parseTrackStartParam(rawStartParam);
    if (!inviteCode && !trackId) return;

    // Track deep links wait for auth initialization / authentication before initiating playback
    if (trackId && !isAuthenticated) return;

    if (consumedStartParamRef.current === rawStartParam) return;
    try {
      if (sessionStorage.getItem('afterhours_consumed_start_param') === rawStartParam) {
        consumedStartParamRef.current = rawStartParam;
        return;
      }
      sessionStorage.setItem('afterhours_consumed_start_param', rawStartParam);
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
    consumedStartParamRef.current = rawStartParam;

    if (inviteCode) {
      const targetPath = `/join/${encodeURIComponent(inviteCode)}`;
      if (location.pathname !== targetPath) {
        navigate(targetPath, { replace: true });
      }
      return;
    }

    if (trackId) {
      catalogApi
        .getTrack(trackId)
        .then((track) => {
          if (!track) {
            useUiStore.getState().addToast({
              type: 'info',
              message: 'Shared track is currently unavailable.',
            });
            return;
          }
          return playbackService.playTrack(track);
        })
        .catch(() => {
          useUiStore.getState().addToast({
            type: 'error',
            message: 'Shared track could not be loaded.',
          });
        });
    }
  }, [initCompleted, isAuthenticated, location.pathname, navigate]);

  // Restore active joined room across reloads / route transitions until explicit Leave Room
  useEffect(() => {
    if (!isAuthenticated || !user) return;
    const existingRoom = useRoomStore.getState().room;
    if (existingRoom && existingRoom.status !== 'closed' && useRoomStore.getState().isJoined) {
      return;
    }

    let cancelled = false;
    roomsApi
      .getUserActiveRoom()
      .then(async (activeRoom) => {
        if (cancelled || !activeRoom || activeRoom.status === 'closed') return;
        // Do not hijack an active personal session
        if (roomSocket.isConnected() && roomSocket.isPersonal()) return;
        const roomStore = useRoomStore.getState();
        roomStore.setRoom(activeRoom);
        roomStore.setJoined(true);
        useUiStore.getState().setActiveRoom(activeRoom.id, activeRoom.title);
        const snapshot = await roomsApi.getJamState(activeRoom.id).catch(() => null);
        if (cancelled) return;
        if (snapshot) {
          playbackService.applyAuthoritativeJamState(snapshot, { source: 'rest_restore' });
        } else {
          void playbackService.fetchAndSyncRoomQueue(activeRoom.id);
        }
        const alreadyInRoom =
          roomSocket.getRoomId() === activeRoom.id && !roomSocket.isPersonal();
        if (!alreadyInRoom) {
          void roomSocket.joinRoom(activeRoom.id, {
            autoPlay: Boolean(snapshot?.isPlaying ?? activeRoom.playback?.isPlaying),
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, user?.id]);

  // Global Playback WebSocket Event Subscription
  // Handles track end transitions, auto-queuing, and metadata sync
  useEffect(() => {
    const unsub = roomSocket.onSystemEvent((event, data) => {
      if (event === WsEvent.RoomEnded) {
        playbackService.handleJamTerminated('Host ended the Jam.');
        return;
      }

      if (event === WsEvent.MemberRemoved) {
        const myId = useAuthStore.getState().user?.id;
        if (data?.userId && myId && data.userId === myId) {
          playbackService.handleJamTerminated('You were removed from the Jam.');
        }
        return;
      }

      if (event === WsEvent.RoomJoined) {
        if (!data?.isPersonal && data?.jamState) {
          useRoomStore.getState().setJoined(true);
          playbackService.applyAuthoritativeJamState(data.jamState, {
            force: true,
            source: 'ws_joined',
          });
        }
        return;
      }

      if (event === WsEvent.QueueUpdated) {
        if (data && typeof data === 'object' && !Array.isArray(data) && data.roomId) {
          const activeRoomId = useRoomStore.getState().room?.id;
          if (activeRoomId && data.roomId !== activeRoomId) {
            return;
          }
        }
        playbackService.syncRoomQueue(data as any);
        return;
      }

      if (event === WsEvent.PlaybackState) {
        const payload = data as PlaybackStateEventPayload;
        const isPersonal = Boolean(
          payload.isPersonal || (roomSocket.isPersonal() && !useRoomStore.getState().isJoined),
        );

        // Route all Jam playback state through single authoritative revision-gated handler
          if (!isPersonal) {
            const activeRoomId = useRoomStore.getState().room?.id;
            if (!activeRoomId || activeRoomId !== payload.roomId) {
              return;
            }
            playbackService.applyAuthoritativeJamState(payload, {
              source: 'ws_playback_state',
            });
            return;
          }

          // Reject stale Personal Playback WS snapshots from superseded stream generations
          const activeGen = audioEngine.getDiagnostics().activeGeneration;
          if (
            typeof payload.streamGeneration === 'number' &&
            activeGen > 0 &&
            payload.streamGeneration < activeGen
          ) {
            return;
          }

        // Personal listening mode remains isolated from Jam state
        if (!payload.isPlaying) {
          if (payload.reason === 'error' || payload.state === 'error') {
            usePlayerStore.getState().setPlaybackError(payload.error || 'Playback failed');
            usePlayerStore.getState().setPlaybackState('error');
            return;
          }
          if (payload.reason === 'paused' || payload.state === 'paused') {
            audioEngine.pause();
            usePlayerStore.getState().setPlaybackState('paused');
            return;
          }
          if (payload.reason === 'stopped' || payload.state === 'stopped') {
            audioEngine.stop();
            usePlayerStore.getState().setPlaybackState('idle');
            return;
          }
          // Only genuine natural track completion ('ended') advances the queue!
          // Paused is NOT ended.
          if (payload.reason === 'ended') {
            if (roomSocket.isPersonal()) {
              const current = usePlayerStore.getState().currentTrack;
              const telemetry = usePlayerStore.getState().telemetry;
              const durationSec = current?.durationSec ?? 0;
              const playheadSec = telemetry?.currentPlayheadSec ?? 0;

              // Guard: Only advance if the track naturally reached its end (>= 85% of duration, or duration unknown)
              const hasReachedEnd = durationSec <= 0 || playheadSec >= Math.max(3, durationSec * 0.85);
              if (hasReachedEnd) {
                const nextTrack = useQueueStore.getState().nextTrack();
                if (nextTrack) {
                  playbackService.playTrack(nextTrack);
                  return;
                }
                // If explicit manual queue ended on a YouTube track, play top related track without mutating manual queue
                if (
                  current?.externalId &&
                  (current.provider === 'youtube' || /^[a-zA-Z0-9_-]{11}$/.test(current.externalId))
                ) {
                  void searchApi
                    .getRelated(current.externalId, 5)
                    .then((res) => {
                      const candidate = res.tracks?.find(
                        (t) => t.isPlayable && t.externalId !== current.externalId,
                      );
                      if (candidate) {
                        void playbackService.playTrack({
                          id: candidate.id,
                          title: candidate.title,
                          artistName: candidate.artistName,
                          artworkUrl: candidate.artworkUrl,
                          durationMs: candidate.durationMs,
                          provider: candidate.provider,
                          externalId: candidate.externalId,
                          isPlayable: candidate.isPlayable,
                        });
                      } else {
                        usePlayerStore.getState().setPlaybackState('idle');
                      }
                    })
                    .catch(() => {
                      usePlayerStore.getState().setPlaybackState('idle');
                    });
                  return;
                }
              }
              usePlayerStore.getState().setPlaybackState('idle');
            } else {
              usePlayerStore.getState().setPlaybackState('idle');
            }
            return;
          }
          // Fallback inactive state without advancing queue
          usePlayerStore.getState().setPlaybackState('idle');
        } else {
          if (typeof payload.basePositionMs === 'number') {
            audioEngine.setBasePosition(payload.basePositionMs / 1000);
          }
          if (!audioEngine.getDiagnostics().wantPlay) {
            void audioEngine.play();
          }
          const current = usePlayerStore.getState().currentTrack;
          const activeRoom = useRoomStore.getState().room;
          const nextTitle = payload.title || current?.title;
          const nextArtist = payload.artist || current?.artist || 'Room DJ';
          const nextAlbum = payload.album || current?.album || activeRoom?.title;
          const nextArtwork = payload.coverUrl || current?.artworkUrl;
          const durationSec = payload.durationMs ? Math.round(payload.durationMs / 1000) : current?.durationSec;
          const isTrackChanged = Boolean(
            !current ||
            (payload.trackId && current.trackId !== payload.trackId) ||
            (payload.title && payload.title !== current.title),
          );

          if (isTrackChanged && nextTitle) {
            usePlayerStore.getState().updateTelemetry({
              currentPlayheadSec: 0,
              bufferedEndSec: 0,
              driftSec: 0,
              bufferHealthRatio: 0,
            });
            audioEngine.setTrackMetadata({
              id: payload.trackId || current?.id,
              trackId: payload.trackId || current?.trackId,
              title: nextTitle,
              artist: nextArtist,
              album: nextAlbum,
              artworkUrl: nextArtwork,
              durationSec,
            });
            if (!roomSocket.isPersonal() && activeRoom?.id) {
              void playbackService.fetchAndSyncRoomQueue(activeRoom.id);
            }
          } else if (current) {
            const hasIdDrift = Boolean(
              payload.trackId && (current.id !== payload.trackId || current.trackId !== payload.trackId),
            );
            if (hasIdDrift || (!current.durationSec && durationSec)) {
              usePlayerStore.getState().setCurrentTrack({
                ...current,
                id: payload.trackId || current.id,
                trackId: payload.trackId || current.trackId,
                durationSec,
              });
              const currentId = current.id || current.trackId;
              if (payload.trackId && currentId) {
                useQueueStore.getState().updateItem(currentId, {
                  id: payload.trackId,
                  durationSec,
                  durationMs: payload.durationMs ?? undefined,
                });
              }
            }
          }
          if (usePlayerStore.getState().isAutoplayBlocked || audioEngine.isAutoplayBlocked()) {
            if (usePlayerStore.getState().playbackState !== 'paused') {
              usePlayerStore.getState().setPlaybackState('paused');
            }
          } else if (usePlayerStore.getState().playbackState !== 'playing') {
            usePlayerStore.getState().setPlaybackState('playing');
          }
        }
      }
    });

    return unsub;
  }, []);

  return (
    <div
      id="afterhours-app"
      className="min-h-screen flex flex-col relative overflow-x-hidden transition-colors duration-200"
      style={{
        minHeight: 'var(--tg-viewport-height, 100vh)',
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Subtle organic paper grain overlay (disabled automatically in minimal-dark) */}
      <div className="paper-grain-overlay" aria-hidden="true" />

      {/* Telegram WebApp BackButton Sync */}
      <TelegramBackButton />

      {/* Global Toast Notifications */}
      <Toaster />

      {/* First-Time Theme Selection Onboarding */}
      <ThemeOnboardingModal />

      {/* Telegram / Desktop Auth Modal */}
      <TelegramLoginModal
        isOpen={activeModal === 'telegram-login'}
        onClose={closeModal}
      />

      {/* Single Responsive TopBar */}
      <TopBar />

      {/* Main Responsive Shell: Floating Left Sidebar (md+) + Main Content */}
      <div className="flex-1 w-full max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 flex items-start gap-6 min-w-0 relative z-10">
        {!isAdminRoute && <Sidebar />}

        <main
          className={`flex-1 min-w-0 ${
            isAdminRoute
              ? 'pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]'
              : isMobileKeyboardOpen
                ? 'pb-6 md:pb-28'
                : 'pb-36 md:pb-28'
          }`}
        >
          {children || <Outlet />}
        </main>
      </div>

      {/* Persistent Floating MiniPlayer / Desktop Player Bar (hidden on Admin routes without unmounting audio engine) */}
      {!isAdminRoute && (
        <PlayerErrorBoundary>
          <MiniPlayer />
        </PlayerErrorBoundary>
      )}

      {/* Expandable Full-Screen Player Sheet with 5-Band EQ */}
      <PlayerErrorBoundary>
        <FullPlayer />
      </PlayerErrorBoundary>

      {/* Mobile / Telegram Mini App Bottom Navigation Bar */}
      {!isAdminRoute && <BottomNav />}
    </div>
  );
};

export default RootLayout;
