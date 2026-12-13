import { ResolvedPlaybackSource } from '../providers/interfaces/music-provider.interface';
import { MusicSourcesPolicy } from '../storage/music-source-config.service';

export type CandidateStorageTier = 'vault' | 'hot_cache' | 'provider';

export interface PlaybackCandidateInput {
  key: string;
  provider: string;
  externalId: string;
  storageTier: CandidateStorageTier;
  storageBackend?: string | null;
  legacyTrackId?: string | null;
  isPreviewOnly?: boolean;
  isAvailable?: boolean;
  isCorrupted?: boolean;
  isRegionBlocked?: boolean;
  versionMismatch?: boolean;
  matchConfidence?: number | null;
  bitrateKbps?: number | null;
  codec?: string | null;
  format?: string | null;
  healthScoreAdjustment?: number;
  isCircuitOpen?: boolean;
  preResolvedSource?: ResolvedPlaybackSource;
}

export interface PlaybackScoringContext {
  policy: MusicSourcesPolicy;
  enabledProviders: Record<string, boolean>;
}

export interface CandidateEligibilityResult {
  eligible: boolean;
  reason: string | null;
}

export interface ScoredPlaybackCandidate {
  candidate: PlaybackCandidateInput;
  eligible: boolean;
  rejectionReason: string | null;
  totalScore: number;
  breakdown: {
    storageTierScore: number;
    qualityScore: number;
    healthScore: number;
    matchConfidenceScore: number;
  };
}

const MIN_MATCH_CONFIDENCE = 0.85;
const LOSSLESS_CODECS = new Set(['flac', 'alac', 'wav', 'aiff']);

export function evaluateCandidateEligibility(
  candidate: PlaybackCandidateInput,
  context: PlaybackScoringContext,
): CandidateEligibilityResult {
  const provider = String(candidate.provider || '').toLowerCase().trim();
  if (!provider || !candidate.externalId) {
    return { eligible: false, reason: 'missing_provider_identity' };
  }

  // Deezer is strictly metadata-only across the entire playback stack.
  if (provider === 'deezer') {
    return { eligible: false, reason: 'deezer_metadata_only' };
  }

  if (candidate.isPreviewOnly === true) {
    return { eligible: false, reason: 'preview_only' };
  }

  if (candidate.isCorrupted === true) {
    return { eligible: false, reason: 'corrupted_asset' };
  }

  if (candidate.isRegionBlocked === true) {
    return { eligible: false, reason: 'region_blocked' };
  }

  if (candidate.isAvailable === false) {
    return { eligible: false, reason: 'unavailable' };
  }

  if (candidate.versionMismatch === true) {
    return { eligible: false, reason: 'version_mismatch' };
  }

  if (
    typeof candidate.matchConfidence === 'number' &&
    candidate.matchConfidence < MIN_MATCH_CONFIDENCE
  ) {
    return { eligible: false, reason: 'low_match_confidence' };
  }

  if (provider === 'telegram_vault') {
    if (!context.policy.vaultEnabled) {
      return { eligible: false, reason: 'provider_disabled' };
    }
    return { eligible: true, reason: null };
  }

  if (provider === 'soundcloud') {
    if (!context.policy.soundcloudEnabled) {
      return { eligible: false, reason: 'provider_disabled' };
    }
    if (
      candidate.storageTier === 'provider' &&
      context.enabledProviders.soundcloud === false
    ) {
      return { eligible: false, reason: 'provider_disabled' };
    }
  } else if (provider === 'youtube') {
    if (context.policy.youtubeMode === 'off') {
      return { eligible: false, reason: 'provider_disabled' };
    }
    if (
      candidate.storageTier === 'provider' &&
      context.enabledProviders.youtube === false
    ) {
      return { eligible: false, reason: 'provider_disabled' };
    }
  }

  if (candidate.storageTier === 'provider' && candidate.isCircuitOpen === true) {
    return { eligible: false, reason: 'circuit_open' };
  }

  return { eligible: true, reason: null };
}

export function computeVerifiedQualityScore(candidate: PlaybackCandidateInput): number {
  const codec = String(candidate.codec || candidate.format || '')
    .toLowerCase()
    .trim();
  if (codec && LOSSLESS_CODECS.has(codec)) {
    return 80;
  }

  const bitrate =
    typeof candidate.bitrateKbps === 'number' && Number.isFinite(candidate.bitrateKbps)
      ? candidate.bitrateKbps
      : 0;
  if (bitrate <= 0) {
    // Unknown quality earns 0 bonus; never fabricate bitrate claims.
    return 0;
  }
  if (bitrate >= 320) return 60;
  if (bitrate >= 256) return 50;
  if (bitrate >= 192) return 35;
  if (bitrate >= 128) return 20;
  return 0;
}

export function scorePlaybackCandidate(
  candidate: PlaybackCandidateInput,
  context: PlaybackScoringContext,
): ScoredPlaybackCandidate {
  const eligibility = evaluateCandidateEligibility(candidate, context);
  const storageTierScore =
    candidate.storageTier === 'vault'
      ? 300
      : candidate.storageTier === 'hot_cache'
        ? 220
        : 100;

  if (!eligibility.eligible) {
    return {
      candidate,
      eligible: false,
      rejectionReason: eligibility.reason,
      totalScore: -10_000,
      breakdown: {
        storageTierScore,
        qualityScore: 0,
        healthScore: 0,
        matchConfidenceScore: 0,
      },
    };
  }

  const qualityScore = computeVerifiedQualityScore(candidate);
  const healthScore =
    candidate.storageTier === 'provider'
      ? Math.max(-200, Math.min(20, candidate.healthScoreAdjustment ?? 0))
      : 0;
  const matchConfidenceScore =
    typeof candidate.matchConfidence === 'number'
      ? Math.round(Math.max(0, Math.min(1, candidate.matchConfidence)) * 20)
      : 18;

  return {
    candidate,
    eligible: true,
    rejectionReason: null,
    totalScore: storageTierScore + qualityScore + healthScore + matchConfidenceScore,
    breakdown: {
      storageTierScore,
      qualityScore,
      healthScore,
      matchConfidenceScore,
    },
  };
}

export function rankPlaybackCandidates(
  candidates: PlaybackCandidateInput[],
  context: PlaybackScoringContext,
): ScoredPlaybackCandidate[] {
  const scored = candidates
    .map((candidate) => scorePlaybackCandidate(candidate, context))
    .filter((entry) => entry.eligible);

  scored.sort((a, b) => {
    if (b.totalScore !== a.totalScore) {
      return b.totalScore - a.totalScore;
    }
    if (b.breakdown.storageTierScore !== a.breakdown.storageTierScore) {
      return b.breakdown.storageTierScore - a.breakdown.storageTierScore;
    }
    const aBitrate = a.candidate.bitrateKbps ?? 0;
    const bBitrate = b.candidate.bitrateKbps ?? 0;
    if (bBitrate !== aBitrate) {
      return bBitrate - aBitrate;
    }
    const pCmp = a.candidate.provider.localeCompare(b.candidate.provider);
    if (pCmp !== 0) return pCmp;
    return a.candidate.externalId.localeCompare(b.candidate.externalId);
  });

  return scored;
}
