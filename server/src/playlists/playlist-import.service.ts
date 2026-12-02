import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  Playlist,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import { YouTubeProvider } from '../providers/adapters/youtube.provider';
import { PlaylistsService } from './playlists.service';

export type M3uMatchStatus =
  | 'exact_match'
  | 'strong_match'
  | 'needs_review'
  | 'unmatched'
  | 'unavailable';

export interface ParsedM3uEntry {
  position: number;
  rawLine: string;
  rawLocation: string;
  displayTitle: string;
  artist: string | null;
  title: string;
  durationSec: number | null;
  sourceType: 'youtube' | 'afterhours_track' | 'local_path' | 'remote_url' | 'unknown';
  recognizedProvider: string | null;
  recognizedExternalId: string | null;
  recognizedTrackId: string | null;
  isDuplicate: boolean;
  errorReason?: string | null;
}

export interface M3uMatchCandidate {
  trackId: string | null;
  title: string;
  artistName: string;
  albumTitle: string | null;
  durationMs: number;
  coverUrl: string | null;
  provider: string;
  externalId: string | null;
  score: number;
  matchReason: string;
}

export interface M3uPreviewEntry {
  position: number;
  displayTitle: string;
  artist: string | null;
  title: string;
  durationSec: number | null;
  isDuplicate: boolean;
  status: M3uMatchStatus;
  confidence: number;
  selectedTrackId: string | null;
  selectedCandidate: M3uMatchCandidate | null;
  candidates: M3uMatchCandidate[];
  reason: string;
}

export interface M3uImportPreviewDto {
  filename: string;
  detectedTitle: string | null;
  totalEntries: number;
  entries: M3uPreviewEntry[];
}

export interface ConfirmM3uImportEntryInput {
  position: number;
  trackId?: string | null;
  provider?: string | null;
  externalId?: string | null;
  title?: string;
  artistName?: string | null;
  durationMs?: number;
  coverUrl?: string | null;
  exclude?: boolean;
}

const MAX_M3U_CHARS = 1024 * 1024; // 1 MB plain-text playlist limit
const VERSION_QUALIFIERS = [
  'live',
  'remix',
  'acoustic',
  'instrumental',
  'cover',
  'sped up',
  'slowed',
  'remastered',
  'remaster',
];

