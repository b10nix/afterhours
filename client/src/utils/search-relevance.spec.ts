import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExternalTrackDto } from '../types/api.types';
import {
  evaluateClientTrackMatch,
  isPreviewOnlyClientTrack,
  normalizeClientSearchText,
  rankClientMergedExternalTracks,
} from './search-relevance';

function makeExternalTrack(overrides: Partial<ExternalTrackDto>): ExternalTrackDto {
  return {
    id: `${overrides.provider || 'youtube'}:${overrides.externalId || 'id-1'}`,
    provider: 'youtube',
    externalId: 'id-1',
    title: 'Untitled',
    artistName: 'Unknown',
    durationMs: 200_000,
    sourceAttribution: 'YouTube',
    isPlayable: true,
    isAvailable: true,
    isPreviewOnly: false,
    playbackCapabilities: { streamType: 'stream', seekable: true },
    ...overrides,
  };
}

describe('Client Search Relevance, Preview Exclusion & Backend Parity', () => {
  it('excludes Deezer preview-only items while allowing genuine short full-length non-preview songs', () => {
    expect(
      isPreviewOnlyClientTrack(
        makeExternalTrack({
          provider: 'deezer',
          externalId: 'dz-1',
          durationMs: 30_000,
          isPreviewOnly: true,
          isPlayable: false,
          hasFullTrackPlayback: false,
          hasPreviewOnlyPlayback: true,
        }),
      ),
    ).toBe(true);

    expect(
      isPreviewOnlyClientTrack(
        makeExternalTrack({
          provider: 'deezer',
          externalId: 'dz-meta-only',
          durationMs: 210_000,
          isPreviewOnly: false,
          isPlayable: true,
          hasFullTrackPlayback: false,
        }),
      ),
    ).toBe(true);

    expect(
      isPreviewOnlyClientTrack(
        makeExternalTrack({
          provider: 'soundcloud',
          externalId: 'sc-short',
          durationMs: 21_000,
          isPreviewOnly: false,
          isPlayable: true,
        }),
      ),
    ).toBe(false);
  });

  it('normalizes Unicode accents and presentation suffixes cleanly', () => {
    expect(normalizeClientSearchText('Beyoncé — DÉJÀ VU (feat. Jay-Z) [Official Video]')).toBe(
      'beyonce deja vu jay z',
    );
  });

  it('matches every shared backend/frontend ranking parity vector deterministically', () => {
    const vectorsPath = path.resolve(
      __dirname,
      '../../../server/src/providers/search-ranking-parity.vectors.json',
    );
    const matrix = JSON.parse(fs.readFileSync(vectorsPath, 'utf-8'));

    for (const vec of matrix.vectors) {
      const tracks = vec.candidates.map((c: any) => makeExternalTrack(c));
      const ranked = rankClientMergedExternalTracks(tracks, vec.query);
      const ids = ranked.map((t) => t.externalId);

      expect(ids.slice(0, vec.expectedTopOrder.length)).toEqual(vec.expectedTopOrder);
      if (vec.expectedLastId) {
        expect(ids[ids.length - 1]).toBe(vec.expectedLastId);
      }

      for (const cand of vec.candidates) {
        const ev = evaluateClientTrackMatch(makeExternalTrack(cand), vec.query);
        if (vec.expectedPriorities?.[cand.id] !== undefined) {
          expect(ev.priority).toBe(vec.expectedPriorities[cand.id]);
        }
        if (vec.expectedCheckmarks?.[cand.id] !== undefined) {
          expect(ev.shouldShowOfficialCheckmark).toBe(vec.expectedCheckmarks[cand.id]);
          const row = ranked.find((r) => r.externalId === cand.id)!;
          if (cand.provider === 'youtube') {
            expect(Boolean(row.isOfficialArtist)).toBe(vec.expectedCheckmarks[cand.id]);
          }
        }
      }
    }
  });
});
