/**
 * Web Audio DSP Equalizer & Audio Effects Engine
 * - 10-Band Graphic EQ (31.5Hz .. 16kHz) + up to 16-Band Parametric EQ
 * - Preamp + Automatic Headroom / Clipping Protection
 * - Bass Boost (120Hz lowshelf +6dB)
 * - DynamicsCompressor normalization / safety ceiling
 * - AnalyserNode (fftSize 2048, smoothing 0.75) connected only when DSP or analyser consumers are active
 * - Lazy MediaElementAudioSourceNode attachment & true minimal bypass topology when no DSP is needed
 */

import {
  buildDefaultGraphic10Bands,
  EQ_PRESETS,
  GRAPHIC_10_FREQUENCIES,
  type AudioEffectsState,
  type EqBandConfig,
  type EqMode,
} from '../types/eq.types';
import { playbackDiagnostics, type AudioGraphMode } from './playback-diagnostics';

export const MAX_EQ_FILTERS = 16;

export interface AudioChain {
  source: MediaElementAudioSourceNode;
  preAmp: GainNode;
  eqFilters: BiquadFilterNode[];
  bassBoost: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  master: GainNode;
  analyser: AnalyserNode;
  topologyKey: string;
  activeNodeCount: number;
  graphMode: Exclude<AudioGraphMode, 'native-unattached'>;
}

export function isNonIdentityBand(band: EqBandConfig | undefined): boolean {
  if (!band || band.enabled === false) return false;
  if (band.type === 'lowpass' || band.type === 'highpass' || band.type === 'notch') {
    return true;
  }
  return Math.abs(band.gainDb || 0) > 0.01;
}

export function requiresDspProcessing(state: AudioEffectsState): boolean {
  if (state.bassBoostEnabled || state.normalizationEnabled || state.monoEnabled) {
    return true;
  }
  if (state.eqEnabled) {
    if (Math.abs(state.effectivePreampDb || 0) > 0.01) {
      return true;
    }
    for (const band of state.bands) {
      if (isNonIdentityBand(band)) {
        return true;
      }
    }
  }
  return false;
}

