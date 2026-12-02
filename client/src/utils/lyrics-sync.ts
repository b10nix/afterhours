import {
  LyricsDto,
  LyricsFormat,
  LyricsLineSegmentDto,
  LyricsWordSegmentDto,
} from '../types/api.types';

const LINE_TIME_TAG_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TIME_TAG_REGEX = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
const METADATA_TAG_REGEX = /^\[(ti|ar|al|by|offset|length|re|ve):(.*)\]$/i;

export interface ResolvedLyrics {
  format: LyricsFormat;
  status: 'found' | 'unavailable' | 'ambiguous' | 'error';
  segments: LyricsLineSegmentDto[];
  plainLines: string[];
  instrumental: boolean;
  provider: string;
  language?: string | null;
  offsetMs: number;
}

export function parseLrcTimestampToMs(
  minutesStr: string,
  secondsStr: string,
  fractionStr?: string,
): number | null {
  const minutes = Number(minutesStr);
  const seconds = Number(secondsStr);
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds < 0 || seconds >= 60 || minutes < 0) {
    return null;
  }

  let fractionMs = 0;
  if (fractionStr) {
    if (fractionStr.length === 1) fractionMs = Number(fractionStr) * 100;
    else if (fractionStr.length === 2) fractionMs = Number(fractionStr) * 10;
    else fractionMs = Number(fractionStr.slice(0, 3));
  }

  if (!Number.isFinite(fractionMs) || fractionMs < 0) {
    return null;
  }

  return Math.round((minutes * 60 + seconds) * 1000 + fractionMs);
}

function clampMs(ms: number, durationMs?: number | null): number {
  let clamped = Math.max(0, Math.round(ms));
  if (durationMs && durationMs > 0) {
    clamped = Math.min(clamped, durationMs);
  }
  return clamped;
}

function parseWordSegments(
  rawBody: string,
  lineStartMs: number,
  offsetMs: number,
  durationMs?: number | null,
): LyricsWordSegmentDto[] {
  WORD_TIME_TAG_REGEX.lastIndex = 0;
  const matches: Array<{ index: number; length: number; timeMs: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = WORD_TIME_TAG_REGEX.exec(rawBody)) !== null) {
    const parsed = parseLrcTimestampToMs(match[1], match[2], match[3]);
    if (parsed !== null) {
      matches.push({
        index: match.index,
        length: match[0].length,
        timeMs: clampMs(parsed + offsetMs, durationMs),
      });
    }
  }

  if (matches.length === 0) return [];

  const words: LyricsWordSegmentDto[] = [];
  const prefix = rawBody.slice(0, matches[0].index);
  if (prefix.trim().length > 0) {
    words.push({
      text: prefix.trim(),
      startTimeMs: lineStartMs,
      endTimeMs: matches[0].timeMs,
      leadingSpace: /^\s/.test(prefix),
      trailingSpace: /\s$/.test(prefix),
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const next = matches[i + 1];
    const sliceStart = current.index + current.length;
    const sliceEnd = next ? next.index : rawBody.length;
    const rawSegment = rawBody.slice(sliceStart, sliceEnd);
    const trimmed = rawSegment.trim();
    if (!trimmed) continue;

    words.push({
      text: trimmed,
      startTimeMs: current.timeMs,
      endTimeMs: next ? Math.max(current.timeMs, next.timeMs) : undefined,
      leadingSpace: /^\s/.test(rawSegment),
      trailingSpace: /\s$/.test(rawSegment),
    });
  }

  return words;
}

function parsePlainLines(plainLyrics?: string | null): string[] {
  if (!plainLyrics) return [];
  return plainLyrics
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim())
    .filter((line) => line.length > 0);
}

/**
 * Resolves a backend LyricsDto (preferring backend-normalized segments and falling back
 * to deterministic client LRC/plain parsing if needed).
 */
