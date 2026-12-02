/**
 * Equalizer & Audio Effects Contracts
 * Supports 10-band Graphic EQ, up to 16-band Parametric EQ, Preamp + Auto-Headroom,
 * and backward-compatible 5-band legacy helpers.
 */

export const EQ_BAND_FREQUENCIES = [60, 230, 910, 3600, 14000] as const;
export type EQBandFrequency = (typeof EQ_BAND_FREQUENCIES)[number];

export const GRAPHIC_10_FREQUENCIES = [
  31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export type EqMode = 'graphic10' | 'parametric';
export type EqFilterType =
  | 'peaking'
  | 'lowshelf'
  | 'highshelf'
  | 'lowpass'
  | 'highpass'
  | 'notch';

export interface EqBandConfig {
  frequency: number;
  gainDb: number;
  q: number;
  type: EqFilterType;
  enabled?: boolean;
}

export interface EQPreset {
  id: string;
  name: string;
  gains: [number, number, number, number, number]; // Legacy 5-band preview
}

export const EQ_PRESETS: readonly EQPreset[] = [
  { id: 'flat',       name: 'Flat',         gains: [0,  0,  0,  0,  0] },
  { id: 'warm',       name: 'Warm',         gains: [4,  3,  1, -1, -2] },
  { id: 'bass',       name: 'Bass Boost',   gains: [8,  5,  0,  0,  0] },
  { id: 'treble',     name: 'Treble Boost', gains: [0,  0,  2,  5,  8] },
  { id: 'vocal',      name: 'Vocal',        gains: [-2, 2,  6,  4,  0] },
  { id: 'electronic', name: 'Electronic',   gains: [7,  2, -1,  3,  6] },
  { id: 'hiphop',     name: 'Hip-Hop',      gains: [9,  4,  1,  2,  3] },
  { id: 'rock',       name: 'Rock',         gains: [5,  3,  4,  5,  4] },
  { id: 'jazz',       name: 'Jazz',         gains: [3,  1,  2,  3,  4] },
  { id: 'classical',  name: 'Classical',    gains: [4,  2,  0, -1,  2] },
  { id: 'podcast',    name: 'Podcast',      gains: [-2, 3,  6,  4, -1] },
  { id: 'acoustic',   name: 'Acoustic',     gains: [3,  2,  3,  4,  5] },
  { id: 'loudness',   name: 'Loudness',     gains: [6,  2,  0,  2,  6] },
  { id: 'night',      name: 'Late Night',   gains: [-4, -1, 2, -1, -3] },
] as const;

export function buildDefaultGraphic10Bands(): EqBandConfig[] {
  return GRAPHIC_10_FREQUENCIES.map((frequency, idx) => ({
    frequency,
    gainDb: 0,
    q: 1.41,
    type:
      idx === 0
        ? 'lowshelf'
        : idx === GRAPHIC_10_FREQUENCIES.length - 1
          ? 'highshelf'
          : 'peaking',
    enabled: true,
  }));
}

export interface AudioEffectsState {
  eqEnabled: boolean;
  mode: EqMode;
  activePresetId: string;
  activePresetType: 'public' | 'user' | 'custom';
  activePresetName: string;
  preampDb: number;
  effectivePreampDb: number;
  headroomReductionDb: number;
  autoHeadroom: boolean;
  bands: EqBandConfig[];
  customGains: [number, number, number, number, number];
  bassBoostEnabled: boolean;
  normalizationEnabled: boolean;
  monoEnabled: boolean;
}
