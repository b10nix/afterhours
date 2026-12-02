import { describe, it, expect } from 'vitest';
import { cleanArtistName, normalizeTrackMetadata } from './title-cleaner';

describe('title-cleaner metadata normalization (Client)', () => {
  it('extracts primaryArtist and featuredArtists while cleaning YouTube noise and preserving raw metadata', () => {
    const normalized = normalizeTrackMetadata(
      'Midnight Rain (feat. Lana Del Rey) [Official Music Video]',
      'TaylorSwiftVEVO',
    );
    expect(normalized.title).toBe('Midnight Rain');
    expect(normalized.primaryArtist).toBe('TaylorSwift');
    expect(normalized.featuredArtists).toEqual(['Lana Del Rey']);
    expect(normalized.rawTitle).toBe('Midnight Rain (feat. Lana Del Rey) [Official Music Video]');
    expect(normalized.rawArtist).toBe('TaylorSwiftVEVO');
  });

  it('preserves meaningful version markers and deduplicates comma-separated artists', () => {
    const normalized = normalizeTrackMetadata(
      'All Too Well (10 Minute Version) [Official Lyric Video]',
      'Taylor Swift, Taylor Swift',
    );
    expect(normalized.title).toBe('All Too Well (10 Minute Version)');
    expect(normalized.version).toBe('10 Minute Version');
    expect(normalized.artist).toBe('Taylor Swift');
  });

  it('applies Unicode NFC normalization consistently', () => {
    const nfd = 'Cafe\u0301 Del Mar';
    expect(cleanArtistName(nfd)).toBe('Café Del Mar');
  });
});
