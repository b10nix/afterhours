export interface SoundCloudFormatInfo {
  url?: string;
  ext?: string;
  acodec?: string;
  vcodec?: string;
  abr?: number;
  tbr?: number;
  protocol?: string;
  http_headers?: Record<string, string>;
}

export interface SoundCloudRawMetadata {
  id?: string | number;
  title?: string;
  uploader?: string;
  uploader_id?: string;
  artist?: string;
  track?: string;
  album?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string }>;
  webpage_url?: string;
  url?: string;
  policy?: string;
  monetization_model?: string;
  availability?: string;
  is_preview?: boolean;
  ext?: string;
  acodec?: string;
  abr?: number;
  protocol?: string;
  http_headers?: Record<string, string>;
  formats?: SoundCloudFormatInfo[];
}

export const SOUNDCLOUD_PREVIEW_MAX_DURATION_SEC = 31;

/**
 * Centralized preview-only detection for SoundCloud metadata.
 * Filters tracks with explicit SNIP/preview policy or duration <= 31 seconds.
 */
export function isSoundCloudPreview(raw: SoundCloudRawMetadata | null | undefined): boolean {
  if (!raw) return true;

  const policy = String(raw.policy || '').toUpperCase().trim();
  const monetization = String(raw.monetization_model || '').toUpperCase().trim();
  const availability = String(raw.availability || '').toLowerCase().trim();

  if (raw.is_preview === true) return true;
  if (policy === 'SNIP' || monetization === 'SNIP') return true;
  if (availability === 'preview' || availability === 'snip') return true;

  const durationSec = typeof raw.duration === 'number' ? raw.duration : Number(raw.duration || 0);
  if (Number.isFinite(durationSec) && durationSec > 0 && durationSec <= SOUNDCLOUD_PREVIEW_MAX_DURATION_SEC) {
    // Only allow <=31s if explicit ALLOW policy is present and no SNIP indicator exists
    if (policy === 'ALLOW') {
      return false;
    }
    return true;
  }

  return false;
}

export interface SelectedSoundCloudFormat {
  url: string;
  ext: string;
  codec: string | null;
  bitrateKbps: number | null;
}

export interface SelectedSoundCloudFormatDetails extends SelectedSoundCloudFormat {
  protocol: string | null;
  isHls: boolean;
  httpHeaders?: Record<string, string>;
}

export function isSoundCloudHlsFormat(fmt: {
  url?: string;
  protocol?: string | null;
  ext?: string | null;
}): boolean {
  const proto = String(fmt?.protocol || '').toLowerCase().trim();
  const ext = String(fmt?.ext || '').toLowerCase().trim();
  if (proto.includes('m3u8') || proto === 'hls' || ext === 'm3u8') {
    return true;
  }
  const url = String(fmt?.url || '').trim();
  if (!url) return false;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname.endsWith('.m3u8');
  } catch {
    return /\.m3u8($|\?)/i.test(url);
  }
}

export function selectBestSoundCloudFormatDetails(
  raw: SoundCloudRawMetadata,
): SelectedSoundCloudFormatDetails | null {
  const formats = Array.isArray(raw.formats) ? raw.formats : [];
  const audioFormats = formats.filter(
    (f) => f && f.url && (!f.vcodec || f.vcodec === 'none'),
  );

  if (audioFormats.length > 0) {
    const sorted = [...audioFormats].sort((a, b) => {
      // Strongly prefer progressive HTTP/HTTPS over HLS/m3u8 so cache misses download without FFmpeg
      const aHls = isSoundCloudHlsFormat(a);
      const bHls = isSoundCloudHlsFormat(b);
      if (aHls !== bHls) return aHls ? 1 : -1;

      const aIsM4a = a.ext === 'm4a' || String(a.acodec || '').startsWith('mp4a') || a.acodec === 'aac';
      const bIsM4a = b.ext === 'm4a' || String(b.acodec || '').startsWith('mp4a') || b.acodec === 'aac';
      if (aIsM4a !== bIsM4a) return aIsM4a ? -1 : 1;

      const aIsMp3 = a.ext === 'mp3' || a.acodec === 'mp3';
      const bIsMp3 = b.ext === 'mp3' || b.acodec === 'mp3';
      if (aIsMp3 !== bIsMp3) return aIsMp3 ? -1 : 1;

      const aRate = Number(a.abr || a.tbr || 0);
      const bRate = Number(b.abr || b.tbr || 0);
      return bRate - aRate;
    });

    const chosen = sorted[0];
    const rate = Number(chosen.abr || chosen.tbr || 0);
    return {
      url: chosen.url!,
      ext: chosen.ext || 'mp3',
      codec: chosen.acodec && chosen.acodec !== 'none' ? chosen.acodec : chosen.ext || null,
      bitrateKbps: Number.isFinite(rate) && rate > 0 ? Math.round(rate) : null,
      protocol: chosen.protocol || null,
      isHls: isSoundCloudHlsFormat(chosen),
      ...(chosen.http_headers ? { httpHeaders: chosen.http_headers } : {}),
    };
  }

  if (raw.url && /^https?:\/\//i.test(raw.url)) {
    const rate = Number(raw.abr || 0);
    return {
      url: raw.url,
      ext: raw.ext || 'mp3',
      codec: raw.acodec && raw.acodec !== 'none' ? raw.acodec : raw.ext || null,
      bitrateKbps: Number.isFinite(rate) && rate > 0 ? Math.round(rate) : null,
      protocol: raw.protocol || null,
      isHls: isSoundCloudHlsFormat(raw),
      ...(raw.http_headers ? { httpHeaders: raw.http_headers } : {}),
    };
  }

  return null;
}

/**
 * Selects the best audio format preferring progressive m4a/aac without assuming every track has m4a or 256kbps.
 */
export function selectBestSoundCloudFormat(
  raw: SoundCloudRawMetadata,
): SelectedSoundCloudFormat | null {
  const details = selectBestSoundCloudFormatDetails(raw);
  if (!details) return null;
  return {
    url: details.url,
    ext: details.ext,
    codec: details.codec,
    bitrateKbps: details.bitrateKbps,
  };
}

export function extractSoundCloudExternalId(raw: SoundCloudRawMetadata): string {
  const pageUrl = raw.webpage_url || raw.url || '';
  const match = pageUrl.match(/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/([^?#]+)/i);
  if (match && match[1]) {
    return match[1].replace(/\/+$/, '');
  }
  return String(raw.id || '').trim();
}

export function buildSoundCloudTrackUrl(externalId: string): string {
  const clean = String(externalId || '').trim().replace(/^\/+/, '');
  if (/^https?:\/\//i.test(clean)) {
    throw new Error('SoundCloud externalId must be a relative path or numeric ID, not a full URL');
  }
  if (/^\d+$/.test(clean)) {
    return `https://api.soundcloud.com/tracks/${clean}`;
  }
  return `https://soundcloud.com/${clean}`;
}

export function parseSoundCloudJsonLines(stdout: string): SoundCloudRawMetadata[] {
  const results: SoundCloudRawMetadata[] = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;
    try {
      results.push(JSON.parse(trimmed) as SoundCloudRawMetadata);
    } catch {
      // Ignore malformed lines
    }
  }
  return results;
}
