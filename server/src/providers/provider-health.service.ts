import { Injectable } from '@nestjs/common';

export type TrackedProviderName = 'youtube' | 'soundcloud' | 'deezer' | 'vault' | 'hot_cache';

export interface ProviderHealthSnapshot {
  provider: string;
  searchSuccessCount: number;
  searchFailureCount: number;
  playbackSuccessCount: number;
  playbackFailureCount: number;
  consecutiveFailures: number;
  circuitOpenUntilMs: number;
  circuitOpen: boolean;
  avgSearchLatencyMs: number | null;
  avgPlaybackLatencyMs: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastErrorCategory: string | null;
}

interface MutableProviderStats {
  searchSuccessCount: number;
  searchFailureCount: number;
  playbackSuccessCount: number;
  playbackFailureCount: number;
  consecutiveFailures: number;
  circuitOpenUntilMs: number;
  avgSearchLatencyMs: number | null;
  avgPlaybackLatencyMs: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastErrorCategory: string | null;
}

const DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000;
const RATE_LIMIT_CIRCUIT_COOLDOWN_MS = 120_000;
const CONSECUTIVE_FAILURE_CIRCUIT_THRESHOLD = 3;

@Injectable()
export class ProviderHealthService {
  private readonly stats = new Map<string, MutableProviderStats>();

  private getOrCreate(provider: string): MutableProviderStats {
    const key = String(provider || '').trim().toLowerCase();
    let entry = this.stats.get(key);
    if (!entry) {
      entry = {
        searchSuccessCount: 0,
        searchFailureCount: 0,
        playbackSuccessCount: 0,
        playbackFailureCount: 0,
        consecutiveFailures: 0,
        circuitOpenUntilMs: 0,
        avgSearchLatencyMs: null,
        avgPlaybackLatencyMs: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastErrorCategory: null,
      };
      this.stats.set(key, entry);
    }
    return entry;
  }

  private updateEwma(current: number | null, sampleMs: number): number {
    const clamped = Math.max(0, Math.round(sampleMs));
    if (current === null) return clamped;
    return Math.round(current * 0.7 + clamped * 0.3);
  }

  public recordSearchSuccess(provider: string, latencyMs: number): void {
    const entry = this.getOrCreate(provider);
    entry.searchSuccessCount += 1;
    entry.consecutiveFailures = 0;
    entry.circuitOpenUntilMs = 0;
    entry.lastSuccessAt = Date.now();
    entry.lastErrorCategory = null;
    entry.avgSearchLatencyMs = this.updateEwma(entry.avgSearchLatencyMs, latencyMs);
  }

  public recordSearchFailure(
    provider: string,
    latencyMs: number,
    category?: string,
  ): void {
    const entry = this.getOrCreate(provider);
    entry.searchFailureCount += 1;
    entry.consecutiveFailures += 1;
    entry.lastFailureAt = Date.now();
    entry.lastErrorCategory = category || null;
    if (latencyMs > 0) {
      entry.avgSearchLatencyMs = this.updateEwma(entry.avgSearchLatencyMs, latencyMs);
    }
    this.maybeOpenCircuit(entry, category);
  }

  public recordPlaybackSuccess(provider: string, latencyMs: number): void {
    const entry = this.getOrCreate(provider);
    entry.playbackSuccessCount += 1;
    entry.consecutiveFailures = 0;
    entry.circuitOpenUntilMs = 0;
    entry.lastSuccessAt = Date.now();
    entry.lastErrorCategory = null;
    entry.avgPlaybackLatencyMs = this.updateEwma(entry.avgPlaybackLatencyMs, latencyMs);
  }

  public recordPlaybackFailure(
    provider: string,
    latencyMs: number,
    category?: string,
  ): void {
    const entry = this.getOrCreate(provider);
    entry.playbackFailureCount += 1;
    entry.consecutiveFailures += 1;
    entry.lastFailureAt = Date.now();
    entry.lastErrorCategory = category || null;
    if (latencyMs > 0) {
      entry.avgPlaybackLatencyMs = this.updateEwma(entry.avgPlaybackLatencyMs, latencyMs);
    }
    this.maybeOpenCircuit(entry, category);
  }

  private maybeOpenCircuit(entry: MutableProviderStats, category?: string): void {
    const normalizedCategory = String(category || '').toLowerCase();
    const isRateLimited =
      normalizedCategory.includes('rate_limit') || normalizedCategory.includes('429');
    if (isRateLimited) {
      entry.circuitOpenUntilMs = Math.max(
        entry.circuitOpenUntilMs,
        Date.now() + RATE_LIMIT_CIRCUIT_COOLDOWN_MS,
      );
      return;
    }
    if (entry.consecutiveFailures >= CONSECUTIVE_FAILURE_CIRCUIT_THRESHOLD) {
      entry.circuitOpenUntilMs = Math.max(
        entry.circuitOpenUntilMs,
        Date.now() + DEFAULT_CIRCUIT_COOLDOWN_MS,
      );
    }
  }

  public isCircuitOpen(provider: string): boolean {
    const key = String(provider || '').trim().toLowerCase();
    const entry = this.stats.get(key);
    if (!entry) return false;
    return Date.now() < entry.circuitOpenUntilMs;
  }

  public getSnapshot(provider: string): ProviderHealthSnapshot {
    const key = String(provider || '').trim().toLowerCase();
    const entry = this.getOrCreate(key);
    return {
      provider: key,
      ...entry,
      circuitOpen: Date.now() < entry.circuitOpenUntilMs,
    };
  }

  /**
   * Returns a bounded additive score modifier for playback candidate selection.
   * Healthy fast providers get no penalty (0) or a tiny bonus (+5); recent transient
   * failures apply a measured penalty without permanently disabling fallback.
   */
  public getPlaybackScoreAdjustment(provider: string): number {
    const key = String(provider || '').trim().toLowerCase();
    const entry = this.stats.get(key);
    if (!entry) return 0;
    if (Date.now() < entry.circuitOpenUntilMs) {
      return -1000;
    }
    let adjustment = 0;
    if (entry.consecutiveFailures === 1) adjustment -= 15;
    else if (entry.consecutiveFailures >= 2) adjustment -= 35;

    if (
      entry.consecutiveFailures === 0 &&
      entry.avgPlaybackLatencyMs !== null &&
      entry.avgPlaybackLatencyMs <= 1200 &&
      entry.playbackSuccessCount > 0
    ) {
      adjustment += 5;
    }
    return adjustment;
  }

  public reset(provider?: string): void {
    if (provider) {
      this.stats.delete(String(provider).trim().toLowerCase());
      return;
    }
    this.stats.clear();
  }
}
