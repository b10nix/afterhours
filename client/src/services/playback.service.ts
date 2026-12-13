/**
 * Authoritative Catalog Playback Service
 * Milestone 5.1 & Milestone 6.3.2 Playback Entry, Queue Navigation & Reliability Architecture
 *
 * Implements seamless transition from Catalog Track Play -> Room Resolution -> Playback -> Audio Stream
 * with single-click optimistic responsiveness, race cancellation, queue navigation, and timeline seeking.
 */

import { roomsApi } from '../api/rooms.api';
import { catalogApi, type FullTrackResolutionStatus } from '../api/catalog.api';
import { queueApi } from '../api/queue.api';
import { personalPlaybackApi } from '../api/personal-playback.api';
import { historyApi } from '../api/history.api';
import { roomSocket } from '../realtime/room-socket';
import { useAuthStore } from '../stores/auth.store';
import { useHistoryStore } from '../stores/history.store';
import { useRoomStore } from '../stores/room.store';
import { useUiStore } from '../stores/ui.store';
import { usePlayerStore } from '../stores/player.store';
import { useQueueStore } from '../stores/queue.store';
import { overlayHistory } from './overlay-history';
import {
  audioEngine,
  computeExpectedJamPositionSec,
  evaluateJamDriftCorrection,
  isPositionBuffered,
} from '../audio';
import { playbackDiagnostics } from '../audio/playback-diagnostics';
import { formatPlaybackError } from '../utils/playback-errors';
import type { QueueItem } from '../types/player.types';
import type {
  CreateRoomDto,
  JamStateSnapshotDto,
  RoomDto,
  RoomHandoffQueueItemDto,
  RoomQueueItemDto,
} from '../types/api.types';
import type { PlaybackStateEventPayload } from '../types/ws.types';

export interface PlayableTrack {
  id: string;
  canonicalTrackId?: string;
  title: string;
  artistName?: string | null;
  artist?: { name: string } | string | null;
  albumTitle?: string | null;
  album?: { title: string } | string | null;
  coverUrl?: string | null;
  artworkUrl?: string | null;
  durationMs?: number;
  durationSec?: number;
  provider?: string | null;
  externalId?: string | null;
  isPlayable?: boolean;
  isPreviewOnly?: boolean;
  preferredTrackId?: string | null;
  preferredProvider?: string | null;
  preferredExternalId?: string | null;
  resolutionStatus?: FullTrackResolutionStatus;
  resolutionReason?: string;
}

export function toPlayableTrackFromCatalog(track: PlayableTrack): PlayableTrack {
  const effectiveId =
    track.preferredTrackId ||
    (track.preferredProvider && track.preferredExternalId
      ? `${track.preferredProvider}:${track.preferredExternalId}`
      : track.id);
  const effectiveProvider = track.preferredProvider || track.provider || undefined;
  const effectiveExternalId = track.preferredExternalId || track.externalId || undefined;
  return {
    ...track,
    id: effectiveId,
    canonicalTrackId: track.canonicalTrackId,
    provider: effectiveProvider,
    externalId: effectiveExternalId,
  };
}

function isCanonicalUuid(id?: string | null): boolean {
  return Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
}

let activeRequestId = 0;
let activeSelectionIntentId = 0;
let activeTwinHandoffId = 0;
let twinHandoffTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTrackSelection: {
  playbackGeneration: number;
  trackId: string;
  canonicalTrackId?: string;
  isRoom: boolean;
  preSelectionStreamGen: number;
  inFlight: boolean;
  awaitingStreamConfirmation: boolean;
} | null = null;
let jamSyncBindingsInitialized = false;
let lastPreparedTransitionKey: string | null = null;
const confirmedHistoryKeys = new Set<string>();

function rememberConfirmedHistoryKey(key: string): void {
  if (confirmedHistoryKeys.has(key)) return;
  if (confirmedHistoryKeys.size >= 200) {
    const oldest = confirmedHistoryKeys.values().next().value;
    if (oldest) {
      confirmedHistoryKeys.delete(oldest);
    }
  }
  confirmedHistoryKeys.add(key);
}

export function resetHistoryConfirmationCacheForTests(): void {
  confirmedHistoryKeys.clear();
  jamSyncBindingsInitialized = false;
  lastPersonalServerGen = 0;
  minPersonalServerGen = 0;
}
// Personal Playback DB streamGeneration tracker (independent of AudioService binary frame counter)
let lastPersonalServerGen = 0;
let minPersonalServerGen = 0;
let jamDriftInterval: ReturnType<typeof setInterval> | null = null;
let lastJamDriftSeekAtMs = 0;
let lastJamResyncAtMs = 0;
let consecutiveJamResyncs = 0;
let lastResyncGen = -1;
let lastJamTelemetryUpdateMs = 0;
const JAM_DRIFT_CHECK_INTERVAL_MS = 500;
const JAM_RESYNC_COOLDOWN_MS = 8000;
const JAM_MAX_CONSECUTIVE_RESYNCS = 3;
const TWIN_STAGING_TIMEOUT_MS = 15000;

function clearTwinHandoffTimer(): void {
  if (twinHandoffTimer) {
    clearTimeout(twinHandoffTimer);
    twinHandoffTimer = null;
  }
}

function ensureJamSyncBindings(): void {
  if (jamSyncBindingsInitialized) return;
  jamSyncBindingsInitialized = true;

  if (typeof window !== 'undefined') {
    (window as any).__AFTERHOURS_JAM_TELEMETRY__ = () => ({
      playbackState: usePlayerStore.getState().playbackState,
      isAutoplayBlocked: usePlayerStore.getState().isAutoplayBlocked,
      trackId: usePlayerStore.getState().currentTrack?.trackId ?? null,
      trackTitle: usePlayerStore.getState().currentTrack?.title ?? null,
      telemetry: usePlayerStore.getState().telemetry,
      clockSync: roomSocket.getClockSync(),
      serverNowMs: roomSocket.getServerNowMs(),
      roomPlayback: useRoomStore.getState().playbackState,
      lastRevision: useRoomStore.getState().lastRevision,
      audio: audioEngine.getDiagnostics(),
    });
  }

  audioEngine.onTransitionReady(({ transitionId, generation }) => {
    const room = useRoomStore.getState().room;
    const isJoined = useRoomStore.getState().isJoined;
    const pb = useRoomStore.getState().playbackState;
    if (!room || room.status === 'closed' || !isJoined || roomSocket.isPersonal()) {
      return;
    }
    if (pb?.streamGeneration && generation < pb.streamGeneration) {
      return;
    }
    roomSocket.sendStreamReady(room.id, transitionId, generation);
  });

  audioEngine.onDirectEnded?.((endedGen) => {
    if (getActiveRoomContext()) return;
    if (endedGen !== usePlayerStore.getState().playbackGeneration) return;
    const nextTrack = useQueueStore.getState().nextTrack();
    if (nextTrack) {
      void playbackService.playTrack(nextTrack);
    } else {
      usePlayerStore.getState().setPlaybackState('idle', endedGen);
    }
  });

  audioEngine.onNativeFallback?.(() => {
    const room = useRoomStore.getState().room;
    if (room && useRoomStore.getState().isJoined && !roomSocket.isPersonal()) {
      roomSocket.requestResync();
    }
  });

  audioEngine.onPlaybackStarted?.(({ mode, clientGeneration }) => {
    if (!useAuthStore.getState().isAuthenticated) return;
    const activeClientGen = usePlayerStore.getState().playbackGeneration;
    if (clientGeneration !== activeClientGen) return;

    const currentTrack = usePlayerStore.getState().currentTrack;
    if (!currentTrack) return;

    const effectiveTrackId = currentTrack.trackId || currentTrack.id;
    const roomCtx = getActiveRoomContext();

    if (mode === 'direct' || !roomCtx || roomSocket.isPersonal()) {
      if (!lastPersonalServerGen || lastPersonalServerGen <= 0 || !effectiveTrackId) {
        return;
      }
      const streamGeneration = lastPersonalServerGen;
      const dedupeKey = `personal:${streamGeneration}:${effectiveTrackId}`;
      if (confirmedHistoryKeys.has(dedupeKey)) {
        return;
      }
      rememberConfirmedHistoryKey(dedupeKey);
      void historyApi
        .confirmPlaybackStart({
          mode: 'personal',
          streamGeneration,
          trackId: effectiveTrackId,
        })
        .then((res) => {
          if (res?.recorded && res.item) {
            useHistoryStore.getState().recordConfirmedItem(res.item);
            useQueueStore
              .getState()
              .recordRecentlyPlayed(res.item.trackId || effectiveTrackId);
          } else if (!res?.recorded) {
            confirmedHistoryKeys.delete(dedupeKey);
          }
        })
        .catch(() => {
          confirmedHistoryKeys.delete(dedupeKey);
        });
      return;
    }

    const roomPlaybackGen = useRoomStore.getState().playbackState?.streamGeneration;
    if (!roomPlaybackGen || roomPlaybackGen <= 0) {
      return;
    }
    const dedupeKey = `twin:${roomCtx.room.id}:${roomPlaybackGen}`;
    if (confirmedHistoryKeys.has(dedupeKey)) {
      return;
    }
    rememberConfirmedHistoryKey(dedupeKey);
    void historyApi
      .confirmPlaybackStart({
        mode: 'twin',
        roomId: roomCtx.room.id,
        streamGeneration: roomPlaybackGen,
        ...(effectiveTrackId ? { trackId: effectiveTrackId } : {}),
      })
      .then((res) => {
        if (res?.recorded && res.item) {
          useHistoryStore.getState().recordConfirmedItem(res.item);
          const recordedId = res.item.trackId || effectiveTrackId;
          if (recordedId) {
            useQueueStore.getState().recordRecentlyPlayed(recordedId);
          }
        } else if (!res?.recorded) {
          confirmedHistoryKeys.delete(dedupeKey);
        }
      })
      .catch(() => {
        confirmedHistoryKeys.delete(dedupeKey);
      });
  });
}

function stopJamDriftMonitor(): void {
  if (jamDriftInterval) {
    clearInterval(jamDriftInterval);
    jamDriftInterval = null;
  }
  audioEngine.resetPlaybackRate();
}

function evaluateJamDriftTick(): void {
  const roomState = useRoomStore.getState();
  const room = roomState.room;
  const pb = roomState.playbackState;
  if (
    !room ||
    room.status === 'closed' ||
    !roomState.isJoined ||
    roomSocket.isPersonal() ||
    !pb ||
    !pb.isPlaying ||
    pb.status !== 'playing'
  ) {
    return;
  }

  const startAtServerMs =
    typeof pb.startAtServerMs === 'number'
      ? pb.startAtServerMs
      : pb.startedAt
        ? new Date(pb.startedAt).getTime()
        : NaN;
  if (!Number.isFinite(startAtServerMs)) {
    return;
  }

  const serverNowMs = roomSocket.getServerNowMs();
  if (serverNowMs < startAtServerMs) {
    return;
  }

  const audio = audioEngine.getAudioElement();
  const isNativeJam = audioEngine.isUsingNativeJamTransport();
  const mse = audioEngine.getMsePlayer();
  if (
    !audio ||
    audio.paused ||
    audio.readyState < 1 ||
    (!isNativeJam && (!mse || !mse.hasInit()))
  ) {
    return;
  }

  // Never correct across mismatched generations
  const activeGen = isNativeJam
    ? audioEngine.getNativeJamGeneration()
    : mse.getActiveGeneration();
  if (activeGen !== pb.streamGeneration) {
    return;
  }

  if (lastResyncGen !== pb.streamGeneration) {
    lastResyncGen = pb.streamGeneration;
    consecutiveJamResyncs = 0;
  }

  const durationSec = pb.durationMs
    ? pb.durationMs / 1000
    : usePlayerStore.getState().currentTrack?.durationSec;
  const expectedPosSec = computeExpectedJamPositionSec({
    basePositionMs: pb.basePositionMs ?? 0,
    startAtServerMs,
    serverNowMs,
    playbackRate: pb.playbackRate ?? 1.0,
    durationSec,
  });

  const nowMs = Date.now();
  const bufferedRanges = isNativeJam
    ? audioEngine.getNativeJamBufferedRanges()
    : mse.getBufferedRanges();
  const evaluation = evaluateJamDriftCorrection({
    expectedPosSec,
    localPosSec: audio.currentTime,
    bufferedRanges,
    lastSeekAtMs: lastJamDriftSeekAtMs,
    nowMs,
    currentRate: audio.playbackRate,
  });

  const clockSync = roomSocket.getClockSync();
  const prevTelemetry = usePlayerStore.getState().telemetry;
  const prevCount = prevTelemetry.driftCorrectionCount ?? 0;
  let nextCount = prevCount;
  let nextRateNudgeCount = prevTelemetry.rateNudgeCount ?? 0;
  let nextSeekCorrectionCount = prevTelemetry.seekCorrectionCount ?? 0;
  let nextResyncCount = prevTelemetry.resyncCount ?? 0;

  if (evaluation.action === 'seek') {
    if (audioEngine.applyJamPlaybackAdjustment({ targetRate: 1.0, targetSeekSec: evaluation.targetSeekSec })) {
      lastJamDriftSeekAtMs = nowMs;
      consecutiveJamResyncs = 0;
      nextCount += 1;
      nextSeekCorrectionCount += 1;
    }
  } else if (evaluation.action === 'rate_nudge') {
    const applied = audioEngine.applyJamPlaybackAdjustment({ targetRate: evaluation.targetRate });
    if (applied && prevTelemetry.lastDriftAction === 'none') {
      nextCount += 1;
      nextRateNudgeCount += 1;
    }
  } else if (evaluation.action === 'resync') {
    if (
      !isNativeJam &&
      nowMs - lastJamResyncAtMs >= JAM_RESYNC_COOLDOWN_MS &&
      consecutiveJamResyncs < JAM_MAX_CONSECUTIVE_RESYNCS
    ) {
      lastJamDriftSeekAtMs = nowMs;
      lastJamResyncAtMs = nowMs;
      consecutiveJamResyncs += 1;
      nextCount += 1;
      nextResyncCount += 1;
      roomSocket.requestResync();
    }
  } else {
    consecutiveJamResyncs = 0;
    audioEngine.resetPlaybackRate();
  }

  const mseMetrics = !isNativeJam && mse && typeof mse.getStabilityMetrics === 'function'
    ? mse.getStabilityMetrics()
    : null;
  let bufferedAheadSec = 0;
  for (const [start, end] of bufferedRanges) {
    if (audio.currentTime >= Math.max(0, start - 0.05) && audio.currentTime <= end) {
      bufferedAheadSec = Math.max(bufferedAheadSec, end - audio.currentTime);
    }
  }

  const shouldEmitTelemetry =
    evaluation.action !== 'none' ||
    prevTelemetry.lastDriftAction !== evaluation.action ||
    nextCount !== prevCount ||
    nextRateNudgeCount !== (prevTelemetry.rateNudgeCount ?? 0) ||
    nextSeekCorrectionCount !== (prevTelemetry.seekCorrectionCount ?? 0) ||
    nextResyncCount !== (prevTelemetry.resyncCount ?? 0) ||
    playbackDiagnostics.isEnabled() ||
    nowMs - lastJamTelemetryUpdateMs >= 2000;

  if (!shouldEmitTelemetry) {
    return;
  }
  lastJamTelemetryUpdateMs = nowMs;

  usePlayerStore.getState().updateTelemetry({
    measuredDriftMs: evaluation.driftMs,
    expectedPositionSec: Number(evaluation.expectedPosSec.toFixed(3)),
    clockOffsetMs: clockSync.clockOffsetMs,
    rttMs: clockSync.rttMs,
    driftCorrectionCount: nextCount,
    rateNudgeCount: nextRateNudgeCount,
    seekCorrectionCount: nextSeekCorrectionCount,
    resyncCount: nextResyncCount,
    bufferedAheadSec: Number(bufferedAheadSec.toFixed(3)),
    lastDriftAction: evaluation.action,
    ...(mseMetrics
      ? {
          underrunCount: mseMetrics.underrunCount,
          totalBufferingMs: mseMetrics.totalBufferingMs,
          longestStallMs: mseMetrics.longestStallMs,
          lastFragmentIntervalMs: mseMetrics.lastFragmentIntervalMs,
        }
      : {}),
  });
}

