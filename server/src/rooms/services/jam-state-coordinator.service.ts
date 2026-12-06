import { Injectable } from '@nestjs/common';

export type JamTransitionPhase =
  | 'announcing'
  | 'resolving'
  | 'preparing'
  | 'ready'
  | 'scheduled'
  | 'playing'
  | 'failed'
  | 'superseded'
  | 'cancelled';

export interface JamTransitionDiagnostics {
  transitionId: string;
  roomId: string;
  generation: number;
  revision: number;
  reason: string;
  createdAtServerMs: number;
  announcementBroadcastAtMs?: number;
  announcementLatencyMs?: number;
  sourceResolutionStartedAtMs?: number;
  sourceResolutionCompletedAtMs?: number;
  sourceResolutionMs?: number;
  ffmpegSpawnedAtMs?: number;
  ffmpegStartupMs?: number;
  firstFrameAtMs?: number;
  firstFrameMs?: number;
  readyAtServerMs?: number;
  scheduledStartAtServerMs?: number;
  leadTimeMs?: number;
  requiredUserIds: string[];
  readyUserIds: string[];
  clientReadyAtMs: Record<string, number>;
  phase: JamTransitionPhase;
  timedOutUserIds?: string[];
  error?: string;
}

export interface JamTransitionState {
  transitionId: string;
  roomId: string;
  generation: number;
  cmdToken: number;
  reason: string;
  trackId: string | null;
  basePositionMs: number;
  phase: JamTransitionPhase;
  requiredUserIds: Set<string>;
  readyUserIds: Set<string>;
  clientReadyAtMs: Map<string, number>;
  createdAtServerMs: number;
  readyAtServerMs?: number;
  startAtServerMs: number | null;
  diagnostics: JamTransitionDiagnostics;
  timeoutHandle?: NodeJS.Timeout;
  trackMetadata?: any;
  updatedByUserId: string;
}

export const DEFAULT_SCHEDULED_START_LEAD_MS = 450;
export const MIN_SCHEDULED_START_LEAD_MS = 100;
export const MAX_SCHEDULED_START_LEAD_MS = 850;

/**
 * Serializes authoritative Jam state transitions per room, tracks monotonic command
 * sequence tokens so slow superseded track resolutions never overwrite newer playback,
 * and coordinates two-stage transition readiness + scheduled synchronized starts.
 */
@Injectable()
export class JamStateCoordinatorService {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly commandTokens = new Map<string, number>();
  private readonly transitions = new Map<string, JamTransitionState>();

