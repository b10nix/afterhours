import { Injectable } from '@nestjs/common';
import { CanonicalTrack, CanonicalVersionType } from '../database/entities';

export interface ParsedTrackIdentity {
  baseTitle: string;
  normalizedTitle: string;
  primaryArtist: string;
  normalizedArtist: string;
  artists: string[];
  versionType: CanonicalVersionType;
  versionMarkers: string[];
  explicit: boolean | null;
}

export interface MatchEvaluationResult {
  shouldMerge: boolean;
  ambiguous: boolean;
  confidence: number;
  reason: string;
}

export interface MatchCandidateInput {
  title: string;
  artistName: string;
  artists?: string[];
  albumTitle?: string | null;
  durationMs?: number;
  isrc?: string | null;
  explicit?: boolean | null;
}

const DURATION_STRICT_TOLERANCE_MS = 3000;
const DURATION_ISRC_TOLERANCE_MS = 5000;

@Injectable()
export class TrackMatcherService {
  /**
   * Parses version markers and normalizes title & artist tokens conservatively.
   */
  public parseIdentity(input: {
    title: string;
    artistName: string;
    artists?: string[];
    explicit?: boolean | null;
  }): ParsedTrackIdentity {
    const rawTitle = (input.title || '').trim();
    const rawArtist = (input.artistName || 'Unknown Artist').trim() || 'Unknown Artist';

    const { versionType, markers, strippedTitle, detectedExplicit } =
      this.extractVersionMarkers(rawTitle);

    const normalizedTitle = this.normalizeText(strippedTitle || rawTitle);
    const artistList = this.parseArtists(rawArtist, input.artists);
    const primaryArtist = artistList[0] || 'Unknown Artist';
    const normalizedArtist = this.normalizeArtistToken(primaryArtist);

    return {
      baseTitle: (strippedTitle || rawTitle).trim() || 'Unknown Title',
      normalizedTitle,
      primaryArtist,
      normalizedArtist,
      artists: artistList,
      versionType,
      versionMarkers: markers,
      explicit: input.explicit ?? detectedExplicit,
    };
  }

