/**
 * Server-Time Jam Playback Drift & Scheduled Start Controller
 * Milestone J3 — Synchronized Audio Startup & Drift Correction
 */

export interface JamDriftCorrectionConfig {
  deadbandMs: number;
  exitDeadbandMs?: number;
  nudgeMaxDriftMs: number;
  nudgeSoftRateDelta: number;
  nudgeFirmRateDelta: number;
  nudgeFirmThresholdMs: number;
  seekCooldownMs: number;
  resyncFallbackMs: number;
  minReadyBufferedSec: number;
  minCatchupBufferSec?: number;
  minSeekHeadroomSec?: number;
}

export const DEFAULT_JAM_DRIFT_CONFIG: JamDriftCorrectionConfig = {
  deadbandMs: 140,
  exitDeadbandMs: 65,
  nudgeMaxDriftMs: 650,
  nudgeSoftRateDelta: 0.015,
  nudgeFirmRateDelta: 0.025,
  nudgeFirmThresholdMs: 260,
  seekCooldownMs: 3500,
  resyncFallbackMs: 6000,
  minReadyBufferedSec: 0.35,
  minCatchupBufferSec: 0.8,
  minSeekHeadroomSec: 0.55,
};

export type JamDriftAction = 'none' | 'rate_nudge' | 'seek' | 'resync';

export interface JamDriftEvaluation {
  driftMs: number;
  expectedPosSec: number;
  action: JamDriftAction;
  targetRate: number;
  targetSeekSec?: number;
}

/**
 * Computes authoritative Jam playback position in seconds using server time.
 */
export function computeExpectedJamPositionSec(params: {
  basePositionMs: number;
  startAtServerMs: number;
  serverNowMs: number;
  playbackRate?: number;
  durationSec?: number;
}): number {
  const rate = params.playbackRate && params.playbackRate > 0 ? params.playbackRate : 1.0;
  const elapsedMs = Math.max(0, params.serverNowMs - params.startAtServerMs) * rate;
  let expectedSec = Math.max(0, (Math.max(0, params.basePositionMs) + elapsedMs) / 1000);
  if (params.durationSec && params.durationSec > 0) {
    expectedSec = Math.min(expectedSec, params.durationSec);
  }
  return expectedSec;
}

/**
 * Checks whether targetSec falls safely inside any buffered MSE range.
 */
export function isPositionBuffered(
  targetSec: number,
  bufferedRanges: Array<[number, number]>,
  endMarginSec = 0.08,
): boolean {
  for (const [start, end] of bufferedRanges) {
    if (targetSec >= Math.max(0, start - 0.02) && targetSec <= end - endMarginSec) {
      return true;
    }
  }
  return false;
}

export function computeBufferedAheadSec(
  posSec: number,
  bufferedRanges: Array<[number, number]>,
): number {
  let bufferedAheadSec = 0;
  for (const [start, end] of bufferedRanges) {
    if (posSec >= Math.max(0, start - 0.05) && posSec <= end) {
      bufferedAheadSec = Math.max(bufferedAheadSec, end - posSec);
    }
  }
  return bufferedAheadSec;
}

/**
 * Evaluates local vs server-expected Jam position and recommends smooth
 * playbackRate nudging for small drift or controlled seeking for larger drift.
 */
