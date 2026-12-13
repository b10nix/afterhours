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
  const featRe = /(?:^|[\s(\[])(?:feat\.|ft\.|featuring\b|feat\b|ft\b)\s+([^()[\]]+)\)?/gi;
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
    .replace(/\s*(?:\(|\[|\b)(?:feat\.|ft\.|featuring\b|feat\b|ft\b).*$/i, '')
    .trim();
  const split = strippedFeat.split(/\s*(?:,|&|\bx\b)\s*/i)[0]?.trim();
  return split || strippedFeat || cleanArtist;
}

export interface ConservativeMetadataInput {
  title: string;
  artistName?: string | null;
  explicitArtist?: string | null;
  uploaderName?: string | null;
  artists?: string[];
  isOfficialArtist?: boolean;
  isTopicChannel?: boolean;
  provider?: string | null;
}

export interface ConservativeMetadataResult {
  title: string;
  artistName: string;
  primaryArtist: string;
  featuredArtists: string[];
  artists: string[];
  uploaderName?: string;
  confidence: 'high' | 'medium' | 'low';
  splitApplied: boolean;
}

const PURE_VERSION_OR_PART_RE =
  /^(?:taylor'?s\s*version|\d+\s*minute\s*version|from\s+the\s+vault|re[\s-]*record(?:ed|ing)|remaster(?:ed)?(?:\s*\d{4})?|live(?:\s+(?:at|from|in|on)\b.*)?|unplugged|acoustic(?:\s+version)?|stripped(?:\s+version)?|remix|rework|vip(?:\s+mix)?|bootleg|mashup|slowed(?:\s*(?:\+|and|&)\s*reverb)?|sped\s*up|speed\s*up|nightcore|instrumental|off\s+vocal|karaoke(?:\s+version)?|radio\s+edit|extended(?:\s+(?:mix|version))?|demo(?:\s+version)?|deluxe(?:\s+edition)?|clean(?:\s+version)?|explicit(?:\s+version)?|pt\.?\s*\d+|parts?\s+[ivx0-9-]+|vol\.?\s*\d+|original\s*mix|orchestral(?:\s+version)?|ost|theme)$/i;

const NON_ARTIST_LEFT_PREFIX_RE =
  /^(?:(?:part|pt|act|chapter|disc|track|vol|episode|ep)\.?\s*[ivx0-9]+|official\s*(?:music\s*)?(?:video|audio|lyrics?)|lyric\s*video|lyrics?|audio|full\s*album|playlist|mixtape|intro|outro|interlude)$/i;

const UPLOADER_CHANNEL_HINT_RE =
  /\b(?:lyrics?|lyric\s*video|lyrics?\d*\w*|4u|clouds?|music\s*hunter|nightcore|slowed|reverb|bass\s*boost(?:ed)?|syrebral|suicidesheep|trap\s*nation|majestic\s*casual|reupload(?:s|er)?|uploads?|archive|promotion|promo|editions?|chilled|vibes|aesthetic|beats?\s*channel|fm|tv|station)\b|^[a-z0-9._-]*[a-z][a-z0-9._-]*_\s*$|^7clouds$/i;

function isPureVersionOrPartSuffix(segment: string): boolean {
  const withoutParens = segment
    .replace(BRACKET_RE, ' ')
    .replace(PRESENTATION_NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutParens) {
    // Only brackets existed (e.g. "(Acoustic Version)" or "(Lyrics)")
    const innerOnly = segment.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    return Boolean(innerOnly) && (PURE_VERSION_OR_PART_RE.test(innerOnly) || PRESERVE_VERSION_RE.test(innerOnly));
  }
  return PURE_VERSION_OR_PART_RE.test(withoutParens);
}

function isGenericOrMissingArtist(raw?: string | null): boolean {
  const cleaned = toComparableText(raw || '');
  return (
    !cleaned ||
    cleaned === 'unknown artist' ||
    cleaned === 'unknown' ||
    cleaned === 'youtube' ||
    cleaned === 'youtube creator' ||
    cleaned === 'youtube music' ||
    cleaned === 'soundcloud' ||
    cleaned === 'various artists'
  );
}

export function isLikelyUploaderChannel(
  rawArtist?: string | null,
  options?: { isOfficialArtist?: boolean; isTopicChannel?: boolean },
): boolean {
  if (options?.isOfficialArtist || options?.isTopicChannel) {
    return false;
  }
  const trimmed = (rawArtist || '').trim();
  if (!trimmed || isGenericOrMissingArtist(trimmed)) {
    return true;
  }
  if (UPLOADER_CHANNEL_HINT_RE.test(trimmed)) {
    return true;
  }
  // Underscore-containing handles without spaces (e.g. "hyuraa_", "user_uploads")
  if (!/\s/.test(trimmed) && trimmed.includes('_')) {
    return true;
  }
  return false;
}

function isPlausibleArtistPrefix(left: string): boolean {
  const trimmed = left.trim();
  if (!trimmed || trimmed.length > 65) return false;
  if (/^\d+$/.test(trimmed)) return false;
  if (NON_ARTIST_LEFT_PREFIX_RE.test(trimmed)) return false;
  if (/\b(?:reacts?|reaction|review|explained|breakdown|tutorial|lesson|how\s+to\s+play|podcast)\b/i.test(trimmed)) {
    return false;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 8) return false;
  return true;
}

const CANONICAL_BRACKET_VERSION_RE =
  /\b(taylor'?s\s*version|10\s*minute\s*version|from\s+the\s+vault|re[\s-]*record(?:ed|ing)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s*\d{4})?|remix|rework|vip|bootleg|mashup|acoustic(?:\s*version)?|unplugged|stripped(?:\s*version)?|live(?:\s+(?:at|from|in|on|version|session)\b[^()[\]]*)?|extended(?:\s*(?:mix|version))?|radio\s*edit|instrumental|off\s*vocal|orchestral(?:\s*version)?|original\s*mix|deluxe(?:\s*edition)?|slowed(?:\s*(?:\+|and|&)\s*reverb)?|sped[\s-]*up|speed[\s-]*up|nightcore|karaoke(?:\s*version)?|demo(?:\s*version)?|clean(?:\s*version)?|explicit(?:\s*version)?|cover(?:\s*version)?)\b/i;

function cleanDisplayTitlePreservingVersions(rawSegment: string): string {
  const withoutPipeNoise = rawSegment
    .replace(/\s*\|\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video)|lyrics?|4k|hd|hq|mv|glastonbury\s*\d{4}|vevo)\s*$/gi, '')
    .trim();

  let cleaned = withoutPipeNoise.replace(BRACKET_RE, (match) => {
    const inner = match.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (PRESERVE_VERSION_RE.test(inner) || CANONICAL_BRACKET_VERSION_RE.test(inner)) {
      return `(${inner})`;
    }
    if (/\b(?:feat\.?|ft\.?|featuring)\b/i.test(inner)) {
      return `(${inner})`;
    }
    if (/\b(?:prod\.?|from\s+)/i.test(inner) && !PRESENTATION_NOISE_RE.test(inner)) {
      PRESENTATION_NOISE_RE.lastIndex = 0;
      return match;
    }
    PRESENTATION_NOISE_RE.lastIndex = 0;
    return '';
  });

  cleaned = cleaned
    .replace(/(?:\s+[-–—|])?\s*\bofficial\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|mv)\b\s*$/gi, '')
    .replace(/(?:\s+[-–—|])?\s*\b(?:lyric\s*video|lyrics?)\b\s*$/gi, '')
    .replace(/\s*[-–—|~/]\s*$/, '')
    .replace(/^\s*[-–—|~/]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || rawSegment.trim();
}

function artistsOverlap(a: string, b: string): boolean {
  const na = toComparableText(cleanArtistName(a));
  const nb = toComparableText(cleanArtistName(b));
  if (!na || !nb || na === 'unknown artist' || nb === 'unknown artist') {
    return false;
  }
  const ca = na.replace(/\s+/g, '');
  const cb = nb.replace(/\s+/g, '');
  return na === nb || ca === cb || (ca.length >= 4 && cb.includes(ca)) || (cb.length >= 4 && ca.includes(cb));
}

/**
 * Conservatively separates "Artist - Song Title" from YouTube / SoundCloud titles without
 * persisting fan/lyric uploader handles as canonical artist names or corrupting hyphenated titles.
 */
export function resolveConservativeArtistTitle(
  input: ConservativeMetadataInput,
): ConservativeMetadataResult {
  const originalTitle = (input.title || '').normalize('NFC').trim();
  const explicitRaw = (input.explicitArtist || '').normalize('NFC').trim();
  const channelOrArtistRaw = (input.artistName || '').normalize('NFC').trim();
  const uploaderRaw = (input.uploaderName ?? channelOrArtistRaw).normalize('NFC').trim() || undefined;

  const preferArtistRaw = explicitRaw || channelOrArtistRaw;
  const cleanedRawArtist = cleanArtistName(preferArtistRaw);
  const uploaderSuspected = isLikelyUploaderChannel(channelOrArtistRaw, {
    isOfficialArtist: input.isOfficialArtist,
    isTopicChannel: input.isTopicChannel,
  });

  let finalArtist = isGenericOrMissingArtist(cleanedRawArtist) ? 'Unknown Artist' : cleanedRawArtist;
  let finalTitle = cleanDisplayTitlePreservingVersions(originalTitle);
  let confidence: 'high' | 'medium' | 'low' =
    finalArtist !== 'Unknown Artist' && !uploaderSuspected ? 'high' : 'low';
  let splitApplied = false;

  // Split ONLY on spaced separator (preserves "Anti-Hero", "a-ha", "Ob-La-Di", etc.)
  const sepMatch = originalTitle.match(/^(.*?)\s+[-–—]\s+(.*)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();

    if (left.length > 0 && right.length > 0 && !isPureVersionOrPartSuffix(right)) {
      const cleanedLeft = cleanArtistName(left);
      const cleanedRight = cleanArtistName(right);
      const rightOverlap = !isGenericOrMissingArtist(cleanedRawArtist) && artistsOverlap(right, cleanedRawArtist);
      const leftOverlap = !isGenericOrMissingArtist(cleanedRawArtist) && artistsOverlap(left, cleanedRawArtist);

      const leftHasNoise = PRESENTATION_NOISE_RE.test(left);
      PRESENTATION_NOISE_RE.lastIndex = 0;

      if (rightOverlap && !leftOverlap) {
        // Reversed format: "Title (Lyrics) - Artist"
        finalArtist = isGenericOrMissingArtist(cleanedRight) ? cleanedRawArtist : cleanedRight;
        finalTitle = cleanDisplayTitlePreservingVersions(left);
        confidence = 'high';
        splitApplied = true;
      } else if (leftOverlap && !leftHasNoise && !isGenericOrMissingArtist(cleanedLeft)) {
        // Channel/explicit artist matches left prefix -> strip redundant "Artist - " prefix cleanly
        finalArtist = cleanedLeft.length >= cleanedRawArtist.length ? cleanedLeft : cleanedRawArtist;
        finalTitle = cleanDisplayTitlePreservingVersions(right);
        confidence = 'high';
        splitApplied = true;
      } else if (
        !explicitRaw &&
        !input.isOfficialArtist &&
        !input.isTopicChannel &&
        !leftHasNoise &&
        isPlausibleArtistPrefix(left) &&
        !isGenericOrMissingArtist(cleanedLeft)
      ) {
        // External YouTube/SoundCloud upload whose title uses "Actual Artist - Song Title"
        // while channel/uploader differs (e.g. Lyrics4U, 7clouds, hyuraa_, AlexFan2024)
        const rightCleaned = cleanDisplayTitlePreservingVersions(right);
        if (rightCleaned.length > 0) {
          finalArtist = cleanedLeft;
          finalTitle = rightCleaned;
          confidence = uploaderSuspected ? 'high' : 'medium';
          splitApplied = true;
        }
      }
    }
  }

  const featuredArtists = [
    ...extractFeaturedArtists(originalTitle),
    ...extractFeaturedArtists(preferArtistRaw),
  ].filter((name, idx, arr) => arr.findIndex((x) => x.toLowerCase() === name.toLowerCase()) === idx);

  const primaryArtist = extractPrimaryArtist(finalArtist);
  const artistParts = [
    primaryArtist !== 'Unknown Artist' ? primaryArtist : '',
    ...finalArtist
      .split(/\s*(?:,|\s&\s|\bx\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean),
    ...featuredArtists,
    ...(input.artists || []).map((s) => (s || '').trim()).filter(Boolean),
  ].filter(Boolean);

  const uniqueArtists: string[] = [];
  const seenArtists = new Set<string>();
  for (const a of artistParts) {
    const key = a.toLowerCase();
    if (!seenArtists.has(key)) {
      seenArtists.add(key);
      uniqueArtists.push(a);
    }
  }
  if (uniqueArtists.length === 0) {
    uniqueArtists.push('Unknown Artist');
  }

  return {
    title: finalTitle || originalTitle || 'Unknown Title',
    artistName: finalArtist,
    primaryArtist: primaryArtist || 'Unknown Artist',
    featuredArtists,
    artists: uniqueArtists,
    ...(uploaderRaw ? { uploaderName: uploaderRaw } : {}),
    confidence,
    splitApplied,
  };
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
  // Guard against pure version suffixes like "Bohemian Rhapsody - Remastered 2011"
  const sepMatch = candidateTitle.match(/^(.*?)\s+[-–—~]\s+(.*)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();

    if (left.length > 0 && right.length > 0 && !isPureVersionOrPartSuffix(right)) {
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

export interface BaseSongIdentity {
  originalTitle: string;
  displayTitle: string;
  baseTitle: string;
  normalizedBaseTitle: string;
  primaryArtist: string;
  normalizedPrimaryArtist: string;
  recordingQualifiers: string[];
  presentationNoise: string[];
  isAlternateVersion: boolean;
  hasPresentationNoise: boolean;
  dedupeKey: string;
}

const QUALIFIER_RECORDING_PATTERNS: ReadonlyArray<{ key: string; re: RegExp }> = [
  { key: 'taylors_version', re: /\btaylor'?s\s+version\b/i },
  { key: 'from_the_vault', re: /\bfrom\s+the\s+vault\b/i },
  { key: 're_recorded', re: /\bre[\s-]*record(?:ed|ing)\b/i },
  { key: 'live', re: /\b(?:live(?:\s+(?:at|from|in|on)\b[^()[\]]*)?|in\s+concert)\b/i },
  { key: 'unplugged', re: /\bunplugged\b/i },
  { key: 'acoustic', re: /\bacoustic(?:\s+version)?\b/i },
  { key: 'stripped', re: /\bstripped(?:\s+version)?\b/i },
  { key: 'remix', re: /\b(?:remix|club\s+mix|dub\s+mix|bootleg|mashup|vip\s+mix)\b/i },
  { key: 'instrumental', re: /\b(?:instrumental|off\s+vocal|backing\s+track)\b/i },
  { key: 'karaoke', re: /\bkaraoke(?:\s+version)?\b/i },
  { key: 'cover', re: /\b(?:cover|tribute|parody)\b/i },
  { key: 'slowed', re: /\bslowed(?:\s*(?:\+|and|&)\s*reverb)?\b/i },
  { key: 'sped_up', re: /\b(?:sped\s+up|speed\s+up)\b/i },
  { key: 'nightcore', re: /\bnightcore\b/i },
  { key: 'remastered', re: /\b(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?(?:\s+version)?\b/i },
  { key: 'radio_edit', re: /\bradio\s+edit\b/i },
  { key: 'extended_mix', re: /\bextended(?:\s+(?:mix|version))?\b/i },
  { key: 'demo', re: /\bdemo(?:\s+version)?\b/i },
];

const QUALIFIER_PRESENTATION_PATTERNS: ReadonlyArray<{ key: string; re: RegExp }> = [
  { key: 'lyric_video', re: /\b(?:official\s+)?lyric\s+video\b/i },
  { key: 'official_audio', re: /\bofficial\s+audio\b/i },
  { key: 'official_video', re: /\bofficial\s+(?:music\s+)?(?:video|mv|visualizer)\b/i },
  { key: 'lyrics', re: /\b(?:with\s+)?lyrics?\b|가사|歌詞/i },
  { key: 'hd_4k', re: /\b(?:hd|hq|4k|1080p|720p)\b/i },
  { key: 'bass_boosted', re: /\bbass\s+boosted\b/i },
  { key: '8d_audio', re: /\b8d\s+audio\b/i },
  { key: 'reverb', re: /\breverb\b/i },
];

const EXTRA_CONTAINER_PRESENTATION_RE =
  /^(?:official(?:\s+music)?\s+(?:video|audio|visualizer)|audio(?:\s+only)?|music\s+video|visualizer|video|m\/?v|preview|teaser)$/i;

const TRAILING_UNBRACKETED_SUFFIX_RE = new RegExp(
  [
    "\\btaylor'?s\\s+version",
    '\\bfrom\\s+the\\s+vault',
    '\\bre[\\s-]*record(?:ed|ing)',
    '\\bofficial\\s+(?:music\\s+)?(?:video|audio|lyric\\s+video|mv|visualizer)',
    '\\blyric\\s+video',
    '\\b(?:with\\s+)?lyrics?',
    '\\bslowed(?:\\s*(?:\\+|and|&)\\s*reverb)?',
    '\\bsped\\s+up',
    '\\bspeed\\s+up',
    '\\bbass\\s+boosted',
    '\\b8d\\s+audio',
    '\\breverb',
    '\\bnightcore',
    '\\bunplugged',
    '\\bstripped',
    '\\b(?:(?:19|20)\\d{2}\\s+)?remaster(?:ed)?(?:\\s+(?:19|20)\\d{2})?(?:\\s+version)?',
    '\\bradio\\s+edit',
    '\\bextended(?:\\s+(?:mix|version))?',
    '\\binstrumental',
    '\\bkaraoke(?:\\s+version)?',
    '\\bacoustic(?:\\s+version)?',
    '\\bremix',
    '\\bdemo(?:\\s+version)?',
    '\\blive(?:\\s+version)?',
    '\\bhd|\\bhq|\\b4k|\\b1080p|\\b720p',
  ].join('|') + '$',
  'i',
);

function normalizeUnicodeComparable(value: string): string {
  return (value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectQualifiers(
  segment: string,
  recordingSet: Set<string>,
  presentationSet: Set<string>,
): { matchedRecording: boolean; matchedPresentation: boolean } {
  let matchedRecording = false;
  let matchedPresentation = false;
  const trimmed = (segment || '').trim();
  if (!trimmed) {
    return { matchedRecording, matchedPresentation };
  }

  for (const rule of QUALIFIER_RECORDING_PATTERNS) {
    if (rule.re.test(trimmed)) {
      recordingSet.add(rule.key);
      matchedRecording = true;
    }
  }
  for (const rule of QUALIFIER_PRESENTATION_PATTERNS) {
    if (rule.re.test(trimmed)) {
      presentationSet.add(rule.key);
      matchedPresentation = true;
    }
  }
  if (!matchedPresentation && EXTRA_CONTAINER_PRESENTATION_RE.test(trimmed)) {
    presentationSet.add('presentation');
    matchedPresentation = true;
  }

  return { matchedRecording, matchedPresentation };
}

/**
 * Extracts structured base-song identity without destructive middle-word stripping.
 * Preserves Unicode / non-Latin titles and protects false-positive titles such as
 * "Live Forever", "Acoustic", "Remix to Ignition", and "Love Story 2".
 */
export function extractBaseSongIdentity(
  rawTitle: string,
  rawArtist = '',
): BaseSongIdentity {
  const originalTitle = (rawTitle || '').normalize('NFC').trim();
  const originalArtist = (rawArtist || '').normalize('NFC').trim();
  const cleanKnownArtist = cleanArtistName(originalArtist);
  const normKnownArtist = normalizeUnicodeComparable(
    cleanKnownArtist === 'Unknown Artist' ? '' : cleanKnownArtist,
  );

  // Guard against mis-splitting "Title - VariantSuffix" (e.g. "Love Story - Remix") as "Artist - Title"
  let workingTitle = originalTitle;
  let resolvedArtist = cleanKnownArtist;
  const sepMatch = originalTitle.match(/^(.*?)\s+[-–—~]\s+(.*)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    const leftNorm = normalizeUnicodeComparable(cleanArtistName(left));
    const rightNorm = normalizeUnicodeComparable(cleanArtistName(right));
    const rightRecSet = new Set<string>();
    const rightPresSet = new Set<string>();
    const rightSignals = collectQualifiers(right, rightRecSet, rightPresSet);

    if (
      normKnownArtist &&
      rightNorm &&
      (rightNorm === normKnownArtist ||
        (normKnownArtist.length >= 3 && rightNorm.includes(normKnownArtist)))
    ) {
      workingTitle = left;
      resolvedArtist = cleanArtistName(right);
    } else if (
      normKnownArtist &&
      (leftNorm === normKnownArtist ||
        (normKnownArtist.length >= 3 && leftNorm.includes(normKnownArtist)))
    ) {
      workingTitle = right;
      resolvedArtist = cleanArtistName(left);
    } else if (!normKnownArtist && left.length > 0 && right.length > 0 && !rightSignals.matchedRecording && !rightSignals.matchedPresentation) {
      resolvedArtist = cleanArtistName(left);
      workingTitle = right;
    }
  }

  const recordingSet = new Set<string>();
  const presentationSet = new Set<string>();
  let candidate = workingTitle;

  // 1. Inspect and strip trailing pipe segments (e.g., "| Lyrics", "| Official Video", "| VEVO")
  for (let pass = 0; pass < 2; pass++) {
    const pipeMatch = candidate.match(/^(.*?)\s*\|\s*([^|]+)$/);
    if (!pipeMatch) break;
    const prefix = pipeMatch[1].trim();
    const suffix = pipeMatch[2].trim();
    if (prefix.replace(/\s+/g, '').length < 2) break;
    collectQualifiers(suffix, recordingSet, presentationSet);
    candidate = prefix;
  }

  // 2. Inspect bracketed / parenthesized segments and strip qualifier/presentation/feat groups
  candidate = candidate.replace(BRACKET_RE, (fullMatch) => {
    const inner = fullMatch.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (!inner) return '';
    if (/^(?:feat\.?|ft\.?|featuring)\s+/i.test(inner)) {
      return '';
    }
    const { matchedRecording, matchedPresentation } = collectQualifiers(
      inner,
      recordingSet,
      presentationSet,
    );
    if (matchedRecording || matchedPresentation) {
      return '';
    }
    return ` ${fullMatch} `;
  });

  // 3. Strip inline "feat./ft./featuring ..." from base comparison
  candidate = candidate
    .replace(/\s*\(?(?:feat\.?|ft\.?|featuring)\s+[^()[\]]+\)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // 4. Inspect trailing dash qualifier suffixes (e.g., "Love Story - Acoustic", "Love Story - 2021 Remaster")
  for (let pass = 0; pass < 3; pass++) {
    const dashSuffixMatch = candidate.match(/^(.*?)\s+[-–—~]\s+(.+)$/);
    if (!dashSuffixMatch) break;
    const prefix = dashSuffixMatch[1].trim();
    const suffix = dashSuffixMatch[2].trim();
    if (prefix.replace(/\s+/g, '').length < 2) break;
    const tempRec = new Set<string>();
    const tempPres = new Set<string>();
    const { matchedRecording, matchedPresentation } = collectQualifiers(
      suffix,
      tempRec,
      tempPres,
    );
    if (!matchedRecording && !matchedPresentation) {
      break;
    }
    tempRec.forEach((k) => recordingSet.add(k));
    tempPres.forEach((k) => presentationSet.add(k));
    candidate = prefix;
  }

  // 5. Inspect trailing unbracketed qualifier phrases at end of title (e.g., "Love Story Taylor's Version", "Love Story Lyrics")
  for (let pass = 0; pass < 3; pass++) {
    const match = candidate.match(TRAILING_UNBRACKETED_SUFFIX_RE);
    if (!match || typeof match.index !== 'number' || match.index === 0) break;
    const prefix = candidate
      .slice(0, match.index)
      .replace(/[\s\-–—|~]+$/, '')
      .trim();
    if (prefix.replace(/\s+/g, '').length < 2) break;
    const matchedSegment = match[0].trim();
    const { matchedRecording, matchedPresentation } = collectQualifiers(
      matchedSegment,
      recordingSet,
      presentationSet,
    );
    if (!matchedRecording && !matchedPresentation) break;
    candidate = prefix;
  }

  const baseTitle = candidate.replace(/\s+/g, ' ').trim() || originalTitle;
  const displayNorm = normalizeTrackMetadata(originalTitle, originalArtist);
  const finalPrimaryArtist =
    resolvedArtist && resolvedArtist !== 'Unknown Artist'
      ? extractPrimaryArtist(resolvedArtist)
      : displayNorm.primaryArtist;

  const normalizedBaseTitle = normalizeUnicodeComparable(baseTitle);
  const normalizedPrimaryArtist = normalizeUnicodeComparable(
    finalPrimaryArtist === 'Unknown Artist' ? '' : finalPrimaryArtist,
  );
  const recordingQualifiers = Array.from(recordingSet);
  const presentationNoise = Array.from(presentationSet);

  return {
    originalTitle,
    displayTitle: displayNorm.title || originalTitle,
    baseTitle,
    normalizedBaseTitle,
    primaryArtist: finalPrimaryArtist,
    normalizedPrimaryArtist,
    recordingQualifiers,
    presentationNoise,
    isAlternateVersion: recordingQualifiers.length > 0,
    hasPresentationNoise: presentationNoise.length > 0,
    dedupeKey:
      normalizedPrimaryArtist && normalizedBaseTitle
        ? `${normalizedPrimaryArtist}|${normalizedBaseTitle}`
        : '',
  };
}

/**
 * Returns true if seed and candidate represent the same underlying song.
 * Uses normalized base song title + primary artist identity, plus cover/re-recording checks.
 */
export function isSameUnderlyingSong(
  seed: BaseSongIdentity,
  candidate: BaseSongIdentity,
): boolean {
  if (!seed.normalizedBaseTitle || !candidate.normalizedBaseTitle) {
    return false;
  }
  if (seed.normalizedBaseTitle !== candidate.normalizedBaseTitle) {
    return false;
  }

  if (seed.normalizedPrimaryArtist && candidate.normalizedPrimaryArtist) {
    if (seed.normalizedPrimaryArtist === candidate.normalizedPrimaryArtist) {
      return true;
    }
    if (
      seed.normalizedPrimaryArtist.length >= 3 &&
      candidate.normalizedPrimaryArtist.length >= 3 &&
      (seed.normalizedPrimaryArtist.includes(candidate.normalizedPrimaryArtist) ||
        candidate.normalizedPrimaryArtist.includes(seed.normalizedPrimaryArtist))
    ) {
      return true;
    }
    // Distinct artists sharing a song title are only merged when candidate explicitly marks a cover/karaoke/re-recording
    if (
      candidate.recordingQualifiers.some(
        (q) => q === 'cover' || q === 'karaoke' || q === 're_recorded',
      )
    ) {
      return true;
    }
    return false;
  }

  // Fallback only when both lack artist identity
  return !seed.normalizedPrimaryArtist && !candidate.normalizedPrimaryArtist;
}
