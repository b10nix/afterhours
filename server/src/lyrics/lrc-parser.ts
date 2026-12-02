import {
  LyricsFormat,
  LyricsLineSegment,
  LyricsMetadataTags,
  LyricsWordSegment,
} from './lyrics.types';

export interface ParsedLyricsResult {
  format: LyricsFormat;
  segments: LyricsLineSegment[];
  tags: LyricsMetadataTags;
  plainText: string | null;
}

const MAX_LYRICS_PAYLOAD_BYTES = 256 * 1024; // 256KB safety limit

/**
 * Parses a minute:second(.fraction) string into milliseconds.
 * Returns null for invalid values (e.g., negative, sec >= 60, NaN).
 */
export function parseLrcTimestampToMs(
  minStr: string,
  secStr: string,
  fracStr?: string,
): number | null {
  const min = parseInt(minStr, 10);
  const sec = parseInt(secStr, 10);
  if (!Number.isFinite(min) || !Number.isFinite(sec) || min < 0 || sec < 0 || sec >= 60) {
    return null;
  }

  let fracMs = 0;
  if (fracStr && fracStr.length > 0) {
    const cleanFrac = fracStr.slice(0, 3);
    const parsedFrac = parseFloat(`0.${cleanFrac}`);
    if (!Number.isFinite(parsedFrac)) {
      return null;
    }
    fracMs = Math.round(parsedFrac * 1000);
  }

  return min * 60_000 + sec * 1000 + fracMs;
}

function applyOffsetAndClamp(
  rawMs: number,
  offsetMs: number,
  durationMs?: number | null,
): number {
  const shifted = Math.max(0, rawMs + offsetMs);
  if (durationMs && durationMs > 0) {
    return Math.min(shifted, durationMs);
  }
  return shifted;
}

/**
 * Parses inline word-level timestamps inside an Enhanced LRC line, e.g.:
 *   "I <00:12.35>never <00:12.72>meant <00:13.10>to <00:13.35>hurt <00:13.80>you"
 * Preserves leading untimestamped words (using lineStartMs), whitespace, and punctuation.
 */
export function parseEnhancedLineWords(
  rawLineContent: string,
  lineStartMs: number,
  lineIndex: number,
  offsetMs = 0,
  durationMs?: number | null,
): { words?: LyricsWordSegment[]; plainText: string } {
  const inlineTagRe = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
  const matches = Array.from(rawLineContent.matchAll(inlineTagRe));

  if (matches.length === 0) {
    return { plainText: rawLineContent };
  }

  const segments: LyricsWordSegment[] = [];
  let cursor = 0;
  let currentWordMs = lineStartMs;
  let wordCounter = 0;
  let hasInlineTimestamp = false;

  const pushChunk = (rawChunk: string, timeMs: number) => {
    if (!rawChunk) return;
    // Strip any malformed <...> leftover tags gracefully without losing text
    const cleanedChunk = rawChunk.replace(/<[^>]*>/g, '');
    if (!cleanedChunk) return;

    const leadingMatch = cleanedChunk.match(/^(\s*)/);
    const trailingMatch = cleanedChunk.match(/(\s*)$/);
    const leadingSpace = leadingMatch ? leadingMatch[1] : '';
    const trailingSpace = trailingMatch ? trailingMatch[1] : '';
    const core = cleanedChunk.trim();
    if (!core && segments.length > 0) {
      // Preserve space on previous token
      segments[segments.length - 1].trailingSpace += cleanedChunk;
      return;
    }
    if (!core) return;

    const normalizedMs = Math.max(0, timeMs);
    segments.push({
      id: `l${lineIndex}-w${wordCounter++}`,
      text: core,
      leadingSpace,
      trailingSpace,
      timeMs: normalizedMs,
      timeSec: Number((normalizedMs / 1000).toFixed(3)),
    });
  };

  for (const m of matches) {
    const tagIndex = m.index ?? 0;
    const beforeText = rawLineContent.slice(cursor, tagIndex);
    if (beforeText) {
      pushChunk(beforeText, currentWordMs);
    }

    const parsedMs = parseLrcTimestampToMs(m[1], m[2], m[3]);
    if (parsedMs !== null) {
      hasInlineTimestamp = true;
      currentWordMs = applyOffsetAndClamp(parsedMs, offsetMs, durationMs);
    }
    cursor = tagIndex + m[0].length;
  }

  const tail = rawLineContent.slice(cursor);
  if (tail) {
    pushChunk(tail, currentWordMs);
  }

  if (!hasInlineTimestamp || segments.length === 0) {
    const fallbackText = rawLineContent.replace(/<[^>]*>/g, '').trim();
    return { plainText: fallbackText };
  }

  const reconstructed = segments
    .map((w) => `${w.leadingSpace}${w.text}${w.trailingSpace}`)
    .join('')
    .trim();

  return {
    words: segments,
    plainText: reconstructed,
  };
}

