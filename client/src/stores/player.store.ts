import { create } from 'zustand';
import type { AudioMetadata, PlaybackState, PlayerTelemetry } from '../types/player.types';

export interface BeginTrackSelectionOptions {
  playbackState?: PlaybackState;
  resetProgress?: boolean;
  canonicalFallback?: boolean;
}

export interface PlayerStoreState {
  // Playback state (single authoritative client source of truth)
  playbackGeneration: number;
  playbackState: PlaybackState;
  playbackError: string | null;
  playbackErrorRetryable: boolean;
  playbackErrorCode: string | null;
  isAutoplayBlocked: boolean;
  isSeeking: boolean;
  currentTrack: AudioMetadata | null;
  volume: number; // 0.0 - 1.0
  isMuted: boolean;
  isFullPlayerOpen: boolean;
  isDevStream: boolean; // DEV ONLY — TEST TONE (440Hz) badge

  // Telemetry
  telemetry: PlayerTelemetry;
  hasDriftWarning: boolean; // driftSec > 5.0s

  // Actions
  beginTrackSelection: (
    track: AudioMetadata | null,
    options?: BeginTrackSelectionOptions,
  ) => number;
  setPlaybackState: (state: PlaybackState, expectedPlaybackGen?: number) => void;
  setPlaybackError: (
    error: string | null,
    expectedPlaybackGen?: number,
    meta?: { retryable?: boolean; code?: string | null },
  ) => void;
  setAutoplayBlocked: (blocked: boolean, expectedPlaybackGen?: number) => void;
  setSeeking: (isSeeking: boolean, expectedPlaybackGen?: number) => void;
  setCurrentTrack: (track: AudioMetadata | null) => void;
  updateTrackDuration: (durationSec: number, expectedPlaybackGen?: number) => void;
  setVolume: (volume: number) => void;
  setMuted: (isMuted: boolean) => void;
  toggleMute: () => void;
  setFullPlayerOpen: (open: boolean) => void;
  toggleFullPlayer: () => void;
  setIsDevStream: (isDev: boolean) => void;
  updateTelemetry: (partial: Partial<PlayerTelemetry>, expectedPlaybackGen?: number) => void;
  setDrift: (driftSec: number, expectedPlaybackGen?: number) => void;
  reset: () => void;
}

const initialTelemetry: PlayerTelemetry = {
  bufferedEndSec: 0,
  bufferedRanges: [],
  currentPlayheadSec: 0,
  driftSec: 0,
  bufferHealthRatio: 0,
  activeGeneration: 0,
  engineType: 'unsupported',
};

export const usePlayerStore = create<PlayerStoreState>()((set, get) => ({
  playbackGeneration: 0,
  playbackState: 'idle',
  playbackError: null,
  playbackErrorRetryable: true,
  playbackErrorCode: null,
  isAutoplayBlocked: false,
  isSeeking: false,
  currentTrack: null,
  volume: 1.0,
  isMuted: false,
  isFullPlayerOpen: false,
  isDevStream: false,
  telemetry: initialTelemetry,
  hasDriftWarning: false,

  beginTrackSelection: (track, options) => {
    let resolvedGeneration = get().playbackGeneration;
    set((state) => {
      const sameCanonicalFallback = Boolean(
        options?.canonicalFallback &&
          track &&
          state.currentTrack &&
          track.canonicalTrackId &&
          state.currentTrack.canonicalTrackId === track.canonicalTrackId,
      );

      if (sameCanonicalFallback && track) {
        resolvedGeneration = state.playbackGeneration;
        return {
          currentTrack: {
            ...state.currentTrack,
            ...track,
            durationSec: track.durationSec ?? state.currentTrack?.durationSec,
          },
        };
      }

      const nextGen = state.playbackGeneration + 1;
      resolvedGeneration = nextGen;
      const shouldResetProgress = options?.resetProgress !== false;
      const nextState = options?.playbackState ?? state.playbackState;

      return {
        playbackGeneration: nextGen,
        currentTrack: track,
        playbackState: nextState,
        playbackError: null,
        playbackErrorRetryable: true,
        playbackErrorCode: null,
        isAutoplayBlocked: false,
        isSeeking: false,
        telemetry: shouldResetProgress
          ? {
              ...state.telemetry,
              currentPlayheadSec: 0,
              bufferedEndSec: 0,
              bufferedRanges: [],
              driftSec: 0,
              bufferHealthRatio: 0,
            }
          : state.telemetry,
        hasDriftWarning: shouldResetProgress ? false : state.hasDriftWarning,
      };
    });
    return resolvedGeneration;
  },

  setPlaybackState: (playbackState, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      return {
        playbackState,
        playbackError: playbackState === 'error' ? state.playbackError : null,
        playbackErrorRetryable: playbackState === 'error' ? state.playbackErrorRetryable : true,
        playbackErrorCode: playbackState === 'error' ? state.playbackErrorCode : null,
        isAutoplayBlocked:
          playbackState === 'playing' ||
          playbackState === 'idle' ||
          playbackState === 'stopped' ||
          playbackState === 'ended' ||
          playbackState === 'error'
            ? false
            : state.isAutoplayBlocked,
      };
    }),

  setPlaybackError: (playbackError, expectedPlaybackGen, meta) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      return {
        playbackError,
        playbackErrorRetryable:
          playbackError === null ? true : (meta?.retryable ?? true),
        playbackErrorCode:
          playbackError === null ? null : (meta?.code ?? null),
      };
    }),

  setAutoplayBlocked: (isAutoplayBlocked, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      return { isAutoplayBlocked };
    }),

  setSeeking: (isSeeking, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      return { isSeeking };
    }),

  setCurrentTrack: (currentTrack) => set({ currentTrack }),

  updateTrackDuration: (durationSec, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      if (!state.currentTrack || !Number.isFinite(durationSec) || durationSec <= 0) {
        return state;
      }
      return {
        currentTrack: {
          ...state.currentTrack,
          durationSec: Math.round(durationSec),
        },
      };
    }),

  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    set({ volume: clamped, isMuted: clamped === 0 ? true : get().isMuted });
  },

  setMuted: (isMuted) => set({ isMuted }),

  toggleMute: () => set((state) => ({ isMuted: !state.isMuted })),

  setFullPlayerOpen: (isFullPlayerOpen) => set({ isFullPlayerOpen }),

  toggleFullPlayer: () => set((state) => ({ isFullPlayerOpen: !state.isFullPlayerOpen })),

  setIsDevStream: (isDevStream) => set({ isDevStream }),

  updateTelemetry: (partial, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      const nextTelemetry = { ...state.telemetry, ...partial };
      return {
        telemetry: nextTelemetry,
        hasDriftWarning: nextTelemetry.driftSec > 5.0,
      };
    }),

  setDrift: (driftSec, expectedPlaybackGen) =>
    set((state) => {
      if (
        typeof expectedPlaybackGen === 'number' &&
        expectedPlaybackGen !== state.playbackGeneration
      ) {
        return state;
      }
      return {
        telemetry: {
          ...state.telemetry,
          driftSec,
        },
        hasDriftWarning: driftSec > 5.0,
      };
    }),

  reset: () =>
    set((state) => ({
      playbackGeneration: state.playbackGeneration + 1,
      playbackState: 'idle',
      playbackError: null,
      playbackErrorRetryable: true,
      playbackErrorCode: null,
      isAutoplayBlocked: false,
      isSeeking: false,
      currentTrack: null,
      telemetry: {
        ...initialTelemetry,
        engineType: state.telemetry.engineType,
      },
      hasDriftWarning: false,
      isDevStream: false,
    })),
}));
