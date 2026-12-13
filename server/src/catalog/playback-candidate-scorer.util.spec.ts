import {
  evaluateCandidateEligibility,
  PlaybackCandidateInput,
  PlaybackScoringContext,
  rankPlaybackCandidates,
  scorePlaybackCandidate,
} from './playback-candidate-scorer.util';

describe('PlaybackCandidateScorer (Batch 2 Stage 4)', () => {
  const defaultContext: PlaybackScoringContext = {
    policy: {
      vaultEnabled: true,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'on',
    },
    enabledProviders: {
      soundcloud: true,
      youtube: true,
    },
  };

  it('unconditionally rejects Deezer candidates as metadata-only', () => {
    const res = evaluateCandidateEligibility(
      {
        key: 'provider:deezer:123',
        provider: 'deezer',
        externalId: '123',
        storageTier: 'provider',
        bitrateKbps: 320,
        codec: 'flac',
      },
      defaultContext,
    );
    expect(res.eligible).toBe(false);
    expect(res.reason).toBe('deezer_metadata_only');
  });

  it('rejects preview-only, corrupted, circuit-open, disabled, and low-confidence candidates', () => {
    const cases: Array<[Partial<PlaybackCandidateInput>, string]> = [
      [{ isPreviewOnly: true }, 'preview_only'],
      [{ isCorrupted: true }, 'corrupted_asset'],
      [{ isCircuitOpen: true }, 'circuit_open'],
      [{ matchConfidence: 0.72 }, 'low_match_confidence'],
      [{ versionMismatch: true }, 'version_mismatch'],
    ];

    for (const [override, expectedReason] of cases) {
      const evalRes = evaluateCandidateEligibility(
        {
          key: 'k',
          provider: 'soundcloud',
          externalId: 'sc-1',
          storageTier: 'provider',
          ...override,
        },
        defaultContext,
      );
      expect(evalRes.eligible).toBe(false);
      expect(evalRes.reason).toBe(expectedReason);
    }

    const disabledCtx: PlaybackScoringContext = {
      ...defaultContext,
      policy: { ...defaultContext.policy, youtubeMode: 'off' },
    };
    const ytDisabled = evaluateCandidateEligibility(
      {
        key: 'yt',
        provider: 'youtube',
        externalId: 'yt-1',
        storageTier: 'provider',
      },
      disabledCtx,
    );
    expect(ytDisabled).toEqual({ eligible: false, reason: 'provider_disabled' });
  });

  it('orders storage tiers strictly Vault > Hot Cache > Live Provider', () => {
    const ranked = rankPlaybackCandidates(
      [
        {
          key: 'live-sc',
          provider: 'soundcloud',
          externalId: 'sc-1',
          storageTier: 'provider',
          bitrateKbps: 320,
        },
        {
          key: 'hc-yt',
          provider: 'youtube',
          externalId: 'yt-1',
          storageTier: 'hot_cache',
          bitrateKbps: 128,
        },
        {
          key: 'vault-1',
          provider: 'telegram_vault',
          externalId: 'v-1',
          storageTier: 'vault',
          codec: 'flac',
        },
      ],
      defaultContext,
    );

    expect(ranked.map((r) => r.candidate.key)).toEqual(['vault-1', 'hc-yt', 'live-sc']);
  });

  it('prefers genuinely higher verified quality over lower quality without fabricating unknown bitrate', () => {
    const ranked = rankPlaybackCandidates(
      [
        {
          key: 'sc-unknown',
          provider: 'soundcloud',
          externalId: 'sc-1',
          storageTier: 'provider',
          bitrateKbps: null,
        },
        {
          key: 'yt-256',
          provider: 'youtube',
          externalId: 'yt-1',
          storageTier: 'provider',
          bitrateKbps: 256,
        },
        {
          key: 'sc-128',
          provider: 'soundcloud',
          externalId: 'sc-2',
          storageTier: 'provider',
          bitrateKbps: 128,
        },
      ],
      defaultContext,
    );

    expect(ranked.map((r) => r.candidate.key)).toEqual(['yt-256', 'sc-128', 'sc-unknown']);
    const unknownScored = scorePlaybackCandidate(
      {
        key: 'sc-unknown',
        provider: 'soundcloud',
        externalId: 'sc-1',
        storageTier: 'provider',
        bitrateKbps: null,
      },
      defaultContext,
    );
    expect(unknownScored.breakdown.qualityScore).toBe(0);
  });
});
