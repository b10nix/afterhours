/**
 * Audio Subsystem Barrel Exports
 */

export * from './buffer-manager';
export * from './direct-audio-player';
export * from './mse-player';
export * from './audio-effects';
export * from './media-session';
export * from './audio-engine';
export * from './jam-sync-controller';
export * from './native-jam-audio';

import { audioEngine } from './audio-engine';
import { audioEffects } from './audio-effects';

if (typeof window !== 'undefined') {
  (window as any).__AFTERHOURS_AUDIO_ENGINE__ = audioEngine;
  (window as any).__AFTERHOURS_AUDIO_EFFECTS__ = audioEffects;
}
