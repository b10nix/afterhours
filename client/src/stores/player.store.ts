import { create } from 'zustand';
import type { AudioMetadata, PlaybackState, PlayerTelemetry } from '../types/player.types';

export interface PlayerStoreState {
  // Playback state
  playbackState: PlaybackState;
  playbackError: string | null;
  isAutoplayBlocked: boolean;
  currentTrack: AudioMetadata | null;
  volume: number; // 0.0 - 1.0
  isMuted: boolean;
  isFullPlayerOpen: boolean;
  isDevStream: boolean; // DEV ONLY — TEST TONE (440Hz) badge

  // Telemetry
  telemetry: PlayerTelemetry;
  hasDriftWarning: boolean; // driftSec > 5.0s

  // Actions
  setPlaybackState: (state: PlaybackState) => void;
  setPlaybackError: (error: string | null) => void;
  setAutoplayBlocked: (blocked: boolean) => void;
  setCurrentTrack: (track: AudioMetadata | null) => void;
  setVolume: (volume: number) => void;
  setMuted: (isMuted: boolean) => void;
  toggleMute: () => void;
  setFullPlayerOpen: (open: boolean) => void;
  toggleFullPlayer: () => void;
  setIsDevStream: (isDev: boolean) => void;
  updateTelemetry: (partial: Partial<PlayerTelemetry>) => void;
  setDrift: (driftSec: number) => void;
  reset: () => void;
}

const initialTelemetry: PlayerTelemetry = {
  bufferedEndSec: 0,
  currentPlayheadSec: 0,
  driftSec: 0,
  bufferHealthRatio: 0,
  activeGeneration: 0,
  engineType: 'unsupported',
};

export const usePlayerStore = create<PlayerStoreState>()((set, get) => ({
  playbackState: 'idle',
  playbackError: null,
  isAutoplayBlocked: false,
  currentTrack: null,
  volume: 1.0,
  isMuted: false,
  isFullPlayerOpen: false,
  isDevStream: false,
  telemetry: initialTelemetry,
  hasDriftWarning: false,

  setPlaybackState: (playbackState) =>
    set((state) => ({
      playbackState,
      playbackError: playbackState === 'error' ? state.playbackError : null,
      isAutoplayBlocked:
        playbackState === 'playing' ||
        playbackState === 'idle' ||
        playbackState === 'stopped' ||
        playbackState === 'ended' ||
        playbackState === 'error'
          ? false
          : state.isAutoplayBlocked,
    })),

  setPlaybackError: (playbackError) => set({ playbackError }),

  setAutoplayBlocked: (isAutoplayBlocked) => set({ isAutoplayBlocked }),

  setCurrentTrack: (currentTrack) => set({ currentTrack }),

  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    set({ volume: clamped, isMuted: clamped === 0 ? true : get().isMuted });
  },

  setMuted: (isMuted) => set({ isMuted }),

  toggleMute: () => set((state) => ({ isMuted: !state.isMuted })),

  setFullPlayerOpen: (isFullPlayerOpen) => set({ isFullPlayerOpen }),

  toggleFullPlayer: () => set((state) => ({ isFullPlayerOpen: !state.isFullPlayerOpen })),

  setIsDevStream: (isDevStream) => set({ isDevStream }),

  updateTelemetry: (partial) =>
    set((state) => {
      const nextTelemetry = { ...state.telemetry, ...partial };
      return {
        telemetry: nextTelemetry,
        hasDriftWarning: nextTelemetry.driftSec > 5.0,
      };
    }),

  setDrift: (driftSec) =>
    set((state) => ({
      telemetry: {
        ...state.telemetry,
        driftSec,
      },
      hasDriftWarning: driftSec > 5.0,
    })),

  reset: () =>
    set({
      playbackState: 'idle',
      playbackError: null,
      isAutoplayBlocked: false,
      currentTrack: null,
      telemetry: initialTelemetry,
      hasDriftWarning: false,
      isDevStream: false,
    }),
}));
