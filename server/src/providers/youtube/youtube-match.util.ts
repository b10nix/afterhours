import { NormalizedTrack } from '../interfaces/music-provider.interface';

const VERSION_MODIFIERS = [
  'live',
  'remix',
  'acoustic',
  'remastered',
  'instrumental',
  'cover',
  'karaoke',
  'sped up',
  'slowed',
] as const;

const NOISE_PARENS_RE =
  /\((official\s*(music\s*)?(video|audio|visualizer|lyric\s*video)|lyrics?|hd|4k|hq|audio)\)|\[(official\s*(music\s*)?(video|audio|visualizer|lyric\s*video)|lyrics?|hd|4k|hq|audio)\]/gi;

export function normalizeForMatch(raw: string): string {
  return (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(NOISE_PARENS_RE, ' ')
    .replace(/\b(feat\.?|ft\.?)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractVersionModifiers(raw: string): Set<string> {
  const lower = (raw || '').toLowerCase();
  const found = new Set<string>();
  for (const mod of VERSION_MODIFIERS) {
    const escaped = mod.replace(/\s+/g, '\\s+');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
      found.add(mod);
    }
  }
  return found;
}

function tokenOverlapScore(expected: string, actual: string): number {
  const expTokens = normalizeForMatch(expected).split(' ').filter(Boolean);
  const actTokens = new Set(normalizeForMatch(actual).split(' ').filter(Boolean));
  if (expTokens.length === 0 || actTokens.size === 0) return 0;

  let hits = 0;
  for (const tok of expTokens) {
    if (actTokens.has(tok)) hits += 1;
  }
  return hits / expTokens.length;
}

export interface YouTubeMatchResult {
  candidate: NormalizedTrack;
  confidence: number;
}

/**
 * Strictly matches a target (artist, title) against YouTube search candidates.
 * Enforces version-modifier parity (Live, Remix, Acoustic, Remastered, Instrumental, etc.)
 * and rejects weak or ambiguous matches instead of substituting unrelated tracks.
 */
export function selectBestYouTubeMatch(
  targetArtist: string,
  targetTitle: string,
  candidates: NormalizedTrack[],
): YouTubeMatchResult | null {
  if (!targetArtist.trim() || !targetTitle.trim() || candidates.length === 0) {
    return null;
  }

  const targetTitleNorm = normalizeForMatch(targetTitle);
  const targetArtistNorm = normalizeForMatch(targetArtist);
  const targetMods = extractVersionModifiers(targetTitle);

  let best: YouTubeMatchResult | null = null;

  for (const candidate of candidates) {
    if (!candidate.isPlayable || !candidate.externalId) continue;
    if (candidate.isPreviewOnly === true) continue;
    if ((candidate.provider || '').toLowerCase() === 'deezer' && candidate.isPreviewOnly !== false) {
      continue;
    }

    // Reject unverified clips/shorts or marathon mixes unless explicitly non-preview or target asks for live
    const durMs = candidate.durationMs || 0;
    if (
      durMs > 0 &&
      ((durMs < 30_000 && candidate.isPreviewOnly !== false) ||
        (durMs > 20 * 60_000 && !targetMods.has('live')))
    ) {
      continue;
    }

    const candCombined = `${candidate.artistName || ''} ${candidate.title || ''}`;
    const candMods = extractVersionModifiers(candidate.title || '');

    // Version parity check:
    // 1. If target did NOT ask for live/remix/cover/acoustic/instrumental/karaoke/sped up/slowed,
    //    reject candidates that contain those modifiers.
    let versionMismatch = false;
    for (const mod of candMods) {
      if (mod === 'remastered') continue; // remastered is acceptable for original studio track
      if (!targetMods.has(mod)) {
        versionMismatch = true;
        break;
      }
    }
    if (versionMismatch) continue;

    // 2. If target explicitly asked for a version modifier, candidate must include it.
    for (const mod of targetMods) {
      if (!candMods.has(mod)) {
        versionMismatch = true;
        break;
      }
    }
    if (versionMismatch) continue;

    const titleTokenScore = Math.max(
      tokenOverlapScore(targetTitle, candidate.title),
      tokenOverlapScore(targetTitle, candCombined),
    );
    const artistTokenScore = Math.max(
      tokenOverlapScore(targetArtist, candidate.artistName || ''),
      tokenOverlapScore(targetArtist, candCombined),
    );

    // Must have meaningful overlap on BOTH artist and title
    if (titleTokenScore < 0.6 || artistTokenScore < 0.5) {
      continue;
    }

    const candTitleNorm = normalizeForMatch(candidate.title);
    const exactTitleBonus =
      candTitleNorm === targetTitleNorm || candTitleNorm.includes(targetTitleNorm) ? 0.15 : 0;
    const exactArtistBonus =
      normalizeForMatch(candidate.artistName || '').includes(targetArtistNorm) ? 0.1 : 0;

    const confidence = Math.min(
      1,
      titleTokenScore * 0.5 + artistTokenScore * 0.35 + exactTitleBonus + exactArtistBonus,
    );

    if (confidence < 0.6) continue;

    if (!best || confidence > best.confidence) {
      best = { candidate, confidence };
    }
  }

  return best;
}