function extractVersionTokens(text: string): Set<string> {
  const lower = (text || '').toLowerCase();
  const found = new Set<string>();
  for (const q of VERSION_QUALIFIERS) {
    const re = new RegExp(`\\b${q.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(lower)) {
      found.add(q === 'remaster' ? 'remastered' : q);
    }
  }
  return found;
}

function safeDecodePercent(raw: string): string {
  if (!raw || !raw.includes('%')) return raw || '';
  // Single-pass decode of valid %XX byte sequences only; never double-decodes (%2520 -> %20)
  // and never throws URIError on malformed sequences like %ZZ, %E0%A4%A, or %%%.
  return raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq);
    } catch {
      return seq.replace(/%[0-9A-Fa-f]{2}/g, (single) => {
        const code = parseInt(single.slice(1), 16);
        if (code >= 0x20 && code <= 0x7e) {
          return String.fromCharCode(code);
        }
        return ' ';
      });
    }
  });
}

function cleanPercentNoise(raw: string): string {
  return (raw || '')
    .replace(/%{2,}/g, ' ')
    .replace(/(?<=[\p{L}\p{N}])%(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDisplayLabel(raw: string, stripExtension = true): string {
  let out = safeDecodePercent(raw || '');
  if (stripExtension) {
    out = out.replace(/\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|alac|aiff|webm|mp4)$/i, '');
  }
  out = out.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return out;
}

function normalizeText(raw: string): string {
  return cleanPercentNoise(safeDecodePercent(raw || ''))
    .toLowerCase()
    .replace(/[\(\)\[\]\{\}]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccard(a: string, b: string): number {
  const setA = new Set(normalizeText(a).split(' ').filter(Boolean));
  const setB = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractYouTubeVideoId(location: string): string | null {
  const trimmed = (location || '').trim();
  const ytWatch = trimmed.match(/(?:youtube\.com\/watch\?[^\s]*v=|music\.youtube\.com\/watch\?[^\s]*v=)([A-Za-z0-9_-]{11})/);
  if (ytWatch) return ytWatch[1];
  const ytShort = trimmed.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (ytShort) return ytShort[1];
  const ytUri = trimmed.match(/^youtube:([A-Za-z0-9_-]{11})$/i);
  if (ytUri) return ytUri[1];
  return null;
}

function extractAfterhoursTrackId(location: string): string | null {
  const trimmed = (location || '').trim();
  const match = trimmed.match(
    /(?:afterhours:track:|\/tracks\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  return match ? match[1] : null;
}

function splitArtistAndTitle(display: string): { artist: string | null; title: string; cleanDisplay: string } {
  const normalized = normalizeDisplayLabel(display, true);
  const spacedDashMatch = normalized.match(/\s+[-–—]\s+/);
  if (spacedDashMatch && spacedDashMatch.index !== undefined && spacedDashMatch.index > 0) {
    const artist = cleanPercentNoise(normalized.slice(0, spacedDashMatch.index));
    const title = cleanPercentNoise(
      normalized.slice(spacedDashMatch.index + spacedDashMatch[0].length),
    );
    if (artist && title) {
      return { artist, title, cleanDisplay: `${artist} - ${title}` };
    }
  }

  // Fallback for filenames using repeated percent signs as separator (e.g. "Song Name %%% Artist")
  const percentSepMatch = normalized.match(/\s+%{2,}\s+/);
  if (percentSepMatch && percentSepMatch.index !== undefined && percentSepMatch.index > 0) {
    const left = cleanPercentNoise(normalized.slice(0, percentSepMatch.index));
    const right = cleanPercentNoise(
      normalized.slice(percentSepMatch.index + percentSepMatch[0].length),
    );
    if (left && right) {
      return { artist: left, title: right, cleanDisplay: `${left} - ${right}` };
    }
  }

  const cleaned = cleanPercentNoise(normalized);
  return { artist: null, title: cleaned, cleanDisplay: cleaned };
}

@Injectable()
export class PlaylistImportService {
  private readonly logger = new Logger(PlaylistImportService.name);

  constructor(
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    private readonly playlistsService: PlaylistsService,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
  ) {}

  public parseM3uContent(
    rawContent: string,
  ): { detectedTitle: string | null; entries: ParsedM3uEntry[] } {
    if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
      throw new BadRequestException('Playlist file is empty.');
    }
    if (rawContent.length > MAX_M3U_CHARS) {
      throw new BadRequestException('Playlist file exceeds 1 MB text limit.');
    }

    // Strip UTF-8 BOM and normalize line endings
    const normalized = rawContent
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');

    // Reject HLS streaming manifests explicitly
    if (
      /#EXT-X-TARGETDURATION/i.test(normalized) ||
      /#EXT-X-STREAM-INF/i.test(normalized) ||
      /#EXT-X-MEDIA-SEQUENCE/i.test(normalized)
    ) {
      throw new BadRequestException(
        'HLS streaming manifests are not supported. Upload a track-list M3U or M3U8 playlist.',
      );
    }

    const lines = normalized.split('\n');
    let detectedTitle: string | null = null;
    let pendingExtInf: { durationSec: number | null; displayTitle: string } | null = null;
    const entries: ParsedM3uEntry[] = [];
    const seenKeys = new Set<string>();

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      if (line.toUpperCase().startsWith('#EXTM3U')) {
        continue;
      }

      if (line.toUpperCase().startsWith('#PLAYLIST:')) {
        const titleVal = line.slice('#PLAYLIST:'.length).trim();
        if (titleVal) detectedTitle = titleVal;
        continue;
      }

      if (line.toUpperCase().startsWith('#EXTINF:')) {
        const body = line.slice('#EXTINF:'.length);
        const commaIdx = body.indexOf(',');
        const durRaw = commaIdx >= 0 ? body.slice(0, commaIdx).trim() : body.trim();
        const durNum = parseInt(durRaw, 10);
        const durationSec = Number.isFinite(durNum) && durNum > 0 ? durNum : null;
        const displayTitle = commaIdx >= 0 ? body.slice(commaIdx + 1).trim() : '';
        pendingExtInf = { durationSec, displayTitle };
        continue;
      }

      // Skip any other comments
      if (line.startsWith('#')) {
        continue;
      }

      // Location line
      const ytId = extractYouTubeVideoId(line);
      const ahTrackId = extractAfterhoursTrackId(line);
      let sourceType: ParsedM3uEntry['sourceType'] = 'unknown';
      let recognizedProvider: string | null = null;
      let recognizedExternalId: string | null = null;
      let recognizedTrackId: string | null = null;
      let errorReason: string | null = null;

      if (ytId) {
        sourceType = 'youtube';
        recognizedProvider = 'youtube';
        recognizedExternalId = ytId;
      } else if (ahTrackId) {
        sourceType = 'afterhours_track';
        recognizedTrackId = ahTrackId;
      } else if (/^https?:\/\//i.test(line)) {
        sourceType = 'remote_url';
        errorReason = 'Arbitrary remote URLs are not fetched for security reasons.';
      } else {
        // Local/relative file path — NEVER read from server disk! Use basename only for display fallback.
        sourceType = 'local_path';
      }

      let rawDisplayTitle = pendingExtInf?.displayTitle || '';
      if (!rawDisplayTitle) {
        if (sourceType === 'local_path') {
          const base = line.split(/[/\\]/).pop() || line;
          rawDisplayTitle = base;
        } else {
          rawDisplayTitle = line;
        }
      }

      const { artist, title, cleanDisplay } = splitArtistAndTitle(rawDisplayTitle);
      const displayTitle = cleanDisplay;
      const dedupeKey = recognizedExternalId
        ? `yt:${recognizedExternalId}`
        : recognizedTrackId
          ? `tr:${recognizedTrackId}`
          : `${normalizeText(artist || '')}|${normalizeText(title)}`;
      const isDuplicate = dedupeKey.length > 1 && seenKeys.has(dedupeKey);
      if (dedupeKey.length > 1) {
        seenKeys.add(dedupeKey);
      }

      entries.push({
        position: entries.length,
        rawLine: line,
        rawLocation: line,
        displayTitle: displayTitle || `Track ${entries.length + 1}`,
        artist,
        title: title || displayTitle || `Track ${entries.length + 1}`,
        durationSec: pendingExtInf?.durationSec ?? null,
        sourceType,
        recognizedProvider,
        recognizedExternalId,
        recognizedTrackId,
        isDuplicate,
        errorReason,
      });

      pendingExtInf = null;
    }

    if (entries.length === 0) {
      throw new BadRequestException('No playlist entries found in the uploaded M3U/M3U8 file.');
    }

    return { detectedTitle, entries };
  }

  public async previewM3uImport(payload: {
    content: string;
    filename?: string;
  }): Promise<M3uImportPreviewDto> {
    const filename = (payload.filename || 'playlist.m3u8').trim();
    const { detectedTitle, entries } = this.parseM3uContent(payload.content);

    // Load catalog tracks with active sources for deterministic matching (bounded)
    const catalogTracks = await this.trackRepo.find({
      relations: ['sources'],
      take: 500,
      order: { createdAt: 'DESC' },
    });

    const previewEntries: M3uPreviewEntry[] = [];
    for (const entry of entries) {
      const matched = await this.matchEntry(entry, catalogTracks);
      previewEntries.push(matched);
    }

    return {
      filename,
      detectedTitle,
      totalEntries: previewEntries.length,
      entries: previewEntries,
    };
  }

  private async matchEntry(
    entry: ParsedM3uEntry,
    catalogTracks: Track[],
  ): Promise<M3uPreviewEntry> {
    if (entry.sourceType === 'remote_url') {
      return {
        position: entry.position,
        displayTitle: entry.displayTitle,
        artist: entry.artist,
        title: entry.title,
        durationSec: entry.durationSec,
        isDuplicate: entry.isDuplicate,
        status: 'unavailable',
        confidence: 0,
        selectedTrackId: null,
        selectedCandidate: null,
        candidates: [],
        reason: entry.errorReason || 'Arbitrary remote URLs are not supported.',
      };
    }

    // Priority 1: Exact recognized Afterhours Track ID or YouTube externalId
    if (entry.recognizedTrackId) {
      const exactTrack =
        catalogTracks.find((t) => t.id === entry.recognizedTrackId) ||
        (await this.trackRepo.findOne({ where: { id: entry.recognizedTrackId } }));
      if (exactTrack) {
        const cand = this.toCandidate(exactTrack, 'catalog', null, 1.0, 'Exact catalog track ID');
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'exact_match',
          confidence: 1.0,
          selectedTrackId: exactTrack.id,
          selectedCandidate: cand,
          candidates: [cand],
          reason: 'Matched exact canonical track ID.',
        };
      }
    }

    if (entry.recognizedProvider === 'youtube' && entry.recognizedExternalId) {
      const sourceMatch = await this.trackSourceRepo.findOne({
        where: {
          provider: 'youtube',
          externalId: entry.recognizedExternalId,
        },
        relations: ['track'],
      });
      if (sourceMatch?.track) {
        const cand = this.toCandidate(
          sourceMatch.track,
          'youtube',
          entry.recognizedExternalId,
          1.0,
          'Exact YouTube source ID in catalog',
        );
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'exact_match',
          confidence: 1.0,
          selectedTrackId: sourceMatch.track.id,
          selectedCandidate: cand,
          candidates: [cand],
          reason: 'Matched exact YouTube source in catalog.',
        };
      }
    }

    // Priority 2 & 3: Catalog Artist + Title matching (never title-only, preserves version qualifiers)
    // Supports both "Artist - Song" and "Song - Artist" orientations when both sides match confidently.
    const entryTitleNorm = normalizeText(entry.title);
    const entryArtistNorm = normalizeText(entry.artist || '');
    const entryTitleVersions = extractVersionTokens(entry.title);
    const entryArtistVersions = extractVersionTokens(entry.artist || '');

    const scoredCatalog: M3uMatchCandidate[] = [];
    if (entryArtistNorm && entryTitleNorm) {
      for (const track of catalogTracks) {
        const trackTitleNorm = normalizeText(track.title);
        const trackArtistNorm = normalizeText(track.artistName || '');
        if (!trackArtistNorm) continue;

        const trackVersions = extractVersionTokens(track.title);
        let bestScore = 0;
        let bestReason = '';

        // Orientation A: Artist - Song
        const artistSim = tokenJaccard(entryArtistNorm, trackArtistNorm);
        const titleSim = tokenJaccard(entryTitleNorm, trackTitleNorm);
        const directVersionsMatch =
          entryTitleVersions.size === trackVersions.size &&
          Array.from(entryTitleVersions).every((v) => trackVersions.has(v));
        if (artistSim >= 0.5 && titleSim >= 0.5 && directVersionsMatch) {
          const directScore = Number((artistSim * 0.45 + titleSim * 0.55).toFixed(2));
          if (directScore >= 0.72) {
            bestScore = directScore;
            bestReason = directScore >= 0.95 ? 'Exact Artist + Title match' : 'Strong Artist + Title match';
          }
        }

        // Orientation B: Song - Artist (only when both artist & title match with high confidence)
        const swappedArtistSim = tokenJaccard(entryTitleNorm, trackArtistNorm);
        const swappedTitleSim = tokenJaccard(entryArtistNorm, trackTitleNorm);
        const swappedVersionsMatch =
          entryArtistVersions.size === trackVersions.size &&
          Array.from(entryArtistVersions).every((v) => trackVersions.has(v));
        if (swappedArtistSim >= 0.6 && swappedTitleSim >= 0.6 && swappedVersionsMatch) {
          const swappedScore = Number((swappedArtistSim * 0.45 + swappedTitleSim * 0.55).toFixed(2));
          if (swappedScore >= 0.78 && swappedScore > bestScore) {
            bestScore = swappedScore;
            bestReason = swappedScore >= 0.95 ? 'Exact Title - Artist match' : 'Strong Title - Artist match';
          }
        }

        if (bestScore > 0) {
          scoredCatalog.push(
            this.toCandidate(
              track,
              track.sources?.[0]?.provider || 'catalog',
              track.sources?.[0]?.externalId ?? null,
              bestScore,
              bestReason,
            ),
          );
        }
      }
      scoredCatalog.sort((a, b) => b.score - a.score);
    }

    if (scoredCatalog.length > 0) {
      const top = scoredCatalog[0];
      const second = scoredCatalog[1];
      const isAmbiguous = Boolean(second && Math.abs(top.score - second.score) < 0.08);

      if (isAmbiguous) {
        return {
          position: entry.position,
          displayTitle: entry.displayTitle,
          artist: entry.artist,
          title: entry.title,
          durationSec: entry.durationSec,
          isDuplicate: entry.isDuplicate,
          status: 'needs_review',
          confidence: top.score,
          selectedTrackId: null,
          selectedCandidate: null,
          candidates: scoredCatalog.slice(0, 5),
          reason: 'Multiple similar catalog matches found; please select one.',
        };
      }

      return {
        position: entry.position,
        displayTitle: entry.displayTitle,
        artist: entry.artist,
        title: entry.title,
        durationSec: entry.durationSec,
        isDuplicate: entry.isDuplicate,
        status: top.score >= 0.95 ? 'exact_match' : 'strong_match',
        confidence: top.score,
        selectedTrackId: top.trackId,
        selectedCandidate: top,
        candidates: scoredCatalog.slice(0, 5),
        reason: top.matchReason,
      };
    }

    // Priority 4: YouTube search fallback if artist + title are available
    if (this.youtubeProvider && entryArtistNorm && entryTitleNorm) {
      try {
        const ytResults = await this.youtubeProvider.searchTracks(
          `${entry.artist} ${entry.title}`,
          5,
        );
        const ytCandidates: M3uMatchCandidate[] = [];
        for (const yt of ytResults) {
          const ytArtistSim = tokenJaccard(entryArtistNorm, yt.artistName || '');
          const ytTitleSim = tokenJaccard(entryTitleNorm, yt.title || '');
          if (ytArtistSim < 0.45 || ytTitleSim < 0.5) continue;
          const score = Number((ytArtistSim * 0.45 + ytTitleSim * 0.55).toFixed(2));
          if (score >= 0.68) {
            ytCandidates.push({
              trackId: null,
              title: yt.title,
              artistName: yt.artistName || entry.artist || 'Unknown Artist',
              albumTitle: yt.albumTitle ?? null,
              durationMs: yt.durationMs || 0,
              coverUrl: yt.artworkUrl ?? null,
              provider: 'youtube',
              externalId: yt.externalId,
              score,
              matchReason: 'YouTube search candidate (requires confirmation)',
            });
          }
        }
        if (ytCandidates.length > 0) {
          ytCandidates.sort((a, b) => b.score - a.score);
          return {
            position: entry.position,
            displayTitle: entry.displayTitle,
            artist: entry.artist,
            title: entry.title,
            durationSec: entry.durationSec,
            isDuplicate: entry.isDuplicate,
            status: 'needs_review',
            confidence: ytCandidates[0].score,
            selectedTrackId: null,
            selectedCandidate: null,
            candidates: ytCandidates.slice(0, 5),
            reason: 'External YouTube candidates found; review and confirm before import.',
          };
        }
      } catch (err: any) {
        this.logger.debug(`M3U YouTube lookup skipped: ${err?.message || err}`);
      }
    }

    return {
      position: entry.position,
      displayTitle: entry.displayTitle,
      artist: entry.artist,
      title: entry.title,
      durationSec: entry.durationSec,
      isDuplicate: entry.isDuplicate,
      status: 'unmatched',
      confidence: 0,
      selectedTrackId: null,
      selectedCandidate: null,
      candidates: [],
      reason: entry.artist
        ? 'No high-confidence match found in catalog.'
        : 'Missing artist metadata; cannot safely match by title alone.',
    };
  }

  private toCandidate(
    track: Track,
    provider: string,
    externalId: string | null,
    score: number,
    matchReason: string,
  ): M3uMatchCandidate {
    return {
      trackId: track.id,
      title: track.title,
      artistName: track.artistName || 'Unknown Artist',
      albumTitle: track.albumTitle ?? null,
      durationMs: track.durationMs || 0,
      coverUrl: track.coverUrl ?? null,
      provider,
      externalId,
      score,
      matchReason,
    };
  }

  public async confirmM3uImport(
    userId: string,
    payload: {
      title: string;
      description?: string;
      isPublic?: boolean;
      coverBase64?: string;
      coverMimeType?: string;
      coverFilename?: string;
      entries: ConfirmM3uImportEntryInput[];
    },
  ): Promise<{ playlist: Playlist; importedCount: number; excludedCount: number }> {
    const cleanTitle = (payload.title || '').trim();
    if (!cleanTitle) {
      throw new BadRequestException('Playlist title is required.');
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const ordered = [...(payload.entries || [])].sort((a, b) => a.position - b.position);
    const resolvedTrackIds: string[] = [];
    let excludedCount = 0;

    for (const item of ordered) {
      if (item.exclude) {
        excludedCount += 1;
        continue;
      }
      if (item.trackId) {
        if (!UUID_RE.test(item.trackId)) {
          throw new BadRequestException(
            `Invalid trackId format at entry position ${item.position}: expected canonical UUID.`,
          );
        }
        resolvedTrackIds.push(item.trackId);
      } else if (item.provider === 'youtube' && item.externalId) {
        // Materialize or find canonical Track for confirmed YouTube candidate
        const existingSrc = await this.trackSourceRepo.findOne({
          where: { provider: 'youtube', externalId: item.externalId },
        });
        if (existingSrc?.trackId) {
          resolvedTrackIds.push(existingSrc.trackId);
        } else {
          const createdTrack = await this.trackRepo.save(
            this.trackRepo.create({
              title: (item.title || 'YouTube Track').slice(0, 255),
              artistName: (item.artistName || 'YouTube').slice(0, 255),
              durationMs: Math.max(0, Math.round(item.durationMs || 0)),
              coverUrl: item.coverUrl || null,
              metadataStatus: 'verified',
            }),
          );
          await this.trackSourceRepo.save(
            this.trackSourceRepo.create({
              trackId: createdTrack.id,
              sourceType: TrackSourceType.External,
              provider: 'youtube',
              externalId: item.externalId,
              priority: 10,
              status: TrackSourceStatus.Active,
            }),
          );
          resolvedTrackIds.push(createdTrack.id);
        }
      } else {
        excludedCount += 1;
      }
    }

    const playlist = await this.playlistsService.createPlaylist(userId, {
      title: cleanTitle,
      description: payload.description,
      isPublic: payload.isPublic,
      trackIds: resolvedTrackIds,
    });

    if (payload.coverBase64) {
      await this.playlistsService.uploadPlaylistCover(playlist.id, userId, {
        dataBase64: payload.coverBase64,
        mimeType: payload.coverMimeType,
        filename: payload.coverFilename,
      });
    }

    const fullPlaylist = await this.playlistsService.getPlaylistById(playlist.id, userId);
    return {
      playlist: fullPlaylist,
      importedCount: resolvedTrackIds.length,
      excludedCount,
    };
  }
}
