import {
  detectAudioContainerFromHeader,
  isBrowserDirectPlayCompatible,
  parseHttpByteRange,
  resolveDirectPlayMimeType,
} from './http-range.util';

describe('http-range.util', () => {
  describe('parseHttpByteRange', () => {
    it('returns full 200 range when Range header is omitted', () => {
      expect(parseHttpByteRange(undefined, 1024)).toEqual({
        kind: 'full',
        status: 200,
        start: 0,
        end: 1023,
        contentLength: 1024,
      });
    });

    it('parses standard explicit byte ranges as 206', () => {
      expect(parseHttpByteRange('bytes=0-99', 1000)).toEqual({
        kind: 'partial',
        status: 206,
        start: 0,
        end: 99,
        contentLength: 100,
        contentRange: 'bytes 0-99/1000',
      });
    });

    it('parses open-ended byte ranges as 206 through EOF', () => {
      expect(parseHttpByteRange('bytes=500-', 1000)).toEqual({
        kind: 'partial',
        status: 206,
        start: 500,
        end: 999,
        contentLength: 500,
        contentRange: 'bytes 500-999/1000',
      });
    });

    it('clamps range end to sizeBytes - 1', () => {
      expect(parseHttpByteRange('bytes=900-5000', 1000)).toEqual({
        kind: 'partial',
        status: 206,
        start: 900,
        end: 999,
        contentLength: 100,
        contentRange: 'bytes 900-999/1000',
      });
    });

    it('parses suffix byte ranges cleanly', () => {
      expect(parseHttpByteRange('bytes=-128', 1000)).toEqual({
        kind: 'partial',
        status: 206,
        start: 872,
        end: 999,
        contentLength: 128,
        contentRange: 'bytes 872-999/1000',
      });
    });

    it('returns 416 for unsatisfiable, malformed, or multi-part ranges', () => {
      for (const bad of [
        'bytes=1000-1100',
        'bytes=500-200',
        'bytes=-0',
        'bytes=-',
        'bytes=0-10, 20-30',
        'items=0-10',
      ]) {
        expect(parseHttpByteRange(bad, 1000)).toEqual({
          kind: 'unsatisfiable',
          status: 416,
          contentRange: 'bytes */1000',
        });
      }
      expect(parseHttpByteRange('bytes=0-10', 0)).toEqual({
        kind: 'unsatisfiable',
        status: 416,
        contentRange: 'bytes */0',
      });
    });
  });

  describe('format detection and browser compatibility', () => {
    it('inspects actual MP4/M4A, MP3/ADTS, OGG, FLAC, WAV, and WebM/Matroska binary codecs rather than trusting extensions', () => {
      const bareM4a = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
      expect(detectAudioContainerFromHeader(bareM4a)).toEqual({
        ext: '.m4a',
        codec: null,
        container: 'mp4',
      });

      const aacInM4a = Buffer.concat([bareM4a, Buffer.from('\x00\x00\x00\x10mp4a\x00\x00', 'latin1')]);
      expect(detectAudioContainerFromHeader(aacInM4a)).toEqual({
        ext: '.m4a',
        codec: 'aac',
        container: 'mp4',
      });

      const alacInM4a = Buffer.concat([bareM4a, Buffer.from('\x00\x00\x00\x10alac\x00\x00', 'latin1')]);
      expect(detectAudioContainerFromHeader(alacInM4a)).toEqual({
        ext: '.m4a',
        codec: 'alac',
        container: 'mp4',
      });

      const ac3InMp4 = Buffer.concat([bareM4a, Buffer.from('\x00\x00\x00\x10ac-3\x00\x00', 'latin1')]);
      expect(detectAudioContainerFromHeader(ac3InMp4)).toEqual({
        ext: '.m4a',
        codec: 'ac3',
        container: 'mp4',
      });

      expect(detectAudioContainerFromHeader(Buffer.from('ID3\x03\x00\x00'))).toEqual({
        ext: '.mp3',
        codec: 'mp3',
        container: 'mp3',
      });

      expect(detectAudioContainerFromHeader(Buffer.from([0xff, 0xf1, 0x50, 0x80]))).toEqual({
        ext: '.aac',
        codec: 'aac',
        container: 'aac',
      });

      expect(detectAudioContainerFromHeader(Buffer.from('OggS\x00\x02OpusHead'))).toEqual({
        ext: '.ogg',
        codec: 'opus',
        container: 'ogg',
      });
      expect(detectAudioContainerFromHeader(Buffer.from('OggS\x00\x02\x01vorbis', 'latin1'))).toEqual({
        ext: '.ogg',
        codec: 'vorbis',
        container: 'ogg',
      });
      expect(detectAudioContainerFromHeader(Buffer.from('OggS\x00\x02Speex   '))).toEqual({
        ext: '.ogg',
        codec: 'speex',
        container: 'ogg',
      });

      expect(detectAudioContainerFromHeader(Buffer.from('fLaC\x00\x00\x00\x22'))).toEqual({
        ext: '.flac',
        codec: 'flac',
        container: 'flac',
      });

      const pcmWav = Buffer.from([
        0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0,
        0x57, 0x41, 0x56, 0x45,
        0x66, 0x6d, 0x74, 0x20, 0x10, 0, 0, 0,
        0x01, 0x00, 0x02, 0x00,
      ]);
      expect(detectAudioContainerFromHeader(pcmWav)).toEqual({
        ext: '.wav',
        codec: 'pcm',
        container: 'wav',
      });

      const ebmlHead = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
      expect(
        detectAudioContainerFromHeader(Buffer.concat([ebmlHead, Buffer.from('webmA_OPUS')])),
      ).toEqual({
        ext: '.webm',
        codec: 'opus',
        container: 'webm',
      });
      expect(
        detectAudioContainerFromHeader(Buffer.concat([ebmlHead, Buffer.from('matroskaA_DTS')])),
      ).toEqual({
        ext: '.mka',
        codec: 'dts',
        container: 'matroska',
      });

      expect(detectAudioContainerFromHeader(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3'))).toEqual({
        ext: '.m3u8',
        codec: 'hls',
        container: 'hls',
      });

      const tsBuf = Buffer.alloc(380, 0);
      tsBuf[0] = 0x47;
      tsBuf[188] = 0x47;
      tsBuf[376] = 0x47;
      expect(detectAudioContainerFromHeader(tsBuf)).toEqual({
        ext: '.ts',
        codec: 'mpegts',
        container: 'mpegts',
      });

      expect(detectAudioContainerFromHeader(Buffer.from('<html>not audio</html>'))).toBeNull();
    });

    it('resolves MIME types and rejects incompatible codecs and containers', () => {
      expect(resolveDirectPlayMimeType('hot-cache/audio/youtube/abc.m4a')).toBe('audio/mp4');
      expect(resolveDirectPlayMimeType('.mp3')).toBe('audio/mpeg');
      expect(resolveDirectPlayMimeType('.ts')).toBeNull();
      expect(resolveDirectPlayMimeType('.m3u8')).toBeNull();
      expect(resolveDirectPlayMimeType('.mka')).toBeNull();
      expect(isBrowserDirectPlayCompatible('.m4a', 'aac')).toBe(true);
      expect(isBrowserDirectPlayCompatible('.ogg', 'opus')).toBe(true);
      expect(isBrowserDirectPlayCompatible('.ogg', 'vorbis')).toBe(true);
      expect(isBrowserDirectPlayCompatible('.flac', 'flac')).toBe(true);
      expect(isBrowserDirectPlayCompatible('.wav', 'pcm')).toBe(true);
      expect(isBrowserDirectPlayCompatible('.m4a', 'alac')).toBe(false);
      expect(isBrowserDirectPlayCompatible('.m4a', 'ac3')).toBe(false);
      expect(isBrowserDirectPlayCompatible('.m4a', 'dts')).toBe(false);
      expect(isBrowserDirectPlayCompatible('.ogg', 'speex')).toBe(false);
      expect(isBrowserDirectPlayCompatible('.wma', 'wmav2')).toBe(false);
      expect(isBrowserDirectPlayCompatible('.wav', 'wav_compressed')).toBe(false);
    });
  });
});