/**
 * Parses Enhanced LRC, Standard LRC, or Plain Lyrics with strict format detection:
 * 1. Valid Enhanced LRC (inline <mm:ss.xx> word timestamps)
 * 2. Valid Standard LRC (line-level [mm:ss.xx] timestamps)
 * 3. Plain Lyrics (un-timestamped lines, preserving paragraphs & line breaks)
 * 4. Unavailable
 */
export function parseLyricsPayload(params: {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  durationMs?: number | null;
}): ParsedLyricsResult {
  const rawSynced = (params.syncedLyrics || '').slice(0, MAX_LYRICS_PAYLOAD_BYTES);
  const rawPlain = (params.plainLyrics || '').slice(0, MAX_LYRICS_PAYLOAD_BYTES);

  const tags: LyricsMetadataTags = {};
  const lrcSegments: LyricsLineSegment[] = [];

  if (rawSynced.trim().length > 0) {
    const lines = rawSynced.split(/\r?\n/);

    // Pass 1: Extract metadata tags including [offset:] before normalizing timestamps
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const tagMatch = line.match(/^\[(ti|ar|al|by|offset):([^\]]*)\]$/i);
      if (tagMatch) {
        const key = tagMatch[1].toLowerCase();
        const val = tagMatch[2].trim();
        if (key === 'ti') tags.title = val;
        else if (key === 'ar') tags.artist = val;
        else if (key === 'al') tags.album = val;
        else if (key === 'by') tags.by = val;
        else if (key === 'offset') {
          const parsedOffset = parseInt(val, 10);
          if (Number.isFinite(parsedOffset)) {
            tags.offsetMs = parsedOffset;
          }
        }
      }
    }

    const offsetMs = tags.offsetMs ?? 0;

    // Pass 2: Extract line timestamps (supports multiple timestamps per line)
    let lineSeq = 0;
    const lineTagRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      // Skip pure metadata tag lines
      if (/^\[(ti|ar|al|by|offset|length|re|ve):[^\]]*\]$/i.test(trimmed)) {
        continue;
      }

      const timestamps: number[] = [];
      let lastTagEnd = 0;
      let match: RegExpExecArray | null;
      lineTagRe.lastIndex = 0;

      while ((match = lineTagRe.exec(trimmed)) !== null) {
        if (match.index !== lastTagEnd) {
          // Stop once non-timestamp lyric content begins
          break;
        }
        const rawMs = parseLrcTimestampToMs(match[1], match[2], match[3]);
        if (rawMs !== null) {
          timestamps.push(applyOffsetAndClamp(rawMs, offsetMs, params.durationMs));
        }
        lastTagEnd = match.index + match[0].length;
      }

      if (timestamps.length === 0) {
        continue;
      }

      const contentAfterTags = trimmed.slice(lastTagEnd).trimStart();
      if (!contentAfterTags.trim()) {
        continue; // Ignore empty instrumental spacer lines in synced view
      }

      for (const lineTimeMs of timestamps) {
        const { words, plainText } = parseEnhancedLineWords(
          contentAfterTags,
          lineTimeMs,
          lineSeq,
          offsetMs,
          params.durationMs,
        );

        lrcSegments.push({
          id: `line-${lineSeq++}`,
          timeMs: lineTimeMs,
          timeSec: Number((lineTimeMs / 1000).toFixed(3)),
          text: plainText,
          ...(words ? { words } : {}),
        });
      }
    }

    if (lrcSegments.length > 0) {
      lrcSegments.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0));

      // Compute optional endTimeMs for each line from next line start
      for (let i = 0; i < lrcSegments.length; i++) {
        const next = lrcSegments[i + 1];
        if (next && next.timeMs !== null) {
          lrcSegments[i].endTimeMs = next.timeMs;
          lrcSegments[i].endTimeSec = next.timeSec;
        } else if (params.durationMs && params.durationMs > 0) {
          lrcSegments[i].endTimeMs = params.durationMs;
          lrcSegments[i].endTimeSec = Number((params.durationMs / 1000).toFixed(3));
        }
      }

      const hasEnhancedWords = lrcSegments.some(
        (seg) => Array.isArray(seg.words) && seg.words.length > 0,
      );

      return {
        format: hasEnhancedWords ? 'enhanced' : 'standard',
        segments: lrcSegments,
        tags,
        plainText:
          rawPlain.trim().length > 0
            ? rawPlain
            : lrcSegments.map((s) => s.text).join('\n'),
      };
    }
  }

  // Fallback to Plain Lyrics (preserve line breaks and paragraphs, no fabricated timestamps)
  if (rawPlain.trim().length > 0) {
    const plainLines = rawPlain.split(/\r?\n/);
    const plainSegments: LyricsLineSegment[] = plainLines.map((line, idx) => ({
      id: `plain-${idx}`,
      timeMs: null,
      timeSec: null,
      text: line,
    }));

    return {
      format: 'plain',
      segments: plainSegments,
      tags,
      plainText: rawPlain,
    };
  }

  return {
    format: 'unavailable',
    segments: [],
    tags,
    plainText: null,
  };
}

