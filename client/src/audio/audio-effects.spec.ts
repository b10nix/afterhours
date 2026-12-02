import { describe, it, expect } from 'vitest';
import { computeEffectivePreamp, audioEffects } from './audio-effects';
import { buildDefaultGraphic10Bands } from '../types/eq.types';

describe('AudioEffectsEngine (Part 5 EQ)', () => {
  it('computes automatic headroom reduction when positive EQ boost exceeds safe ceiling', () => {
    const bands = buildDefaultGraphic10Bands();
    bands[0].gainDb = 6;
    bands[1].gainDb = 4;

    const result = computeEffectivePreamp({
      requestedPreampDb: 2,
      bands,
      eqEnabled: true,
      bassBoostEnabled: false,
      autoHeadroom: true,
    });

    expect(result.effectivePreampDb).toBe(-6);
    expect(result.headroomReductionDb).toBe(8);
  });

  it('does not trim preamp when autoHeadroom is disabled', () => {
    const bands = buildDefaultGraphic10Bands();
    bands[0].gainDb = 6;

    const result = computeEffectivePreamp({
      requestedPreampDb: 2,
      bands,
      eqEnabled: true,
      bassBoostEnabled: false,
      autoHeadroom: false,
    });

    expect(result.effectivePreampDb).toBe(2);
    expect(result.headroomReductionDb).toBe(0);
  });

  it('supports switching between graphic10 and parametric modes and adding/removing bands', () => {
    audioEffects.resetToFlat();
    expect(audioEffects.getState().mode).toBe('graphic10');
    expect(audioEffects.getState().bands).toHaveLength(10);

    audioEffects.setMode('parametric');
    audioEffects.addParametricBand();
    expect(audioEffects.getState().mode).toBe('parametric');
    expect(audioEffects.getState().bands).toHaveLength(11);

    audioEffects.removeParametricBand(10);
    expect(audioEffects.getState().bands).toHaveLength(10);
    audioEffects.resetToFlat();
  });
});
