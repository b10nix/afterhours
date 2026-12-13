import { NormalizedTrack } from './interfaces/music-provider.interface';

const PRESENTATION_SUFFIX_RE =
  /(?:\(|\[)\s*(?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video)|lyric\s*video|lyrics?|audio\s*only|audio|hd|4k|hq|m\/?v)\s*(?:\)|\])|\|\s*official\s*(?:music\s*)?(?:video|audio|lyric\s*video)\b|-\s*official\s*(?:music\s*)?(?:video|audio)\b/gi;

const VERSION_RULES: Array<{ key: string; re: RegExp }> = [
  { key: 'remix', re: /\b(?:remix|club\s+mix|dub\s+mix|bootleg|mashup|vip\s+mix)\b/i },
  { key: 'live', re: /\b(?:live(?:\s+(?:at|from|in|on))?|unplugged|in\s+concert)\b/i },
  { key: 'acoustic', re: /\b(?:acoustic|stripped)\b/i },
  { key: 'instrumental', re: /\b(?:instrumental|off\s+vocal|backing\s+track)\b/i },
  { key: 'karaoke', re: /\bkaraoke\b/i },
  { key: 'cover', re: /\b(?:cover|tribute|parody)\b/i },
  { key: 'slowed', re: /\b(?:slowed(?:\s*(?:\+|and)\s*reverb)?)\b/i },
  { key: 'sped up', re: /\b(?:sped\s+up|speed\s+up|nightcore)\b/i },
  { key: 'extended', re: /\b(?:extended(?:\s+(?:mix|version))?)\b/i },
  { key: 'radio edit', re: /\bradio\s+edit\b/i },
  { key: 'demo', re: /\bdemo\b/i },
];