function startJamDriftMonitor(): void {
  if (jamDriftInterval) return;
  jamDriftInterval = setInterval(evaluateJamDriftTick, JAM_DRIFT_CHECK_INTERVAL_MS);
}

function extractApiErrorMessage(err: any, fallback: string, trackTitle?: string): string {
  const formatted = formatPlaybackError(err, { trackTitle });
  return formatted.message || fallback;
}

function isConflictError(err: any): boolean {
  const status = err?.statusCode ?? err?.status ?? err?.response?.status;
  return status === 409;
}

function getJamRevisionForMutation(roomId: string): number | undefined {
  const roomState = useRoomStore.getState();
  if (roomState.room?.id === roomId && roomState.lastRevision > 0) {
    return roomState.lastRevision;
  }
  return undefined;
}

function getActiveRoomContext() {
  const currentRoom = useRoomStore.getState().room;
  const isRoomJoined = useRoomStore.getState().isJoined;
  const isSocketInRoom =
    roomSocket.isConnected() &&
    roomSocket.getCurrentRoomId() === currentRoom?.id &&
    !roomSocket.isPersonal();

  if (!currentRoom || currentRoom.status === 'closed' || !isRoomJoined || !isSocketInRoom) {
    return null;
  }

  const currentUser = useAuthStore.getState().user;
  const isHost = Boolean(
    currentUser &&
    (currentRoom.hostId === currentUser.id ||
      (!currentRoom.hostId && currentRoom.ownerId === currentUser.id)),
  );

  return { room: currentRoom, isHost };
}

