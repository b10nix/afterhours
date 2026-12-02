import { scoreLyricsCandidate, selectBestLyricsCandidate } from './lyrics-matcher';

describe('LyricsMatcher', () => {
  it('matches normalized title/artist and prefers Enhanced LRC over Standard and Plain for the same song', () => {
    const result = selectBestLyricsCandidate({
      targetTitle: "All Too Well (10 Minute Version) (Taylor's Version) [Official Video]",
      targetArtist: 'TaylorSwiftVEVO',
      targetDurationSec: 613,
      candidates: [
        {
          id: 1,
          trackName: "All Too Well (10 Minute Version) (Taylor's Version)",
          artistName: 'Taylor Swift',
          duration: 613,
          plainLyrics: 'Walked through the door with you',
          syncedLyrics: '[00:22.00]Walked through the door with you',
        },
        {
          id: 2,
          trackName: "All Too Well (10 Minute Version) (Taylor's Version)",
          artistName: 'Taylor Swift',
          duration: 613,
          plainLyrics: 'Walked through the door with you',
          syncedLyrics: '[00:22.00]Walked <00:22.40>through <00:22.70>the <00:22.90>door',
        },
      ],
    });

    expect(result.status).toBe('matched');
    expect(result.selected?.candidate.id).toBe(2);
    expect(result.selected?.format).toBe('enhanced');
  });

  it('rejects false-positive title-only match when artist disagrees or duration diverges > 25s', () => {
    const wrongArtist = scoreLyricsCandidate({
      targetTitle: 'Numb',
      targetArtist: 'Linkin Park',
      targetDurationSec: 185,
      candidate: {
        id: 10,
        trackName: 'Numb',
        artistName: 'Usher',
        duration: 185,
        plainLyrics: 'Different song',
      },
    });
    expect(wrongArtist).toBeNull();

    const wrongDuration = scoreLyricsCandidate({
      targetTitle: 'All Too Well',
      targetArtist: 'Taylor Swift',
      targetDurationSec: 329,
      candidate: {
        id: 11,
        trackName: 'All Too Well (10 Minute Version)',
        artistName: 'Taylor Swift',
        duration: 613,
        plainLyrics: 'Ten minute version',
      },
    });
    expect(wrongDuration).toBeNull();
  });

  it('supports ISRC exact boost and detects ambiguity when artist is unknown', () => {
    const isrcMatch = selectBestLyricsCandidate({
      targetTitle: 'Different Title Variant',
      targetArtist: 'Artist A',
      targetIsrc: 'USAT29900001',
      candidates: [
        {
          id: 20,
          trackName: 'Exact ISRC Track',
          artistName: 'Artist A',
          isrc: 'USAT29900001',
          plainLyrics: 'Verified by ISRC',
        },
      ],
    });
    expect(isrcMatch.status).toBe('matched');

    const ambiguous = selectBestLyricsCandidate({
      targetTitle: 'Stay',
      targetArtist: '',
      targetDurationSec: 200,
      candidates: [
        {
          id: 30,
          trackName: 'Stay',
          artistName: 'Rihanna',
          duration: 200,
          syncedLyrics: '[00:10.00]All along it was a fever',
        },
        {
          id: 31,
          trackName: 'Stay',
          artistName: 'The Kid LAROI',
          duration: 200,
          syncedLyrics: '[00:10.00]I do the same thing I told you',
        },
      ],
    });
    expect(ambiguous.status).toBe('ambiguous');
  });
});
