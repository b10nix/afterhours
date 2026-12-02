import { parseLyricsPayload, parseLrcTimestampToMs } from './lrc-parser';

describe('LRC Parser (Enhanced, Standard, Plain)', () => {
  describe('Timestamp precision & validation', () => {
    it('parses fractional seconds (.5, .34, .345) and rejects invalid seconds', () => {
      expect(parseLrcTimestampToMs('00', '12', '5')).toBe(12500);
      expect(parseLrcTimestampToMs('00', '12', '34')).toBe(12340);
      expect(parseLrcTimestampToMs('01', '05', '345')).toBe(65345);
      expect(parseLrcTimestampToMs('00', '12')).toBe(12000);
      expect(parseLrcTimestampToMs('00', '75', '00')).toBeNull();
      expect(parseLrcTimestampToMs('-1', '10', '00')).toBeNull();
    });
  });

  describe('Enhanced LRC parsing', () => {
    it('parses word timestamps, preserves punctuation, spaces, and mixed untimestamped prefix', () => {
      const lrc = [
        '[ti:Midnight Song]',
        '[ar:Afterhours]',
        '[offset:200]',
        '',
        '[00:12.00]I <00:12.35>never <00:12.72>meant <00:13.10>to <00:13.35>hurt <00:13.80>you!',
        '[00:16.00]Stay, <00:16.40>just <00:16.90>a <00:17.20>little.',
      ].join('\n');

      const res = parseLyricsPayload({ syncedLyrics: lrc, durationMs: 180_000 });
      expect(res.format).toBe('enhanced');
      expect(res.tags).toEqual({
        title: 'Midnight Song',
        artist: 'Afterhours',
        offsetMs: 200,
      });
      expect(res.segments).toHaveLength(2);

      const line0 = res.segments[0];
      // Offset +200ms applied ONCE
      expect(line0.timeMs).toBe(12200);
      expect(line0.words?.map((w) => w.text)).toEqual([
        'I',
        'never',
        'meant',
        'to',
        'hurt',
        'you!',
      ]);
      expect(line0.words?.[0].timeMs).toBe(12200); // mixed untimestamped prefix inherits line start
      expect(line0.words?.[1].timeMs).toBe(12550); // 12350 + 200 offset applied once
      expect(line0.words?.[0].trailingSpace).toBe(' ');
      expect(line0.words?.[5].text).toBe('you!');
    });

    it('handles malformed inline tags gracefully without dropping text and clamps to track duration', () => {
      const lrc = '[00:10.00]Hello <99:99.00>world <bad>again [05:00.00]\n[03:10.00]Past end';
      const res = parseLyricsPayload({ syncedLyrics: lrc, durationMs: 120_000 });

      expect(res.format).toBe('standard'); // malformed inline tags don't produce valid word sync
      expect(res.segments[0].text).toContain('Hello');
      expect(res.segments[0].text).toContain('world');
      expect(res.segments[0].text).toContain('again');
      expect(res.segments[1].timeMs).toBe(120_000); // clamped to track duration
    });
  });

  describe('Standard LRC parsing', () => {
    it('parses metadata tags, repeated multi-timestamps, blank lines, and sorts chronologically', () => {
      const lrc = [
        '[ti:Echoes]',
        '[ar:The Band]',
        '[al:Night Tape]',
        '[by:Editor]',
        '',
        '[00:45.00][00:15.50]Repeated chorus line',
        '[00:05.00]Opening verse',
        '[00:10.00]   ',
      ].join('\n');

      const res = parseLyricsPayload({ syncedLyrics: lrc });
      expect(res.format).toBe('standard');
      expect(res.tags).toEqual({
        title: 'Echoes',
        artist: 'The Band',
        album: 'Night Tape',
        by: 'Editor',
      });
      expect(res.segments).toHaveLength(3);
      expect(res.segments.map((s) => s.timeMs)).toEqual([5000, 15500, 45000]);
      expect(res.segments[1].text).toBe('Repeated chorus line');
      expect(res.segments[2].text).toBe('Repeated chorus line');
      expect(res.segments[0].words).toBeUndefined();
    });
  });

  describe('Plain Lyrics & Unavailable', () => {
    it('preserves paragraphs and line breaks without fabricating timestamps', () => {
      const plain = 'First line\nSecond line\n\nSecond verse line';
      const res = parseLyricsPayload({ plainLyrics: plain });

      expect(res.format).toBe('plain');
      expect(res.segments).toHaveLength(4);
      expect(res.segments.every((s) => s.timeMs === null && s.timeSec === null)).toBe(true);
      expect(res.segments[2].text).toBe('');
      expect(res.plainText).toBe(plain);
    });

    it('returns unavailable when both synced and plain lyrics are empty', () => {
      const res = parseLyricsPayload({ syncedLyrics: '  ', plainLyrics: '' });
      expect(res.format).toBe('unavailable');
      expect(res.segments).toHaveLength(0);
      expect(res.plainText).toBeNull();
    });
  });
});