export function computeEffectivePreamp(params: {
  requestedPreampDb: number;
  bands: EqBandConfig[];
  eqEnabled: boolean;
  bassBoostEnabled: boolean;
  autoHeadroom: boolean;
}): { effectivePreampDb: number; headroomReductionDb: number } {
  const requested = Math.max(-18, Math.min(18, Number(params.requestedPreampDb) || 0));
  if (!params.eqEnabled && !params.bassBoostEnabled) {
    return { effectivePreampDb: 0, headroomReductionDb: 0 };
  }

  let peakPositiveDb = 0;
  if (params.eqEnabled) {
    for (const band of params.bands) {
      if (band.enabled === false) continue;
      if (band.type === 'lowpass' || band.type === 'highpass' || band.type === 'notch') continue;
      if (band.gainDb > peakPositiveDb) {
        peakPositiveDb = band.gainDb;
      }
    }
  }
  if (params.bassBoostEnabled) {
    peakPositiveDb += 6;
  }

  if (!params.autoHeadroom) {
    return {
      effectivePreampDb: Math.round(requested * 100) / 100,
      headroomReductionDb: 0,
    };
  }

  const safeCeiling = -peakPositiveDb;
  const effective = Math.max(-24, Math.min(18, Math.min(requested, safeCeiling)));
  const roundedEffective = Math.round(effective * 100) / 100;
  const reduction = Math.max(0, Math.round((requested - roundedEffective) * 100) / 100);
  return { effectivePreampDb: roundedEffective, headroomReductionDb: reduction };
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

class AudioEffectsEngine {
  private ctx: AudioContext | null = null;
  private ctxStateBound = false;
  private chains = new WeakMap<HTMLAudioElement, AudioChain>();
  private activeElement: HTMLAudioElement | null = null;
  private activeChain: AudioChain | null = null;
  private mediaSourceCount = 0;
  private analyserConsumers = 0;

  private state: AudioEffectsState = this.withComputedHeadroom({
    eqEnabled: true,
    mode: 'graphic10',
    activePresetId: 'flat',
    activePresetType: 'public',
    activePresetName: 'Flat',
    preampDb: 0,
    effectivePreampDb: 0,
    headroomReductionDb: 0,
    autoHeadroom: true,
    bands: buildDefaultGraphic10Bands(),
    customGains: [0, 0, 0, 0, 0],
    bassBoostEnabled: false,
    normalizationEnabled: false,
    monoEnabled: false,
  });

  private listeners = new Set<(state: AudioEffectsState) => void>();

  constructor() {
    this.loadFromStorage();
  }

  private withComputedHeadroom(draft: AudioEffectsState): AudioEffectsState {
    const { effectivePreampDb, headroomReductionDb } = computeEffectivePreamp({
      requestedPreampDb: draft.preampDb,
      bands: draft.bands,
      eqEnabled: draft.eqEnabled,
      bassBoostEnabled: draft.bassBoostEnabled,
      autoHeadroom: draft.autoHeadroom,
    });
    return {
      ...draft,
      effectivePreampDb,
      headroomReductionDb,
    };
  }

  private reportContextDiagnostics(): void {
    const ctx = this.ctx;
    const graphMode: AudioGraphMode = this.activeChain
      ? this.activeChain.graphMode
      : 'native-unattached';
    const ctxAny = ctx as (AudioContext & { outputLatency?: number }) | null;
    playbackDiagnostics.recordAudioContextInfo({
      state: ctx?.state ?? 'uninitialized',
      sampleRate: ctx?.sampleRate ?? null,
      baseLatencySec: typeof ctx?.baseLatency === 'number' ? ctx.baseLatency : null,
      outputLatencySec: typeof ctxAny?.outputLatency === 'number' ? ctxAny.outputLatency : null,
      graphMode,
      activeNodeCount: this.activeChain?.activeNodeCount ?? 0,
    });
  }

  public getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          try {
            // Prefer 'playback' latencyHint on mobile WebView so OS hardware audio buffer is larger
            this.ctx = new AudioCtx({ latencyHint: 'playback' });
          } catch {
            this.ctx = new AudioCtx();
          }
          if (this.ctx && !this.ctxStateBound) {
            this.ctxStateBound = true;
            this.ctx.addEventListener?.('statechange', () => {
              this.reportContextDiagnostics();
            });
          }
          this.reportContextDiagnostics();
        }
      } catch {
        this.ctx = null;
      }
    }
    return this.ctx;
  }

  public isDspActive(): boolean {
    return requiresDspProcessing(this.state);
  }

  public async unlock(): Promise<void> {
    // Do not force-create AudioContext while element runs unattached native OS audio output
    if (!this.ctx && !this.activeChain && !requiresDspProcessing(this.state)) {
      return;
    }
    const ctx = this.getContext();
    if (ctx && (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted')) {
      try {
        await ctx.resume();
        if (this.activeElement?.dataset) {
          this.activeElement.dataset.audioContextState = ctx.state;
        }
        this.reportContextDiagnostics();
      } catch {
        // Ignored if browser blocks resume until user gesture
      }
    }
  }

  public async suspendIfIdle(): Promise<void> {
    if (!this.ctx || this.ctx.state !== 'running') return;
    try {
      await this.ctx.suspend();
      if (this.activeElement?.dataset) {
        this.activeElement.dataset.audioContextState = this.ctx.state;
      }
      this.reportContextDiagnostics();
    } catch {
      // Ignored
    }
  }

  /**
   * Registers an HTMLAudioElement and defers creating MediaElementAudioSourceNode
   * until DSP/analyser processing is actually needed. If this element was already
   * captured previously, re-uses its memoized AudioChain cleanly without recreating it.
   */
  public attachOrDefer(audio: HTMLAudioElement): AudioChain | null {
    this.activeElement = audio;
    const existingChain = this.chains.get(audio);
    if (existingChain) {
      return this.attach(audio);
    }
    if (requiresDspProcessing(this.state) || this.analyserConsumers > 0) {
      return this.attach(audio);
    }
    this.activeChain = null;
    if (audio.dataset) {
      audio.dataset.eqConnected = 'native-deferred';
    }
    this.reportContextDiagnostics();
    return null;
  }

  public registerAnalyserConsumer(): () => void {
    this.analyserConsumers += 1;
    if (this.activeChain) {
      this.applyStateToNodes();
    }
    return () => {
      this.analyserConsumers = Math.max(0, this.analyserConsumers - 1);
      if (this.activeChain) {
        this.applyStateToNodes();
      }
    };
  }

  public attach(audio: HTMLAudioElement): AudioChain | null {
    const ctx = this.getContext();
    if (!ctx) return null;

    if (this.activeElement === audio && this.activeChain) {
      this.applyStateToNodes();
      return this.activeChain;
    }

    try {
      let chain = this.chains.get(audio);
      if (!chain) {
        chain = this.buildChain(ctx, audio);
        this.chains.set(audio, chain);
      }

      if (this.activeElement && this.activeElement !== audio) {
        const prev = this.chains.get(this.activeElement);
        if (prev) {
          try {
            prev.source.disconnect();
          } catch {
            // Already disconnected
          }
          prev.topologyKey = 'disconnected';
        }
      }

      this.activeElement = audio;
      this.activeChain = chain;
      this.applyStateToNodes();

      if (audio.dataset) {
        audio.dataset.eqConnected = chain.graphMode;
        audio.dataset.audioContextState = ctx.state;
      }

      this.reportContextDiagnostics();
      return chain;
    } catch {
      return null;
    }
  }

  private buildChain(ctx: AudioContext, audio: HTMLAudioElement): AudioChain {
    const source = ctx.createMediaElementSource(audio);
    this.mediaSourceCount++;
    const preAmp = ctx.createGain();

    const eqFilters: BiquadFilterNode[] = [];
    for (let i = 0; i < MAX_EQ_FILTERS; i++) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = GRAPHIC_10_FREQUENCIES[i] ?? 1000;
      filter.Q.value = 1.41;
      filter.gain.value = 0;
      eqFilters.push(filter);
    }

    const bassBoost = ctx.createBiquadFilter();
    bassBoost.type = 'lowshelf';
    bassBoost.frequency.value = 120;
    bassBoost.gain.value = 0;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -24;
    compressor.knee.value = 20;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.01;
    compressor.release.value = 0.25;

    const master = ctx.createGain();
    master.gain.value = 1;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.75;

    return {
      source,
      preAmp,
      eqFilters,
      bassBoost,
      compressor,
      master,
      analyser,
      topologyKey: '',
      activeNodeCount: 0,
      graphMode: 'minimal-bypass',
    };
  }

  private rewireChainIfTopologyChanged(
    chain: AudioChain,
    activeBandIndices: number[],
    usePreAmp: boolean,
    useBassBoost: boolean,
    useCompressor: boolean,
    useAnalyser: boolean,
  ): void {
    const dspActive =
      usePreAmp ||
      activeBandIndices.length > 0 ||
      useBassBoost ||
      useCompressor ||
      this.state.monoEnabled;
    const key = [
      dspActive ? 'dsp' : 'bypass',
      usePreAmp ? 'p' : '-',
      activeBandIndices.join(','),
      useBassBoost ? 'b' : '-',
      useCompressor ? 'c' : '-',
      useAnalyser ? 'a' : '-',
    ].join('|');

    if (chain.topologyKey === key) {
      return;
    }

    const ctx = this.ctx;
    if (!ctx) return;

    const nodesToReset: AudioNode[] = [
      chain.source,
      chain.preAmp,
      ...chain.eqFilters,
      chain.bassBoost,
      chain.compressor,
      chain.master,
      chain.analyser,
    ];
    for (const node of nodesToReset) {
      try {
        node.disconnect();
      } catch {
        // Ignore if not connected
      }
    }

    let head: AudioNode = chain.source;
    let count = 1; // source node

    if (!dspActive) {
      head.connect(chain.master);
      head = chain.master;
      count += 1;
      if (useAnalyser) {
        head.connect(chain.analyser);
        head = chain.analyser;
        count += 1;
      }
      head.connect(ctx.destination);
      chain.topologyKey = key;
      chain.activeNodeCount = count;
      chain.graphMode = 'minimal-bypass';
      return;
    }

    if (usePreAmp) {
      head.connect(chain.preAmp);
      head = chain.preAmp;
      count += 1;
    }

    for (const idx of activeBandIndices) {
      const filter = chain.eqFilters[idx];
      head.connect(filter);
      head = filter;
      count += 1;
    }

    if (useBassBoost) {
      head.connect(chain.bassBoost);
      head = chain.bassBoost;
      count += 1;
    }

    if (useCompressor) {
      head.connect(chain.compressor);
      head = chain.compressor;
      count += 1;
    }

    head.connect(chain.master);
    head = chain.master;
    count += 1;

    if (useAnalyser) {
      head.connect(chain.analyser);
      head = chain.analyser;
      count += 1;
    }

    head.connect(ctx.destination);
    chain.topologyKey = key;
    chain.activeNodeCount = count;
    chain.graphMode = 'active-dsp';
  }

  public getActiveChain(): AudioChain | null {
    return this.activeChain;
  }

  public getDiagnostics() {
    const ctxAny = this.ctx as (AudioContext & { outputLatency?: number }) | null;
    return {
      mediaSourceCount: this.mediaSourceCount,
      hasActiveChain: Boolean(this.activeChain),
      graphMode: (this.activeChain?.graphMode ?? 'native-unattached') as AudioGraphMode,
      activeNodeCount: this.activeChain?.activeNodeCount ?? 0,
      contextState: this.ctx?.state ?? 'uninitialized',
      sampleRate: this.ctx?.sampleRate ?? null,
      baseLatencySec: typeof this.ctx?.baseLatency === 'number' ? this.ctx.baseLatency : null,
      outputLatencySec: typeof ctxAny?.outputLatency === 'number' ? ctxAny.outputLatency : null,
      eqEnabled: this.state.eqEnabled,
      mode: this.state.mode,
      activePresetId: this.state.activePresetId,
      preampDb: this.state.preampDb,
      effectivePreampDb: this.state.effectivePreampDb,
      normalizationEnabled: this.state.normalizationEnabled,
    };
  }

  public getAnalyser(): AnalyserNode | null {
    if (!this.activeChain || !this.activeChain.analyser) {
      return null;
    }
    if (this.analyserConsumers === 0 && !requiresDspProcessing(this.state)) {
      return null;
    }
    return this.activeChain.analyser;
  }

  public getState(): AudioEffectsState {
    return {
      ...this.state,
      bands: this.state.bands.map((b) => ({ ...b })),
      customGains: [...this.state.customGains] as [number, number, number, number, number],
    };
  }

  public subscribe(listener: (state: AudioEffectsState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.state = this.withComputedHeadroom(this.state);
    // Attach lazily if user just turned DSP on while playing natively
    if (
      this.activeElement &&
      !this.activeChain &&
      requiresDspProcessing(this.state)
    ) {
      this.attach(this.activeElement);
    } else {
      this.applyStateToNodes();
    }
    if (this.activeElement && !this.activeElement.paused && requiresDspProcessing(this.state)) {
      void this.unlock().catch(() => {});
    }
    this.saveToStorage();
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public applyProfile(profile: {
    eqEnabled?: boolean;
    mode?: EqMode;
    activePresetId?: string;
    activePresetType?: 'public' | 'user' | 'custom';
    activePresetName?: string;
    preampDb?: number;
    autoHeadroom?: boolean;
    bands?: EqBandConfig[];
  }): void {
    if (profile.eqEnabled !== undefined) this.state.eqEnabled = profile.eqEnabled;
    if (profile.mode !== undefined) this.state.mode = profile.mode;
    if (profile.activePresetId !== undefined) this.state.activePresetId = profile.activePresetId;
    if (profile.activePresetType !== undefined)
      this.state.activePresetType = profile.activePresetType;
    if (profile.activePresetName !== undefined)
      this.state.activePresetName = profile.activePresetName;
    if (profile.preampDb !== undefined) {
      this.state.preampDb = Math.max(-18, Math.min(18, profile.preampDb));
    }
    if (profile.autoHeadroom !== undefined) this.state.autoHeadroom = profile.autoHeadroom;
    if (profile.bands && Array.isArray(profile.bands) && profile.bands.length > 0) {
      this.state.bands = profile.bands.slice(0, MAX_EQ_FILTERS).map((b) => ({
        frequency: Math.max(20, Math.min(20_000, Number(b.frequency) || 1000)),
        gainDb: Math.max(-18, Math.min(18, Number(b.gainDb) || 0)),
        q: Math.max(0.1, Math.min(18, Number(b.q) || 1.41)),
        type: b.type || 'peaking',
        enabled: b.enabled !== false,
      }));
    }
    this.notify();
  }

  public setMode(mode: EqMode): void {
    if (this.state.mode === mode) return;
    this.state.mode = mode;
    if (mode === 'graphic10') {
      this.state.bands = buildDefaultGraphic10Bands().map((b, idx) => ({
        ...b,
        gainDb: this.state.bands[idx]?.gainDb ?? 0,
      }));
    }
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  public setPreampDb(preampDb: number): void {
    this.state.preampDb = Math.max(-18, Math.min(18, Number(preampDb) || 0));
    this.notify();
  }

  public setAutoHeadroom(enabled: boolean): void {
    this.state.autoHeadroom = enabled;
    this.notify();
  }

  public updateBand(index: number, patch: Partial<EqBandConfig>): void {
    if (index < 0 || index >= this.state.bands.length) return;
    const prev = this.state.bands[index];
    this.state.bands[index] = {
      frequency:
        patch.frequency !== undefined
          ? Math.max(20, Math.min(20_000, patch.frequency))
          : prev.frequency,
      gainDb:
        patch.gainDb !== undefined
          ? Math.max(-18, Math.min(18, patch.gainDb))
          : prev.gainDb,
      q: patch.q !== undefined ? Math.max(0.1, Math.min(18, patch.q)) : prev.q,
      type: patch.type ?? prev.type,
      enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled,
    };
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  public addParametricBand(): void {
    if (this.state.bands.length >= MAX_EQ_FILTERS) return;
    this.state.mode = 'parametric';
    this.state.bands.push({
      frequency: 1000,
      gainDb: 0,
      q: 1.41,
      type: 'peaking',
      enabled: true,
    });
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  public removeParametricBand(index: number): void {
    if (this.state.bands.length <= 1 || index < 0 || index >= this.state.bands.length) return;
    this.state.bands.splice(index, 1);
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  // Backward-compatible 5-band methods
  public setPreset(presetId: string): void {
    const preset = EQ_PRESETS.find((p) => p.id === presetId) || EQ_PRESETS[0];
    this.state.activePresetId = preset.id;
    this.state.activePresetType = 'public';
    this.state.activePresetName = preset.name;
    this.state.customGains = [...preset.gains];
    const g = preset.gains;
    const mapped10 = [g[0], g[0], g[1], g[1], g[2], g[2], g[3], g[3], g[4], g[4]];
    this.state.mode = 'graphic10';
    this.state.bands = buildDefaultGraphic10Bands().map((b, i) => ({
      ...b,
      gainDb: mapped10[i] ?? 0,
    }));
    this.notify();
  }

  public setBandGain(index: number, gainDb: number): void {
    if (index < 0 || index >= this.state.bands.length) return;
    const clamped = Math.max(-18, Math.min(18, gainDb));
    if (index < 5) {
      this.state.customGains[index] = Math.max(-12, Math.min(12, clamped));
    }
    this.state.bands[index] = { ...this.state.bands[index], gainDb: clamped };
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  public setCustomGains(gains: [number, number, number, number, number]): void {
    this.state.customGains = gains.map((g) => Math.max(-12, Math.min(12, g))) as [
      number,
      number,
      number,
      number,
      number,
    ];
    this.state.activePresetId = 'custom';
    this.state.activePresetType = 'custom';
    this.state.activePresetName = 'Custom';
    this.notify();
  }

  public setEQEnabled(enabled: boolean): void {
    this.state.eqEnabled = enabled;
    this.notify();
  }

  public setBassBoost(enabled: boolean): void {
    this.state.bassBoostEnabled = enabled;
    this.notify();
  }

  public setNormalization(enabled: boolean): void {
    this.state.normalizationEnabled = enabled;
    this.notify();
  }

  public setMono(enabled: boolean): void {
    this.state.monoEnabled = enabled;
    this.notify();
  }

  public resetToFlat(): void {
    this.state.preampDb = 0;
    this.setPreset('flat');
  }

  private applyStateToNodes(): void {
    if (!this.activeChain) return;

    const { preAmp, eqFilters, bassBoost, compressor, master } = this.activeChain;
    const activeBandIndices: number[] = [];

    // Update filter params only for active slots; keep unused slots identity
    for (let i = 0; i < eqFilters.length; i++) {
      const filter = eqFilters[i];
      const band = this.state.bands[i];
      if (this.state.eqEnabled && isNonIdentityBand(band)) {
        filter.type = band.type;
        filter.frequency.value = band.frequency;
        filter.Q.value = band.q;
        filter.gain.value =
          band.type === 'lowpass' || band.type === 'highpass' || band.type === 'notch'
            ? 0
            : band.gainDb;
        activeBandIndices.push(i);
      } else {
        filter.type = 'peaking';
        filter.gain.value = 0;
      }
    }

    const usePreAmp =
      this.state.eqEnabled && Math.abs(this.state.effectivePreampDb || 0) > 0.01;
    preAmp.gain.value = usePreAmp ? dbToLinear(this.state.effectivePreampDb) : 1;

    const useBassBoost = this.state.bassBoostEnabled;
    bassBoost.gain.value = useBassBoost ? 6 : 0;

    const hasPositiveBoost =
      useBassBoost ||
      (this.state.eqEnabled &&
        (this.state.effectivePreampDb > 0.1 ||
          activeBandIndices.some((idx) => (this.state.bands[idx]?.gainDb ?? 0) > 0.5)));

    // Engage DynamicsCompressor only for Normalization or safety clipping protection under positive boost
    const useCompressor = this.state.normalizationEnabled || hasPositiveBoost;
    if (this.state.normalizationEnabled) {
      compressor.threshold.value = -24;
      compressor.ratio.value = 4;
    } else if (useCompressor) {
      compressor.threshold.value = -1;
      compressor.ratio.value = 12;
    }

    if (this.state.monoEnabled) {
      master.channelCount = 1;
      master.channelCountMode = 'explicit';
      master.channelInterpretation = 'speakers';
    } else {
      master.channelCount = 2;
      master.channelCountMode = 'max';
      master.channelInterpretation = 'speakers';
    }

    const useAnalyser = this.analyserConsumers > 0;
    this.rewireChainIfTopologyChanged(
      this.activeChain,
      activeBandIndices,
      usePreAmp,
      useBassBoost,
      useCompressor,
      useAnalyser,
    );

    if (this.activeElement?.dataset) {
      this.activeElement.dataset.eqConnected = this.activeChain.graphMode;
    }
    this.reportContextDiagnostics();
  }

  public destroy(): void {
    if (this.activeChain) {
      try {
        this.activeChain.source.disconnect();
      } catch {
        // Ignored
      }
    }
    this.activeChain = null;
    this.activeElement = null;
    this.chains = new WeakMap<HTMLAudioElement, AudioChain>();
    this.analyserConsumers = 0;
    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      this.ctxStateBound = false;
      void closing.close?.()?.catch?.(() => {});
    }
    this.reportContextDiagnostics();
  }

  private saveToStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem('afterhours-audio-effects', JSON.stringify(this.state));
    } catch {
      // Storage full or unavailable
    }
  }

  private loadFromStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem('afterhours-audio-effects');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.state = this.withComputedHeadroom({
            ...this.state,
            ...parsed,
            bands:
              Array.isArray(parsed.bands) && parsed.bands.length > 0
                ? parsed.bands
                : buildDefaultGraphic10Bands(),
          });
        }
      }
    } catch {
      // Default fallback
    }
  }
}

export const audioEffects = new AudioEffectsEngine();
