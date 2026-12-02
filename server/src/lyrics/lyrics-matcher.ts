import { normalizeTrackMetadata, toComparableText } from '../common/title-cleaner';
import { parseLyricsPayload } from './lrc-parser';
import { LyricsFormat } from './lyrics.types';

export interface ProviderLyricsCandidate {
  id?: string | number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
  lang?: string | null;
  isrc?: string | null;
}

export interface ScoredLyricsMatch {
  candidate: ProviderLyricsCandidate;
  score: number;
  format: LyricsFormat;
}

export interface MatchSelectionResult {
  status: 'matched' | 'ambiguous' | 'unavailable';
  selected?: ScoredLyricsMatch;
}

function tokenOverlapScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  const compactA = a.replace(/\s+/g, '');
  const compactB = b.replace(/\s+/g, '');
  if (compactA && compactA === compactB) return 0.95;
  if (a.includes(b) || b.includes(a)) return 0.85;

  const setA = new Set(a.split(' ').filter(Boolean));
  const setB = new Set(b.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;

  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared++;
  }
  return (2 * shared) / (setA.size + setB.size);
}

const FORMAT_QUALITY_BONUS: Record<LyricsFormat, number> = {
  enhanced: 15,
  standard: 10,
  plain: 4,
  unavailable: -100,
};

/**
 * Evaluates and scores a single provider candidate against normalized track metadata.
 * Rejects false-positive title-only collisions when artist or duration clearly mismatches.
 */
export function scoreLyricsCandidate(params: {
  candidate: ProviderLyricsCandidate;
  targetTitle: string;
  targetArtist: string;
  targetAlbum?: string;
  targetDurationSec?: number;
  targetIsrc?: string | null;
}): ScoredLyricsMatch | null {
  const { candidate, targetTitle, targetArtist, targetAlbum, targetDurationSec, targetIsrc } = params;

  const parsed = parseLyricsPayload({
    syncedLyrics: candidate.syncedLyrics,
    plainLyrics: candidate.plainLyrics,
    durationMs: candidate.duration ? Math.round(candidate.duration * 1000) : null,
  });

  if (parsed.format === 'unavailable' && !candidate.instrumental) {
    return null;
  }

  const targetNorm = normalizeTrackMetadata(targetTitle, targetArtist);
  const candNorm = normalizeTrackMetadata(candidate.trackName || '', candidate.artistName || '');

  // Duration sanity check (reject wildly different recordings > 25s apart)
  let durationScore = 0;
  if (targetDurationSec && targetDurationSec > 0 && candidate.duration && candidate.duration > 0) {
    const diff = Math.abs(candidate.duration - targetDurationSec);
    if (diff > 25) {
      return null;
    }
    if (diff <= 2) durationScore = 30;
    else if (diff <= 5) durationScore = 20;
    else if (diff <= 15) durationScore = 8;
  }

  // ISRC exact boost if present on both sides
  const isrcExact =
    Boolean(targetIsrc && candidate.isrc) &&
    targetIsrc!.trim().toUpperCase() === candidate.isrc!.trim().toUpperCase();

  const titleSim = tokenOverlapScore(targetNorm.comparableTitle, candNorm.comparableTitle);
  const artistKnown =
    Boolean(targetNorm.comparableArtist) && targetNorm.comparableArtist !== 'unknown artist';
  const artistSim = artistKnown
    ? tokenOverlapScore(targetNorm.comparableArtist, candNorm.comparableArtist)
    : 0.5;

  // Never match solely because two songs share a title when artist explicitly disagrees
  if (!isrcExact) {
    if (titleSim < 0.65) {
      return null;
    }
    if (artistKnown && artistSim < 0.45) {
      return null;
    }
  }

  let albumScore = 0;
  if (targetAlbum && candidate.albumName) {
    const albSim = tokenOverlapScore(toComparableText(targetAlbum), toComparableText(candidate.albumName));
    if (albSim >= 0.8) albumScore = 8;
  }

  const totalScore =
    (isrcExact ? 100 : 0) +
    titleSim * 45 +
    (artistKnown ? artistSim * 40 : 0) +
    durationScore +
    albumScore +
    FORMAT_QUALITY_BONUS[parsed.format];

  return {
    candidate,
    score: Number(totalScore.toFixed(2)),
    format: parsed.format,
  };
}

/**
 * Selects the highest-quality valid match or detects ambiguity when artist is unknown
 * and multiple distinct artists compete closely.
 */
export function selectBestLyricsCandidate(params: {
  candidates: ProviderLyricsCandidate[];
  targetTitle: string;
  targetArtist: string;
  targetAlbum?: string;
  targetDurationSec?: number;
  targetIsrc?: string | null;
}): MatchSelectionResult {
  const scored: ScoredLyricsMatch[] = [];
  for (const candidate of params.candidates) {
    const res = scoreLyricsCandidate({
      candidate,
      targetTitle: params.targetTitle,
      targetArtist: params.targetArtist,
      targetAlbum: params.targetAlbum,
      targetDurationSec: params.targetDurationSec,
      targetIsrc: params.targetIsrc,
    });
    if (res) {
      scored.push(res);
    }
  }

  if (scored.length === 0) {
    return { status: 'unavailable' };
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  // Ambiguity check: if artist was unknown/generic and top 2 distinct artists tie within 5 points
  const artistUnknown =
    !params.targetArtist ||
    toComparableText(params.targetArtist) === '' ||
    toComparableText(params.targetArtist) === 'unknown artist';

  if (artistUnknown && scored.length >= 2) {
    const second = scored[1];
    const artistA = toComparableText(best.candidate.artistName || '');
    const artistB = toComparableText(second.candidate.artistName || '');
    if (artistA && artistB && artistA !== artistB && best.score - second.score < 5) {
      return { status: 'ambiguous' };
    }
  }

  return { status: 'matched', selected: best };
}
