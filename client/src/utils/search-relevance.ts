import type { ExternalTrackDto } from '../types/api.types';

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

export function isPreviewOnlyClientTrack(
  track:
    | {
        provider?: string | null;
        preferredProvider?: string | null;
        isPreviewOnly?: boolean | null;
        isPlayable?: boolean | null;
        hasFullTrackPlayback?: boolean | null;
        hasPreviewOnlyPlayback?: boolean | null;
        playbackCapabilities?: { streamType?: string } | null;
        streamType?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!track) return true;
  if (track.isPreviewOnly === true) return true;
  if (track.hasFullTrackPlayback === false) return true;
  if (track.hasPreviewOnlyPlayback === true && track.hasFullTrackPlayback !== true) return true;
  if (track.playbackCapabilities?.streamType === 'none') return true;
  const provider = (track.preferredProvider || track.provider || '').toLowerCase().trim();
  if (track.isPlayable === false && !track.preferredProvider) {
    return true;
  }
  if (track.streamType === 'none') return true;
  if (provider === 'deezer' && track.isPreviewOnly !== false) {
    return true;
  }
  return false;
}

export function normalizeClientSearchText(raw: string | null | undefined): string {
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

export function extractClientVersionModifiers(raw: string | null | undefined): Set<string> {
  const cleaned = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(PRESENTATION_SUFFIX_RE, ' ')
    .toLowerCase();

  const found = new Set<string>();
  for (const rule of VERSION_RULES) {
    if (rule.re.test(cleaned)) found.add(rule.key);
  }
  const remasterMatch = cleaned.match(REMASTER_RE);
  if (remasterMatch) {
    found.add('remastered');
    const yearMatch = remasterMatch[1].match(/\b(19|20)\d{2}\b/);
    if (yearMatch) found.add(`remaster:${yearMatch[0]}`);
  }
  return found;
}

function splitArtistTitle(raw: string): { artist: string; title: string } | null {
  const trimmed = String(raw || '').replace(/[\u2013\u2014]/g, '-').trim();
  const dashIdx = trimmed.indexOf(' - ');
  if (dashIdx > 0) {
    const artist = normalizeClientSearchText(trimmed.slice(0, dashIdx));
    const title = normalizeClientSearchText(trimmed.slice(dashIdx + 3));
    if (artist && title) return { artist, title };
  }
  const byMatch = trimmed.match(/^(.+?)\s+\bby\b\s+(.+)$/i);
  if (byMatch) {
    const title = normalizeClientSearchText(byMatch[1]);
    const artist = normalizeClientSearchText(byMatch[2]);
    if (artist && title) return { artist, title };
  }
  return null;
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

export interface ClientTrackMatchEvaluation {
  priority: 1 | 2 | 3 | 4;
  score: number;
  isExactArtistTitle: boolean;
  isVerifiedExactYouTube: boolean;
  shouldShowOfficialCheckmark: boolean;
}

export function evaluateClientTrackMatch(
  track: ExternalTrackDto,
  rawQuery: string,
): ClientTrackMatchEvaluation {
  const queryNorm = normalizeClientSearchText(rawQuery);
  const queryMods = extractClientVersionModifiers(rawQuery);
  const queryPair = splitArtistTitle(rawQuery);

  const rawTitle = String(track.title || '');
  const cleanChannelArtist = String(track.artistName || '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .trim();
  const artistNorm = normalizeClientSearchText(cleanChannelArtist);
  const titleNorm = normalizeClientSearchText(rawTitle);
  const embPair = splitArtistTitle(rawTitle);
  const baseTitleNorm = embPair?.title || titleNorm;
  const rawBaseTitle = (() => {
    if (!embPair) return rawTitle;
    const idx = rawTitle.replace(/[\u2013\u2014]/g, '-').indexOf(' - ');
    return idx > 0 ? rawTitle.slice(idx + 3).trim() : rawTitle;
  })();
  const featStrippedTitleNorm = normalizeClientSearchText(stripFeaturedSuffix(rawBaseTitle)) || baseTitleNorm;
  const coreTitleNorm = stripVersionWords(featStrippedTitleNorm || baseTitleNorm || titleNorm);
  const candMods = extractClientVersionModifiers(rawTitle);

  let versionMismatch = false;
  for (const m of candMods) {
    if (!queryMods.has(m)) versionMismatch = true;
  }
  for (const m of queryMods) {
    if (!candMods.has(m)) versionMismatch = true;
  }

  const rawVerified = Boolean(track.isOfficialArtist || track.isVerified);
  const hasNoise = !NON_SONG_NOISE_RE.test(rawQuery) && NON_SONG_NOISE_RE.test(rawTitle);
  const isCoverOrKaraokePenalty =
    (candMods.has('cover') && !queryMods.has('cover')) ||
    (candMods.has('karaoke') && !queryMods.has('karaoke'));

  let isExactArtistTitle = false;
  let titleScore = 0;
  let artistScore = 0;
  let exactArtistMatched = false;
  let exactTitleMatched = false;
  let artistExplicitMismatch = false;

  if (queryPair) {
    const channelCompact = artistNorm.replace(/\s+/g, '');
    const targetCompact = queryPair.artist.replace(/\s+/g, '');
    exactArtistMatched =
      artistNorm === queryPair.artist ||
      (targetCompact.length >= 4 &&
        (channelCompact === targetCompact ||
          channelCompact === `${targetCompact}official` ||
          channelCompact === `${targetCompact}music`)) ||
      Boolean(
        embPair &&
          embPair.artist === queryPair.artist &&
          (!artistNorm ||
            artistNorm === 'youtube' ||
            artistNorm === 'youtube creator' ||
            channelCompact.includes(targetCompact)),
      );
    artistScore = exactArtistMatched
      ? 1
      : Math.max(
          tokenOverlap(queryPair.artist, artistNorm),
          embPair ? tokenOverlap(queryPair.artist, embPair.artist) : 0,
        );
    const queryTitleNoFeat = normalizeClientSearchText(stripFeaturedSuffix(queryPair.title));
    exactTitleMatched =
      titleNorm === queryPair.title ||
      baseTitleNorm === queryPair.title ||
      (featStrippedTitleNorm.length > 0 &&
        (featStrippedTitleNorm === queryPair.title ||
          featStrippedTitleNorm === queryTitleNoFeat));
    titleScore = exactTitleMatched
      ? 1
      : Math.max(
          tokenOverlap(queryPair.title, baseTitleNorm),
          tokenOverlap(queryPair.title, featStrippedTitleNorm),
          tokenOverlap(queryPair.title, titleNorm),
          tokenOverlap(queryPair.title, coreTitleNorm) * 0.9,
        );
    isExactArtistTitle = exactArtistMatched && exactTitleMatched && !versionMismatch && !hasNoise;
    artistExplicitMismatch = !exactArtistMatched && artistScore < 0.75;
  } else {
    const candArtist =
      artistNorm && artistNorm !== 'youtube' && artistNorm !== 'youtube creator'
        ? artistNorm
        : embPair?.artist || '';
    const candTitle = baseTitleNorm || titleNorm;
    const candTitleNoFeat = featStrippedTitleNorm || candTitle;

    const artistInQuery = candArtist.length >= 2 && containsTokenSequence(queryNorm, candArtist);

    if (artistInQuery) {
      const remainingQuery = removeTokenSequence(queryNorm, candArtist);
      exactArtistMatched = true;
      artistScore = 1;

      if (remainingQuery.length > 0) {
        exactTitleMatched = candTitle === remainingQuery || candTitleNoFeat === remainingQuery;
        titleScore = exactTitleMatched
          ? 1
          : Math.max(
              tokenOverlap(remainingQuery, candTitle),
              tokenOverlap(remainingQuery, candTitleNoFeat),
              tokenOverlap(remainingQuery, titleNorm),
              tokenOverlap(remainingQuery, coreTitleNorm) * 0.9,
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
        exactTitleMatched = false;
        titleScore = 0;
        isExactArtistTitle = false;
      }
    } else {
      const matchedFullTitleInQuery = candTitle.length >= 2 && containsTokenSequence(queryNorm, candTitle);
      const matchedNoFeatInQuery =
        candTitleNoFeat.length >= 2 && containsTokenSequence(queryNorm, candTitleNoFeat);
      const titleInQuery = matchedFullTitleInQuery || matchedNoFeatInQuery;

      const matchedTitleSeq = matchedFullTitleInQuery ? candTitle : candTitleNoFeat;
      const leftoverQuery = titleInQuery ? removeTokenSequence(queryNorm, matchedTitleSeq) : '';

      if (titleInQuery && leftoverQuery.length > 0) {
        const leftoverArtistOverlap = tokenOverlap(leftoverQuery, candArtist);
        artistScore = leftoverArtistOverlap;
        if (leftoverArtistOverlap < 0.75) {
          artistExplicitMismatch = true;
        } else {
          exactArtistMatched = leftoverArtistOverlap >= 0.99;
        }
      } else {
        artistScore = tokenOverlap(queryNorm, candArtist);
      }

      exactTitleMatched =
        candTitle === queryNorm || candTitleNoFeat === queryNorm || titleInQuery;
      titleScore =
        candTitle === queryNorm || candTitleNoFeat === queryNorm || titleInQuery
          ? 1
          : Math.max(
              tokenOverlap(queryNorm, titleNorm),
              tokenOverlap(queryNorm, coreTitleNorm) * 0.85,
            );

      isExactArtistTitle =
        exactArtistMatched && exactTitleMatched && !artistExplicitMismatch && !versionMismatch && !hasNoise;
    }
  }

  const unrelatedNoArtist = !queryPair && queryNorm.length > 0 && titleScore < 0.8 && !exactArtistMatched;

  const shouldShowOfficialCheckmark =
    rawVerified &&
    !hasNoise &&
    !isCoverOrKaraokePenalty &&
    !artistExplicitMismatch &&
    !unrelatedNoArtist &&
    !versionMismatch &&
    (queryPair ? titleScore >= 0.75 && artistScore >= 0.8 : titleScore >= 0.7);

  const isYouTube = (track.provider || '').toLowerCase() === 'youtube';
  const isVerifiedExactYouTube =
    isYouTube && isExactArtistTitle && shouldShowOfficialCheckmark && !versionMismatch;

  let priority: 1 | 2 | 3 | 4;
  if (isVerifiedExactYouTube) {
    priority = 1;
  } else if (isExactArtistTitle) {
    priority = 2;
  } else {
    const isSameArtistHighConf = queryPair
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
    const queryTokenSet = new Set(
      (queryPair ? queryPair.title : queryNorm).split(' ').filter(Boolean),
    );
    const nonVersionCandidate = stripVersionWords(baseTitleNorm || titleNorm);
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

  return {
    priority,
    score,
    isExactArtistTitle,
    isVerifiedExactYouTube,
    shouldShowOfficialCheckmark,
  };
}

/**
 * Elevates verified exact YouTube matches (Tier 1) and other exact matches (Tier 2)
 * while preserving the caller's pre-arranged order among non-exact items when equal.
 */
export function rankClientMergedExternalTracks(
  tracks: ExternalTrackDto[],
  rawQuery: string,
): ExternalTrackDto[] {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const visible = tracks.filter((t) => !isPreviewOnlyClientTrack(t));
  if (!String(rawQuery || '').trim()) return visible;

  const evaluated = visible.map((track, idx) => {
    const evalRes = evaluateClientTrackMatch(track, rawQuery);
    const sanitized =
      track.provider?.toLowerCase() === 'youtube' &&
      !evalRes.shouldShowOfficialCheckmark &&
      (track.isOfficialArtist || track.isVerified)
        ? { ...track, isOfficialArtist: false, isVerified: false }
        : track;
    return { track: sanitized, evalRes, idx };
  });

  evaluated.sort((a, b) => {
    if (a.evalRes.priority !== b.evalRes.priority) {
      return a.evalRes.priority - b.evalRes.priority;
    }
    if (Math.abs(b.evalRes.score - a.evalRes.score) > 1e-6) {
      return b.evalRes.score - a.evalRes.score;
    }
    return a.idx - b.idx;
  });

  return evaluated.map((x) => x.track);
}
