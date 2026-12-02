import { describe, it, expect } from 'vitest';
import {
  findActiveLineIndex,
  findActiveWordIndex,
  parseLrcTimestampToMs,
  resolveNormalizedLyrics,
} from './lyrics-sync';
import { LyricsDto } from '../types/api.types';

describe('lyrics-sync utility', () => {
  it('parses enhanced, standard, and millisecond timestamps accurately', () => {
    expect(parseLrcTimestampToMs('01', '12', '5')).toBe(72500);
    expect(parseLrcTimestampToMs('01', '12', '34')).toBe(72340);
    expect(parseLrcTimestampToMs('01', '12', '345')).toBe(72345);
    expect(parseLrcTimestampToMs('00', '65', '00')).toBeNull();
  });

  it('prefers server-normalized enhanced segments and finds active line & word across pause/seek/Jam playheads', () => {
    const dto: LyricsDto = {
      trackId: 'track-1',
      provider: 'lrclib',
      format: 'enhanced',
      status: 'found',
      isSynced: true,
      plainLyrics: 'Hello world\nStay with me',
      syncedLyrics: null,
      segments: [
        {
          text: 'Hello world',
          timeMs: 1000,
          timeSec: 1.0,
          endTimeMs: 3000,
          words: [
            { text: 'Hello', startTimeMs: 1000, endTimeMs: 1800, trailingSpace: true },
            { text: 'world', startTimeMs: 1800, endTimeMs: 3000 },
          ],
        },
        {
          text: 'Stay with me',
          timeMs: 3000,
          timeSec: 3.0,
          endTimeMs: 6000,
          words: [
            { text: 'Stay', startTimeMs: 3000, endTimeMs: 3900, trailingSpace: true },
            { text: 'with', startTimeMs: 3900, endTimeMs: 4700, trailingSpace: true },
            { text: 'me', startTimeMs: 4700, endTimeMs: 6000 },
          ],
        },
      ],
    };

    const resolved = resolveNormalizedLyrics(dto);
    expect(resolved.format).toBe('enhanced');

    // Before first line
    expect(findActiveLineIndex(resolved.segments, 0.2)).toBe(-1);

    // Line 0, word 0 ("Hello")
    expect(findActiveLineIndex(resolved.segments, 1.2)).toBe(0);
    expect(findActiveWordIndex(resolved.segments[0].words, 1.2)).toBe(0);

    // Line 0, word 1 ("world")
    expect(findActiveWordIndex(resolved.segments[0].words, 2.0)).toBe(1);

    // Seek jump directly to Jam/Solo playhead 4.1s -> Line 1 ("Stay with me"), word 1 ("with")
    const lineAfterSeek = findActiveLineIndex(resolved.segments, 4.1);
    expect(lineAfterSeek).toBe(1);
    expect(findActiveWordIndex(resolved.segments[lineAfterSeek].words, 4.1)).toBe(1);

    // Pause freeze stays deterministic on exact same playhead
    expect(findActiveWordIndex(resolved.segments[lineAfterSeek].words, 4.1)).toBe(1);
  });

  it('normalizes backend lrc-parser word segments using timeMs and whitespace strings', () => {
    const serverStyleDto: LyricsDto = {
      trackId: 'track-srv',
      provider: 'admin',
      format: 'enhanced',
      status: 'found',
      isSynced: true,
      isAdminOverride: true,
      plainLyrics: 'Midnight rain falls',
      syncedLyrics: '[00:05.00]<00:05.00>Midnight <00:05.60>rain <00:06.10>falls',
      segments: [
        {
          text: 'Midnight rain falls',
          timeMs: 5000,
          timeSec: 5.0,
          endTimeMs: 9000,
          words: [
            { id: 'l0-w0', text: 'Midnight', timeMs: 5000, timeSec: 5.0, leadingSpace: '', trailingSpace: ' ' },
            { id: 'l0-w1', text: 'rain', timeMs: 5600, timeSec: 5.6, leadingSpace: '', trailingSpace: ' ' },
            { id: 'l0-w2', text: 'falls', timeMs: 6100, timeSec: 6.1, leadingSpace: '', trailingSpace: '' },
          ],
        },
      ],
    };

    const resolved = resolveNormalizedLyrics(serverStyleDto);
    expect(resolved.format).toBe('enhanced');
    expect(resolved.segments[0].words?.[0].trailingSpace).toBe(true);
    expect(resolved.segments[0].words?.[2].trailingSpace).toBe(false);
    expect(findActiveWordIndex(resolved.segments[0].words, 5.1)).toBe(0);
    expect(findActiveWordIndex(resolved.segments[0].words, 5.7)).toBe(1);
    expect(findActiveWordIndex(resolved.segments[0].words, 6.2)).toBe(2);
  });

  it('falls back cleanly to client LRC parsing for Standard LRC and Plain Lyrics without fabricating timestamps', () => {
    const standardDto: LyricsDto = {
      trackId: 'track-2',
      provider: 'lrclib',
      isSynced: true,
      plainLyrics: 'Line one\nLine two',
      syncedLyrics: '[00:05.00]Line one\n[00:10.50]Line two',
    };
    const std = resolveNormalizedLyrics(standardDto);
    expect(std.format).toBe('standard');
    expect(std.segments).toHaveLength(2);
    expect(findActiveLineIndex(std.segments, 5.1)).toBe(0);
    expect(findActiveLineIndex(std.segments, 11.0)).toBe(1);
    expect(std.segments[0].words).toBeUndefined();

    const plainDto: LyricsDto = {
      trackId: 'track-3',
      provider: 'lrclib',
      isSynced: false,
      plainLyrics: 'Static verse one\nStatic verse two',
      syncedLyrics: null,
    };
    const plain = resolveNormalizedLyrics(plainDto);
    expect(plain.format).toBe('plain');
    expect(plain.plainLines).toEqual(['Static verse one', 'Static verse two']);
    expect(findActiveLineIndex(plain.segments, 15)).toBe(-1);
  });

  it('handles unavailable, instrumental, and error states safely', () => {
    const instrumental = resolveNormalizedLyrics({
      trackId: 'track-4',
      provider: 'lrclib',
      format: 'unavailable',
      status: 'unavailable',
      instrumental: true,
      isSynced: false,
      plainLyrics: null,
      syncedLyrics: null,
    });
    expect(instrumental.format).toBe('unavailable');
    expect(instrumental.instrumental).toBe(true);

    const errored = resolveNormalizedLyrics({
      trackId: 'track-5',
      provider: 'lrclib',
      format: 'unavailable',
      status: 'error',
      isSynced: false,
      plainLyrics: null,
      syncedLyrics: null,
      errorMessage: 'LRCLIB timeout',
    });
    expect(errored.status).toBe('error');
    expect(errored.format).toBe('unavailable');
  });
});
