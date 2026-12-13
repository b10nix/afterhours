import {
  normalizeTrackMetadata,
  cleanArtistName,
  normalizeForRecommendationSeed,
  extractBaseSongIdentity,
  isSameUnderlyingSong,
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

describe('extractBaseSongIdentity & isSameUnderlyingSong (Smart Queue V2)', () => {
  it('extracts base song across parentheses, brackets, dashes, pipes, and bare trailing qualifiers', () => {
    const seed = extractBaseSongIdentity('Love Story', 'Taylor Swift');
    expect(seed.normalizedBaseTitle).toBe('love story');
    expect(seed.normalizedPrimaryArtist).toBe('taylor swift');
    expect(seed.isAlternateVersion).toBe(false);

    const variants = [
      "Love Story (Taylor's Version)",
      'Love Story (From The Vault)',
      'Love Story (Re-Recorded)',
      'Love Story (Live at Clear Channel)',
      'Love Story [Unplugged]',
      'Love Story - Acoustic Version',
      'Love Story - Stripped',
      'Love Story (Digital Dog Remix)',
      'Love Story (Instrumental)',
      'Love Story (Karaoke Version)',
      'Love Story (Piano Cover)',
      'Love Story (Slowed + Reverb)',
      'Love Story (Sped Up)',
      'Love Story [Nightcore]',
      'Love Story (2021 Remaster)',
      'Love Story (Radio Edit)',
      'Love Story (Extended Mix)',
      'Love Story (Demo)',
      'Love Story (Lyric Video) | Lyrics [4K] [Bass Boosted] [8D Audio]',
      'Love Story Official Audio',
      'Love Story Official Music Video',
      'Love Story Live',
    ];

    for (const variant of variants) {
      const cand = extractBaseSongIdentity(variant, 'Taylor Swift');
      expect(cand.normalizedBaseTitle).toBe('love story');
      expect(isSameUnderlyingSong(seed, cand)).toBe(true);
    }
  });

  it('detects all 18 recording qualifiers and 8 presentation noise flags accurately', () => {
    const recordings: Array<[string, string]> = [
      ["All Too Well (Taylor's Version)", 'taylors_version'],
      ['You All Over Me (From The Vault)', 'from_the_vault'],
      ['Teardrops on My Guitar (Re-Recorded)', 're_recorded'],
      ['Cornelia Street (Live from Paris)', 'live'],
      ['Nirvana - About A Girl (Unplugged)', 'unplugged'],
      ['State of Grace (Acoustic)', 'acoustic'],
      ['Lover (Stripped)', 'stripped'],
      ['Delicate (Seeb Remix)', 'remix'],
      ['Enchanted (Instrumental)', 'instrumental'],
      ['Blank Space (Karaoke)', 'karaoke'],
      ['Cruel Summer (Cover)', 'cover'],
      ['Style (Slowed)', 'slowed'],
      ['Style (Sped Up)', 'sped_up'],
      ['Style (Nightcore)', 'nightcore'],
      ['Fearless (Remastered)', 'remastered'],
      ['Mine (Radio Edit)', 'radio_edit'],
      ['Anti-Hero (Extended Mix)', 'extended_mix'],
      ['Tim McGraw (Demo)', 'demo'],
    ];

    for (const [title, flag] of recordings) {
      const id = extractBaseSongIdentity(title, 'Taylor Swift');
      expect(id.recordingQualifiers).toContain(flag);
      expect(id.isAlternateVersion).toBe(true);
    }

    const noiseCases: Array<[string, string]> = [
      ['Track (Lyric Video)', 'lyric_video'],
      ['Track (Official Audio)', 'official_audio'],
      ['Track (Official Video)', 'official_video'],
      ['Track (Lyrics)', 'lyrics'],
      ['Track [4K HD]', 'hd_4k'],
      ['Track (Bass Boosted)', 'bass_boosted'],
      ['Track (8D Audio)', '8d_audio'],
      ['Track (Reverb)', 'reverb'],
    ];

    for (const [title, flag] of noiseCases) {
      const id = extractBaseSongIdentity(title, 'Artist');
      expect(id.presentationNoise).toContain(flag);
      expect(id.hasPresentationNoise).toBe(true);
      expect(id.isAlternateVersion).toBe(false);
    }
  });

  it('protects legitimate non-alternate titles and distinct artists/sequels against false positives', () => {
    const liveForever = extractBaseSongIdentity('Live Forever', 'Oasis');
    expect(liveForever.normalizedBaseTitle).toBe('live forever');
    expect(liveForever.isAlternateVersion).toBe(false);

    const acousticSong = extractBaseSongIdentity('Acoustic', 'Billy Currington');
    expect(acousticSong.normalizedBaseTitle).toBe('acoustic');
    expect(acousticSong.isAlternateVersion).toBe(false);

    const remixToIgnition = extractBaseSongIdentity('Remix to Ignition', 'R. Kelly');
    expect(remixToIgnition.normalizedBaseTitle).toBe('remix to ignition');
    expect(remixToIgnition.isAlternateVersion).toBe(false);

    const loveStorySeed = extractBaseSongIdentity('Love Story', 'Taylor Swift');
    const loveStoryPart2 = extractBaseSongIdentity('Love Story 2', 'Taylor Swift');
    expect(loveStoryPart2.normalizedBaseTitle).toBe('love story 2');
    expect(isSameUnderlyingSong(loveStorySeed, loveStoryPart2)).toBe(false);

    const disco2000 = extractBaseSongIdentity('Love Story', 'Indila');
    expect(isSameUnderlyingSong(loveStorySeed, disco2000)).toBe(false);

    const speakNow = extractBaseSongIdentity('Speak Now', 'Taylor Swift');
    expect(isSameUnderlyingSong(loveStorySeed, speakNow)).toBe(false);
  });

  it('folds Unicode diacritics and preserves non-Latin scripts cleanly', () => {
    const a = extractBaseSongIdentity('Café Racer', 'DJ Snake');
    const b = extractBaseSongIdentity('Cafe Racer (Live)', 'DJ Snake');
    expect(isSameUnderlyingSong(a, b)).toBe(true);

    const cjkA = extractBaseSongIdentity('アイドル', 'YOASOBI');
    const cjkB = extractBaseSongIdentity('アイドル (Official Music Video)', 'YOASOBI');
    expect(cjkA.normalizedBaseTitle).toBe('アイドル');
    expect(isSameUnderlyingSong(cjkA, cjkB)).toBe(true);
  });
});