export type LyricsExpectedMode = 'auto' | 'enhanced' | 'standard' | 'plain';

export interface LyricsValidationReport {
  valid: boolean;
  detectedFormat: LyricsFormat;
  lineCount: number;
  syncedLineCount: number;
  wordTimestampCount: number;
  errors: string[];
  warnings: string[];
  summaryLines: string[];
  parsed: ParsedLyricsResult;
  syncedLyrics: string | null;
  plainLyrics: string | null;
  normalizedContent: string;
}

/**
 * Validates raw uploaded or pasted lyrics (.lrc, .elrc, .txt) using the canonical M6.7 parser.
 * Produces deterministic blocking errors, non-blocking warnings, and exact parser metrics.
 * Never fabricates Enhanced word timestamps for Standard/Plain input.
 */
export function validateAndInspectLyrics(params: {
  rawContent: string;
  expectedMode?: LyricsExpectedMode;
  durationMs?: number | null;
  maxBytes?: number;
}): LyricsValidationReport {
  const maxBytes = params.maxBytes ?? MAX_LYRICS_PAYLOAD_BYTES;
  const expectedMode = params.expectedMode ?? 'auto';
  const strippedBom = (params.rawContent || '').replace(/^\uFEFF/, '');
  const normalizedContent = strippedBom.replace(/\r\n?/g, '\n');

  const errors: string[] = [];
  const warnings: string[] = [];

  if (Buffer.byteLength(normalizedContent, 'utf8') > maxBytes) {
    errors.push(`Lyrics content exceeds maximum allowed size (${Math.round(maxBytes / 1024)}KB).`);
  }

  if (normalizedContent.trim().length === 0) {
    errors.push('Lyrics content cannot be empty.');
  }

  // Reject binary/control characters other than tab/newline
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(normalizedContent)) {
    errors.push('Lyrics content contains invalid binary control characters.');
  }

  const lines = normalizedContent.split('\n');
  const lineTagCheckRe = /\[([^\]]+)\]/g;
  const inlineTagCheckRe = /<([^>]+)>/g;
  const rawLineTimesMs: number[] = [];
  const seenLineTimesMs = new Set<number>();
  let duplicateTimestampCount = 0;
  let outOfOrderCount = 0;
  let outOfRangeCount = 0;
  let malformedBracketTagCount = 0;
  let malformedWordTagCount = 0;
  let emptyTimedLineCount = 0;
  let prevRawMs: number | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Inspect bracket tags on line
    let m: RegExpExecArray | null;
    lineTagCheckRe.lastIndex = 0;
    let hasValidLineTag = false;
    while ((m = lineTagCheckRe.exec(trimmed)) !== null) {
      const inner = m[1].trim();
      if (/^(ti|ar|al|by|offset|length|re|ve):/i.test(inner)) {
        if (/^offset:/i.test(inner)) {
          const offVal = inner.slice(7).trim();
          if (!/^-?\d+$/.test(offVal)) {
            malformedBracketTagCount += 1;
          }
        }
        continue;
      }
      const tsMatch = inner.match(/^(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?$/);
      if (tsMatch) {
        const parsedMs = parseLrcTimestampToMs(tsMatch[1], tsMatch[2], tsMatch[3]);
        if (parsedMs === null) {
          malformedBracketTagCount += 1;
        } else {
          hasValidLineTag = true;
          if (seenLineTimesMs.has(parsedMs)) {
            duplicateTimestampCount += 1;
          } else {
            seenLineTimesMs.add(parsedMs);
          }
          if (prevRawMs !== null && parsedMs < prevRawMs) {
            outOfOrderCount += 1;
          }
          prevRawMs = parsedMs;
          rawLineTimesMs.push(parsedMs);
          if (params.durationMs && params.durationMs > 0 && parsedMs > params.durationMs + 1000) {
            outOfRangeCount += 1;
          }
        }
      } else if (/^\d|\d:\d|^\s*:\s*/.test(inner)) {
        malformedBracketTagCount += 1;
      }
    }

    if (hasValidLineTag) {
      const afterBrackets = trimmed.replace(/^(\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+/, '').trim();
      if (!afterBrackets) {
        emptyTimedLineCount += 1;
      }
    }

    // Inspect inline <...> word tags
    inlineTagCheckRe.lastIndex = 0;
    let prevWordMs: number | null = null;
    while ((m = inlineTagCheckRe.exec(trimmed)) !== null) {
      const inner = m[1].trim();
      const tsMatch = inner.match(/^(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?$/);
      if (tsMatch) {
        const parsedWordMs = parseLrcTimestampToMs(tsMatch[1], tsMatch[2], tsMatch[3]);
        if (parsedWordMs === null) {
          malformedWordTagCount += 1;
        } else {
          if (prevWordMs !== null && parsedWordMs < prevWordMs) {
            outOfOrderCount += 1;
          }
          prevWordMs = parsedWordMs;
          if (params.durationMs && params.durationMs > 0 && parsedWordMs > params.durationMs + 1000) {
            outOfRangeCount += 1;
          }
        }
      } else if (/^\d|^\d{1,3}:/.test(inner)) {
        malformedWordTagCount += 1;
      }
    }
  }

  const hasSyncedSyntax = rawLineTimesMs.length > 0;
  const strippedPlainCandidate = normalizedContent
    .replace(/^\[(ti|ar|al|by|offset|length|re|ve):[^\]]*\]$/gim, '')
    .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '')
    .replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/gm, '');

  const parsed = parseLyricsPayload({
    syncedLyrics: expectedMode === 'plain' ? null : (hasSyncedSyntax ? normalizedContent : null),
    plainLyrics:
      expectedMode === 'plain' || !hasSyncedSyntax
        ? strippedPlainCandidate
        : null,
    durationMs: params.durationMs,
  });

  if (!hasSyncedSyntax && malformedBracketTagCount > 0) {
    errors.push('Malformed LRC timestamps detected with no valid [mm:ss.xx] line timestamps.');
  }

  // Never allow plain/malformed LRC with zero valid timestamped lines when LRC timestamps were malformed everywhere
  if (malformedBracketTagCount > 0) {
    warnings.push(`${malformedBracketTagCount} malformed bracket timestamp or metadata tag(s) detected.`);
  }
  if (malformedWordTagCount > 0) {
    warnings.push(`${malformedWordTagCount} malformed inline word timestamp tag(s) detected.`);
  }
  if (duplicateTimestampCount > 0) {
    warnings.push(`${duplicateTimestampCount} duplicate line timestamp(s) found.`);
  }
  if (outOfOrderCount > 0) {
    warnings.push(`${outOfOrderCount} out-of-order timestamp(s) sorted chronologically by the parser.`);
  }
  if (outOfRangeCount > 0 && params.durationMs && params.durationMs > 0) {
    warnings.push(
      `${outOfRangeCount} timestamp(s) exceed track duration (${Math.round(params.durationMs / 1000)}s) and were clamped.`,
    );
  }
  if (emptyTimedLineCount > 0) {
    warnings.push(`${emptyTimedLineCount} empty timed spacer line(s) skipped in synced view.`);
  }

  if (expectedMode === 'enhanced' && parsed.format !== 'enhanced') {
    if (parsed.format === 'standard') {
      warnings.push(
        'Standard LRC detected instead of Enhanced LRC (missing inline <mm:ss.xx> word timestamps). Saved classification uses Standard LRC.',
      );
    } else if (parsed.format === 'plain') {
      warnings.push(
        'Plain Lyrics detected instead of Enhanced LRC (no valid line or word timestamps). Saved classification uses Plain Lyrics.',
      );
    }
  } else if (expectedMode === 'standard' && parsed.format === 'plain') {
    warnings.push(
      'Plain Lyrics detected instead of Standard LRC (missing [mm:ss.xx] line timestamps). Saved classification uses Plain Lyrics.',
    );
  }

  if (parsed.format === 'unavailable' && errors.length === 0) {
    errors.push('No readable lyrics lines could be parsed from the provided content.');
  }

  const lineCount = parsed.segments.length;
  const syncedLineCount = parsed.segments.filter((s) => s.timeMs !== null).length;
  const wordTimestampCount = parsed.segments.reduce(
    (sum, s) => sum + (Array.isArray(s.words) ? s.words.length : 0),
    0,
  );

  const summaryLines: string[] = [];
  if (parsed.format === 'enhanced') {
    summaryLines.push('Enhanced LRC detected');
    summaryLines.push(`${wordTimestampCount} word timestamps parsed`);
    summaryLines.push(`${lineCount} lyric lines`);
  } else if (parsed.format === 'standard') {
    summaryLines.push('Standard LRC detected');
    summaryLines.push(`${syncedLineCount} synced lyric lines`);
  } else if (parsed.format === 'plain') {
    summaryLines.push('Plain Lyrics detected');
    summaryLines.push(`${lineCount} lyric lines`);
  } else {
    summaryLines.push('No valid lyrics detected');
  }

  if (params.durationMs && params.durationMs > 0 && (parsed.format === 'enhanced' || parsed.format === 'standard')) {
    summaryLines.push(
      outOfRangeCount === 0
        ? 'All timestamps within track duration'
        : `${outOfRangeCount} timestamp(s) clamped to track duration`,
    );
  }

  const isSyncedFormat = parsed.format === 'enhanced' || parsed.format === 'standard';
  const syncedLyrics = isSyncedFormat ? normalizedContent : null;
  const plainLyrics = parsed.plainText || (isSyncedFormat ? parsed.segments.map((s) => s.text).join('\n') : normalizedContent);

  return {
    valid: errors.length === 0 && parsed.format !== 'unavailable',
    detectedFormat: parsed.format,
    lineCount,
    syncedLineCount,
    wordTimestampCount,
    errors,
    warnings,
    summaryLines,
    parsed,
    syncedLyrics,
    plainLyrics,
    normalizedContent,
  };
}
