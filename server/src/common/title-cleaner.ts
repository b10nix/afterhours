/**
 * Metadata Normalization & Title Cleaner
 * Milestone 6.3.4 & M6.7 Enhanced Lyrics & Music Metadata
 *
 * Normalizes messy YouTube/video/catalog metadata into clean display & matching
 * representations while strictly preserving raw original fields.
 */

/** Presentation noise regex (case-insensitive) */
export const PRESENTATION_NOISE_RE = new RegExp(
  [
    'official\\s*(music\\s*)?video',
    'official\\s*audio',
    'official\\s*lyric\\s*video',
    'official\\s*visualizer',
    'official\\s*mv',
    'music\\s*video',
    'lyric\\s*video',
    'm\\/?v',
    '\\blyrics?\\b',
    '\\baudio\\b',
    '\\bvideo\\b',
    '\\bvisualizer\\b',
    'performance\\s*video',
    'dance\\s*practice',
    'color\\s*coded',
    'hd|hq|4k|1080p|720p',
    'preview',
    'teaser',
    '가사',
    '공식',
    '뮤직비디오',
    '자막',
    '歌ってみた',
    'MV',
  ].join('|'),
  'gi',
);

/** Meaningful musical version patterns to preserve */
export const PRESERVE_VERSION_RE =
  /\b(taylor's\s*version|10\s*minute\s*version|remaster(ed)?(\s*\d{4})?|remix|acoustic(\s*version)?|live(\s*at\s*[^)]+)?|extended(\s*mix)?|radio\s*edit|instrumental|orchestral(\s*version)?|original\s*mix|deluxe(\s*edition)?|slowed(\s*\+?\s*reverb)?|sped\s*up)\b/i;

/** Bracket matcher */
const BRACKET_RE = /[【\[（(「『《][^】\]）)」』》]*[】\]）)」』》]/g;

/** Record label and distributor noise in channel/artist names */
export const LABEL_NOISE_RE =
  /\s*(Stone\s*Music\s*Entertainment|HYBE\s*LABELS|SM\s*TOWN|JYP\s*Entertainment|YG\s*Entertainment|Warner\s*Music(\s*Group)?|Universal\s*Music(\s*Group)?|Sony\s*Music|Capitol\s*Records|Atlantic\s*Records|Interscope\s*Records|Def\s*Jam|Columbia\s*Records)\s*/gi;

export const CHANNEL_NOISE_RE =
  /\s*(VEVO|Official|Records|Music|Entertainment|Labels|Channel|Topic)\s*$/gi;

export interface NormalizedMetadata {
  title: string;
  artist: string;
  primaryArtist: string;
  featuredArtists: string[];
  version?: string;
  rawTitle: string;
  rawArtist: string;
  comparableTitle: string;
  comparableArtist: string;
}

/**
 * Normalizes strings into Unicode NFC lowercase tokens for deterministic comparison.
 */
export function toComparableText(value: string): string {
  return (value || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFeaturedArtists(text: string): string[] {
  const featured: string[] = [];
  const featRe = /\(?(?:feat\.?|ft\.?|featuring)\s+([^()[\]]+)\)?/gi;
  let match: RegExpExecArray | null;
  while ((match = featRe.exec(text)) !== null) {
    const rawList = match[1]
      .split(/,|&|\band\b/i)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const name of rawList) {
      if (!featured.includes(name)) {
        featured.push(name);
      }
    }
  }
  return featured;
}

function deduplicateArtists(raw: string): string {
  const parts = raw
    .split(/\s*,\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(part);
    }
  }
  return unique.join(', ');
}

/**
 * Normalizes artist name by stripping record label and channel suffixes.
 */
export function cleanArtistName(rawArtist: string): string {
  if (!rawArtist) return 'Unknown Artist';
  const cleaned = rawArtist
    .normalize('NFC')
    .replace(LABEL_NOISE_RE, '')
    .replace(/\s*[-–—|~]?\s*(VEVO|Official|Records|Music|Entertainment|Labels|Channel|Topic)\s*$/gi, '')
    .replace(/\s*\([^)]*[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff\uac00-\ud7af][^)]*\)/g, '')
    .replace(/\s*\/\s*.*/, '')
    .replace(/\s*[-–—|~/]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const deduped = deduplicateArtists(cleaned);
  return deduped || 'Unknown Artist';
}