const REMASTER_RE = /\b((?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?)\b/i;

const NON_SONG_NOISE_RE =
  /\b(?:reacts?|reaction|review|breakdown|explained|interview|podcast|tutorial|lesson|how\s+to\s+play|chords?|guitar\s+lesson|piano\s+lesson|#shorts?)\b/i;

export interface ParsedSearchQuery {
  rawQuery: string;
  normalizedQuery: string;
  hasExplicitArtistTitle: boolean;
  queryArtist: string | null;
  queryTitle: string | null;
  queryMods: Set<string>;
}

export interface SearchTrackMatchEvaluation {
  /**
   * Tier 1: Verified exact YouTube match (official artist/verified channel + exact title & artist + version parity)
   * Tier 2: Other exact artist & title matches (SoundCloud / unverified YT / full-length verified providers)
   * Tier 3: High-confidence matches (same artist + strong title or explicit alternate version or strong title-only match)
   * Tier 4: Fuzzy / related / wrong-artist / cover / karaoke / weak matches
   */
  priority: 1 | 2 | 3 | 4;
  score: number;
  isExactArtistTitle: boolean;
  isVerifiedExactYouTube: boolean;
  hasVersionMismatch: boolean;
  shouldShowOfficialCheckmark: boolean;
}

/**
 * Strips Unicode accents/diacritics, normalizes quotes and whitespace, removes only
 * non-semantic presentation labels like `(Official Audio)`, and preserves meaningful version words.
 */
export function normalizeSearchText(raw: string | null | undefined): string {
  return String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(PRESENTATION_SUFFIX_RE, ' ')
    .toLowerCase()
    .replace(/\b(?:feat\.?|ft\.?|featuring)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts semantic version modifiers without erasing Remix, Live, Acoustic,
 * Instrumental, Karaoke, Cover, Slowed, Sped-Up, or explicit Remaster differences.
 */
export function extractDetailedVersionModifiers(raw: string | null | undefined): Set<string> {
  const cleaned = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(PRESENTATION_SUFFIX_RE, ' ')
    .toLowerCase();

  const found = new Set<string>();
  for (const rule of VERSION_RULES) {
    if (rule.re.test(cleaned)) {
      found.add(rule.key);
    }
  }

  const remasterMatch = cleaned.match(REMASTER_RE);
  if (remasterMatch) {
    found.add('remastered');
    const yearMatch = remasterMatch[1].match(/\b(19|20)\d{2}\b/);
    if (yearMatch) {
      found.add(`remaster:${yearMatch[0]}`);
    }
  }

  return found;
}

/**
 * Determines whether a track is a preview-only / non-full-track entry that must NEVER appear
 * in user-facing search, catalog track lists, discovery, Manual Queue, or Smart Queue.
 *
 * Intentionally does NOT treat short duration alone as preview-only so genuine short
 * full-length tracks remain allowed when backed by a playable full-track source.
 */
export function isPreviewOnlyTrack(
  track:
    | (Partial<NormalizedTrack> & {
        isPreviewOnly?: boolean;
        isPlayable?: boolean;
        metadataAvailable?: boolean;
        hasFullTrackPlayback?: boolean;
        hasPreviewOnlyPlayback?: boolean;
        playbackVerified?: boolean;
        provider?: string;
        preferredProvider?: string | null;
        playbackCapabilities?: { streamType?: string };
      })
    | null
    | undefined,
): boolean {
  if (!track) return true;
  if (track.isPreviewOnly === true) return true;
  if (track.isPlayable === false) return true;
  if (track.hasFullTrackPlayback === false) return true;
  if (track.hasPreviewOnlyPlayback === true && track.hasFullTrackPlayback !== true) return true;
  if (track.playbackCapabilities?.streamType === 'none') return true;

  const effectiveProvider = (track.preferredProvider || track.provider || '')
    .toLowerCase()
    .trim();

  // Deezer public catalog tracks default to 30s previews unless a verified full-length
  // non-preview source is explicitly marked (`isPreviewOnly === false && isPlayable === true`).
  if (effectiveProvider === 'deezer' && track.isPreviewOnly !== false) {
    return true;
  }

  return false;
}

function stripArtistSuffixes(rawArtist: string | null | undefined): string {
  return String(rawArtist || '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .trim();
}

function splitArtistTitlePair(raw: string): { artist: string; title: string } | null {
  const trimmed = String(raw || '')
    .replace(/[\u2013\u2014]/g, '-')
    .trim();

  // Match "Artist - Title" (spaced hyphen so hyphenated names like "Jay-Z" or "Twenty-One" aren't split)
  const dashIdx = trimmed.indexOf(' - ');
  if (dashIdx > 0) {
    const left = normalizeSearchText(trimmed.slice(0, dashIdx));
    const right = normalizeSearchText(trimmed.slice(dashIdx + 3));
    if (left && right) {
      return { artist: left, title: right };
    }
  }

  const byMatch = trimmed.match(/^(.+?)\s+\bby\b\s+(.+)$/i);
  if (byMatch) {
    const title = normalizeSearchText(byMatch[1]);
    const artist = normalizeSearchText(byMatch[2]);
    if (artist && title) {
      return { artist, title };
    }
  }

  return null;
}

export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const cleanRaw = String(rawQuery || '').trim();
  const normalizedQuery = normalizeSearchText(cleanRaw);
  const queryMods = extractDetailedVersionModifiers(cleanRaw);
  const split = splitArtistTitlePair(cleanRaw);

  if (split) {
    return {
      rawQuery: cleanRaw,
      normalizedQuery,
      hasExplicitArtistTitle: true,
      queryArtist: split.artist,
      queryTitle: split.title,
      queryMods,
    };
  }

  return {
    rawQuery: cleanRaw,
    normalizedQuery,
    hasExplicitArtistTitle: false,
    queryArtist: null,
    queryTitle: null,
    queryMods,
  };
}

function tokenOverlap(target: string, candidate: string): number {
  const tTokens = target.split(' ').filter(Boolean);
  const cTokens = new Set(candidate.split(' ').filter(Boolean));
  if (tTokens.length === 0 || cTokens.size === 0) return 0;
  let hits = 0;
  for (const tok of tTokens) {
    if (cTokens.has(tok)) hits += 1;
  }
  return hits / tTokens.length;
}

function containsTokenSequence(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function hasVersionMismatchBetween(
  queryMods: Set<string>,
  candMods: Set<string>,
): boolean {
  for (const mod of candMods) {
    if (!queryMods.has(mod)) {
      return true;
    }
  }
  for (const mod of queryMods) {
    if (!candMods.has(mod)) {
      return true;
    }
  }
  return false;
}

function stripFeaturedSuffix(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/(?:\(|\[)?\s*\b(?:feat\.?|ft\.?|featuring)\b[^)\]]*(?:\)|\])?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripVersionWords(normalized: string): string {
  let out = normalized;
  for (const rule of VERSION_RULES) {
    out = out.replace(new RegExp(rule.re.source, 'gi'), ' ');
  }
  out = out.replace(new RegExp(REMASTER_RE.source, 'gi'), ' ');
  return out.replace(/\s+/g, ' ').trim();
}

function removeTokenSequence(haystack: string, needle: string): string {
  if (!haystack || !needle) return haystack;
  return ` ${haystack} `
    .replace(` ${needle} `, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTrackFields(track: NormalizedTrack): {
  titleNorm: string;
  baseTitleNorm: string;
  featStrippedTitleNorm: string;
  coreTitleNorm: string;
  artistNorm: string;
  embeddedArtistNorm: string | null;
  candMods: Set<string>;
} {
  const rawTitle = String(track.title || '');
  const cleanChannelArtist = stripArtistSuffixes(track.artistName);
  const artistNorm = normalizeSearchText(cleanChannelArtist);
  const fullTitleNorm = normalizeSearchText(rawTitle);
  const candMods = extractDetailedVersionModifiers(rawTitle);

  let rawBaseTitle = rawTitle;
  let baseTitleNorm = fullTitleNorm;
  let embeddedArtistNorm: string | null = null;

  const embedded = splitArtistTitlePair(rawTitle);
  if (embedded) {
    embeddedArtistNorm = embedded.artist;
    baseTitleNorm = embedded.title;
    const dashIdx = rawTitle.replace(/[\u2013\u2014]/g, '-').indexOf(' - ');
    if (dashIdx > 0) {
      rawBaseTitle = rawTitle.slice(dashIdx + 3).trim();
    }
  }

  const featStrippedTitleNorm = normalizeSearchText(stripFeaturedSuffix(rawBaseTitle));
  const coreTitleNorm = stripVersionWords(featStrippedTitleNorm || baseTitleNorm || fullTitleNorm);

  return {
    titleNorm: fullTitleNorm,
    baseTitleNorm,
    featStrippedTitleNorm: featStrippedTitleNorm || baseTitleNorm,
    coreTitleNorm,
    artistNorm,
    embeddedArtistNorm,
    candMods,
  };
}

function artistMatchesTarget(
  targetArtistNorm: string,
  channelArtistNorm: string,
  embeddedArtistNorm: string | null,
  hasEmbeddedPair: boolean,
): { exact: boolean; overlap: number } {
  if (!targetArtistNorm) return { exact: false, overlap: 0 };

  if (channelArtistNorm === targetArtistNorm) {
    return { exact: true, overlap: 1 };
  }

  // Handle YouTube channels named "ArtistOfficial", "ArtistVEVO", etc.
  const targetCompact = targetArtistNorm.replace(/\s+/g, '');
  const channelCompact = channelArtistNorm.replace(/\s+/g, '');
  if (
    targetCompact.length >= 4 &&
    (channelCompact === targetCompact ||
      channelCompact === `${targetCompact}official` ||
      channelCompact === `${targetCompact}music`)
  ) {
    return { exact: true, overlap: 1 };
  }

  // If track title embeds "Artist - Title" AND channel artist is generic/blank or starts with artist
  if (
    hasEmbeddedPair &&
    embeddedArtistNorm === targetArtistNorm &&
    (!channelArtistNorm ||
      channelArtistNorm === 'youtube' ||
      channelArtistNorm === 'youtube creator' ||
      channelCompact.includes(targetCompact))
  ) {
    return { exact: true, overlap: 1 };
  }

  const chOverlap = tokenOverlap(targetArtistNorm, channelArtistNorm);
  const embOverlap = embeddedArtistNorm
    ? tokenOverlap(targetArtistNorm, embeddedArtistNorm)
    : 0;
  return {
    exact: false,
    overlap: Math.max(chOverlap, embOverlap),
  };
}

export function evaluateSearchTrackMatch(
  track: NormalizedTrack,
  rawQuery: string,
): SearchTrackMatchEvaluation {
  const parsed = parseSearchQuery(rawQuery);
  const fields = extractTrackFields(track);
  const versionMismatch = hasVersionMismatchBetween(parsed.queryMods, fields.candMods);
  const isYouTube = (track.provider || '').toLowerCase() === 'youtube';
  const rawVerified = Boolean(track.isOfficialArtist || track.isVerified);
  const hasNoise =
    !NON_SONG_NOISE_RE.test(parsed.rawQuery) && NON_SONG_NOISE_RE.test(track.title || '');

  // Strip spurious verification on noise/cover/karaoke/tribute uploads not requested by user
  const isCoverOrKaraokePenalty =
    (fields.candMods.has('cover') && !parsed.queryMods.has('cover')) ||
    (fields.candMods.has('karaoke') && !parsed.queryMods.has('karaoke'));

  let isExactArtistTitle = false;
  let titleScore = 0;
  let artistScore = 0;
  let exactTitleMatched = false;
  let exactArtistMatched = false;
  let artistExplicitMismatch = false;

  if (parsed.hasExplicitArtistTitle && parsed.queryArtist && parsed.queryTitle) {
    const artistEval = artistMatchesTarget(
      parsed.queryArtist,
      fields.artistNorm,
      fields.embeddedArtistNorm,
      Boolean(fields.embeddedArtistNorm),
    );
    exactArtistMatched = artistEval.exact;
    artistScore = artistEval.exact ? 1 : artistEval.overlap;

    const queryTitleNoFeat = normalizeSearchText(stripFeaturedSuffix(parsed.queryTitle));
    const titleExact =
      fields.titleNorm === parsed.queryTitle ||
      fields.baseTitleNorm === parsed.queryTitle ||
      (fields.featStrippedTitleNorm.length > 0 &&
        (fields.featStrippedTitleNorm === parsed.queryTitle ||
          fields.featStrippedTitleNorm === queryTitleNoFeat));

    exactTitleMatched = titleExact;
    titleScore = titleExact
      ? 1
      : Math.max(
          tokenOverlap(parsed.queryTitle, fields.baseTitleNorm),
          tokenOverlap(parsed.queryTitle, fields.featStrippedTitleNorm),
          tokenOverlap(parsed.queryTitle, fields.titleNorm),
          tokenOverlap(parsed.queryTitle, fields.coreTitleNorm) * 0.9,
        );

    isExactArtistTitle = exactArtistMatched && exactTitleMatched && !versionMismatch && !hasNoise;
    artistExplicitMismatch = !exactArtistMatched && artistScore < 0.75;
  } else {
    const candArtist =
      fields.artistNorm && fields.artistNorm !== 'youtube' && fields.artistNorm !== 'youtube creator'
        ? fields.artistNorm
        : fields.embeddedArtistNorm || '';
    const candTitle = fields.baseTitleNorm || fields.titleNorm;
    const candTitleNoFeat = fields.featStrippedTitleNorm || candTitle;

    const artistInQuery =
      candArtist.length >= 2 && containsTokenSequence(parsed.normalizedQuery, candArtist);

    if (artistInQuery) {
      const remainingQuery = removeTokenSequence(parsed.normalizedQuery, candArtist);
      exactArtistMatched = true;
      artistScore = 1;

      if (remainingQuery.length > 0) {
        exactTitleMatched =
          candTitle === remainingQuery || candTitleNoFeat === remainingQuery;
        titleScore = exactTitleMatched
          ? 1
          : Math.max(
              tokenOverlap(remainingQuery, candTitle),
              tokenOverlap(remainingQuery, candTitleNoFeat),
              tokenOverlap(remainingQuery, fields.titleNorm),
              tokenOverlap(remainingQuery, fields.coreTitleNorm) * 0.9,
            );
        let matchedSeq = '';
        if (
          candTitle === remainingQuery ||
          (candTitle.length >= 2 && containsTokenSequence(remainingQuery, candTitle))
        ) {
          matchedSeq = candTitle;
        } else if (
          candTitleNoFeat === remainingQuery ||
          (candTitleNoFeat.length >= 2 && containsTokenSequence(remainingQuery, candTitleNoFeat))
        ) {
          matchedSeq = candTitleNoFeat;
        }
        const remAfterTitle = matchedSeq
          ? removeTokenSequence(remainingQuery, matchedSeq)
          : remainingQuery;
        isExactArtistTitle =
          exactTitleMatched &&
          remAfterTitle.length === 0 &&
          !versionMismatch &&
          !hasNoise;
      } else {
        // Artist-only query (e.g. "M83" or "Taylor Swift"): matched artist cleanly, no title constraint
        exactTitleMatched = false;
        titleScore = 0;
        isExactArtistTitle = false;
      }
    } else {
      const matchedFullTitleInQuery =
        candTitle.length >= 2 && containsTokenSequence(parsed.normalizedQuery, candTitle);
      const matchedNoFeatInQuery =
        candTitleNoFeat.length >= 2 && containsTokenSequence(parsed.normalizedQuery, candTitleNoFeat);
      const titleInQuery = matchedFullTitleInQuery || matchedNoFeatInQuery;

      const matchedTitleSeq = matchedFullTitleInQuery ? candTitle : candTitleNoFeat;
      const leftoverQuery = titleInQuery
        ? removeTokenSequence(parsed.normalizedQuery, matchedTitleSeq)
        : '';

      if (titleInQuery && leftoverQuery.length > 0) {
        const leftoverArtistOverlap = tokenOverlap(leftoverQuery, candArtist);
        artistScore = leftoverArtistOverlap;
        if (leftoverArtistOverlap < 0.75) {
          artistExplicitMismatch = true;
        } else {
          exactArtistMatched = leftoverArtistOverlap >= 0.99;
        }
      } else {
        artistScore = tokenOverlap(parsed.normalizedQuery, candArtist);
      }

      exactTitleMatched =
        candTitle === parsed.normalizedQuery ||
        candTitleNoFeat === parsed.normalizedQuery ||
        titleInQuery;
      titleScore =
        candTitle === parsed.normalizedQuery || candTitleNoFeat === parsed.normalizedQuery || titleInQuery
          ? 1
          : Math.max(
              tokenOverlap(parsed.normalizedQuery, fields.titleNorm),
              tokenOverlap(parsed.normalizedQuery, fields.coreTitleNorm) * 0.85,
            );

      isExactArtistTitle =
        exactArtistMatched && exactTitleMatched && !artistExplicitMismatch && !versionMismatch && !hasNoise;
    }
  }

  // Never leave a verification badge on wrong-artist, cover/karaoke, version-mismatch, noise, or unrelated results.
  const unrelatedNoArtist =
    !parsed.hasExplicitArtistTitle &&
    parsed.normalizedQuery.length > 0 &&
    titleScore < 0.8 &&
    !exactArtistMatched;

  const shouldShowOfficialCheckmark =
    rawVerified &&
    !hasNoise &&
    !isCoverOrKaraokePenalty &&
    !artistExplicitMismatch &&
    !unrelatedNoArtist &&
    !versionMismatch &&
    (parsed.hasExplicitArtistTitle ? titleScore >= 0.75 && artistScore >= 0.8 : titleScore >= 0.7);

  const isVerifiedExactYouTube =
    isYouTube &&
    isExactArtistTitle &&
    shouldShowOfficialCheckmark &&
    !versionMismatch;

  let priority: 1 | 2 | 3 | 4;
  if (isVerifiedExactYouTube) {
    priority = 1;
  } else if (isExactArtistTitle) {
    priority = 2;
  } else {
    const isSameArtistHighConf = parsed.hasExplicitArtistTitle
      ? exactArtistMatched && titleScore >= 0.8 && !hasNoise && !isCoverOrKaraokePenalty
      : (exactArtistMatched && titleScore >= 0.8 && !hasNoise && !isCoverOrKaraokePenalty) ||
        (exactTitleMatched &&
          !artistExplicitMismatch &&
          !versionMismatch &&
          !hasNoise &&
          !isCoverOrKaraokePenalty) ||
        (titleScore >= 0.85 &&
          artistScore >= 0.75 &&
          !artistExplicitMismatch &&
          !hasNoise &&
          !isCoverOrKaraokePenalty);

    priority = isSameArtistHighConf ? 3 : 4;
  }

  let score = titleScore * 55 + artistScore * 35;
  if (exactTitleMatched) {
    score += 20;
  } else if (titleScore > 0) {
    // Count extra candidate words that are neither in the query nor recognized version keywords.
    const queryTokenSet = new Set(
      (parsed.hasExplicitArtistTitle && parsed.queryTitle
        ? parsed.queryTitle
        : parsed.normalizedQuery
      )
        .split(' ')
        .filter(Boolean),
    );
    const nonVersionCandidate = stripVersionWords(fields.baseTitleNorm || fields.titleNorm);
    const extraWords = nonVersionCandidate
      .split(' ')
      .filter((tok) => Boolean(tok) && !queryTokenSet.has(tok)).length;
    score -= Math.min(90, extraWords * 22);
  }
  if (exactArtistMatched) score += 20;
  if (titleScore > 0 || artistScore > 0) {
    if (!versionMismatch) score += 18;
    else score -= 18;
  }
  if (shouldShowOfficialCheckmark) score += 12;
  if (hasNoise) score -= 45;
  if (isCoverOrKaraokePenalty) score -= 20;
  if (artistExplicitMismatch) score -= 35;
  if (typeof track.views === 'number' && track.views > 0) {
    score += Math.min(4, Math.log10(track.views + 1) * 0.5);
  }

  return {
    priority,
    score,
    isExactArtistTitle,
    isVerifiedExactYouTube,
    hasVersionMismatch: versionMismatch,
    shouldShowOfficialCheckmark,
  };
}

/**
 * Deterministically ranks playable tracks into the 4-tier priority hierarchy:
 * 1. Verified Exact YouTube Match
 * 2. Other Exact Matches
 * 3. High-Confidence Matches
 * 4. Fuzzy / Related Results
 * Preserves input order when priority and score are equal, and strips misleading verification flags
 * from wrong-artist/unrelated videos without fabricating new verification flags.
 */
export function rankSearchTracks(
  tracks: NormalizedTrack[],
  rawQuery: string,
): NormalizedTrack[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  if (!String(rawQuery || '').trim()) return tracks;

  const evaluated = tracks.map((track, index) => {
    const evalRes = evaluateSearchTrackMatch(track, rawQuery);
    const sanitizedTrack: NormalizedTrack =
      track.provider?.toLowerCase() === 'youtube' &&
      !evalRes.shouldShowOfficialCheckmark &&
      (track.isOfficialArtist || track.isVerified)
        ? {
            ...track,
            isOfficialArtist: false,
            isVerified: false,
          }
        : track;
    return {
      track: sanitizedTrack,
      evalRes,
      index,
    };
  });

  evaluated.sort((a, b) => {
    if (a.evalRes.priority !== b.evalRes.priority) {
      return a.evalRes.priority - b.evalRes.priority;
    }
    if (Math.abs(b.evalRes.score - a.evalRes.score) > 1e-6) {
      return b.evalRes.score - a.evalRes.score;
    }
    return a.index - b.index;
  });

  return evaluated.map((item) => item.track);
}