export function evaluateJamDriftCorrection(params: {
  expectedPosSec: number;
  localPosSec: number;
  bufferedRanges: Array<[number, number]>;
  lastSeekAtMs: number;
  nowMs: number;
  currentRate?: number;
  config?: JamDriftCorrectionConfig;
}): JamDriftEvaluation {
  const cfg = params.config ?? DEFAULT_JAM_DRIFT_CONFIG;
  const { expectedPosSec, localPosSec, bufferedRanges, lastSeekAtMs, nowMs } = params;

  const driftMs = Math.round((expectedPosSec - localPosSec) * 1000);
  const absDriftMs = Math.abs(driftMs);
  const isCurrentlyNudging =
    typeof params.currentRate === 'number' && Math.abs(params.currentRate - 1.0) > 0.005;
  const effectiveDeadbandMs = isCurrentlyNudging
    ? (cfg.exitDeadbandMs ?? Math.round(cfg.deadbandMs * 0.5))
    : cfg.deadbandMs;

  // Hysteresis deadband prevents rapid WSOLA rate toggling on minor clock jitter
  if (absDriftMs <= effectiveDeadbandMs) {
    return {
      driftMs,
      expectedPosSec,
      action: 'none',
      targetRate: 1.0,
    };
  }

  const minCatchupSec = cfg.minCatchupBufferSec ?? 0;
  const bufferedAheadSec = computeBufferedAheadSec(localPosSec, bufferedRanges);
  const canNudgeSpeedUp = driftMs <= 0 || minCatchupSec <= 0 || bufferedAheadSec >= minCatchupSec;

  // Moderate drift -> apply smooth pitch-preserved playbackRate nudge
  if (absDriftMs <= cfg.nudgeMaxDriftMs) {
    if (!canNudgeSpeedUp) {
      return {
        driftMs,
        expectedPosSec,
        action: 'none',
        targetRate: 1.0,
      };
    }
    const delta =
      absDriftMs >= cfg.nudgeFirmThresholdMs
        ? cfg.nudgeFirmRateDelta
        : cfg.nudgeSoftRateDelta;
    const targetRate = driftMs > 0 ? 1.0 + delta : 1.0 - delta;
    return {
      driftMs,
      expectedPosSec,
      action: 'rate_nudge',
      targetRate,
    };
  }

  // Larger drift -> require safe headroom ahead of targetSeekSec so seeks never land on buffer cliff edge
  const requiredSeekMarginSec = driftMs > 0 ? (cfg.minSeekHeadroomSec ?? 0.55) : 0.08;
  const canSeekTarget = isPositionBuffered(expectedPosSec, bufferedRanges, requiredSeekMarginSec);
  const cooldownElapsed = nowMs - lastSeekAtMs >= cfg.seekCooldownMs;

  if (canSeekTarget && cooldownElapsed) {
    return {
      driftMs,
      expectedPosSec,
      action: 'seek',
      targetRate: 1.0,
      targetSeekSec: expectedPosSec,
    };
  }

  // After packet loss or WS drop, audio may stall at the end of an older buffered range while
  // newer fragments have arrived in a subsequent buffered range ahead of the gap.
  // Jump cleanly into that newer range once cooldown has elapsed.
  if (!canSeekTarget && cooldownElapsed && bufferedRanges.length > 0) {
    const forwardRange = bufferedRanges.find(
      ([start, end]) =>
        start > localPosSec + 0.2 &&
        end - start >= cfg.minReadyBufferedSec &&
        expectedPosSec >= start - 0.5,
    );
    if (forwardRange) {
      const targetSec = Math.max(
        forwardRange[0],
        Math.min(expectedPosSec, Math.max(forwardRange[0], forwardRange[1] - 0.08)),
      );
      return {
        driftMs,
        expectedPosSec,
        action: 'seek',
        targetRate: 1.0,
        targetSeekSec: targetSec,
      };
    }
  }

  if (canSeekTarget || isPositionBuffered(expectedPosSec, bufferedRanges)) {
    if (!canNudgeSpeedUp) {
      return {
        driftMs,
        expectedPosSec,
        action: 'none',
        targetRate: 1.0,
      };
    }
    // Still inside seek cooldown or insufficient forward seek headroom: nudge smoothly only when cushion allows
    return {
      driftMs,
      expectedPosSec,
      action: 'rate_nudge',
      targetRate: driftMs > 0 ? 1.0 + cfg.nudgeFirmRateDelta : 1.0 - cfg.nudgeFirmRateDelta,
    };
  }

  // If expected position isn't buffered yet (e.g. buffer catch-up vs severe fall-behind)
  const latestBufferedEnd =
    bufferedRanges.length > 0 ? bufferedRanges[bufferedRanges.length - 1][1] : 0;

  if (
    absDriftMs >= cfg.resyncFallbackMs &&
    cooldownElapsed &&
    (bufferedRanges.length === 0 || expectedPosSec > latestBufferedEnd + cfg.resyncFallbackMs / 1000)
  ) {
    return {
      driftMs,
      expectedPosSec,
      action: 'resync',
      targetRate: 1.0,
    };
  }

  return {
    driftMs,
    expectedPosSec,
    action: 'none',
    targetRate: 1.0,
  };
}