export function resolveNormalizedLyrics(dto: LyricsDto | null): ResolvedLyrics {
  if (!dto) {
    return {
      format: 'unavailable',
      status: 'unavailable',
      segments: [],
      plainLines: [],
      instrumental: false,
      provider: 'lrclib',
      offsetMs: 0,
    };
  }

  const provider = dto.provider || 'lrclib';
  const offsetMs = dto.tags?.offsetMs ?? 0;

  if (dto.status === 'error') {
    return {
      format: 'unavailable',
      status: 'error',
      segments: [],
      plainLines: [],
      instrumental: Boolean(dto.instrumental),
      provider,
      language: dto.language ?? null,
      offsetMs,
    };
  }

  // Prefer server-parsed segments when present and valid
  if (dto.segments && dto.segments.length > 0) {
    const hasEnhanced =
      dto.format === 'enhanced' ||
      dto.segments.some((s) => Array.isArray(s.words) && s.words.length > 0);
    const hasStandard =
      dto.format === 'standard' ||
      dto.segments.some((s) => typeof s.timeMs === 'number' || typeof s.timeSec === 'number');
    const resolvedFormat: LyricsFormat = hasEnhanced
      ? 'enhanced'
      : hasStandard
        ? 'standard'
        : 'plain';

    return {
      format: resolvedFormat,
      status: dto.status ?? 'found',
      segments: dto.segments.map((seg) => ({
        ...seg,
        timeSec:
          typeof seg.timeSec === 'number'
            ? seg.timeSec
            : typeof seg.timeMs === 'number'
              ? Number((seg.timeMs / 1000).toFixed(3))
              : undefined,
        timeMs:
          typeof seg.timeMs === 'number'
            ? seg.timeMs
            : typeof seg.timeSec === 'number'
              ? Math.round(seg.timeSec * 1000)
              : undefined,
        words: Array.isArray(seg.words)
          ? seg.words.map((w) => {
              const resolvedStartMs =
                typeof w.startTimeMs === 'number'
                  ? w.startTimeMs
                  : typeof w.timeMs === 'number'
                    ? w.timeMs
                    : typeof w.timeSec === 'number'
                      ? Math.round(w.timeSec * 1000)
                      : 0;
              return {
                ...w,
                timeMs: w.timeMs ?? resolvedStartMs,
                startTimeMs: resolvedStartMs,
                leadingSpace:
                  typeof w.leadingSpace === 'string'
                    ? w.leadingSpace.length > 0
                    : Boolean(w.leadingSpace),
                trailingSpace:
                  typeof w.trailingSpace === 'string'
                    ? w.trailingSpace.length > 0
                    : Boolean(w.trailingSpace),
              };
            })
          : undefined,
      })),
      plainLines: dto.segments.map((s) => s.text).filter(Boolean),
      instrumental: Boolean(dto.instrumental),
      provider,
      language: dto.language ?? null,
      offsetMs,
    };
  }

  // Fallback client parser when legacy or raw synced/plain payloads arrive
  if (dto.syncedLyrics) {
    let localOffsetMs = offsetMs;
    const rawLines = dto.syncedLyrics.replace(/\r\n?/g, '\n').split('\n');
    const parsedSegments: LyricsLineSegmentDto[] = [];
    let anyEnhanced = false;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const metaMatch = trimmed.match(METADATA_TAG_REGEX);
      if (metaMatch) {
        if (metaMatch[1].toLowerCase() === 'offset') {
          const parsedOffset = Number(metaMatch[2].trim());
          if (Number.isFinite(parsedOffset)) localOffsetMs = Math.round(parsedOffset);
        }
        continue;
      }

      LINE_TIME_TAG_REGEX.lastIndex = 0;
      const lineTags: number[] = [];
      let lastEnd = 0;
      let match: RegExpExecArray | null;
      while ((match = LINE_TIME_TAG_REGEX.exec(trimmed)) !== null) {
        if (match.index !== lastEnd && trimmed.slice(lastEnd, match.index).trim().length > 0) {
          break;
        }
        const ms = parseLrcTimestampToMs(match[1], match[2], match[3]);
        if (ms !== null) lineTags.push(ms);
        lastEnd = match.index + match[0].length;
      }

      if (lineTags.length === 0) continue;

      const body = trimmed.slice(lastEnd);
      const cleanText = body.replace(WORD_TIME_TAG_REGEX, '').replace(/\s+/g, ' ').trim();
      if (!cleanText) continue;

      for (const rawTimeMs of lineTags) {
        const lineTimeMs = clampMs(rawTimeMs + localOffsetMs, dto.durationMs);
        const rawOffsetDelta = lineTimeMs - rawTimeMs;
        const words =
          lineTags.length === 1
            ? parseWordSegments(body, lineTimeMs, rawOffsetDelta, dto.durationMs)
            : [];
        if (words.length > 0) anyEnhanced = true;

        parsedSegments.push({
          text: cleanText,
          timeMs: lineTimeMs,
          timeSec: Number((lineTimeMs / 1000).toFixed(3)),
          words: words.length > 0 ? words : undefined,
        });
      }
    }

    parsedSegments.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0));
    for (let i = 0; i < parsedSegments.length; i++) {
      const nextTime = parsedSegments[i + 1]?.timeMs;
      if (typeof nextTime === 'number') {
        parsedSegments[i].endTimeMs = nextTime;
      } else if (dto.durationMs && dto.durationMs > 0) {
        parsedSegments[i].endTimeMs = dto.durationMs;
      }
      if (parsedSegments[i].words && parsedSegments[i].words!.length > 0) {
        const words = parsedSegments[i].words!;
        const lastWord = words[words.length - 1];
        if (lastWord.endTimeMs === undefined && parsedSegments[i].endTimeMs !== undefined) {
          lastWord.endTimeMs = Math.max(
            lastWord.startTimeMs ?? lastWord.timeMs ?? 0,
            parsedSegments[i].endTimeMs!,
          );
        }
      }
    }

    if (parsedSegments.length > 0) {
      return {
        format: anyEnhanced ? 'enhanced' : 'standard',
        status: 'found',
        segments: parsedSegments,
        plainLines: parsedSegments.map((s) => s.text),
        instrumental: Boolean(dto.instrumental),
        provider,
        language: dto.language ?? null,
        offsetMs: localOffsetMs,
      };
    }
  }

  const plainLines = parsePlainLines(dto.plainLyrics);
  if (plainLines.length > 0) {
    return {
      format: 'plain',
      status: 'found',
      segments: plainLines.map((text) => ({ text })),
      plainLines,
      instrumental: Boolean(dto.instrumental),
      provider,
      language: dto.language ?? null,
      offsetMs,
    };
  }

  return {
    format: 'unavailable',
    status: dto.status === 'ambiguous' ? 'ambiguous' : 'unavailable',
    segments: [],
    plainLines: [],
    instrumental: Boolean(dto.instrumental),
    provider,
    language: dto.language ?? null,
    offsetMs,
  };
}