export function extractPrimaryArtist(cleanArtist: string): string {
  if (!cleanArtist || cleanArtist === 'Unknown Artist') return 'Unknown Artist';
  const strippedFeat = cleanArtist
    .replace(/\s*\(?(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .trim();
  const split = strippedFeat.split(/\s*(?:,|&|\bx\b)\s*/i)[0]?.trim();
  return split || strippedFeat || cleanArtist;
}

/**
 * Normalizes raw music title and artist without mutating source values.
 */
export function normalizeTrackMetadata(rawTitle: string, rawArtist = ''): NormalizedMetadata {
  const original = (rawTitle || '').normalize('NFC').trim();
  const originalArtist = (rawArtist || '').normalize('NFC').trim();
  let candidateTitle = original;
  let candidateArtist = cleanArtistName(originalArtist);

  // Extract featured artists from either raw title or raw artist
  const featuredArtists = [
    ...extractFeaturedArtists(original),
    ...extractFeaturedArtists(originalArtist),
  ].filter((name, idx, arr) => arr.indexOf(name) === idx);

  // 1. Check if title contains an "Artist - Title" (or "Title (Official Video) - Artist") separator
  const sepMatch = candidateTitle.match(/^(.*?)\s+[-–—~]\s+(.*)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();

    if (left.length > 0 && right.length > 0) {
      const cleanRight = cleanArtistName(right).toLowerCase();
      const cleanOrigArtist = cleanArtistName(originalArtist).toLowerCase();
      const leftHasNoise = PRESENTATION_NOISE_RE.test(left);
      PRESENTATION_NOISE_RE.lastIndex = 0;
      const rightHasNoise = PRESENTATION_NOISE_RE.test(right);
      PRESENTATION_NOISE_RE.lastIndex = 0;

      const isReversed =
        (cleanOrigArtist !== 'unknown artist' &&
          (cleanRight === cleanOrigArtist || cleanOrigArtist.includes(cleanRight))) ||
        (leftHasNoise && !rightHasNoise);

      if (isReversed) {
        candidateArtist = cleanArtistName(right);
        candidateTitle = left;
      } else {
        candidateArtist = cleanArtistName(left);
        candidateTitle = right;
      }
    }
  }

  // Strip trailing pipe platform/festival suffixes (e.g. "| Glastonbury 2025", "| VEVO")
  candidateTitle = candidateTitle
    .replace(/\s*\|\s*[^|]+$/g, '')
    .trim();

  // 2. Extract and preserve musical versions inside brackets
  let preservedVersion: string | undefined;
  const bracketMatches = candidateTitle.match(BRACKET_RE) || [];
  for (const b of bracketMatches) {
    const inner = b.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (PRESERVE_VERSION_RE.test(inner)) {
      preservedVersion = inner;
      break;
    }
  }

  // 3. Strip presentation noise brackets while keeping meaningful musical versions
  let cleaned = candidateTitle.replace(BRACKET_RE, (match) => {
    const inner = match.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (PRESERVE_VERSION_RE.test(inner)) {
      return `(${inner})`;
    }
    return '';
  });

  // 4. Strip leftover presentation noise keywords
  cleaned = cleaned.replace(PRESENTATION_NOISE_RE, '');

  // 5. Remove "feat./ft./featuring Artist" from title for clean display and matching
  cleaned = cleaned.replace(/\s*\(?(?:feat\.?|ft\.?|featuring)\s+[^()[\]]+\)?/gi, '');

  // 6. Clean up trailing / leading punctuation and extra whitespace
  cleaned = cleaned
    .replace(/\s*[-–—|~/]\s*$/, '')
    .replace(/^\s*[-–—|~/]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    cleaned = original;
  }

  if (preservedVersion && !cleaned.toLowerCase().includes(preservedVersion.toLowerCase())) {
    cleaned = `${cleaned} (${preservedVersion})`;
  }

  const primaryArtist = extractPrimaryArtist(candidateArtist);

  return {
    title: cleaned,
    artist: candidateArtist,
    primaryArtist,
    featuredArtists,
    version: preservedVersion,
    rawTitle: original,
    rawArtist: originalArtist,
    comparableTitle: toComparableText(cleaned.replace(/\([^)]*\)/g, '')),
    comparableArtist: toComparableText(primaryArtist),
  };
}

export interface RecommendationSeedMetadata {
  artist: string;
  track: string;
  baseTrack: string;
  version?: string;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * Extracts clean canonical artist + track for recommendation similarity seeding
 * while keeping raw YouTube/catalog fields untouched.
 */
export function normalizeForRecommendationSeed(
  rawTitle: string,
  rawArtist = '',
): RecommendationSeedMetadata {
  const norm = normalizeTrackMetadata(rawTitle, rawArtist);
  const artist = norm.primaryArtist;
  const track = norm.title;
  const baseTrack = track
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const hasValidArtist = Boolean(artist && artist !== 'Unknown Artist' && artist.length >= 2);
  const hasValidTrack = Boolean(track && track.length >= 2);

  return {
    artist,
    track,
    baseTrack: baseTrack || track,
    version: norm.version,
    confidence: hasValidArtist && hasValidTrack ? 'high' : 'low',
  };
}
