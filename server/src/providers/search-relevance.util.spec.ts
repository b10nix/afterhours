import type { NormalizedTrack } from './interfaces/music-provider.interface';
import {
  evaluateSearchTrackMatch,
  extractDetailedVersionModifiers,
  isPreviewOnlyTrack,
  normalizeSearchText,
  rankSearchTracks,
} from './search-relevance.util';

function makeTrack(overrides: Partial<NormalizedTrack>): NormalizedTrack {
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
    playbackCapabilities: { streamType: 'direct_url', seekable: true },
    ...overrides,
  };
}

describe('Search Relevance, Version Awareness & Deezer Preview Exclusion', () => {
  describe('isPreviewOnlyTrack (Deezer Preview Exclusion)', () => {
    it('excludes Deezer 30-second preview-only results and unverified Deezer results without full-length playback', () => {
      expect(
        isPreviewOnlyTrack(
          makeTrack({
            provider: 'deezer',
            externalId: '3135556',
            durationMs: 30_000,
            isPreviewOnly: true,
            isPlayable: false,
            playbackCapabilities: { streamType: 'none', seekable: false },
          }),
        ),
      ).toBe(true);

      // Even if a caller/stale cache flags a Deezer preview with isPlayable: true without verified isPreviewOnly: false
      expect(
        isPreviewOnlyTrack(
          makeTrack({
            provider: 'deezer',
            externalId: '3135557',
            durationMs: 224_000,
            isPreviewOnly: undefined,
            isPlayable: true,
          }),
        ),
      ).toBe(true);

      expect(
        isPreviewOnlyTrack(
          makeTrack({
            provider: 'soundcloud',
            externalId: 'sc-snip',
            isPreviewOnly: true,
            isPlayable: false,
          }),
        ),
      ).toBe(true);
    });

    it('does NOT exclude genuine short full-length songs or future verified full-length Deezer sources', () => {
      // Genuine 22-second full-length interlude from SoundCloud/YouTube
      expect(
        isPreviewOnlyTrack(
          makeTrack({
            provider: 'soundcloud',
            externalId: 'artist/22s-interlude',
            durationMs: 22_000,
            isPreviewOnly: false,
            isPlayable: true,
          }),
        ),
      ).toBe(false);

      // Future verified full-length Deezer source
      expect(
        isPreviewOnlyTrack(
          makeTrack({
            provider: 'deezer',
            externalId: 'dz-full-1',
            durationMs: 224_000,
            isPreviewOnly: false,
            isPlayable: true,
            playbackCapabilities: { streamType: 'direct_url', seekable: true },
          }),
        ),
      ).toBe(false);
    });
  });

  describe('YouTube Exact-Match Ranking & Priority Hierarchy', () => {
    it('ranks Verified Exact YouTube match first for "Taylor Swift - Cruel Summer", followed by exact SoundCloud, then alternate versions, wrong-artist, and unrelated videos', () => {
      const candidates: NormalizedTrack[] = [
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-unrelated',
          title: 'Cruel Summer Sunset Road Trip Vlog',
          artistName: 'Travel Daily',
          isOfficialArtist: true, // misleading verified channel on unrelated video
          isVerified: true,
          views: 9_000_000,
        }),
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-wrong-artist',
          title: 'Cruel Summer',
          artistName: 'Bananarama',
          isOfficialArtist: true, // verified channel for a WRONG artist
          isVerified: true,
          views: 50_000_000,
        }),
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-cover',
          title: 'Cruel Summer (Acoustic Cover)',
          artistName: 'Cover Vocalist',
          isOfficialArtist: false,
          views: 500_000,
        }),
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-live',
          title: 'Cruel Summer (Live at The Eras Tour)',
          artistName: 'Taylor Swift',
          isOfficialArtist: true,
          isVerified: true,
          views: 15_000_000,
        }),
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-remix',
          title: 'Cruel Summer (LP Giobbi Remix)',
          artistName: 'Taylor Swift',
          isOfficialArtist: true,
          isVerified: true,
          views: 2_000_000,
        }),
        makeTrack({
          provider: 'soundcloud',
          externalId: 'sc-exact',
          title: 'Cruel Summer',
          artistName: 'Taylor Swift',
          isOfficialArtist: false,
          isVerified: false,
        }),
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-verified-exact',
          title: 'Taylor Swift - Cruel Summer (Official Audio)',
          artistName: 'Taylor Swift',
          isOfficialArtist: true,
          isVerified: true,
          views: 120_000_000,
        }),
      ];

      const ranked = rankSearchTracks(candidates, 'Taylor Swift - Cruel Summer');
      const ids = ranked.map((t) => t.externalId);

      // Priority 1: Verified Exact YouTube at index 0 with checkmark preserved
      expect(ids[0]).toBe('yt-verified-exact');
      expect(ranked[0].isOfficialArtist).toBe(true);

      // Priority 2: Exact SoundCloud match follows immediately
      expect(ids[1]).toBe('sc-exact');

      // Priority 3: Same-artist non-exact alternate versions (live / remix) rank below exact matches
      expect(ids.indexOf('yt-live')).toBeGreaterThan(1);
      expect(ids.indexOf('yt-remix')).toBeGreaterThan(1);

      // Priority 4: Wrong artist, cover, and unrelated videos appear last & lose misleading checkmarks
      const wrongArtist = ranked.find((t) => t.externalId === 'yt-wrong-artist')!;
      const unrelated = ranked.find((t) => t.externalId === 'yt-unrelated')!;
      expect(wrongArtist.isOfficialArtist).toBe(false);
      expect(wrongArtist.isVerified).toBe(false);
      expect(unrelated.isOfficialArtist).toBe(false);
      expect(unrelated.isVerified).toBe(false);
      expect(ids.indexOf('yt-unrelated')).toBe(ids.length - 1);
    });

    it('never allows a weak/wrong YouTube match to outrank an exact SoundCloud match', () => {
      const candidates: NormalizedTrack[] = [
        makeTrack({
          provider: 'youtube',
          externalId: 'yt-weak',
          title: 'Cruel Summer (Reaction & Review)',
          artistName: 'Music Reactor',
          isOfficialArtist: true,
          views: 900_000,
        }),
        makeTrack({
          provider: 'soundcloud',
          externalId: 'sc-exact',
          title: 'Cruel Summer',
          artistName: 'Taylor Swift',
        }),
      ];

      const ranked = rankSearchTracks(candidates, 'Taylor Swift - Cruel Summer');
      expect(ranked[0].externalId).toBe('sc-exact');
      expect(ranked[1].isOfficialArtist).toBe(false);
    });
  });

  describe('Version Awareness, Unicode & Title-Only Queries', () => {
    it('treats Official Audio suffix as matching Original cleanly while distinguishing Remix/Live/Acoustic/Karaoke/Instrumental/Remaster', () => {
      const officialAudioEval = evaluateSearchTrackMatch(
        makeTrack({
          title: 'Taylor Swift - Cruel Summer (Official Audio)',
          artistName: 'Taylor Swift',
          isOfficialArtist: true,
        }),
        'Taylor Swift - Cruel Summer',
      );
      expect(officialAudioEval.priority).toBe(1);
      expect(officialAudioEval.hasVersionMismatch).toBe(false);

      const nonExactVariants = [
        'Cruel Summer (Remix)',
        'Cruel Summer (Live)',
        'Cruel Summer (Acoustic)',
        'Cruel Summer (Karaoke Version)',
        'Cruel Summer (Instrumental)',
        'Cruel Summer (2023 Remastered)',
      ];
      for (const variantTitle of nonExactVariants) {
        const res = evaluateSearchTrackMatch(
          makeTrack({
            title: variantTitle,
            artistName: 'Taylor Swift',
            isOfficialArtist: true,
          }),
          'Taylor Swift - Cruel Summer',
        );
        expect(res.isExactArtistTitle).toBe(false);
        expect(res.hasVersionMismatch).toBe(true);
        expect(res.priority).toBeGreaterThanOrEqual(3);
      }

      // Distinguishes 2011 Remaster vs 2023 Remaster explicitly
      const mods11 = extractDetailedVersionModifiers('Song (2011 Remaster)');
      const mods23 = extractDetailedVersionModifiers('Song (2023 Remaster)');
      expect(mods11.has('remaster:2011')).toBe(true);
      expect(mods23.has('remaster:2023')).toBe(true);
    });

    it('normalizes Unicode accents cleanly and never fabricates artist matches for title-only queries', () => {
      expect(normalizeSearchText('Beyoncé — DÉJÀ VU (feat. Jay-Z) [Official Video]')).toBe(
        'beyonce deja vu jay z',
      );

      const titleOnlyEval = evaluateSearchTrackMatch(
        makeTrack({
          provider: 'youtube',
          title: 'Cruel Summer',
          artistName: 'Taylor Swift',
          isOfficialArtist: true,
        }),
        'Cruel Summer',
      );
      expect(titleOnlyEval.isExactArtistTitle).toBe(false);
      expect(titleOnlyEval.isVerifiedExactYouTube).toBe(false);
      expect(titleOnlyEval.priority).toBe(3);
    });

    it('maintains deterministic stable order when priority and scores tie', () => {
      const a = makeTrack({ provider: 'soundcloud', externalId: 'sc-a', title: 'Alpha', artistName: 'Art' });
      const b = makeTrack({ provider: 'soundcloud', externalId: 'sc-b', title: 'Alpha', artistName: 'Art' });
      const c = makeTrack({ provider: 'soundcloud', externalId: 'sc-c', title: 'Alpha', artistName: 'Art' });
      const ranked = rankSearchTracks([a, b, c], 'Art - Alpha');
      expect(ranked.map((t) => t.externalId)).toEqual(['sc-a', 'sc-b', 'sc-c']);
    });

    it('passes every shared backend/frontend parity vector deterministically', () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const matrix = require('./search-ranking-parity.vectors.json');
      for (const vec of matrix.vectors) {
        const tracks = vec.candidates.map((c: any) =>
          makeTrack({
            id: c.id,
            provider: c.provider,
            externalId: c.externalId,
            title: c.title,
            artistName: c.artistName,
            isOfficialArtist: Boolean(c.isOfficialArtist),
            isVerified: Boolean(c.isVerified),
            views: c.views,
          }),
        );
        const ranked = rankSearchTracks(tracks, vec.query);
        const ids = ranked.map((t) => t.externalId);
        expect(ids.slice(0, vec.expectedTopOrder.length)).toEqual(vec.expectedTopOrder);
        if (vec.expectedLastId) {
          expect(ids[ids.length - 1]).toBe(vec.expectedLastId);
        }
        for (const cand of vec.candidates) {
          const ev = evaluateSearchTrackMatch(
            makeTrack({
              id: cand.id,
              provider: cand.provider,
              externalId: cand.externalId,
              title: cand.title,
              artistName: cand.artistName,
              isOfficialArtist: Boolean(cand.isOfficialArtist),
              isVerified: Boolean(cand.isVerified),
              views: cand.views,
            }),
            vec.query,
          );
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
});
