/**
 * Metadata Normalization & Title Cleaner (Client)
 * Milestone 6.3.4 & M6.7 Enhanced Lyrics & Music Metadata
 */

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

export const PRESERVE_VERSION_RE =
  /\b(taylor's\s*version|10\s*minute\s*version|remaster(ed)?(\s*\d{4})?|remix|acoustic(\s*version)?|live(\s*at\s*[^)]+)?|extended(\s*mix)?|radio\s*edit|instrumental|orchestral(\s*version)?|original\s*mix|deluxe(\s*edition)?|slowed(\s*\+?\s*reverb)?|sped\s*up)\b/i;

const BRACKET_RE = /[【\[（(「『《][^】\]）)」』》]*[】\]）)」』》]/g;

export const LABEL_NOISE_RE =
  /\s*(Stone\s*Music\s*Entertainment|HYBE\s*LABELS|SM\s*TOWN|JYP\s*Entertainment|YG\s*Entertainment|Warner\s*Music(\s*Group)?|Universal\s*Music(\s*Group)?|Sony\s*Music|Capitol\s*Records|Atlantic\s*Records|Interscope\s*Records|Def\s*Jam|Columbia\s*Records)\s*/gi;

export interface NormalizedMetadata {
  title: string;
  artist: string;
  primaryArtist: string;
  featuredArtists: string[];
  version?: string;
  rawTitle: string;
  rawArtist?: string;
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
      if (!featured.includes(name)) featured.push(name);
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

export function cleanArtistName(rawArtist?: string | null): string {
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

export function normalizeTrackMetadata(rawTitle: string, rawArtist?: string | null): NormalizedMetadata {
  const original = (rawTitle || '').normalize('NFC').trim();
  const originalArtist = (rawArtist || '').normalize('NFC').trim();
  let candidateTitle = original;
  let candidateArtist = cleanArtistName(originalArtist);

  const featuredArtists = [
    ...extractFeaturedArtists(original),
    ...extractFeaturedArtists(originalArtist),
  ].filter((name, idx, arr) => arr.indexOf(name) === idx);

  const sepMatch = candidateTitle.match(/^(.*?)\s+[-–—|~]\s+(.*)$/);
  if (sepMatch) {
    const prefixArtist = sepMatch[1].trim();
    const suffixTitle = sepMatch[2].trim();

    if (prefixArtist.length > 0 && suffixTitle.length > 0) {
      candidateArtist = cleanArtistName(prefixArtist);
      candidateTitle = suffixTitle;
    }
  }

  let preservedVersion: string | undefined;
  const bracketMatches = candidateTitle.match(BRACKET_RE) || [];
  for (const b of bracketMatches) {
    const inner = b.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (PRESERVE_VERSION_RE.test(inner)) {
      preservedVersion = inner;
      break;
    }
  }

  let cleaned = candidateTitle.replace(BRACKET_RE, (match) => {
    const inner = match.replace(/^[【\[（(「『《]|[】\]）)」』》]$/g, '').trim();
    if (PRESERVE_VERSION_RE.test(inner)) {
      return `(${inner})`;
    }
    return '';
  });

  cleaned = cleaned.replace(PRESENTATION_NOISE_RE, '');
  cleaned = cleaned.replace(/\s*\(?(?:feat\.?|ft\.?|featuring)\s+[^()[\]]+\)?/gi, '');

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

  const strippedFeat = candidateArtist
    .replace(/\s*\(?(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .trim();
  const primaryArtist = strippedFeat.split(/\s*(?:,|&|\bx\b)\s*/i)[0]?.trim() || candidateArtist;

  return {
    title: cleaned,
    artist: candidateArtist,
    primaryArtist,
    featuredArtists,
    version: preservedVersion,
    rawTitle: original,
    rawArtist: originalArtist || undefined,
  };
}

export function getArtworkImageClass(artworkUrl?: string | null): string {
  if (artworkUrl && /i\.ytimg\.com\/vi\/[^/]+\/hqdefault\.jpg/i.test(artworkUrl)) {
    return 'w-full h-full object-cover scale-[1.34]';
  }
  return 'w-full h-full object-cover';
}

export function formatOptionalDuration(ms?: number | null): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  const totalSec = Math.floor(ms / 1000);
  if (totalSec <= 0) {
    return null;
  }
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}