/**
 * Binary searches sorted synced segments to find the active line index for playheadSec.
 * Returns -1 when playback is before the first timestamped line or no synced timestamps exist.
 */
export function findActiveLineIndex(
  segments: LyricsLineSegmentDto[],
  playheadSec: number,
): number {
  if (!segments || segments.length === 0) return -1;
  const firstTime = segments[0].timeSec ?? (typeof segments[0].timeMs === 'number' ? segments[0].timeMs / 1000 : undefined);
  if (firstTime === undefined) return -1;

  const targetMs = Math.max(0, playheadSec * 1000);
  let low = 0;
  let high = segments.length - 1;
  let active = -1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const segTimeMs =
      segments[mid].timeMs ??
      (typeof segments[mid].timeSec === 'number' ? segments[mid].timeSec! * 1000 : Number.POSITIVE_INFINITY);

    if (segTimeMs <= targetMs + 60) {
      active = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return active;
}

/**
 * Finds the currently active word index inside an Enhanced LRC line.
 * Returns -1 when playhead is before the first word's start timestamp.
 */
export function findActiveWordIndex(
  words: LyricsWordSegmentDto[] | undefined,
  playheadSec: number,
): number {
  if (!words || words.length === 0) return -1;
  const targetMs = Math.max(0, playheadSec * 1000);
  let low = 0;
  let high = words.length - 1;
  let active = -1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const wordStartMs =
      words[mid].startTimeMs ??
      words[mid].timeMs ??
      (typeof words[mid].timeSec === 'number' ? Math.round(words[mid].timeSec! * 1000) : 0);
    if (wordStartMs <= targetMs + 40) {
      active = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return active;
}