  /**
   * Executes an async operation inside a per-Jam FIFO critical section.
   */
  public async runExclusive<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.catch(() => undefined).then(() => nextLock);
    this.locks.set(roomId, chained);

    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(roomId) === chained) {
        this.locks.delete(roomId);
      }
    }
  }

  /**
   * Issues a monotonically increasing command token for a Jam.
   */
  public issueCommandToken(roomId: string): number {
    const next = (this.commandTokens.get(roomId) ?? 0) + 1;
    this.commandTokens.set(roomId, next);
    return next;
  }

  public getCurrentCommandToken(roomId: string): number {
    return this.commandTokens.get(roomId) ?? 0;
  }

  public isCommandCurrent(roomId: string, token: number): boolean {
    return (this.commandTokens.get(roomId) ?? 0) === token;
  }

  public beginTransition(params: {
    roomId: string;
    transitionId: string;
    generation: number;
    revision: number;
    cmdToken: number;
    reason: string;
    trackId: string | null;
    basePositionMs: number;
    requiredUserIds: string[];
    updatedByUserId: string;
    trackMetadata?: any;
    createdAtServerMs?: number;
  }): JamTransitionState {
    const existing = this.transitions.get(params.roomId);
    if (existing) {
      if (existing.timeoutHandle) {
        clearTimeout(existing.timeoutHandle);
        existing.timeoutHandle = undefined;
      }
      if (existing.phase !== 'playing' && existing.phase !== 'failed') {
        existing.phase = 'superseded';
        existing.diagnostics.phase = 'superseded';
      }
    }

    const createdAt = params.createdAtServerMs ?? Date.now();
    const requiredSet = new Set(params.requiredUserIds);
    const diagnostics: JamTransitionDiagnostics = {
      transitionId: params.transitionId,
      roomId: params.roomId,
      generation: params.generation,
      revision: params.revision,
      reason: params.reason,
      createdAtServerMs: createdAt,
      requiredUserIds: Array.from(requiredSet),
      readyUserIds: [],
      clientReadyAtMs: {},
      phase: 'announcing',
    };

    const state: JamTransitionState = {
      transitionId: params.transitionId,
      roomId: params.roomId,
      generation: params.generation,
      cmdToken: params.cmdToken,
      reason: params.reason,
      trackId: params.trackId,
      basePositionMs: params.basePositionMs,
      phase: 'announcing',
      requiredUserIds: requiredSet,
      readyUserIds: new Set(),
      clientReadyAtMs: new Map(),
      createdAtServerMs: createdAt,
      startAtServerMs: null,
      diagnostics,
      trackMetadata: params.trackMetadata,
      updatedByUserId: params.updatedByUserId,
    };

    this.transitions.set(params.roomId, state);
    return state;
  }

  public getTransition(roomId: string): JamTransitionState | undefined {
    return this.transitions.get(roomId);
  }

  public isTransitionCurrent(
    roomId: string,
    transitionId: string,
    generation?: number,
  ): boolean {
    const current = this.transitions.get(roomId);
    if (!current || current.transitionId !== transitionId) {
      return false;
    }
    if (typeof generation === 'number' && current.generation !== generation) {
      return false;
    }
    return this.isCommandCurrent(roomId, current.cmdToken);
  }

  public setTransitionTimeout(
    roomId: string,
    transitionId: string,
    timeoutMs: number,
    onTimeout: () => void,
  ): void {
    const state = this.transitions.get(roomId);
    if (!state || state.transitionId !== transitionId) return;
    if (state.timeoutHandle) {
      clearTimeout(state.timeoutHandle);
    }
    state.timeoutHandle = setTimeout(() => {
      if (this.isTransitionCurrent(roomId, transitionId)) {
        onTimeout();
      }
    }, Math.max(50, timeoutMs));
    state.timeoutHandle.unref?.();
  }

  public clearTransitionTimeout(roomId: string, transitionId?: string): void {
    const state = this.transitions.get(roomId);
    if (!state) return;
    if (transitionId && state.transitionId !== transitionId) return;
    if (state.timeoutHandle) {
      clearTimeout(state.timeoutHandle);
      state.timeoutHandle = undefined;
    }
  }

  public cancelTransition(
    roomId: string,
    phase: JamTransitionPhase = 'cancelled',
    error?: string,
  ): void {
    const state = this.transitions.get(roomId);
    if (!state) return;
    if (state.timeoutHandle) {
      clearTimeout(state.timeoutHandle);
      state.timeoutHandle = undefined;
    }
    state.phase = phase;
    state.diagnostics.phase = phase;
    if (error) {
      state.diagnostics.error = error;
    }
  }

  public markStreamReady(
    roomId: string,
    userId: string,
    transitionId: string,
    generation: number,
  ): {
    accepted: boolean;
    allReady: boolean;
    reason?: string;
    state?: JamTransitionState;
  } {
    const state = this.transitions.get(roomId);
    if (!state) {
      return { accepted: false, allReady: false, reason: 'no_active_transition' };
    }
    if (state.transitionId !== transitionId || state.generation !== generation) {
      return { accepted: false, allReady: false, reason: 'stale_transition' };
    }
    if (!this.isCommandCurrent(roomId, state.cmdToken)) {
      return { accepted: false, allReady: false, reason: 'superseded_command' };
    }
    if (state.phase === 'failed' || state.phase === 'cancelled' || state.phase === 'superseded') {
      return { accepted: false, allReady: false, reason: `invalid_phase_${state.phase}` };
    }

    const now = Date.now();
    state.readyUserIds.add(userId);
    if (!state.clientReadyAtMs.has(userId)) {
      state.clientReadyAtMs.set(userId, now);
    }
    state.diagnostics.readyUserIds = Array.from(state.readyUserIds);
    state.diagnostics.clientReadyAtMs[userId] = state.clientReadyAtMs.get(userId)!;

    const allReady = this.areAllRequiredParticipantsReady(state);
    if (allReady && state.readyAtServerMs === undefined) {
      state.readyAtServerMs = now;
      state.diagnostics.readyAtServerMs = now;
    }

    return { accepted: true, allReady, state };
  }

  public areAllRequiredParticipantsReady(state: JamTransitionState): boolean {
    if (state.phase !== 'preparing' && state.phase !== 'ready') {
      return false;
    }
    if (state.requiredUserIds.size === 0) {
      return true;
    }
    for (const requiredId of state.requiredUserIds) {
      if (!state.readyUserIds.has(requiredId)) {
        return false;
      }
    }
    return true;
  }

  public setRequiredParticipants(roomId: string, userIds: string[]): void {
    const state = this.transitions.get(roomId);
    if (!state) return;
    state.requiredUserIds = new Set(userIds);
    state.diagnostics.requiredUserIds = Array.from(state.requiredUserIds);
  }

  public computeScheduledStartServerMs(
    nowMs = Date.now(),
    leadMs = DEFAULT_SCHEDULED_START_LEAD_MS,
  ): { startAtServerMs: number; leadTimeMs: number } {
    const clampedLead = Math.max(
      MIN_SCHEDULED_START_LEAD_MS,
      Math.min(MAX_SCHEDULED_START_LEAD_MS, Math.round(leadMs)),
    );
    return {
      startAtServerMs: nowMs + clampedLead,
      leadTimeMs: clampedLead,
    };
  }

  public getDiagnosticsSnapshot(roomId: string): JamTransitionDiagnostics | null {
    const state = this.transitions.get(roomId);
    if (!state) return null;
    return {
      ...state.diagnostics,
      requiredUserIds: [...state.diagnostics.requiredUserIds],
      readyUserIds: [...state.diagnostics.readyUserIds],
      clientReadyAtMs: { ...state.diagnostics.clientReadyAtMs },
    };
  }

  public clearRoom(roomId: string): void {
    const state = this.transitions.get(roomId);
    if (state?.timeoutHandle) {
      clearTimeout(state.timeoutHandle);
    }
    this.transitions.delete(roomId);
    this.commandTokens.delete(roomId);
    this.locks.delete(roomId);
  }
}

export const defaultJamStateCoordinator = new JamStateCoordinatorService();
