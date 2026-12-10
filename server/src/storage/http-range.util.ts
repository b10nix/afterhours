import * as fs from 'fs';
import * as path from 'path';

export type ParsedHttpByteRange =
  | {
      kind: 'full';
      status: 200;
      start: 0;
      end: number;
      contentLength: number;
    }
  | {
      kind: 'partial';
      status: 206;
      start: number;
      end: number;
      contentLength: number;
      contentRange: string;
    }
  | {
      kind: 'unsatisfiable';
      status: 416;
      contentRange: string;
    };

export const BROWSER_DIRECT_PLAY_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
};

const INCOMPATIBLE_BROWSER_CODECS = new Set([
  'alac',
  'wma',
  'wmav1',
  'wmav2',
  'wmapro',
  'ac3',
  'eac3',
  'dts',
  'ape',
  'tak',
  'tta',
  'speex',
  'truehd',
  'mlp',
  'mpegts',
  'hls',
  'wav_compressed',
]);

/**
 * Parses a single HTTP Range header against a known object size.
 * Supports full responses (200), standard/open-ended/suffix ranges (206),
 * and rejects malformed, multi-part, or out-of-bounds ranges with 416.
 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  sizeBytes: number,
): ParsedHttpByteRange {
  const safeSize = Number.isFinite(sizeBytes) && sizeBytes >= 0 ? Math.floor(sizeBytes) : 0;

  if (!rangeHeader || !rangeHeader.trim()) {
    return {
      kind: 'full',
      status: 200,
      start: 0,
      end: safeSize > 0 ? safeSize - 1 : 0,
      contentLength: safeSize,
    };
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return {
      kind: 'unsatisfiable',
      status: 416,
      contentRange: `bytes */${safeSize}`,
    };
  }

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return {
      kind: 'unsatisfiable',
      status: 416,
      contentRange: `bytes */${safeSize}`,
    };
  }

  if (safeSize === 0) {
    return {
      kind: 'unsatisfiable',
      status: 416,
      contentRange: 'bytes */0',
    };
  }

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return {
        kind: 'unsatisfiable',
        status: 416,
        contentRange: `bytes */${safeSize}`,
      };
    }
    start = Math.max(0, safeSize - suffixLen);
    end = safeSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(Number(rawEnd), safeSize - 1) : safeSize - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= safeSize ||
    start > end
  ) {
    return {
      kind: 'unsatisfiable',
      status: 416,
      contentRange: `bytes */${safeSize}`,
    };
  }

  return {
    kind: 'partial',
    status: 206,
    start,
    end,
    contentLength: end - start + 1,
    contentRange: `bytes ${start}-${end}/${safeSize}`,
  };
}

export function resolveDirectPlayMimeType(extOrKey: string): string | null {
  if (!extOrKey || typeof extOrKey !== 'string') return null;
  const trimmed = extOrKey.trim().toLowerCase();
  const ext = trimmed.startsWith('.') ? trimmed : path.extname(trimmed);
  return BROWSER_DIRECT_PLAY_MIME_BY_EXT[ext] ?? null;
}

export function isBrowserDirectPlayCompatible(
  extOrKey: string,
  codec?: string | null,
): boolean {
  const mime = resolveDirectPlayMimeType(extOrKey);
  if (!mime) {
    return false;
  }
  if (codec) {
    const normalizedCodec = codec.trim().toLowerCase();
    if (INCOMPATIBLE_BROWSER_CODECS.has(normalizedCodec)) {
      return false;
    }
  }
  return true;
}

export interface DetectedAudioContainer {
  ext: string;
  codec: string | null;
  container: string;
}

function detectMp4SampleCodec(buf: Buffer): string | null {
  if (buf.includes(Buffer.from('alac'))) return 'alac';
  if (buf.includes(Buffer.from('ac-3'))) return 'ac3';
  if (buf.includes(Buffer.from('ec-3'))) return 'eac3';
  if (
    buf.includes(Buffer.from('dtsc')) ||
    buf.includes(Buffer.from('dtsh')) ||
    buf.includes(Buffer.from('dtsl')) ||
    buf.includes(Buffer.from('dtse'))
  ) {
    return 'dts';
  }
  if (buf.includes(Buffer.from('mlpa'))) return 'truehd';
  if (buf.includes(Buffer.from('mp4a'))) return 'aac';
  if (buf.includes(Buffer.from('Opus'))) return 'opus';
  if (buf.includes(Buffer.from('fLaC'))) return 'flac';
  return null;
}

/**
 * Inspects leading (and optional trailing) file magic bytes & container atoms
 * to identify actual container & audio codec rather than trusting file extensions.
 */
export function detectAudioContainerFromHeader(
  header: Buffer,
  tailHeader?: Buffer,
): DetectedAudioContainer | null {
  if (!header || header.length < 4) return null;

  // Reject HLS playlists masquerading with an audio extension
  if (header.length >= 7 && header.subarray(0, 7).toString('ascii') === '#EXTM3U') {
    return { ext: '.m3u8', codec: 'hls', container: 'hls' };
  }

  // Reject MPEG-TS packet streams (sync byte 0x47 every 188 bytes)
  if (
    header.length >= 377 &&
    header[0] === 0x47 &&
    header[188] === 0x47 &&
    header[376] === 0x47
  ) {
    return { ext: '.ts', codec: 'mpegts', container: 'mpegts' };
  }

  // ISO BMFF / MP4 / M4A container
  if (header.length >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp') {
    const codec =
      detectMp4SampleCodec(header) ??
      (tailHeader ? detectMp4SampleCodec(tailHeader) : null);
    return { ext: '.m4a', codec, container: 'mp4' };
  }

  // Ogg container: Opus, Vorbis, FLAC, or Speex
  if (header.subarray(0, 4).toString('ascii') === 'OggS') {
    if (header.includes(Buffer.from('OpusHead'))) {
      return { ext: '.ogg', codec: 'opus', container: 'ogg' };
    }
    if (header.includes(Buffer.from('\x01vorbis', 'latin1'))) {
      return { ext: '.ogg', codec: 'vorbis', container: 'ogg' };
    }
    if (header.includes(Buffer.from('\x7fFLAC', 'latin1'))) {
      return { ext: '.ogg', codec: 'flac', container: 'ogg' };
    }
    if (header.includes(Buffer.from('Speex   '))) {
      return { ext: '.ogg', codec: 'speex', container: 'ogg' };
    }
    return { ext: '.ogg', codec: null, container: 'ogg' };
  }

  // Native FLAC
  if (header.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { ext: '.flac', codec: 'flac', container: 'flac' };
  }

  // RIFF / WAVE: inspect wFormatTag (1 = PCM, 3 = IEEE float)
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    let codec: string | null = null;
    const fmtIdx = header.indexOf(Buffer.from('fmt '), 12);
    if (fmtIdx >= 12 && fmtIdx + 10 <= header.length) {
      const fmtTag = header.readUInt16LE(fmtIdx + 8);
      if (fmtTag === 1) codec = 'pcm';
      else if (fmtTag === 3) codec = 'pcm_float';
      else codec = 'wav_compressed';
    }
    return { ext: '.wav', codec, container: 'wav' };
  }

  // EBML (WebM vs Matroska) and embedded Track CodecID
  if (
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    const isMatroska =
      header.includes(Buffer.from('matroska')) && !header.includes(Buffer.from('webm'));
    let codec: string | null = isMatroska ? null : 'opus';
    if (header.includes(Buffer.from('A_ALAC'))) codec = 'alac';
    else if (header.includes(Buffer.from('A_AC3'))) codec = 'ac3';
    else if (header.includes(Buffer.from('A_EAC3'))) codec = 'eac3';
    else if (header.includes(Buffer.from('A_DTS'))) codec = 'dts';
    else if (header.includes(Buffer.from('A_TRUEHD'))) codec = 'truehd';
    else if (header.includes(Buffer.from('A_MLP'))) codec = 'mlp';
    else if (header.includes(Buffer.from('A_OPUS'))) codec = 'opus';
    else if (header.includes(Buffer.from('A_VORBIS'))) codec = 'vorbis';
    else if (header.includes(Buffer.from('A_AAC'))) codec = 'aac';
    else if (header.includes(Buffer.from('A_FLAC'))) codec = 'flac';
    return {
      ext: isMatroska ? '.mka' : '.webm',
      codec,
      container: isMatroska ? 'matroska' : 'webm',
    };
  }

  // ID3-tagged MP3 vs MPEG/ADTS frame sync
  if (header.subarray(0, 3).toString('ascii') === 'ID3') {
    return { ext: '.mp3', codec: 'mp3', container: 'mp3' };
  }
  if (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    if ((header[1] & 0x06) === 0) {
      return { ext: '.aac', codec: 'aac', container: 'aac' };
    }
    return { ext: '.mp3', codec: 'mp3', container: 'mp3' };
  }

  return null;
}

export async function detectAudioContainerFromFile(
  filePath: string,
): Promise<DetectedAudioContainer | null> {
  let fd: fs.promises.FileHandle | null = null;
  try {
    fd = await fs.promises.open(filePath, 'r');
    const stat = await fd.stat();
    const headLen = Math.min(65536, Math.max(0, stat.size));
    if (headLen <= 0) return null;
    const headBuf = Buffer.alloc(headLen);
    const { bytesRead } = await fd.read(headBuf, 0, headLen, 0);
    if (bytesRead <= 0) return null;
    const slicedHead = headBuf.subarray(0, bytesRead);

    let tailSlice: Buffer | undefined;
    if (
      slicedHead.length >= 8 &&
      slicedHead.subarray(4, 8).toString('ascii') === 'ftyp' &&
      !detectMp4SampleCodec(slicedHead) &&
      stat.size > 65536
    ) {
      const tailLen = Math.min(65536, stat.size - 65536);
      const tailBuf = Buffer.alloc(tailLen);
      const tailRead = await fd.read(tailBuf, 0, tailLen, stat.size - tailLen);
      if (tailRead.bytesRead > 0) {
        tailSlice = tailBuf.subarray(0, tailRead.bytesRead);
      }
    }

    return detectAudioContainerFromHeader(slicedHead, tailSlice);
  } catch {
    return null;
  } finally {
    await fd?.close().catch(() => {});
  }
}

export async function inspectAudioHeaderStream(
  stream: NodeJS.ReadableStream,
  maxBytes = 65536,
): Promise<DetectedAudioContainer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      const destroyable = stream as unknown as { destroyed?: boolean; destroy?: () => void };
      if (!destroyable.destroyed && typeof destroyable.destroy === 'function') {
        destroyable.destroy();
      }
      if (total <= 0) {
        resolve(null);
        return;
      }
      resolve(detectAudioContainerFromHeader(Buffer.concat(chunks, total)));
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - total;
      if (remaining > 0) {
        const take = buf.subarray(0, remaining);
        chunks.push(take);
        total += take.length;
      }
      if (total >= maxBytes) {
        finish();
      }
    });
    stream.once('end', finish);
    stream.once('close', finish);
    stream.once('error', () => {
      if (settled) return;
      settled = true;
      resolve(null);
    });
  });
}