export const playbackService = {
  /**
   * Authoritatively tells whether client is currently operating in Room Mode.
   */
  isRoomMode(): boolean {
    return Boolean(getActiveRoomContext());
  },

  beginSelectionIntent(): number {
    activeSelectionIntentId += 1;
    return activeSelectionIntentId;
  },

  isSelectionIntentCurrent(intentId: number): boolean {
    return intentId === activeSelectionIntentId;
  },

  getPendingTrackSelection() {
    return pendingTrackSelection;
  },

  confirmPendingTrackSelection(playbackGeneration: number): void {
    if (
      pendingTrackSelection &&
      pendingTrackSelection.playbackGeneration === playbackGeneration
    ) {
      pendingTrackSelection.awaitingStreamConfirmation = false;
    }
  },

  getMinPersonalServerGeneration(): number {
    return minPersonalServerGen;
  },

  getLastPersonalServerGeneration(): number {
    return lastPersonalServerGen;
  },

  recordPersonalServerGeneration(
    generation?: number | null,
    options?: { syncFloor?: boolean },
  ): void {
    if (typeof generation !== 'number' || !Number.isFinite(generation) || generation <= 0) {
      return;
    }
    if (options?.syncFloor) {
      lastPersonalServerGen = generation;
      minPersonalServerGen = generation;
      return;
    }
    lastPersonalServerGen = Math.max(lastPersonalServerGen, generation);
    minPersonalServerGen = Math.max(minPersonalServerGen, generation);
  },

  resetPersonalServerGeneration(): void {
    lastPersonalServerGen = 0;
    minPersonalServerGen = 0;
  },

  /**
   * Leaves the active collaborative room cleanly without closing it for others
   * and restores Solo Listening Mode.
   */
  async leaveRoom(): Promise<void> {
    const activeRoom = useRoomStore.getState().room;
    activeRequestId += 1;
    activeSelectionIntentId += 1;
    activeTwinHandoffId += 1;
    clearTwinHandoffTimer();
    pendingTrackSelection = null;
    lastPreparedTransitionKey = null;
    lastPersonalServerGen = 0;
    minPersonalServerGen = 0;
    stopJamDriftMonitor();
    audioEngine.setJamModeSyncActive(false);

    if (activeRoom) {
      await roomsApi.leaveRoom(activeRoom.id).catch(() => {});
    }

    roomSocket.leaveRoom();
    audioEngine.stop();
    overlayHistory.dismissPlayerOverlays();
    usePlayerStore.getState().setFullPlayerOpen(false);
    useRoomStore.getState().reset();
    useUiStore.getState().setActiveRoom(null);
    useQueueStore.getState().clearQueue();
    usePlayerStore.getState().reset();
    audioEngine.setClientPlaybackGeneration(usePlayerStore.getState().playbackGeneration);

    useUiStore.getState().addToast({
      type: 'info',
      message: 'Left Twin — switched to Solo Mode.',
    });
  },

  /**
   * Cleans up client Jam state when Host ends the Jam or removes the Guest.
   */
  handleJamTerminated(reasonMessage: string): void {
    activeRequestId += 1;
    activeSelectionIntentId += 1;
    activeTwinHandoffId += 1;
    clearTwinHandoffTimer();
    pendingTrackSelection = null;
    lastPreparedTransitionKey = null;
    lastPersonalServerGen = 0;
    minPersonalServerGen = 0;
    stopJamDriftMonitor();
    audioEngine.setJamModeSyncActive(false);
    roomSocket.leaveRoom();
    audioEngine.stop();
    overlayHistory.dismissPlayerOverlays();
    usePlayerStore.getState().setFullPlayerOpen(false);
    useRoomStore.getState().reset();
    useUiStore.getState().setActiveRoom(null);
    useQueueStore.getState().clearQueue();
    usePlayerStore.getState().reset();
    audioEngine.setClientPlaybackGeneration(usePlayerStore.getState().playbackGeneration);
    useUiStore.getState().addToast({
      type: 'info',
      message: reasonMessage,
    });
  },
  /**
   * Maps authoritative backend room queue rows into unified QueueStore items
   * with contributor attribution and current-track alignment.
   */
  /**
   * Synchronizes Room Queue items into QueueStore, checking optional authoritative revision
   * so out-of-order queue broadcasts cannot overwrite newer updates.
   */
  syncRoomQueue(
    payloadOrItems:
      | RoomQueueItemDto[]
      | {
          roomId?: string;
          jamId?: string;
          revision?: number;
          smartQueueEnabled?: boolean;
          serverTimestampMs?: number;
          queue: RoomQueueItemDto[];
        },
    options?: { force?: boolean },
  ): void {
    const isEnvelope =
      payloadOrItems && !Array.isArray(payloadOrItems) && Array.isArray(payloadOrItems.queue);
    const roomQueueItems = isEnvelope
      ? payloadOrItems.queue
      : Array.isArray(payloadOrItems)
        ? payloadOrItems
        : [];
    const incomingRevision = isEnvelope ? payloadOrItems.revision : undefined;
    if (isEnvelope && typeof payloadOrItems.smartQueueEnabled === 'boolean') {
      useQueueStore.getState().setRoomSmartQueueEnabled(payloadOrItems.smartQueueEnabled);
    }

    if (typeof incomingRevision === 'number') {
      const accepted = useRoomStore
        .getState()
        .acceptQueueRevision(incomingRevision, Boolean(options?.force));
      if (!accepted) {
        return;
      }
    }

    const currentTrack = usePlayerStore.getState().currentTrack;
    const roomState = useRoomStore.getState();
    const room = roomState.room;

    const upNext: QueueItem[] = (roomQueueItems || []).map((q) => {
      const t = q.track;
      const addedByName =
        q.addedBy?.profile?.displayName ||
        q.addedBy?.profile?.username ||
        (q.addedById ? 'Participant' : 'Former participant');
      return {
        id: q.trackId || t?.id || q.id,
        queueItemId: q.id,
        title: t?.title || 'Queued Track',
        artist: t?.artistName || t?.artist?.name || 'Unknown Artist',
        album: t?.albumTitle || t?.album?.title || undefined,
        artworkUrl: t?.coverUrl || undefined,
        durationSec: t?.durationMs ? Math.round(t.durationMs / 1000) : undefined,
        durationMs: t?.durationMs,
        provider: t?.externalProvider || undefined,
        externalId: t?.externalId || undefined,
        isPlayable: true,
        addedByUserId: q.addedById || undefined,
        addedByName,
        addedByAvatarUrl: q.addedBy?.profile?.avatarUrl || undefined,
        origin: q.origin ?? 'manual',
        smartReason: q.smartReason ?? null,
      };
    });

    if (currentTrack && (currentTrack.trackId || currentTrack.id)) {
      const actorId = roomState.playbackState?.updatedByUserId || room?.hostId || room?.ownerId || undefined;
      const actorMember = actorId
        ? roomState.members.find((m) => m.userId === actorId)
        : undefined;
      const actorName =
        actorMember?.user?.profile?.displayName ||
        actorMember?.user?.profile?.username ||
        (actorId && room?.hostId === actorId
          ? room?.host?.profile?.displayName || room?.host?.profile?.username
          : undefined) ||
        undefined;
      const actorAvatar =
        actorMember?.user?.profile?.avatarUrl ||
        (actorId && room?.hostId === actorId ? room?.host?.profile?.avatarUrl : undefined) ||
        undefined;

      const nowPlayingItem: QueueItem = {
        id: currentTrack.trackId || currentTrack.id!,
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        artworkUrl: currentTrack.artworkUrl,
        durationSec: currentTrack.durationSec,
        durationMs: currentTrack.durationSec ? currentTrack.durationSec * 1000 : undefined,
        provider: currentTrack.provider,
        externalId: currentTrack.externalId,
        isPlayable: true,
        addedByUserId: actorId,
        addedByName: actorName,
        addedByAvatarUrl: actorAvatar,
      };
      useQueueStore.getState().setQueue([nowPlayingItem, ...upNext], 0);
    } else {
      useQueueStore.getState().setQueue(upNext, -1);
    }
  },

  /**
   * Reconciles and applies an authoritative Jam state snapshot (from WS or REST)
   * using monotonic revision gating so stale/duplicate updates are discarded.
   */
  applyAuthoritativeJamState(
    payload: (PlaybackStateEventPayload | JamStateSnapshotDto) & { queue?: RoomQueueItemDto[] },
    options?: { force?: boolean; source?: string },
  ): boolean {
    ensureJamSyncBindings();
    const activeRoom = useRoomStore.getState().room;
    if (activeRoom?.id && payload.roomId && activeRoom.id !== payload.roomId) {
      return false;
    }

    const normalizedPayload: PlaybackStateEventPayload = {
      ...(payload as PlaybackStateEventPayload),
      title: payload.title ?? payload.track?.title,
      artist: payload.artist ?? payload.track?.artistName ?? payload.track?.artist,
      album: payload.album ?? payload.track?.albumTitle ?? payload.track?.album ?? undefined,
      coverUrl: payload.coverUrl ?? payload.track?.coverUrl ?? undefined,
      durationMs: payload.durationMs ?? payload.track?.durationMs ?? undefined,
    };

    const current = usePlayerStore.getState().currentTrack;
    const prevLastRev = useRoomStore.getState().lastRevision;
    const incomingRev =
      typeof normalizedPayload.revision === 'number' ? normalizedPayload.revision : undefined;
    const isStrictlyOlder =
      incomingRev !== undefined && prevLastRev > 0 && incomingRev < prevLastRev;
    const hasInFlightDifferentTrack = Boolean(
      pendingTrackSelection?.inFlight &&
        pendingTrackSelection.isRoom &&
        normalizedPayload.trackId &&
        normalizedPayload.trackId !== pendingTrackSelection.trackId &&
        normalizedPayload.trackId !== pendingTrackSelection.canonicalTrackId &&
        (incomingRev === undefined || incomingRev <= prevLastRev),
    );
    if (hasInFlightDifferentTrack) {
      return false;
    }
    const needsHydration =
      !isStrictlyOlder &&
      Boolean(normalizedPayload.trackId) &&
      (!current || current.trackId !== normalizedPayload.trackId);

    const accepted = useRoomStore.getState().setPlaybackState(normalizedPayload, {
      force: Boolean(options?.force || needsHydration),
    });
    if (!accepted) {
      return false;
    }

    const effectiveStatus = normalizedPayload.status ?? normalizedPayload.state;
    const effectiveReason = normalizedPayload.reason;
    const isTrackChanged = Boolean(
      (!normalizedPayload.trackId && !normalizedPayload.title)
        ? false
        : !current ||
            (normalizedPayload.trackId && current.trackId !== normalizedPayload.trackId) ||
            (normalizedPayload.title && normalizedPayload.title !== current.title),
    );
    const nextTitle = normalizedPayload.title || current?.title;
    const nextArtist = normalizedPayload.artist || current?.artist || 'Room DJ';
    const nextAlbum = normalizedPayload.album || current?.album || activeRoom?.title;
    const nextArtwork = normalizedPayload.coverUrl || current?.artworkUrl || undefined;
    // Never inherit the previous track's duration onto a newly switched track
    const durationSec = normalizedPayload.durationMs
      ? Math.round(normalizedPayload.durationMs / 1000)
      : isTrackChanged
        ? undefined
        : current?.durationSec;

    if (typeof normalizedPayload.diagnostics?.announcementLatencyMs === 'number') {
      usePlayerStore.getState().updateTelemetry({
        transitionLatencyMs: normalizedPayload.diagnostics.announcementLatencyMs,
      });
    }

    const syncQueueAfterMetadata = () => {
      if (Array.isArray(payload.queue)) {
        this.syncRoomQueue(
          {
            roomId: payload.roomId,
            revision: normalizedPayload.revision,
            queue: payload.queue,
          },
          {
            force: Boolean(
              options?.force ||
                needsHydration ||
                (payload.queue.length > 0 && useQueueStore.getState().items.length <= 1),
            ),
          },
        );
      }
    };

    const syncTrackMetadataIfChanged = () => {
      if (!normalizedPayload.trackId && !normalizedPayload.title) {
        if (!normalizedPayload.isPlaying && (effectiveStatus === 'idle' || effectiveStatus === 'stopped' || effectiveStatus === 'ended')) {
          const resetGen = usePlayerStore.getState().beginTrackSelection(null, {
            playbackState: 'idle',
          });
          audioEngine.setClientPlaybackGeneration(resetGen);
          audioEngine.setTrackMetadata(null);
          const remainingQueued = useQueueStore.getState().items.filter((q) => Boolean(q.queueItemId));
          useQueueStore.getState().setQueue(remainingQueued, -1);
        }
        return;
      }

      if (isTrackChanged && nextTitle) {
        const nextMeta = {
          id: normalizedPayload.trackId || normalizedPayload.track?.id || current?.id,
          trackId: normalizedPayload.trackId || normalizedPayload.track?.id || current?.trackId,
          canonicalTrackId: current?.canonicalTrackId,
          title: nextTitle,
          artist: nextArtist,
          album: nextAlbum,
          artworkUrl: nextArtwork,
          durationSec,
          isLiveStream: false,
          provider: normalizedPayload.track?.externalProvider || current?.provider,
          externalId: normalizedPayload.track?.externalId || current?.externalId,
        };
        const isSameCanonicalPending = Boolean(
          pendingTrackSelection &&
            (pendingTrackSelection.inFlight || pendingTrackSelection.awaitingStreamConfirmation) &&
            pendingTrackSelection.canonicalTrackId &&
            (normalizedPayload.trackId === pendingTrackSelection.trackId ||
              normalizedPayload.track?.id === pendingTrackSelection.trackId ||
              current?.canonicalTrackId === pendingTrackSelection.canonicalTrackId),
        );
        if (pendingTrackSelection && (normalizedPayload.trackId === pendingTrackSelection.trackId || isSameCanonicalPending)) {
          pendingTrackSelection.awaitingStreamConfirmation = false;
        }
        const nextGen = usePlayerStore.getState().beginTrackSelection(nextMeta, {
          canonicalFallback: isSameCanonicalPending,
        });
        audioEngine.setClientPlaybackGeneration(nextGen);
        audioEngine.setTrackMetadata(nextMeta);
        if (!Array.isArray(payload.queue) && activeRoom?.id) {
          void this.fetchAndSyncRoomQueue(activeRoom.id);
        }
      } else if (current) {
        const hasIdDrift = Boolean(
          normalizedPayload.trackId &&
            (current.id !== normalizedPayload.trackId ||
              current.trackId !== normalizedPayload.trackId),
        );
        const missingArtwork = Boolean(nextArtwork && !current.artworkUrl);
        if (hasIdDrift || (!current.durationSec && durationSec) || current.isLiveStream || missingArtwork) {
          usePlayerStore.getState().setCurrentTrack({
            ...current,
            id: normalizedPayload.trackId || current.id,
            trackId: normalizedPayload.trackId || current.trackId,
            artworkUrl: nextArtwork ?? current.artworkUrl,
            durationSec,
            isLiveStream: false,
          });
        }
      }
    };

    const isStagingPersonalToTwin = Boolean(audioEngine.isStagingTwinFromPersonal?.());

    if (!normalizedPayload.isPlaying) {
      if (isStagingPersonalToTwin) {
        if (effectiveReason === 'error' || effectiveStatus === 'error') {
          audioEngine.abortSeamlessTwinStaging(
            normalizedPayload.error || 'Twin playback preparation failed',
          );
          return true;
        }
        if (
          effectiveStatus === 'loading' ||
          effectiveStatus === 'resolving' ||
          effectiveStatus === 'buffering'
        ) {
          const basePosSec = Math.max(0, (normalizedPayload.basePositionMs ?? 0) / 1000);
          const transitionId =
            normalizedPayload.transitionId || `gen-${normalizedPayload.streamGeneration}`;
          const key = `${transitionId}:${normalizedPayload.streamGeneration}`;
          if (lastPreparedTransitionKey !== key) {
            lastPreparedTransitionKey = key;
            void audioEngine.prepareJamTransition({
              transitionId,
              generation: normalizedPayload.streamGeneration,
              basePositionSec: basePosSec,
            });
          }
        }
        return true;
      }

      stopJamDriftMonitor();
      audioEngine.setJamModeSyncActive(true);
      usePlayerStore.getState().setAutoplayBlocked(false);

      if (effectiveReason === 'error' || effectiveStatus === 'error') {
        lastPreparedTransitionKey = null;
        audioEngine.clearScheduledStart();
        audioEngine.stop();
        const formattedWsErr = formatPlaybackError(normalizedPayload.error || 'Playback failed', {
          trackTitle:
            normalizedPayload.track?.title ||
            usePlayerStore.getState().currentTrack?.title,
        });
        usePlayerStore
          .getState()
          .setPlaybackError(formattedWsErr.message, undefined, {
            retryable: formattedWsErr.retryable,
            code: formattedWsErr.code,
          });
        usePlayerStore.getState().setPlaybackState('error');
        syncTrackMetadataIfChanged();
        syncQueueAfterMetadata();
        return true;
      }

      if (
        effectiveStatus === 'loading' ||
        effectiveStatus === 'resolving' ||
        effectiveStatus === 'buffering'
      ) {
        usePlayerStore.getState().setPlaybackError(null);
        audioEngine.setIsDevStream(normalizedPayload.sourceId === 'development-sine');
        syncTrackMetadataIfChanged();
        syncQueueAfterMetadata();

        const basePosSec = Math.max(0, (normalizedPayload.basePositionMs ?? 0) / 1000);
        const transitionId =
          normalizedPayload.transitionId || `gen-${normalizedPayload.streamGeneration}`;
        const key = `${transitionId}:${normalizedPayload.streamGeneration}`;

        if (lastPreparedTransitionKey !== key) {
          lastPreparedTransitionKey = key;
          const providerLower = (normalizedPayload.track?.externalProvider || '').toLowerCase();
          const isExternalSource = Boolean(
            (providerLower && providerLower !== 'local_vault' && providerLower !== 'telegram_vault') ||
              normalizedPayload.sourceId === 'development-sine',
          );
          const usedNative = audioEngine.tryPrepareNativeJamTransition?.({
            roomId: activeRoom?.id || payload.roomId,
            trackId: normalizedPayload.trackId || normalizedPayload.track?.id,
            transitionId,
            generation: normalizedPayload.streamGeneration,
            basePositionSec: basePosSec,
            isExternalSource,
          });
          if (!usedNative) {
            void audioEngine.prepareJamTransition({
              transitionId,
              generation: normalizedPayload.streamGeneration,
              basePositionSec: basePosSec,
            });
          }
        }
        usePlayerStore
          .getState()
          .setPlaybackState(
            normalizedPayload.transitionPhase === 'preparing' ? 'buffering' : 'loading',
            usePlayerStore.getState().playbackGeneration,
          );
        return true;
      }

      lastPreparedTransitionKey = null;
      audioEngine.clearScheduledStart();
      syncTrackMetadataIfChanged();

      if (typeof normalizedPayload.basePositionMs === 'number') {
        const baseSec = Math.max(0, normalizedPayload.basePositionMs / 1000);
        audioEngine.setBasePosition(baseSec);
        usePlayerStore.getState().updateTelemetry({
          currentPlayheadSec: baseSec,
        });
      }

      syncQueueAfterMetadata();

      if (effectiveReason === 'paused' || effectiveStatus === 'paused') {
        audioEngine.pause();
        usePlayerStore.getState().setPlaybackState('paused');
        return true;
      }

      if (
        effectiveReason === 'stopped' ||
        effectiveStatus === 'stopped' ||
        effectiveReason === 'ended' ||
        effectiveStatus === 'ended' ||
        effectiveStatus === 'idle'
      ) {
        audioEngine.stop();
        const isPersonalMode = Boolean((payload as any).isPersonal) || !getActiveRoomContext();
        if (
          isPersonalMode &&
          (effectiveReason === 'ended' || effectiveStatus === 'ended') &&
          useQueueStore.getState().canNext()
        ) {
          void this.playNext();
          return true;
        }
        usePlayerStore.getState().setPlaybackState('idle');
        return true;
      }

      usePlayerStore.getState().setPlaybackState('idle');
      return true;
    }

    // Playing / Scheduled synchronized start state
    if (isStagingPersonalToTwin) {
      const basePositionMs = Math.max(0, normalizedPayload.basePositionMs ?? 0);
      const basePositionSec = basePositionMs / 1000;
      const serverStartAtMs =
        typeof normalizedPayload.startAtServerMs === 'number'
          ? normalizedPayload.startAtServerMs
          : normalizedPayload.startedAt
            ? new Date(normalizedPayload.startedAt).getTime()
            : undefined;
      if (typeof normalizedPayload.startAtServerMs === 'number') {
        const serverNowMs = roomSocket.getServerNowMs();
        const expectedPosSec = computeExpectedJamPositionSec({
          basePositionMs,
          startAtServerMs: normalizedPayload.startAtServerMs,
          serverNowMs,
          playbackRate: normalizedPayload.playbackRate ?? 1.0,
          durationSec,
        });
        void audioEngine.scheduleJamStart({
          transitionId: normalizedPayload.transitionId,
          generation: normalizedPayload.streamGeneration,
          basePositionSec,
          expectedPositionSec: expectedPosSec,
          startAtServerMs: normalizedPayload.startAtServerMs,
          getServerNowMs: () => roomSocket.getServerNowMs(),
        });
        startJamDriftMonitor();
        return true;
      }
      // Without startAtServerMs, only cut over once MSE has buffered playable init+media
      const mse = audioEngine.getMsePlayer();
      const ranges = mse?.getBufferedRanges?.() ?? [];
      const hasMedia = Boolean(mse?.hasInit?.() && ranges.length > 0 && ranges[ranges.length - 1][1] > ranges[0][0]);
      if (hasMedia) {
        audioEngine.setBasePosition(basePositionSec);
        void audioEngine.play();
        if (serverStartAtMs && Number.isFinite(serverStartAtMs)) {
          startJamDriftMonitor();
        }
      }
      return true;
    }

    usePlayerStore.getState().setPlaybackError(null);
    audioEngine.setIsDevStream(normalizedPayload.sourceId === 'development-sine');
    audioEngine.setJamModeSyncActive(true);
    syncTrackMetadataIfChanged();
    syncQueueAfterMetadata();

    const basePositionMs = Math.max(0, normalizedPayload.basePositionMs ?? 0);
    const basePositionSec = basePositionMs / 1000;
    const serverStartAtMs =
      typeof normalizedPayload.startAtServerMs === 'number'
        ? normalizedPayload.startAtServerMs
        : normalizedPayload.startedAt
          ? new Date(normalizedPayload.startedAt).getTime()
          : undefined;

    if (typeof normalizedPayload.startAtServerMs === 'number') {
      const serverNowMs = roomSocket.getServerNowMs();
      const expectedPosSec = computeExpectedJamPositionSec({
        basePositionMs,
        startAtServerMs: normalizedPayload.startAtServerMs,
        serverNowMs,
        playbackRate: normalizedPayload.playbackRate ?? 1.0,
        durationSec,
      });

      const providerLowerPlay = (normalizedPayload.track?.externalProvider || '').toLowerCase();
      const isExternalPlay = Boolean(
        (providerLowerPlay &&
          providerLowerPlay !== 'local_vault' &&
          providerLowerPlay !== 'telegram_vault') ||
          normalizedPayload.sourceId === 'development-sine',
      );
      if (
        !isExternalPlay &&
        (!audioEngine.isUsingNativeJamTransport() ||
          audioEngine.getNativeJamGeneration() !== normalizedPayload.streamGeneration)
      ) {
        audioEngine.tryPrepareNativeJamTransition({
          roomId: activeRoom?.id || payload.roomId,
          trackId: normalizedPayload.trackId || normalizedPayload.track?.id,
          transitionId:
            normalizedPayload.transitionId || `gen-${normalizedPayload.streamGeneration}`,
          generation: normalizedPayload.streamGeneration,
          basePositionSec: expectedPosSec,
          isExternalSource: isExternalPlay,
        });
      }

      const isFutureScheduledStart = normalizedPayload.startAtServerMs > serverNowMs + 8;
      void audioEngine.scheduleJamStart({
        transitionId: normalizedPayload.transitionId,
        generation: normalizedPayload.streamGeneration,
        basePositionSec,
        expectedPositionSec: expectedPosSec,
        startAtServerMs: normalizedPayload.startAtServerMs,
        getServerNowMs: () => roomSocket.getServerNowMs(),
      });

      const playerStateSnapshot = usePlayerStore.getState();
      if (playerStateSnapshot.isAutoplayBlocked || audioEngine.isAutoplayBlocked()) {
        if (playerStateSnapshot.playbackState !== 'paused') {
          playerStateSnapshot.setPlaybackState('paused');
        }
      } else if (!isFutureScheduledStart) {
        const diag = audioEngine.getDiagnostics();
        const nextState =
          diag.paused === false || diag.paused === null ? 'playing' : 'buffering';
        if (playerStateSnapshot.playbackState !== nextState) {
          playerStateSnapshot.setPlaybackState(nextState);
        }
      }
      startJamDriftMonitor();
      return true;
    }

    // Fallback when playing snapshot has no explicit startAtServerMs
    audioEngine.setBasePosition(basePositionSec);
    if (!audioEngine.getDiagnostics().wantPlay && !audioEngine.isAutoplayBlocked()) {
      void audioEngine.play();
    }
    const fallbackStore = usePlayerStore.getState();
    if (fallbackStore.isAutoplayBlocked || audioEngine.isAutoplayBlocked()) {
      if (fallbackStore.playbackState !== 'paused') {
        fallbackStore.setPlaybackState('paused');
      }
    } else if (fallbackStore.playbackState !== 'playing') {
      fallbackStore.setPlaybackState('playing');
    }
    if (serverStartAtMs && Number.isFinite(serverStartAtMs)) {
      startJamDriftMonitor();
    }
    return true;
  },

  /**
   * Fetches the latest authoritative queue for an active room and updates QueueStore.
   */
  async fetchAndSyncRoomQueue(roomId: string): Promise<void> {
    try {
      const items = await queueApi.getQueue(roomId);
      this.syncRoomQueue(items);
    } catch (err) {
      console.warn('[PlaybackService] Failed to sync room queue:', err);
    }
  },

  /**
   * Creates a private 2-person Jam with safe, position-preserving Personal-to-Jam handoff.
   */
  async createRoomWithHandoff(dto: CreateRoomDto = {}): Promise<RoomDto> {
    const playerState = usePlayerStore.getState();
    const queueState = useQueueStore.getState();
    const existingRoomCtx = getActiveRoomContext();
    const hasActivePersonalTrack =
      !existingRoomCtx &&
      Boolean(playerState.currentTrack) &&
      !['idle', 'stopped', 'ended', 'error'].includes(playerState.playbackState);

    let handoffPayload = dto.handoff;
    if (!handoffPayload) {
      if (hasActivePersonalTrack && playerState.currentTrack) {
        const t = playerState.currentTrack;
        const upcomingItems =
          queueState.currentIndex >= 0
            ? queueState.items.slice(queueState.currentIndex + 1)
            : queueState.items;

        const mappedQueue: RoomHandoffQueueItemDto[] = upcomingItems.map((q) => {
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q.id);
          return {
            trackId: isUuid ? q.id : undefined,
            provider: q.provider,
            externalId: q.externalId,
            title: q.title,
            artistName: q.artist,
            albumTitle: q.album,
            coverUrl: q.artworkUrl,
            durationMs: q.durationMs || (q.durationSec ? q.durationSec * 1000 : undefined),
          };
        });

        const trackUuid = t.trackId || t.id;
        const isUuidTrack = Boolean(
          trackUuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trackUuid),
        );
        const isPlayingPersonal =
          playerState.playbackState === 'playing' ||
          playerState.playbackState === 'loading' ||
          playerState.playbackState === 'buffering' ||
          playerState.playbackState === 'resolving';
        const isDirectPersonal = audioEngine.isUsingDirectPersonalTransport();
        const livePlayheadSec = isDirectPersonal
          ? audioEngine.getCurrentTimeSec()
          : playerState.telemetry.currentPlayheadSec || 0;

        handoffPayload = {
          transferPersonalPlayback: true,
          deferPersonalStop: isDirectPersonal && isPlayingPersonal,
          trackId: isUuidTrack ? trackUuid : undefined,
          provider: t.provider || undefined,
          externalId: t.externalId || undefined,
          title: t.title,
          artistName: t.artist,
          albumTitle: t.album,
          coverUrl: t.artworkUrl,
          durationMs: t.durationSec ? t.durationSec * 1000 : undefined,
          positionMs: Math.max(0, Math.round(livePlayheadSec * 1000)),
          isPlaying: isPlayingPersonal,
          queue: mappedQueue,
        };
      } else {
        handoffPayload = { transferPersonalPlayback: false };
      }
    }

    const directActiveAtStart = audioEngine.isUsingDirectPersonalTransport();
    const newRoom = await roomsApi.createRoom({
      ...dto,
      title: (dto.title || '').trim() || 'Twin Session',
      isPrivate: true,
      maxMembers: 2,
      handoff: handoffPayload,
    });

    const handoffStatus = newRoom.handoffResult?.status ?? 'idle';
    const roomStore = useRoomStore.getState();
    const uiStore = useUiStore.getState();

    // Update client room context immediately
    lastPreparedTransitionKey = null;
    stopJamDriftMonitor();

    if (handoffStatus === 'playing') {
      const targetSec = (newRoom.handoffResult?.basePositionMs ?? 0) / 1000;
      const pbTrack = newRoom.playback?.track;
      const current = playerState.currentTrack;

      if (directActiveAtStart && audioEngine.isUsingDirectPersonalTransport()) {
        // Keep Personal Direct Play audio playing seamlessly while Twin WS + FFmpeg + MSE prepares.
        ensureJamSyncBindings();
        const handoffId = ++activeTwinHandoffId;
        clearTwinHandoffTimer();

        const handleStagingAbort = (reason: string) => {
          clearTwinHandoffTimer();
          if (handoffId !== activeTwinHandoffId) return;
          roomSocket.leaveRoom();
          void roomsApi.leaveRoom(newRoom.id).catch(() => {});
          useRoomStore.getState().reset();
          useUiStore.getState().setActiveRoom(null);
          useUiStore.getState().addToast({
            type: 'error',
            message: reason || 'Could not prepare Twin playback; keeping Personal playback active.',
          });
        };

        audioEngine.beginSeamlessTwinStaging({
          onCommitted: () => {
            clearTwinHandoffTimer();
            if (handoffId !== activeTwinHandoffId) return;
            const latestPb = useRoomStore.getState().playbackState;
            const nextMeta = {
              id: latestPb?.trackId || pbTrack?.id || newRoom.playback?.trackId || current?.id,
              trackId: latestPb?.trackId || pbTrack?.id || newRoom.playback?.trackId || current?.trackId,
              title: latestPb?.track?.title || pbTrack?.title || current?.title || 'Room Track',
              artist:
                latestPb?.track?.artistName ||
                latestPb?.track?.artist ||
                pbTrack?.artistName ||
                pbTrack?.artist?.name ||
                current?.artist ||
                'Unknown Artist',
              album:
                latestPb?.track?.albumTitle ||
                latestPb?.track?.album ||
                pbTrack?.albumTitle ||
                pbTrack?.album?.title ||
                current?.album ||
                newRoom.title,
              artworkUrl: latestPb?.track?.coverUrl || pbTrack?.coverUrl || current?.artworkUrl,
              durationSec: latestPb?.track?.durationMs
                ? Math.round(latestPb.track.durationMs / 1000)
                : pbTrack?.durationMs
                  ? Math.round(pbTrack.durationMs / 1000)
                  : current?.durationSec,
              isLiveStream: false,
              provider: latestPb?.track?.externalProvider || pbTrack?.externalProvider || current?.provider,
              externalId: latestPb?.track?.externalId || pbTrack?.externalId || current?.externalId,
            };
            audioEngine.setTrackMetadata(nextMeta);
            usePlayerStore.getState().setPlaybackState('playing');
            void personalPlaybackApi.stopPlayback().catch(() => {});
          },
          onAborted: handleStagingAbort,
        });

        twinHandoffTimer = setTimeout(() => {
          twinHandoffTimer = null;
          if (audioEngine.isStagingTwinFromPersonal()) {
            audioEngine.abortSeamlessTwinStaging(
              'Twin playback preparation timed out; keeping Personal playback active.',
            );
          }
        }, TWIN_STAGING_TIMEOUT_MS);

        roomStore.setRoom(newRoom);
        roomStore.setJoined(true);
        uiStore.setActiveRoom(newRoom.id, newRoom.title);
        audioEngine.clearGenerationGate?.();
        void audioEngine.prepareTransition(targetSec, true);
        await roomSocket.joinRoom(newRoom.id, { autoPlay: true, preserveTransition: true });
      } else {
        roomStore.setRoom(newRoom);
        roomStore.setJoined(true);
        uiStore.setActiveRoom(newRoom.id, newRoom.title);
        audioEngine.setJamModeSyncActive(true);
        audioEngine.clearGenerationGate?.();
        audioEngine.setTrackMetadata({
          id: pbTrack?.id || newRoom.playback?.trackId || current?.id,
          trackId: pbTrack?.id || newRoom.playback?.trackId || current?.trackId,
          title: pbTrack?.title || current?.title || 'Room Track',
          artist: pbTrack?.artistName || pbTrack?.artist?.name || current?.artist || 'Unknown Artist',
          album: pbTrack?.albumTitle || pbTrack?.album?.title || current?.album || newRoom.title,
          artworkUrl: pbTrack?.coverUrl || current?.artworkUrl,
          durationSec: pbTrack?.durationMs ? Math.round(pbTrack.durationMs / 1000) : current?.durationSec,
          isLiveStream: false,
          provider: pbTrack?.externalProvider || current?.provider,
          externalId: pbTrack?.externalId || current?.externalId,
        });
        const handoffGen = usePlayerStore.getState().playbackGeneration;
        audioEngine.setClientPlaybackGeneration(handoffGen);
        playerState.updateTelemetry({ currentPlayheadSec: targetSec }, handoffGen);
        void audioEngine.prepareTransition(targetSec, true);
        playerState.setPlaybackState('buffering', handoffGen);
        await roomSocket.joinRoom(newRoom.id, { autoPlay: true, preserveTransition: true });
      }
    } else if (handoffStatus === 'paused') {
      roomStore.setRoom(newRoom);
      roomStore.setJoined(true);
      uiStore.setActiveRoom(newRoom.id, newRoom.title);
      const targetSec = (newRoom.handoffResult?.basePositionMs ?? 0) / 1000;
      const pbTrack = newRoom.playback?.track;
      const current = playerState.currentTrack;
      audioEngine.resetSession(false);
      audioEngine.setJamModeSyncActive(true);
      audioEngine.setTrackMetadata({
        id: pbTrack?.id || newRoom.playback?.trackId || current?.id,
        trackId: pbTrack?.id || newRoom.playback?.trackId || current?.trackId,
        title: pbTrack?.title || current?.title || 'Room Track',
        artist: pbTrack?.artistName || pbTrack?.artist?.name || current?.artist || 'Unknown Artist',
        album: pbTrack?.albumTitle || pbTrack?.album?.title || current?.album || newRoom.title,
        artworkUrl: pbTrack?.coverUrl || current?.artworkUrl,
        durationSec: pbTrack?.durationMs ? Math.round(pbTrack.durationMs / 1000) : current?.durationSec,
        isLiveStream: false,
        provider: pbTrack?.externalProvider || current?.provider,
        externalId: pbTrack?.externalId || current?.externalId,
      });
      audioEngine.setBasePosition(targetSec);
      playerState.updateTelemetry({ currentPlayheadSec: targetSec });
      playerState.setPlaybackState('paused');
      await roomSocket.joinRoom(newRoom.id, { autoPlay: false, preserveTransition: true });
    } else if (handoffStatus === 'failed') {
      if (directActiveAtStart && audioEngine.isUsingDirectPersonalTransport()) {
        // Keep active Personal Direct Play uninterrupted if Twin handoff fails
        uiStore.addToast({
          type: 'error',
          message: newRoom.handoffResult?.error || 'Could not hand off playback to Twin; continuing Personal playback.',
        });
        return newRoom;
      }
      roomStore.setRoom(newRoom);
      roomStore.setJoined(true);
      uiStore.setActiveRoom(newRoom.id, newRoom.title);
      // Handoff failed gracefully: enter room cleanly without indefinite buffering and notify clearly
      audioEngine.resetSession(false);
      playerState.setPlaybackState('idle');
      await roomSocket.joinRoom(newRoom.id, { autoPlay: false, preserveTransition: true });
      uiStore.addToast({
        type: 'error',
        message: newRoom.handoffResult?.error || 'Could not hand off playback to the room; room started idle.',
      });
    } else {
      roomStore.setRoom(newRoom);
      roomStore.setJoined(true);
      uiStore.setActiveRoom(newRoom.id, newRoom.title);
      // Empty / idle personal player -> room starts cleanly idle with zero buffering spinner
      playerState.reset();
      audioEngine.resetSession(false, usePlayerStore.getState().playbackGeneration);
      useQueueStore.getState().clearQueue();
      await roomSocket.joinRoom(newRoom.id, { autoPlay: false, preserveTransition: true });
    }

    await this.fetchAndSyncRoomQueue(newRoom.id);
    return newRoom;
  },

  /**
   * Hydrates a joined Jam session (from invite code or deep link) cleanly:
   * initializes single-flight MSE engine, hydrates authoritative Jam snapshot BEFORE
   * audio frames arrive, and connects to the Jam WebSocket without losing position.
   */
  async hydrateJoinedJam(joined: RoomDto): Promise<void> {
    ensureJamSyncBindings();
    lastPreparedTransitionKey = null;
    stopJamDriftMonitor();
    activeRequestId += 1;

    const roomStore = useRoomStore.getState();
    const playerStore = usePlayerStore.getState();

    // Clear any prior Solo stream gates before joining Jam's stream generation space
    audioEngine.clearGenerationGate?.();
    roomStore.setRoom(joined);
    roomStore.setJoined(true);
    useUiStore.getState().setActiveRoom(joined.id, joined.title);

    const snapshot = await roomsApi.getJamState(joined.id).catch(() => null);
    const hasActiveTrack = Boolean(snapshot?.trackId || joined.playback?.trackId);
    const shouldAutoPlay = Boolean(snapshot?.isPlaying ?? joined.playback?.isPlaying);

    if (snapshot) {
      if (hasActiveTrack && shouldAutoPlay) {
        const basePosSec = Math.max(0, (snapshot.basePositionMs ?? 0) / 1000);
        audioEngine.setBasePosition(basePosSec);
      }
      this.applyAuthoritativeJamState(snapshot, { force: true, source: 'join_hydrate' });
    } else if (!hasActiveTrack) {
      playerStore.reset();
      audioEngine.resetSession(false, usePlayerStore.getState().playbackGeneration);
      useQueueStore.getState().clearQueue();
    }

    await roomSocket.joinRoom(joined.id, {
      autoPlay: shouldAutoPlay,
      preserveTransition: hasActiveTrack,
    });

    if (!snapshot?.queue) {
      await this.fetchAndSyncRoomQueue(joined.id);
    }
  },

  /**
   * Recovers Jam playback locally on error/stall without restarting Host playback
   * unless the authoritative server Jam itself is in an error state.
   */
  async retryJamPlayback(): Promise<boolean> {
    const playerStore = usePlayerStore.getState();
    if (playerStore.isAutoplayBlocked) {
      return this.resumeBlockedAudio();
    }

    const roomCtx = getActiveRoomContext();
    const currentTrack = playerStore.currentTrack;

    if (roomCtx) {
      audioEngine.unlockAudioContext?.();
      const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
      if (fresh) {
        if (fresh.status === 'error' && currentTrack && (currentTrack.trackId || currentTrack.id)) {
          return this.playTrack({
            ...currentTrack,
            id: currentTrack.trackId || currentTrack.id!,
          });
        }
        audioEngine.clearGenerationGate?.();
        playerStore.setPlaybackError(null);
        this.applyAuthoritativeJamState(fresh, { force: true, source: 'user_retry' });
        if (fresh.isPlaying) {
          roomSocket.requestResync();
        }
        return true;
      }
    }

    const trackId = currentTrack?.id || currentTrack?.trackId;
    if (trackId && currentTrack) {
      return this.playTrack({
        ...currentTrack,
        id: trackId,
      });
    }
    return false;
  },

  /**
   * Authoritatively starts playback of a catalog track.
   * Resolves or creates an active room / personal session, submits playback request,
   * updates player state immediately (optimistic UI), and syncs active queue.
   */
  async playTrack(
    track: PlayableTrack,
    _navigate?: (path: string) => void,
    queueContext?: PlayableTrack[],
    _options?: { forceReplaceRoom?: boolean },
  ): Promise<boolean> {
    const t0 = performance.now();
    const requestId = ++activeRequestId;
    activeSelectionIntentId += 1;
    console.log(`[PlaybackService] [T0] User clicked play for "${track.title}" (reqId=${requestId})`);

    const { isAuthenticated, user, loginWithDev } = useAuthStore.getState();
    const { addToast, openModal } = useUiStore.getState();

    // 1. Resolve artist and album strings cleanly
    const artistName =
      track.artistName ||
      (typeof track.artist === 'string'
        ? track.artist
        : track.artist?.name) ||
      'Unknown Artist';

    const albumTitle =
      track.albumTitle ||
      (track.album && typeof track.album !== 'string'
        ? track.album.title
        : typeof track.album === 'string'
        ? track.album
        : undefined) ||
      undefined;

    const durationSec = track.durationSec
      ? track.durationSec
      : track.durationMs
      ? Math.round(track.durationMs / 1000)
      : undefined;

    // 2. Check active Room Mode context (persists across Discover, Search, Library until Leave Room)
    const initialRoomCtx = getActiveRoomContext();

    // 3. Ensure user is authenticated before changing player state
    if (!isAuthenticated || !user) {
      const isDev = Boolean(
        import.meta.env.DEV &&
        import.meta.env.VITE_ENABLE_DEV_LOGIN === 'true'
      );

      if (isDev) {
        try {
          await loginWithDev('AliceHost', 'admin');
        } catch {
          openModal('telegram-login');
          addToast({
            type: 'info',
            message: 'Please connect to Afterhours to start listening.',
          });
          return false;
        }
      } else {
        openModal('telegram-login');
        addToast({
          type: 'info',
          message: 'Please connect to Afterhours to start listening.',
        });
        return false;
      }
    }

    const currentUser = useAuthStore.getState().user;
    if (!currentUser || requestId !== activeRequestId) {
      return false;
    }

    // Check playability capability
    if (track.isPlayable === false) {
      addToast({
        type: 'info',
        message: 'This track is metadata-only and cannot be streamed.',
      });
      return false;
    }

    const roomCtx = getActiveRoomContext() || initialRoomCtx;

    // 4. Create new client track-selection generation & reset UI progress/buffer/seeking atomically [T1]
    const trackMeta = {
      id: track.id,
      trackId: track.id,
      canonicalTrackId: track.canonicalTrackId,
      title: track.title,
      artist: artistName,
      album: albumTitle || (roomCtx ? roomCtx.room.title : 'Personal Library'),
      artworkUrl: track.coverUrl || track.artworkUrl || undefined,
      durationSec,
      isLiveStream: false,
      provider: track.provider || undefined,
      externalId: track.externalId || undefined,
    };
    const preSelectionStreamGen = Math.max(0, audioEngine.getDiagnostics().activeGeneration ?? 0);
    const playbackGen = usePlayerStore.getState().beginTrackSelection(trackMeta, {
      playbackState: 'loading',
    });
    pendingTrackSelection = {
      playbackGeneration: playbackGen,
      trackId: track.id,
      canonicalTrackId: track.canonicalTrackId,
      isRoom: Boolean(roomCtx),
      preSelectionStreamGen,
      inFlight: true,
      awaitingStreamConfirmation: true,
    };

    // Clear any in-flight Twin staging when user explicitly picks a new track
    activeTwinHandoffId += 1;
    clearTwinHandoffTimer();

    // Stop previous audio immediately, clear buffers, and bind client generation to audio engine
    stopJamDriftMonitor();
    audioEngine.setClientPlaybackGeneration(playbackGen);
    audioEngine.setJamModeSyncActive(Boolean(roomCtx));
    if (roomCtx) {
      void audioEngine.prepareTransition(0, false, playbackGen);
    } else {
      audioEngine.stop({ preservePlaybackState: true });
    }
    audioEngine.setIsDevStream(false);
    audioEngine.setTrackMetadata(trackMeta);
    console.log(`[PlaybackService] [T1] Selection acknowledged in UI at +${Math.round(performance.now() - t0)}ms`);

    // 5. Queue Context Synchronization (Solo Mode sets context; Room Mode preserves collaborative queue)
    if (!roomCtx) {
      if (queueContext && queueContext.length > 0) {
        const queueItems: QueueItem[] = queueContext.map((t) => ({
          id: t.id,
          canonicalTrackId: t.canonicalTrackId,
          title: t.title,
          artist:
            t.artistName ||
            (typeof t.artist === 'string' ? t.artist : t.artist?.name) ||
            'Unknown Artist',
          album:
            t.albumTitle ||
            (t.album && typeof t.album !== 'string' ? t.album.title : typeof t.album === 'string' ? t.album : undefined),
          artworkUrl: t.coverUrl || t.artworkUrl || undefined,
          durationSec: t.durationSec ? t.durationSec : t.durationMs ? Math.round(t.durationMs / 1000) : undefined,
          durationMs: t.durationMs,
          provider: t.provider || undefined,
          externalId: t.externalId || undefined,
          isPlayable: t.isPlayable,
        }));
        const currentIdx = queueItems.findIndex((item) => item.id === track.id);
        useQueueStore.getState().setQueue(queueItems, currentIdx >= 0 ? currentIdx : 0);
      } else {
        const existingQueue = useQueueStore.getState().items;
        if (existingQueue.length === 0) {
          useQueueStore.getState().setQueue([
            {
              id: track.id,
              canonicalTrackId: track.canonicalTrackId,
              title: track.title,
              artist: artistName,
              album: albumTitle,
              artworkUrl: track.coverUrl || track.artworkUrl || undefined,
              durationSec,
              durationMs: track.durationMs,
              provider: track.provider || undefined,
              externalId: track.externalId || undefined,
              isPlayable: track.isPlayable,
            },
          ], 0);
        }
      }
    }

    const revForPlay = roomCtx ? getJamRevisionForMutation(roomCtx.room.id) : undefined;
    const isExternal = !isCanonicalUuid(track.id) && Boolean(track.provider && track.externalId);
    const basePayload = isExternal
      ? {
          provider: track.provider || undefined,
          externalId: track.externalId || undefined,
          title: track.title,
          artistName,
          albumTitle,
          coverUrl: track.coverUrl || track.artworkUrl || undefined,
          durationMs: track.durationMs || (durationSec ? durationSec * 1000 : undefined),
        }
      : {
          trackId: track.id,
        };
    const playbackPayload = roomCtx
      ? {
          ...basePayload,
          seekPositionMs: 0,
          ...(revForPlay ? { expectedRevision: revForPlay } : {}),
        }
      : basePayload;

    // Case A: Collaborative Room Mode (across Room, Discover, Search, Library while joined)
    if (roomCtx) {
      ensureJamSyncBindings();
      try {
        console.log(`[PlaybackService] [T2] Room startPlayback at +${Math.round(performance.now() - t0)}ms`);
        await roomsApi.startPlayback(roomCtx.room.id, playbackPayload);

        if (
          requestId !== activeRequestId ||
          playbackGen !== usePlayerStore.getState().playbackGeneration
        ) {
          console.log(`[PlaybackService] Stale room playback request discarded (reqId=${requestId})`);
          return false;
        }
        if (pendingTrackSelection?.playbackGeneration === playbackGen) {
          pendingTrackSelection.inFlight = false;
        }

        addToast({
          type: 'success',
          message: `Playing "${track.title}" in ${roomCtx.room.title}`,
        });

        return true;
      } catch (err: any) {
        if (
          requestId !== activeRequestId ||
          playbackGen !== usePlayerStore.getState().playbackGeneration
        ) {
          return false;
        }
        if (pendingTrackSelection?.playbackGeneration === playbackGen) {
          pendingTrackSelection.inFlight = false;
          pendingTrackSelection.awaitingStreamConfirmation = false;
        }
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (playbackGen !== usePlayerStore.getState().playbackGeneration) return false;
          if (fresh) {
            this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          }
          addToast({ type: 'info', message: 'Twin state updated — please retry.' });
          return false;
        }
        console.error('[PlaybackService] Room playback request failed:', err);
        const formatted = formatPlaybackError(err, {
          trackTitle: track.title,
          action: 'play',
        });
        if (!formatted.shouldDisplay) {
          return false;
        }
        audioEngine.stop();
        usePlayerStore.getState().setPlaybackError(formatted.message, playbackGen, {
          retryable: formatted.retryable,
          code: formatted.code,
        });
        usePlayerStore.getState().setPlaybackState('error', playbackGen);
        addToast({
          type: 'error',
          message: formatted.message,
          ...(formatted.retryable
            ? {
                action: {
                  label: 'Retry',
                  onClick: () => {
                    void this.playTrack(track, _navigate, queueContext, _options);
                  },
                },
              }
            : {}),
        });
        return false;
      }
    }

    // Case B: Default Personal / Solo Listening Mode (only when not in a Room)
    stopJamDriftMonitor();
    audioEngine.setJamModeSyncActive(false);
    ensureJamSyncBindings();
    const prePlayPersonalDbGen = lastPersonalServerGen;
    if (prePlayPersonalDbGen > 0) {
      minPersonalServerGen = Math.max(minPersonalServerGen, prePlayPersonalDbGen + 1);
    }
    try {
      console.log(`[PlaybackService] [T2] Personal startPlayback at +${Math.round(performance.now() - t0)}ms`);
      useRoomStore.getState().setRoom(null);

      const started = isExternal
        ? await personalPlaybackApi.startPlayback(playbackPayload)
        : await personalPlaybackApi.startPlayback(track.id);

      if (
        requestId !== activeRequestId ||
        playbackGen !== usePlayerStore.getState().playbackGeneration
      ) {
        console.log(`[PlaybackService] Stale personal playback request discarded (reqId=${requestId})`);
        return false;
      }

      this.recordPersonalServerGeneration(started?.streamGeneration, { syncFloor: true });

      const persistedTrackId =
        typeof started?.trackId === 'string' && started.trackId.trim()
          ? started.trackId.trim()
          : typeof started?.track?.id === 'string' && started.track.id.trim()
            ? started.track.id.trim()
            : undefined;
      if (persistedTrackId && isCanonicalUuid(persistedTrackId)) {
        const activeMeta = usePlayerStore.getState().currentTrack;
        if (activeMeta && playbackGen === usePlayerStore.getState().playbackGeneration) {
          usePlayerStore.getState().setCurrentTrack({
            ...activeMeta,
            id: persistedTrackId,
            trackId: persistedTrackId,
            canonicalTrackId:
              started?.track?.canonicalTrackId ?? activeMeta.canonicalTrackId,
            title: started?.track?.title || activeMeta.title,
            artist:
              started?.track?.artistName ||
              started?.track?.artist?.name ||
              activeMeta.artist,
            album:
              started?.track?.albumTitle ||
              started?.track?.album?.title ||
              activeMeta.album,
            artworkUrl: started?.track?.coverUrl || activeMeta.artworkUrl,
            durationSec:
              started?.track?.durationMs && started.track.durationMs > 0
                ? Math.round(started.track.durationMs / 1000)
                : activeMeta.durationSec,
          });
        }
      }

      if (started?.transportMode === 'direct' && started?.streamUrl) {
        if (roomSocket.isPersonal()) {
          roomSocket.leaveRoom();
        }
        await audioEngine.startDirectPlayback({
          streamUrl: started.streamUrl,
          startPositionSec: (started.basePositionMs || 0) / 1000,
          clientGeneration: playbackGen,
        });
        if (
          requestId !== activeRequestId ||
          playbackGen !== usePlayerStore.getState().playbackGeneration
        ) {
          return false;
        }
        if (pendingTrackSelection?.playbackGeneration === playbackGen) {
          pendingTrackSelection.inFlight = false;
          pendingTrackSelection.awaitingStreamConfirmation = false;
        }
      } else {
        void audioEngine.prepareTransition(0, true, playbackGen);
        await roomSocket.joinPersonalSession(currentUser.id);
        if (
          requestId !== activeRequestId ||
          playbackGen !== usePlayerStore.getState().playbackGeneration
        ) {
          return false;
        }
        if (pendingTrackSelection?.playbackGeneration === playbackGen) {
          pendingTrackSelection.inFlight = false;
        }
      }

      console.log(`[PlaybackService] Personal playback connected at +${Math.round(performance.now() - t0)}ms`);
      addToast({
        type: 'success',
        message: `Playing "${track.title}" in Personal Listening`,
      });

      void this.refreshPersonalSmartQueue();

      return true;
    } catch (err: any) {
      if (
        requestId !== activeRequestId ||
        playbackGen !== usePlayerStore.getState().playbackGeneration
      ) {
        return false;
      }
      if (prePlayPersonalDbGen >= 0) {
        minPersonalServerGen = Math.min(minPersonalServerGen, prePlayPersonalDbGen);
      }
      if (pendingTrackSelection?.playbackGeneration === playbackGen) {
        pendingTrackSelection.inFlight = false;
        pendingTrackSelection.awaitingStreamConfirmation = false;
      }
      console.error('[PlaybackService] Personal playback request failed:', err);
      const formatted = formatPlaybackError(err, {
        trackTitle: track.title,
        action: 'play',
      });
      if (!formatted.shouldDisplay) {
        return false;
      }
      audioEngine.stop();
      usePlayerStore.getState().setPlaybackError(formatted.message, playbackGen, {
        retryable: formatted.retryable,
        code: formatted.code,
      });
      usePlayerStore.getState().setPlaybackState('error', playbackGen);
      addToast({
        type: 'error',
        message: formatted.message,
        ...(formatted.retryable
          ? {
              action: {
                label: 'Retry',
                onClick: () => {
                  void this.playTrack(track, _navigate, queueContext, _options);
                },
              },
            }
          : {}),
      });
      return false;
    }
  },

  /**
   * Resolves a single catalog track (e.g. from Artist Profile or Album page) to a verified
   * full-length playable source via CanonicalTrack cross-provider resolution.
   */
  async resolveCatalogTrackForPlayback(
    rawTrack: PlayableTrack,
    bypassCache = false,
  ): Promise<PlayableTrack> {
    const mapped = toPlayableTrackFromCatalog(rawTrack);
    if (
      mapped.isPlayable !== false &&
      (mapped.preferredTrackId || (mapped.provider && mapped.provider !== 'deezer'))
    ) {
      return mapped;
    }

    if (!mapped.canonicalTrackId) {
      return mapped;
    }

    const res = await catalogApi.resolveCanonicalTrack(mapped.canonicalTrackId, bypassCache);
    if (res.playable && (res.preferredTrackId || (res.preferredProvider && res.preferredExternalId))) {
      return {
        ...mapped,
        id:
          res.preferredTrackId ||
          `${res.preferredProvider}:${res.preferredExternalId}`,
        provider: res.preferredProvider || mapped.provider,
        externalId: res.preferredExternalId || mapped.externalId,
        preferredTrackId: res.preferredTrackId,
        preferredProvider: res.preferredProvider,
        preferredExternalId: res.preferredExternalId,
        isPlayable: true,
        isPreviewOnly: false,
        resolutionStatus: res.status,
        resolutionReason: res.reason,
      };
    }

    return {
      ...mapped,
      isPlayable: false,
      isPreviewOnly: res.isPreviewOnly,
      resolutionStatus: res.status,
      resolutionReason: res.reason,
    };
  },

  /**
   * Play an ordered or shuffled collection of tracks (e.g., Album tracklist or Artist top tracks)
   * using canonical playback & existing Personal/Jam queue infrastructure.
   */
  async playTrackCollection(
    rawTracks: PlayableTrack[],
    navigate?: (path: string) => void,
    options?: { shuffle?: boolean },
  ): Promise<boolean> {
    const selectionIntent = this.beginSelectionIntent();
    const { addToast } = useUiStore.getState();
    const mapped = (rawTracks || []).map(toPlayableTrackFromCatalog);

    // Resolve any unresolved catalog tracks with canonicalTrackId in bounded batches
    const unresolvedIds = Array.from(
      new Set(
        mapped
          .filter(
            (t) =>
              t.isPlayable === false &&
              Boolean(t.canonicalTrackId),
          )
          .map((t) => t.canonicalTrackId as string),
      ),
    );

    const resolutionMap = new Map<
      string,
      Awaited<ReturnType<typeof catalogApi.resolveCanonicalTrack>>
    >();
    if (unresolvedIds.length > 0) {
      for (let i = 0; i < unresolvedIds.length; i += 20) {
        if (!this.isSelectionIntentCurrent(selectionIntent)) {
          return false;
        }
        const chunk = unresolvedIds.slice(i, i + 20);
        try {
          const batch = await catalogApi.resolveCanonicalBatch(chunk);
          if (!this.isSelectionIntentCurrent(selectionIntent)) {
            return false;
          }
          for (const item of batch.results || []) {
            resolutionMap.set(item.canonicalTrackId, item);
          }
        } catch {
          // Best-effort batch resolution; already-playable tracks still proceed
        }
      }
    }

    if (!this.isSelectionIntentCurrent(selectionIntent)) {
      return false;
    }

    const enriched = mapped.map((t) => {
      if (t.isPlayable !== false || !t.canonicalTrackId) return t;
      const res = resolutionMap.get(t.canonicalTrackId);
      if (!res || !res.playable) {
        return {
          ...t,
          isPlayable: false,
          isPreviewOnly: res?.isPreviewOnly ?? t.isPreviewOnly,
          resolutionStatus: res?.status,
          resolutionReason: res?.reason,
        };
      }
      return {
        ...t,
        id:
          res.preferredTrackId ||
          (res.preferredProvider && res.preferredExternalId
            ? `${res.preferredProvider}:${res.preferredExternalId}`
            : t.id),
        provider: res.preferredProvider || t.provider,
        externalId: res.preferredExternalId || t.externalId,
        preferredTrackId: res.preferredTrackId,
        preferredProvider: res.preferredProvider,
        preferredExternalId: res.preferredExternalId,
        isPlayable: true,
        isPreviewOnly: false,
        resolutionStatus: res.status,
      };
    });

    const playable = enriched.filter((t) => t.isPlayable !== false);
    const skippedCount = enriched.length - playable.length;

    if (playable.length === 0) {
      addToast({
        type: 'info',
        message: 'No full-track streamable assets are currently available for this release.',
      });
      return false;
    }

    if (skippedCount > 0) {
      addToast({
        type: 'info',
        message: `Playing ${playable.length} track(s); skipped ${skippedCount} unavailable track(s).`,
      });
    }

    const ordered = [...playable];
    if (options?.shuffle) {
      for (let i = ordered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
      }
      if (!useQueueStore.getState().shuffleEnabled) {
        useQueueStore.getState().toggleShuffle();
      }
    }

    const roomCtx = getActiveRoomContext();
    const started = await this.playTrack(ordered[0], navigate, ordered, {
      forceReplaceRoom: true,
    });

    if (started && roomCtx && ordered.length > 1) {
      for (const nextItem of ordered.slice(1, 20)) {
        if (!this.isSelectionIntentCurrent(selectionIntent)) {
          break;
        }
        await this.addToQueue(nextItem, roomCtx.room.id, { position: 'end' });
      }
    }
    return started;
  },

  /**
   * Play next track in queue or Jam (atomic single-endpoint skip in Jam mode)
   */
  async playNext(): Promise<boolean> {
    this.beginSelectionIntent();
    const roomCtx = getActiveRoomContext();

    if (roomCtx) {
      try {
        await roomsApi.skipPlayback(roomCtx.room.id, getJamRevisionForMutation(roomCtx.room.id));
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Twin state synced with latest update.' });
          return false;
        }
        useUiStore.getState().addToast({
          type: 'error',
          message: extractApiErrorMessage(err, 'Failed to skip track.'),
        });
        return false;
      }
    }

    const nextTrack = useQueueStore.getState().nextTrack();
    if (!nextTrack) {
      usePlayerStore.getState().setPlaybackState('idle');
      return false;
    }

    return this.playTrack(nextTrack);
  },

  /**
   * Play previous track (atomic server navigation in Jam mode; personal history/restart otherwise)
   */
  async playPrevious(): Promise<boolean> {
    this.beginSelectionIntent();
    const roomCtx = getActiveRoomContext();

    if (roomCtx) {
      try {
        await roomsApi.previousPlayback(
          roomCtx.room.id,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Twin state synced with latest update.' });
          return false;
        }
        useUiStore.getState().addToast({
          type: 'info',
          message: extractApiErrorMessage(err, 'No previous track available.'),
        });
        return false;
      }
    }

    const playheadSec = usePlayerStore.getState().telemetry.currentPlayheadSec;
    if (playheadSec > 3.0) {
      const current = useQueueStore.getState().getCurrentItem();
      if (current) {
        return this.playTrack(current);
      }
    }

    const prevTrack = useQueueStore.getState().prevTrack();
    if (prevTrack) {
      return this.playTrack(prevTrack);
    }

    const current = useQueueStore.getState().getCurrentItem();
    if (current) {
      return this.playTrack(current);
    }

    return false;
  },

  /**
   * Seek playback to target offset in seconds (collaborative in Jam mode)
   */
  async seekTo(targetSec: number): Promise<boolean> {
    const targetMs = Math.max(0, Math.round(targetSec * 1000));
    const currentTrack = usePlayerStore.getState().currentTrack;
    if (!currentTrack) return false;

    const currentGen = usePlayerStore.getState().playbackGeneration;
    const preSeekPlayheadSec = usePlayerStore.getState().telemetry.currentPlayheadSec;
    const safeTargetSec = Math.max(0, targetSec);
    const roomCtx = getActiveRoomContext();

    if (roomCtx) {
      try {
        stopJamDriftMonitor();
        audioEngine.setJamModeSyncActive(true);
        usePlayerStore.getState().setSeeking(true, currentGen);
        usePlayerStore.getState().updateTelemetry(
          {
            currentPlayheadSec: safeTargetSec,
            bufferedEndSec: 0,
            bufferedRanges: [],
            driftSec: 0,
            bufferHealthRatio: 0,
          },
          currentGen,
        );
        void audioEngine.prepareTransition(safeTargetSec, false, currentGen);
        usePlayerStore.getState().setPlaybackState('buffering', currentGen);
        await roomsApi.seekPlayback(
          roomCtx.room.id,
          targetMs,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        return true;
      } catch (err: any) {
        usePlayerStore.getState().setSeeking(false, currentGen);
        if (currentGen !== usePlayerStore.getState().playbackGeneration) return false;
        usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: preSeekPlayheadSec }, currentGen);
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (currentGen !== usePlayerStore.getState().playbackGeneration) return false;
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Twin state synced with latest update.' });
          return false;
        }
        console.warn('[PlaybackService] Room seek failed:', err);
        const formattedSeek = formatPlaybackError(err, {
          trackTitle: currentTrack?.title,
          action: 'seek',
        });
        usePlayerStore.getState().setSeeking(false, currentGen);
        if (formattedSeek.shouldDisplay) {
          usePlayerStore.getState().setPlaybackError(formattedSeek.message, currentGen, {
            retryable: formattedSeek.retryable,
            code: formattedSeek.code,
          });
          usePlayerStore.getState().setPlaybackState('error', currentGen);
          useUiStore.getState().addToast({
            type: 'error',
            message: formattedSeek.message,
          });
        }
        return false;
      }
    }

    // In personal listening mode, use dedicated seek endpoint (or direct HTMLAudio seek for Direct Play)
    if (audioEngine.isUsingDirectPersonalTransport()) {
      try {
        usePlayerStore.getState().setSeeking(true, currentGen);
        usePlayerStore.getState().updateTelemetry(
          {
            currentPlayheadSec: safeTargetSec,
            driftSec: 0,
          },
          currentGen,
        );
        audioEngine.seekDirect(safeTargetSec);
        const seeked = await personalPlaybackApi.seekPlayback(targetMs);
        if (currentGen === usePlayerStore.getState().playbackGeneration) {
          this.recordPersonalServerGeneration(seeked?.streamGeneration, { syncFloor: true });
          usePlayerStore.getState().setSeeking(false, currentGen);
        }
        return true;
      } catch (err: any) {
        usePlayerStore.getState().setSeeking(false, currentGen);
        if (currentGen === usePlayerStore.getState().playbackGeneration) {
          usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: preSeekPlayheadSec }, currentGen);
          const msg = extractApiErrorMessage(err, 'Failed to seek playback.');
          useUiStore.getState().addToast({ type: 'error', message: msg });
        }
        console.warn('[PlaybackService] Direct personal seek failed:', err);
        return false;
      }
    }

    const preSeekDbGen = lastPersonalServerGen;
    if (preSeekDbGen > 0) {
      minPersonalServerGen = Math.max(minPersonalServerGen, preSeekDbGen + 1);
    }
    try {
      usePlayerStore.getState().setSeeking(true, currentGen);
      usePlayerStore.getState().updateTelemetry(
        {
          currentPlayheadSec: safeTargetSec,
          bufferedEndSec: 0,
          bufferedRanges: [],
          driftSec: 0,
          bufferHealthRatio: 0,
        },
        currentGen,
      );
      const seeked = await personalPlaybackApi.seekPlayback(targetMs);
      if (currentGen !== usePlayerStore.getState().playbackGeneration) return false;
      this.recordPersonalServerGeneration(seeked?.streamGeneration, { syncFloor: true });
      if (seeked?.transportMode === 'direct' && seeked?.streamUrl) {
        if (roomSocket.isPersonal()) {
          roomSocket.leaveRoom();
        }
        await audioEngine.startDirectPlayback({
          streamUrl: seeked.streamUrl,
          startPositionSec: (seeked.basePositionMs ?? targetMs) / 1000,
          clientGeneration: currentGen,
          shouldPlay: true,
        });
        if (currentGen === usePlayerStore.getState().playbackGeneration) {
          usePlayerStore.getState().setSeeking(false, currentGen);
        }
      } else {
        void audioEngine.prepareTransition(safeTargetSec, true, currentGen);
        usePlayerStore.getState().setPlaybackState('buffering', currentGen);
      }
      return true;
    } catch (err: any) {
      usePlayerStore.getState().setSeeking(false, currentGen);
      if (currentGen === usePlayerStore.getState().playbackGeneration) {
        minPersonalServerGen = Math.min(minPersonalServerGen, preSeekDbGen);
        usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: preSeekPlayheadSec }, currentGen);
        const formatted = formatPlaybackError(err, {
          trackTitle: currentTrack?.title,
          action: 'seek',
        });
        if (formatted.shouldDisplay) {
          usePlayerStore.getState().setPlaybackError(formatted.message, currentGen, {
            retryable: formatted.retryable,
            code: formatted.code,
          });
          usePlayerStore.getState().setPlaybackState('error', currentGen);
          useUiStore.getState().addToast({ type: 'error', message: formatted.message });
        }
      }
      console.warn('[PlaybackService] Personal seek failed:', err);
      return false;
    }
  },

  /**
   * Add track (internal UUID or external metadata) to current room's shared queue
   * or Solo Mode personal Up Next queue.
   */
  async addToQueue(
    track: PlayableTrack | { id: string; title: string },
    roomId?: string,
    options?: { position?: 'end' | 'next'; allowDuplicate?: boolean },
  ): Promise<boolean> {
    const roomState = useRoomStore.getState();
    const joinedJamId =
      roomState.room && roomState.room.status !== 'closed' && roomState.isJoined
        ? roomState.room.id
        : undefined;
    const activeRoomId = roomId || getActiveRoomContext()?.room.id || joinedJamId;
    const { addToast } = useUiStore.getState();
    const fullTrack = track as PlayableTrack;
    const insertPos = options?.position ?? 'end';

    if (!activeRoomId) {
      const artist =
        fullTrack.artistName ||
        (typeof fullTrack.artist === 'string' ? fullTrack.artist : fullTrack.artist?.name) ||
        'Unknown Artist';
      useQueueStore.getState().addItem(
        {
          id: track.id,
          canonicalTrackId: fullTrack.canonicalTrackId,
          title: track.title,
          artist,
          artworkUrl: fullTrack.coverUrl || fullTrack.artworkUrl || undefined,
          durationSec: fullTrack.durationSec
            ? fullTrack.durationSec
            : fullTrack.durationMs
            ? Math.round(fullTrack.durationMs / 1000)
            : undefined,
          durationMs: fullTrack.durationMs,
          provider: fullTrack.provider || undefined,
          externalId: fullTrack.externalId || undefined,
          isPlayable: fullTrack.isPlayable,
          origin: 'manual',
        },
        { position: insertPos },
      );
      addToast({
        type: 'success',
        message:
          insertPos === 'next'
            ? `"${track.title}" will play next.`
            : `Added "${track.title}" to queue.`,
      });
      void this.refreshPersonalSmartQueue();
      return true;
    }

    try {
      const isExternal = !isCanonicalUuid(track.id) && Boolean(fullTrack.provider && fullTrack.externalId);
      const artistName =
        fullTrack.artistName ||
        (typeof fullTrack.artist === 'string' ? fullTrack.artist : fullTrack.artist?.name) ||
        undefined;
      const albumTitle =
        fullTrack.albumTitle ||
        (fullTrack.album && typeof fullTrack.album !== 'string'
          ? fullTrack.album.title
          : typeof fullTrack.album === 'string'
          ? fullTrack.album
          : undefined) ||
        undefined;

      await queueApi.addToQueue(
        activeRoomId,
        isExternal
          ? {
              provider: fullTrack.provider || undefined,
              externalId: fullTrack.externalId || undefined,
              title: fullTrack.title,
              artistName,
              albumTitle,
              coverUrl: fullTrack.coverUrl || fullTrack.artworkUrl || undefined,
              durationMs:
                fullTrack.durationMs || (fullTrack.durationSec ? fullTrack.durationSec * 1000 : undefined),
              position: insertPos,
              allowDuplicate: options?.allowDuplicate ?? true,
              expectedRevision: getJamRevisionForMutation(activeRoomId),
            }
          : {
              trackId: track.id,
              position: insertPos,
              allowDuplicate: options?.allowDuplicate ?? true,
              expectedRevision: getJamRevisionForMutation(activeRoomId),
            },
      );

      addToast({
        type: 'success',
        message:
          insertPos === 'next'
            ? `"${track.title}" will play next in room.`
            : `Added "${track.title}" to room queue.`,
      });
      return true;
    } catch (err: any) {
      if (isConflictError(err)) {
        const fresh = await roomsApi.getJamState(activeRoomId).catch(() => null);
        if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
      }
      addToast({
        type: 'error',
        message: extractApiErrorMessage(err, 'Failed to add track to queue.'),
      });
      return false;
    }
  },

  /**
   * Removes an item from the authoritative Room Queue (Host or Guest participant)
   */
  async removeRoomQueueItem(item: QueueItem): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (!roomCtx || !item.queueItemId) return false;
    try {
      await queueApi.removeFromQueue(
        roomCtx.room.id,
        item.queueItemId,
        getJamRevisionForMutation(roomCtx.room.id),
      );
      return true;
    } catch (err: any) {
      if (isConflictError(err)) {
        const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
        if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
        useUiStore.getState().addToast({ type: 'info', message: 'Queue synced with latest update.' });
        return false;
      }
      useUiStore.getState().addToast({
        type: 'error',
        message: extractApiErrorMessage(err, 'Failed to remove track from queue.'),
      });
      return false;
    }
  },

  /**
   * Reorders an item in the authoritative Room Queue (Host or Guest participant)
   */
  async reorderRoomQueueItem(item: QueueItem, targetRoomPosition: number): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (!roomCtx || !item.queueItemId) return false;
    const revBefore = useRoomStore.getState().lastQueueRevision;
    try {
      const updated = await queueApi.reorderQueue(
        roomCtx.room.id,
        item.queueItemId,
        targetRoomPosition,
        getJamRevisionForMutation(roomCtx.room.id),
      );
      if (useRoomStore.getState().lastQueueRevision <= revBefore) {
        this.syncRoomQueue(updated);
      }
      return true;
    } catch (err: any) {
      if (isConflictError(err)) {
        const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
        if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
        useUiStore.getState().addToast({ type: 'info', message: 'Queue synced with latest update.' });
        return false;
      }
      useUiStore.getState().addToast({
        type: 'error',
        message: extractApiErrorMessage(err, 'Failed to reorder queue.'),
      });
      return false;
    }
  },

  async removeQueueItem(item: QueueItem): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      return this.removeRoomQueueItem(item);
    }
    useQueueStore.getState().removeItem(item.queueItemId || item.id);
    void this.refreshPersonalSmartQueue();
    return true;
  },

  async reorderQueueItem(
    item: QueueItem,
    fromUpcomingIdx: number,
    toUpcomingIdx: number,
  ): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      return this.reorderRoomQueueItem(item, toUpcomingIdx);
    }
    useQueueStore.getState().reorderUpcoming(fromUpcomingIdx, toUpcomingIdx);
    return true;
  },

  async moveQueueItemToTop(item: QueueItem): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx && item.queueItemId) {
      const revBefore = useRoomStore.getState().lastQueueRevision;
      try {
        const updated = await queueApi.moveToTop(
          roomCtx.room.id,
          item.queueItemId,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        if (useRoomStore.getState().lastQueueRevision <= revBefore) {
          this.syncRoomQueue(updated);
        }
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Queue synced with latest update.' });
          return false;
        }
        useUiStore.getState().addToast({
          type: 'error',
          message: extractApiErrorMessage(err, 'Failed to move track to top.'),
        });
        return false;
      }
    }
    useQueueStore.getState().moveToTop(item.queueItemId || item.id);
    return true;
  },

  async clearUpcomingQueue(): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      try {
        const res = await queueApi.clearQueue(
          roomCtx.room.id,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        this.syncRoomQueue(res.queue);
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Queue synced with latest update.' });
          return false;
        }
        useUiStore.getState().addToast({
          type: 'error',
          message: extractApiErrorMessage(err, 'Failed to clear queue.'),
        });
        return false;
      }
    }
    useQueueStore.getState().clearUpcoming();
    return true;
  },

  async toggleSmartQueue(enabled: boolean): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      try {
        const res = await queueApi.toggleSmartQueue(
          roomCtx.room.id,
          enabled,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        useQueueStore.getState().setRoomSmartQueueEnabled(res.smartQueueEnabled);
        this.syncRoomQueue(res.queue);
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
        }
        useUiStore.getState().addToast({
          type: 'error',
          message: extractApiErrorMessage(err, 'Failed to update Smart Queue.'),
        });
        return false;
      }
    }
    useQueueStore.getState().setSmartQueueEnabled(enabled);
    if (enabled) {
      await this.refreshPersonalSmartQueue({ force: true });
    }
    return true;
  },

  async refreshSmartQueue(): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      try {
        const updated = await queueApi.refreshSmartQueue(
          roomCtx.room.id,
          getJamRevisionForMutation(roomCtx.room.id),
        );
        this.syncRoomQueue(updated);
        return true;
      } catch (err: any) {
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
        }
        return false;
      }
    }
    await this.refreshPersonalSmartQueue({ force: true });
    return true;
  },

  async refreshPersonalSmartQueue(options?: { force?: boolean }): Promise<void> {
    if (getActiveRoomContext()) return;
    const queueState = useQueueStore.getState();
    if (!queueState.smartQueueEnabled) return;
    const currentTrack = usePlayerStore.getState().currentTrack;
    const currentTrackId = currentTrack?.trackId || currentTrack?.id;
    const upcoming = queueState.items.slice(queueState.currentIndex + 1);
    const manualUpcoming = upcoming.filter((i) => i.origin !== 'smart');
    const smartUpcoming = upcoming.filter((i) => i.origin === 'smart');
    if (!options?.force && smartUpcoming.length >= 4) return;

    const epochAtStart = queueState.mutationEpoch;
    queueState.setSmartLoading(true);
    try {
      const seedTrackId =
        manualUpcoming.length > 0
          ? manualUpcoming[manualUpcoming.length - 1].id
          : currentTrackId;
      const seedTrackMeta =
        manualUpcoming.length > 0
          ? {
              artist: manualUpcoming[manualUpcoming.length - 1].artist,
              title: manualUpcoming[manualUpcoming.length - 1].title,
            }
          : {
              artist: currentTrack?.artist,
              title: currentTrack?.title,
            };
      const res = await queueApi.getPersonalSmartSuggestions({
        currentTrackId: isCanonicalUuid(seedTrackId) ? seedTrackId : undefined,
        ...(seedTrackMeta.artist?.trim() ? { seedArtist: seedTrackMeta.artist.trim() } : {}),
        ...(seedTrackMeta.title?.trim() ? { seedTitle: seedTrackMeta.title.trim() } : {}),
        excludeTrackIds: [
          ...(currentTrackId ? [currentTrackId] : []),
          ...manualUpcoming.map((i) => i.id),
          ...(!options?.force ? smartUpcoming.map((i) => i.id) : []),
        ].filter(isCanonicalUuid),
        recentlyPlayedTrackIds: queueState.recentlyPlayedIds.filter(isCanonicalUuid),
        limit: 8,
      });

      const mapped: QueueItem[] = (res.candidates || []).map((c) => ({
        id: c.track.id,
        canonicalTrackId: c.track.canonicalTrackId,
        title: c.track.title,
        artist: c.track.artistName || c.track.artist?.name || 'Unknown Artist',
        album: c.track.albumTitle || c.track.album?.title || undefined,
        artworkUrl: c.track.coverUrl || undefined,
        durationSec: c.track.durationMs ? Math.round(c.track.durationMs / 1000) : undefined,
        durationMs: c.track.durationMs,
        isPlayable: true,
        origin: 'smart',
        smartReason: c.reason,
      }));
      useQueueStore.getState().setSmartSuggestions(mapped, epochAtStart);
    } catch {
      // Non-fatal: personal smart suggestions fail silently if offline
    } finally {
      useQueueStore.getState().setSmartLoading(false);
    }
  },

  /**
   * Atomically plays a specific item clicked inside FullPlayer's Up Next queue.
   */
  async playRoomQueueItem(item: QueueItem): Promise<boolean> {
    this.beginSelectionIntent();
    const roomCtx = getActiveRoomContext();
    if (roomCtx) {
      if (item.queueItemId) {
        try {
          await roomsApi.playQueueItem(
            roomCtx.room.id,
            item.queueItemId,
            getJamRevisionForMutation(roomCtx.room.id),
          );
          return true;
        } catch (err: any) {
          if (isConflictError(err)) {
            const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
            if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
            useUiStore.getState().addToast({ type: 'info', message: 'Twin state synced with latest update.' });
            return false;
          }
          useUiStore.getState().addToast({
            type: 'error',
            message: extractApiErrorMessage(err, 'Failed to play queued track.'),
          });
          return false;
        }
      }
      return this.playTrack(item, undefined, undefined, { forceReplaceRoom: true });
    }
    return this.playTrack(item);
  },

  /**
   * Unlocks browser-blocked audio output inside a fresh user gesture,
   * syncing back to the current authoritative Jam position without touching Host state.
   */
  async resumeBlockedAudio(): Promise<boolean> {
    const roomCtx = getActiveRoomContext();
    const playerStore = usePlayerStore.getState();

    if (roomCtx) {
      const pb = useRoomStore.getState().playbackState;
      if (!pb || !pb.isPlaying) {
        playerStore.setAutoplayBlocked(false);
        return false;
      }

      const startAtServerMs =
        typeof pb.startAtServerMs === 'number'
          ? pb.startAtServerMs
          : pb.startedAt
            ? new Date(pb.startedAt).getTime()
            : roomSocket.getServerNowMs();
      const durationSec = pb.durationMs
        ? pb.durationMs / 1000
        : playerStore.currentTrack?.durationSec;
      const expectedPosSec = computeExpectedJamPositionSec({
        basePositionMs: pb.basePositionMs ?? 0,
        startAtServerMs,
        serverNowMs: roomSocket.getServerNowMs(),
        playbackRate: pb.playbackRate ?? 1.0,
        durationSec,
      });

      const unlocked = await audioEngine.unlockPlayback(expectedPosSec);
      if (unlocked) {
        const mse = audioEngine.getMsePlayer();
        if (
          mse &&
          mse.hasInit() &&
          !isPositionBuffered(expectedPosSec, mse.getBufferedRanges())
        ) {
          roomSocket.requestResync();
        }
        startJamDriftMonitor();
      }
      return unlocked;
    }

    if (['idle', 'stopped', 'ended'].includes(playerStore.playbackState)) {
      playerStore.setAutoplayBlocked(false);
      return false;
    }
    return audioEngine.unlockPlayback();
  },

  /**
   * Toggles between play and pause authoritatively (collaborative for Jam Host & Guest)
   */
  async togglePlayPause(): Promise<void> {
    const {
      playbackState,
      currentTrack,
      isAutoplayBlocked,
      playbackGeneration: currentGen,
    } = usePlayerStore.getState();
    if (isAutoplayBlocked && playbackState !== 'error') {
      await this.resumeBlockedAudio();
      return;
    }
    const isPlaying = playbackState === 'playing';
    const isActiveBuffering =
      playbackState === 'buffering' ||
      playbackState === 'loading' ||
      playbackState === 'resolving' ||
      playbackState === 'reconnecting' ||
      playbackState === 'resynchronizing';
    const currentUser = useAuthStore.getState().user;
    const roomCtx = getActiveRoomContext();

    if (roomCtx) {
      const rev = getJamRevisionForMutation(roomCtx.room.id);
      try {
        if (isPlaying || isActiveBuffering) {
          activeRequestId += 1;
          stopJamDriftMonitor();
          audioEngine.pause();
          usePlayerStore.getState().setPlaybackState('paused', currentGen);
          await roomsApi.pausePlayback(roomCtx.room.id, rev).catch(() => {});
        } else if (playbackState === 'paused') {
          const resumePosSec = usePlayerStore.getState().telemetry.currentPlayheadSec || 0;
          audioEngine.setJamModeSyncActive(true);
          void audioEngine.prepareTransition(resumePosSec, false, currentGen);
          usePlayerStore.getState().setPlaybackState('buffering', currentGen);
          await roomsApi.resumePlayback(roomCtx.room.id, rev);
        } else if (currentTrack && (currentTrack.trackId || currentTrack.id)) {
          await this.playTrack({
            ...currentTrack,
            id: currentTrack.trackId || currentTrack.id!,
          });
        }
      } catch (err: any) {
        if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
        if (isConflictError(err)) {
          const fresh = await roomsApi.getJamState(roomCtx.room.id).catch(() => null);
          if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
          if (fresh) this.applyAuthoritativeJamState(fresh, { force: true, source: 'conflict_resync' });
          useUiStore.getState().addToast({ type: 'info', message: 'Twin state synced with latest update.' });
          return;
        }
        const formatted = formatPlaybackError(err, {
          trackTitle: currentTrack?.title,
          action: 'play',
        });
        if (formatted.shouldDisplay) {
          usePlayerStore.getState().setPlaybackError(formatted.message, currentGen, {
            retryable: formatted.retryable,
            code: formatted.code,
          });
          usePlayerStore.getState().setPlaybackState('error', currentGen);
          useUiStore.getState().addToast({ type: 'error', message: formatted.message });
        }
      }
      return;
    }

    if (currentUser) {
      if (audioEngine.isUsingDirectPersonalTransport()) {
        try {
          if (isPlaying || isActiveBuffering) {
            activeRequestId += 1;
            const currentPosMs = Math.max(0, Math.round(audioEngine.getCurrentTimeSec() * 1000));
            audioEngine.pause();
            usePlayerStore.getState().setPlaybackState('paused', currentGen);
            const paused = await personalPlaybackApi.pausePlayback(currentPosMs).catch(() => null);
            if (currentGen === usePlayerStore.getState().playbackGeneration) {
              this.recordPersonalServerGeneration(paused?.streamGeneration);
            }
          } else if (playbackState === 'paused') {
            await audioEngine.resumeDirect();
            usePlayerStore.getState().setPlaybackState('playing', currentGen);
            const resumed = await personalPlaybackApi.resumePlayback();
            if (currentGen === usePlayerStore.getState().playbackGeneration) {
              this.recordPersonalServerGeneration(resumed?.streamGeneration, { syncFloor: true });
            }
          } else if (currentTrack) {
            const targetId = currentTrack.trackId || currentTrack.id;
            if (targetId) {
              await this.playTrack({ ...currentTrack, id: targetId });
            }
          }
        } catch (err: any) {
          if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
          const formatted = formatPlaybackError(err, {
            trackTitle: currentTrack?.title,
            action: 'play',
          });
          if (formatted.shouldDisplay) {
            usePlayerStore.getState().setPlaybackError(formatted.message, currentGen, {
              retryable: formatted.retryable,
              code: formatted.code,
            });
            usePlayerStore.getState().setPlaybackState('error', currentGen);
            useUiStore.getState().addToast({ type: 'error', message: formatted.message });
          }
        }
        return;
      }

      const preResumeDbGen = lastPersonalServerGen;
      try {
        if (isPlaying || isActiveBuffering) {
          activeRequestId += 1;
          audioEngine.pause();
          usePlayerStore.getState().setPlaybackState('paused', currentGen);
          const paused = await personalPlaybackApi.pausePlayback().catch(() => null);
          if (currentGen === usePlayerStore.getState().playbackGeneration) {
            this.recordPersonalServerGeneration(paused?.streamGeneration);
          }
        } else if (playbackState === 'paused') {
          if (preResumeDbGen > 0) {
            minPersonalServerGen = Math.max(minPersonalServerGen, preResumeDbGen + 1);
          }
          const resumePosSec = usePlayerStore.getState().telemetry.currentPlayheadSec || 0;
          usePlayerStore.getState().setPlaybackState('buffering', currentGen);
          const resumed = await personalPlaybackApi.resumePlayback();
          if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
          this.recordPersonalServerGeneration(resumed?.streamGeneration, { syncFloor: true });
          if (resumed?.transportMode === 'direct' && resumed?.streamUrl) {
            if (roomSocket.isPersonal()) {
              roomSocket.leaveRoom();
            }
            await audioEngine.startDirectPlayback({
              streamUrl: resumed.streamUrl,
              startPositionSec: (resumed.basePositionMs ?? Math.round(resumePosSec * 1000)) / 1000,
              clientGeneration: currentGen,
              shouldPlay: true,
            });
          } else {
            void audioEngine.prepareTransition(resumePosSec, true, currentGen);
          }
        } else if (currentTrack) {
          const targetId = currentTrack.trackId || currentTrack.id;
          if (preResumeDbGen > 0) {
            minPersonalServerGen = Math.max(minPersonalServerGen, preResumeDbGen + 1);
          }
          const resumePosSec = usePlayerStore.getState().telemetry.currentPlayheadSec || 0;
          const resumed = await personalPlaybackApi.resumePlayback().catch(async () => {
            if (currentGen !== usePlayerStore.getState().playbackGeneration) return null;
            if (targetId) {
              return personalPlaybackApi.startPlayback(targetId);
            }
            return null;
          });
          if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
          this.recordPersonalServerGeneration(resumed?.streamGeneration, { syncFloor: true });
          if (resumed?.transportMode === 'direct' && resumed?.streamUrl) {
            if (roomSocket.isPersonal()) {
              roomSocket.leaveRoom();
            }
            await audioEngine.startDirectPlayback({
              streamUrl: resumed.streamUrl,
              startPositionSec: (resumed.basePositionMs ?? Math.round(resumePosSec * 1000)) / 1000,
              clientGeneration: currentGen,
              shouldPlay: true,
            });
          } else if (resumed) {
            const startPos =
              typeof resumed.basePositionMs === 'number'
                ? resumed.basePositionMs / 1000
                : resumePosSec;
            void audioEngine.prepareTransition(startPos, true, currentGen);
          }
        }
      } catch (err: any) {
        if (currentGen !== usePlayerStore.getState().playbackGeneration) return;
        minPersonalServerGen = Math.min(minPersonalServerGen, preResumeDbGen);
        const formatted = formatPlaybackError(err, {
          trackTitle: currentTrack?.title,
          action: 'play',
        });
        if (formatted.shouldDisplay) {
          usePlayerStore.getState().setPlaybackError(formatted.message, currentGen, {
            retryable: formatted.retryable,
            code: formatted.code,
          });
          usePlayerStore.getState().setPlaybackState('error', currentGen);
          useUiStore.getState().addToast({ type: 'error', message: formatted.message });
        }
      }
    }
  },
};

