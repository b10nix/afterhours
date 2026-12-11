import {
  normalizeTrackMetadata,
  cleanArtistName,
  normalizeForRecommendationSeed,
} from './title-cleaner';

describe('normalizeTrackMetadata', () => {
  it("normalizes Taylor Swift - All Too Well (Taylor's Version) (Lyric Video)", () => {
    const raw = "Taylor Swift - All Too Well (Taylor's Version) (Lyric Video)";
    const res = normalizeTrackMetadata(raw, 'TaylorSwiftVEVO');
    expect(res.artist).toBe('Taylor Swift');
    expect(res.title).toBe("All Too Well (Taylor's Version)");
  });

  it('preserves 10 Minute Version while removing Official Video', () => {
    const raw = "All Too Well (10 Minute Version) (Taylor's Version) [Official Video]";
    const res = normalizeTrackMetadata(raw, 'Taylor Swift');
    expect(res.artist).toBe('Taylor Swift');
    expect(res.title).toContain("10 Minute Version");
    expect(res.title).toContain("Taylor's Version");
    expect(res.title).not.toContain('Official Video');
  });

  it('removes CJK noise tags from music titles', () => {
    const raw = 'NewJeans - Ditto [가사/공식]';
    const res = normalizeTrackMetadata(raw, 'HYBE LABELS');
    expect(res.artist).toBe('NewJeans');
    expect(res.title).toBe('Ditto');
  });

  it('handles titles with no separator or noise cleanly', () => {
    const res = normalizeTrackMetadata('Bohemian Rhapsody', 'Queen');
    expect(res.artist).toBe('Queen');
    expect(res.title).toBe('Bohemian Rhapsody');
  });

  it('preserves Remastered editions', () => {
    const res = normalizeTrackMetadata('Let It Be (Remastered 2021)', 'The Beatles');
    expect(res.artist).toBe('The Beatles');
    expect(res.title).toBe('Let It Be (Remastered 2021)');
  });

  it('strips channel noise in cleanArtistName', () => {
    expect(cleanArtistName('Queen - Topic')).toBe('Queen');
    expect(cleanArtistName('Warner Music Group')).toBe('Unknown Artist');
  });

  it('normalizes M6.11.1 recommendation seed sample inputs accurately', () => {
    const s1 = normalizeForRecommendationSeed('The 1975 - About You | Glastonbury 2025', 'BBC Music');
    expect(s1.artist).toBe('The 1975');
    expect(s1.track).toBe('About You');

    const s2 = normalizeForRecommendationSeed('About You (Official Music Video) - The 1975', '');
    expect(s2.artist).toBe('The 1975');
    expect(s2.track).toBe('About You');

    const s3 = normalizeForRecommendationSeed('Taylor Swift - Guilty as Sin? (Official Lyric Video)', '');
    expect(s3.artist).toBe('Taylor Swift');
    expect(s3.track).toBe('Guilty as Sin?');

    const s4 = normalizeForRecommendationSeed('Artist Name - Track Name (Acoustic Version)', '');
    expect(s4.artist).toBe('Artist Name');
    expect(s4.track).toBe('Track Name (Acoustic Version)');
    expect(s4.version).toMatch(/Acoustic/i);

    const s5 = normalizeForRecommendationSeed('Track Name (Live at Wembley 2024)', 'Artist Name');
    expect(s5.artist).toBe('Artist Name');
    expect(s5.track).toBe('Track Name (Live at Wembley 2024)');
    expect(s5.version).toMatch(/Live at Wembley 2024/i);

    const s6 = normalizeForRecommendationSeed('Florence + The Machine - Dog Days Are Over (feat. Guest)', '');
    expect(s6.artist).toBe('Florence + The Machine');
    expect(s6.track).toBe('Dog Days Are Over');
  });
});