  public extractVersionMarkers(title: string): {
    versionType: CanonicalVersionType;
    markers: string[];
    strippedTitle: string;
    detectedExplicit: boolean | null;
  } {
    const markers: string[] = [];
    let detectedExplicit: boolean | null = null;
    let working = title;

    const rules: Array<{
      pattern: RegExp;
      type: CanonicalVersionType;
      label: string;
    }> = [
      { pattern: /\b(karaoke)\b/i, type: CanonicalVersionType.Karaoke, label: 'karaoke' },
      { pattern: /\b(instrumental)\b/i, type: CanonicalVersionType.Instrumental, label: 'instrumental' },
      { pattern: /\b(acoustic)\b/i, type: CanonicalVersionType.Acoustic, label: 'acoustic' },
      { pattern: /\b(sped[\s-]*up|speed[\s-]*up|nightcore)\b/i, type: CanonicalVersionType.SpedUp, label: 'sped_up' },
      { pattern: /\b(slowed(?:\s*(?:\+|and)\s*reverb|\s+reverb)?|chopped\s*(?:and|&)\s*screwed)\b/i, type: CanonicalVersionType.Slowed, label: 'slowed' },
      { pattern: /\b(live(\s+at|\s+from|\s+in|\s+version|\s+session)?)\b/i, type: CanonicalVersionType.Live, label: 'live' },
      { pattern: /\b(remix|rework|vip|bootleg|flip)\b/i, type: CanonicalVersionType.Remix, label: 'remix' },
      { pattern: /\b(remaster(?:ed)?(?:\s+\d{4})?)\b/i, type: CanonicalVersionType.Remastered, label: 'remastered' },
      { pattern: /\b(radio\s+edit)\b/i, type: CanonicalVersionType.RadioEdit, label: 'radio_edit' },
      { pattern: /\b(extended(?:\s+mix|\s+version)?)\b/i, type: CanonicalVersionType.Extended, label: 'extended' },
      { pattern: /\b(demo)\b/i, type: CanonicalVersionType.Demo, label: 'demo' },
      { pattern: /\b(cover)\b/i, type: CanonicalVersionType.Cover, label: 'cover' },
      { pattern: /\b(clean(?:\s+version)?)\b/i, type: CanonicalVersionType.Clean, label: 'clean' },
      { pattern: /\b(explicit(?:\s+version)?)\b/i, type: CanonicalVersionType.Explicit, label: 'explicit' },
    ];

    let versionType: CanonicalVersionType = CanonicalVersionType.Original;

    // Inspect bracketed/parenthetical/dash suffixes first for clean version markers
    const suffixChunks: string[] = [];
    working = working.replace(/[\(\[]\s*([^\)\]]+?)\s*[\)\]]/g, (full, inner: string) => {
      const lower = inner.toLowerCase();
      const matched = rules.some((r) => r.pattern.test(lower));
      const isNoise = /^(official\s+(audio|video|lyric\s+video|music\s+video|visualizer)|hd|hq|4k|lyrics?|audio)$/i.test(
        inner.trim(),
      );
      if (matched) {
        suffixChunks.push(inner.trim());
        return ' ';
      }
      if (isNoise) {
        return ' ';
      }
      return full;
    });

    const dashSplit = working.split(/\s+-\s+/);
    if (dashSplit.length > 1) {
      const tail = dashSplit[dashSplit.length - 1].trim();
      if (rules.some((r) => r.pattern.test(tail))) {
        suffixChunks.push(tail);
        working = dashSplit.slice(0, -1).join(' - ');
      }
    }

    const inspectTarget = `${suffixChunks.join(' ')} ${title}`;
    for (const rule of rules) {
      const match = rule.pattern.exec(inspectTarget);
      if (match) {
        if (versionType === CanonicalVersionType.Original) {
          versionType = rule.type;
        }
        markers.push(match[0].toLowerCase().trim());
        if (rule.type === CanonicalVersionType.Explicit) detectedExplicit = true;
        if (rule.type === CanonicalVersionType.Clean) detectedExplicit = false;
      }
    }

    // Deduplicate markers deterministically
    const uniqueMarkers = Array.from(new Set(markers)).sort();
    return {
      versionType,
      markers: uniqueMarkers,
      strippedTitle: working.replace(/\s+/g, ' ').trim(),
      detectedExplicit,
    };
  }

  public normalizeText(input: string): string {
    return (input || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s*(feat\.?|ft\.?|featuring)\s+[^\(\)\[\]-]+/gi, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  public normalizeArtistToken(artist: string): string {
    return this.normalizeText(artist).replace(/^the\s+/i, '').trim();
  }

  public parseArtists(primaryRaw: string, extra?: string[]): string[] {
    const rawParts = [
      ...(extra || []),
      ...primaryRaw.split(/\s*(?:,|&|\bx\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i),
    ];
    const clean = rawParts.map((s) => s.trim()).filter(Boolean);
    return Array.from(new Set(clean));
  }

  /**
   * Conservative match evaluation between an incoming provider track and an existing CanonicalTrack.
   * Never merges across version mismatches or by title alone.
   */
  public evaluateMatch(
    candidateInput: MatchCandidateInput,
    existing: CanonicalTrack,
  ): MatchEvaluationResult {
    const candidate = this.parseIdentity(candidateInput);

    // 1. Strict version guard: never merge different recording versions
    const existingVersion = existing.versionType || CanonicalVersionType.Original;
    if (candidate.versionType !== existingVersion) {
      return {
        shouldMerge: false,
        ambiguous: false,
        confidence: 0.0,
        reason: `version_mismatch:${candidate.versionType}!=${existingVersion}`,
      };
    }

    // Explicit vs clean guard
    if (
      candidate.explicit !== null &&
      existing.explicit !== null &&
      candidate.explicit !== existing.explicit
    ) {
      return {
        shouldMerge: false,
        ambiguous: false,
        confidence: 0.0,
        reason: 'explicit_clean_mismatch',
      };
    }

    // If both carry version markers (e.g. two different remixes), ensure markers overlap
    if (
      candidate.versionType !== CanonicalVersionType.Original &&
      candidate.versionMarkers.length > 0 &&
      Array.isArray(existing.versionMarkers) &&
      existing.versionMarkers.length > 0
    ) {
      const candSet = new Set(candidate.versionMarkers);
      const hasOverlap = existing.versionMarkers.some((m) => candSet.has(m));
      if (!hasOverlap) {
        return {
          shouldMerge: false,
          ambiguous: false,
          confidence: 0.1,
          reason: 'version_marker_qualifier_mismatch',
        };
      }
    }

    const candDuration = Math.max(0, candidateInput.durationMs || 0);
    const existDuration = Math.max(0, existing.durationMs || 0);
    const durationDelta =
      candDuration > 0 && existDuration > 0 ? Math.abs(candDuration - existDuration) : null;

    // 2. ISRC exact match (subject to version guard above and reasonable duration tolerance)
    if (
      candidateInput.isrc &&
      existing.isrc &&
      candidateInput.isrc.trim().toUpperCase() === existing.isrc.trim().toUpperCase()
    ) {
      if (durationDelta !== null && durationDelta > DURATION_ISRC_TOLERANCE_MS) {
        return {
          shouldMerge: false,
          ambiguous: true,
          confidence: 0.65,
          reason: `isrc_match_duration_ambiguous:${durationDelta}ms`,
        };
      }
      return {
        shouldMerge: true,
        ambiguous: false,
        confidence: 0.98,
        reason: 'isrc_exact_match',
      };
    }

    // 3. Title + Artist must both match (NEVER merge on title alone)
    if (!candidate.normalizedTitle || candidate.normalizedTitle !== existing.normalizedTitle) {
      return {
        shouldMerge: false,
        ambiguous: false,
        confidence: 0.0,
        reason: 'title_mismatch',
      };
    }

    const artistMatch =
      Boolean(candidate.normalizedArtist) &&
      (candidate.normalizedArtist === existing.normalizedArtist ||
        (Array.isArray(existing.artists) &&
          existing.artists.some(
            (a) => this.normalizeArtistToken(a) === candidate.normalizedArtist,
          )));

    if (!artistMatch) {
      return {
        shouldMerge: false,
        ambiguous: false,
        confidence: 0.2,
        reason: 'artist_mismatch_never_merge_title_only',
      };
    }

    // 4. Duration check for same-title + same-artist
    if (durationDelta !== null && durationDelta > DURATION_STRICT_TOLERANCE_MS) {
      return {
        shouldMerge: false,
        ambiguous: true,
        confidence: 0.55,
        reason: `duration_tolerance_exceeded:${durationDelta}ms`,
      };
    }

    // If neither duration is known, mark ambiguous unless album also matches identically
    if (candDuration === 0 && existDuration === 0) {
      const sameAlbum =
        candidateInput.albumTitle &&
        existing.albumTitle &&
        this.normalizeText(candidateInput.albumTitle) === this.normalizeText(existing.albumTitle);
      if (!sameAlbum) {
        return {
          shouldMerge: false,
          ambiguous: true,
          confidence: 0.65,
          reason: 'missing_duration_ambiguous',
        };
      }
    }

    return {
      shouldMerge: true,
      ambiguous: false,
      confidence: durationDelta !== null ? 0.94 : 0.88,
      reason:
        durationDelta !== null
          ? 'normalized_title_artist_duration_match'
          : 'normalized_title_artist_album_match',
    };
  }
}
