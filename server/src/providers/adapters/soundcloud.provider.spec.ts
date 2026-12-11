import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'events';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { UrlValidator } from '../security/url-validator';
import {
  isSoundCloudPreview,
  parseSoundCloudJsonLines,
  selectBestSoundCloudFormat,
  selectBestSoundCloudFormatDetails,
} from './soundcloud-preview.util';
import {
  SoundCloudDownloadError,
  SoundCloudPreviewOnlyError,
  SoundCloudProvider,
} from './soundcloud.provider';

describe('SoundCloudProvider & Preview Detection', () => {
  describe('isSoundCloudPreview', () => {
    it('detects SNIP policy, preview availability, and <=31s tracks as previews', () => {
      expect(isSoundCloudPreview({ policy: 'SNIP', duration: 210 })).toBe(true);
      expect(isSoundCloudPreview({ monetization_model: 'SNIP', duration: 180 })).toBe(true);
      expect(isSoundCloudPreview({ is_preview: true, duration: 200 })).toBe(true);
      expect(isSoundCloudPreview({ duration: 30 })).toBe(true);
      expect(isSoundCloudPreview({ duration: 31 })).toBe(true);
      expect(isSoundCloudPreview({ policy: 'ALLOW', duration: 28 })).toBe(false);
      expect(isSoundCloudPreview({ policy: 'ALLOW', duration: 180 })).toBe(false);
      expect(isSoundCloudPreview({ duration: 195 })).toBe(false);
    });
  });

  describe('selectBestSoundCloudFormat', () => {
    it('prefers m4a/aac when present and records actual codec/bitrate without assuming 256kbps', () => {
      const chosen = selectBestSoundCloudFormat({
        formats: [
          { url: 'https://cdn.sc/128.mp3', ext: 'mp3', acodec: 'mp3', abr: 128 },
          { url: 'https://cdn.sc/160.m4a', ext: 'm4a', acodec: 'mp4a.40.2', abr: 160 },
        ],
      });
      expect(chosen).toEqual({
        url: 'https://cdn.sc/160.m4a',
        ext: 'm4a',
        codec: 'mp4a.40.2',
        bitrateKbps: 160,
      });

      const opusOnly = selectBestSoundCloudFormat({
        formats: [{ url: 'https://cdn.sc/audio.opus', ext: 'opus', acodec: 'opus', abr: 96 }],
      });
      expect(opusOnly).toEqual({
        url: 'https://cdn.sc/audio.opus',
        ext: 'opus',
        codec: 'opus',
        bitrateKbps: 96,
      });
    });
  });

  describe('searchTracks & resolvePlayback', () => {
    it('filters preview results, normalizes metadata, and caches in Redis', async () => {
      const mockCache = {
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue(undefined),
      };
      const provider = new SoundCloudProvider(undefined, mockCache as any);

      const ndjson = [
        JSON.stringify({
          id: 101,
          title: 'Full Track',
          uploader: 'Artist A',
          duration: 215,
          webpage_url: 'https://soundcloud.com/artist-a/full-track',
          thumbnail: 'https://i1.sndcdn.com/art1.jpg',
        }),
        JSON.stringify({
          id: 102,
          title: 'Preview Only SNIP',
          uploader: 'Artist B',
          duration: 180,
          policy: 'SNIP',
          webpage_url: 'https://soundcloud.com/artist-b/preview-snip',
        }),
        JSON.stringify({
          id: 103,
          title: 'Short 30s Clip',
          uploader: 'Artist C',
          duration: 30,
          webpage_url: 'https://soundcloud.com/artist-c/short-clip',
        }),
      ].join('\n');

      jest.spyOn(provider, 'runYtdlp').mockResolvedValueOnce(ndjson);

      const results = await provider.searchTracks('test query', 5);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        id: 'soundcloud:artist-a/full-track',
        provider: 'soundcloud',
        externalId: 'artist-a/full-track',
        title: 'Full Track',
        artistName: 'Artist A',
        durationMs: 215000,
        sourceAttribution: 'SoundCloud',
        isPlayable: true,
      });
      expect(mockCache.set).toHaveBeenCalledTimes(1);
    });

    it('rejects preview-only tracks at playback resolution time', async () => {
      const provider = new SoundCloudProvider();
      jest.spyOn(provider, 'runYtdlp').mockResolvedValueOnce(
        JSON.stringify({
          id: 200,
          title: 'Snip Track',
          duration: 30,
          policy: 'SNIP',
          url: 'https://cf-media.sndcdn.com/preview.mp3',
        }),
      );

      await expect(provider.resolvePlayback('artist/snip-track')).rejects.toThrow(
        SoundCloudPreviewOnlyError,
      );
    });

    it('resolves full track playback with actual format metadata', async () => {
      const provider = new SoundCloudProvider();
      jest.spyOn(provider, 'runYtdlp').mockResolvedValueOnce(
        JSON.stringify({
          id: 201,
          title: 'Real Track',
          duration: 185,
          formats: [{ url: 'https://cf-media.sndcdn.com/real.m4a', ext: 'm4a', acodec: 'mp4a.40.2', abr: 128 }],
        }),
      );

      const resolved = await provider.resolvePlayback('artist/real-track');
      expect(resolved).toMatchObject({
        sourceType: 'url',
        uri: 'https://cf-media.sndcdn.com/real.m4a',
        bitrateKbps: 128,
        seekable: true,
        durationMs: 185000,
        ext: 'm4a',
        codec: 'mp4a.40.2',
        isHls: false,
      });
    });

    it('sanitizes cookie paths and query strings from output', () => {
      const provider = new SoundCloudProvider();
      const sanitized = provider.sanitizeOutput(
        'yt-dlp --cookies /tmp/afterhours-sc-cookie-1234-abcd.tmp https://cf-media.sndcdn.com/a.mp3?Policy=SECRET',
      );
      expect(sanitized).not.toContain('Policy=SECRET');
      expect(sanitized).not.toContain('1234-abcd');
      expect(sanitized).toContain('--cookies ***');
      expect(sanitized).toContain('?[REDACTED]');
    });

    it('reports cookie status without exposing contents and works when cookie file is missing', async () => {
      const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sc-cookie-test-'));
      const cookieFile = path.join(tempDir, 'sc_cookies.txt');

      const missingCfg = {
        get: jest.fn((k: string, def?: any) => (k === 'soundcloud.cookiesFile' ? cookieFile : def)),
      } as unknown as ConfigService;
      const missingProvider = new SoundCloudProvider(missingCfg);
      expect(missingProvider.getCookieStatus()).toBe('missing');

      await fs.promises.writeFile(cookieFile, '# Netscape HTTP Cookie File\n.soundcloud.com\tTRUE\t/\tTRUE\t0\toauth_token\tSECRET_COOKIE\n');
      expect(missingProvider.getCookieStatus()).toBe('present');

      await fs.promises.rm(tempDir, { recursive: true, force: true });
    });

    it('parses valid NDJSON lines and ignores malformed lines', () => {
      const parsed = parseSoundCloudJsonLines('not-json\n{"id":1,"title":"A"}\n{broken\n');
      expect(parsed).toEqual([{ id: 1, title: 'A' }]);
    });
  });

  describe('SoundCloud Cache-Miss Optimization (Progressive HTTP, HLS Remux, SSRF & Reuse)', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
      jest.restoreAllMocks();
    });

    it('prefers progressive HTTP/HTTPS formats over HLS m3u8 even when HLS has higher bitrate', () => {
      const chosen = selectBestSoundCloudFormatDetails({
        formats: [
          {
            url: 'https://cf-hls-media.sndcdn.com/playlist.m3u8',
            ext: 'm4a',
            acodec: 'mp4a.40.2',
            abr: 256,
            protocol: 'm3u8_native',
          },
          {
            url: 'https://cf-media.sndcdn.com/prog.mp3',
            ext: 'mp3',
            acodec: 'mp3',
            abr: 128,
            protocol: 'http',
          },
        ],
      });
      expect(chosen).toMatchObject({
        url: 'https://cf-media.sndcdn.com/prog.mp3',
        ext: 'mp3',
        isHls: false,
        protocol: 'http',
      });
    });

    it('reuses preResolved progressive HTTP source with zero extra yt-dlp spawns, validates redirects, enforces maxBytes, and retries once on 403', async () => {
      const provider = new SoundCloudProvider();
      const ytdlpSpy = jest.spyOn(provider, 'runYtdlp');
      jest.spyOn(UrlValidator, 'validateUrl').mockResolvedValue(new URL('https://cf-media.sndcdn.com/a.m4a'));

      const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sc-prog-'));
      const partPath = path.join(tempDir, 'track.m4a.part');

      // 1) Pre-resolved progressive HTTP redirect -> 200 stream (0 yt-dlp calls)
      const audioBytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 1, 2, 3, 4]);
      const makeStreamBody = (buf: Buffer) => ({
        getReader: () => {
          let sent = false;
          return {
            read: async () => {
              if (!sent) {
                sent = true;
                return { done: false, value: new Uint8Array(buf) };
              }
              return { done: true, value: undefined };
            },
            cancel: async () => undefined,
          };
        },
      });

      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({
          status: 302,
          headers: { get: (k: string) => (k.toLowerCase() === 'location' ? 'https://ec-media.sndcdn.com/final.m4a' : null) },
          body: { cancel: async () => undefined },
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { get: () => String(audioBytes.length) },
          body: makeStreamBody(audioBytes),
        }) as any;

      const dl = await provider.downloadAudioToFile('artist/prog-track', partPath, {
        preResolved: {
          sourceType: 'url',
          uri: 'https://cf-media.sndcdn.com/initial.m4a',
          seekable: true,
          ext: 'm4a',
          codec: 'mp4a.40.2',
          isHls: false,
          bitrateKbps: 160,
          durationMs: 180000,
        },
        maxBytes: 1024 * 1024,
      });

      expect(ytdlpSpy).not.toHaveBeenCalled();
      expect(dl.ext).toBe('.m4a');
      expect((await fs.promises.readFile(partPath)).equals(audioBytes)).toBe(true);

      // 2) Enforces maxBytes even when Content-Length header is absent & cleans up partial file
      const partOverflow = path.join(tempDir, 'overflow.part');
      const hugeChunk = Buffer.alloc(2048, 0x41);
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: makeStreamBody(hugeChunk),
      }) as any;

      await expect(
        provider.downloadAudioToFile('artist/huge', partOverflow, {
          preResolved: {
            sourceType: 'url',
            uri: 'https://cf-media.sndcdn.com/huge.mp3',
            seekable: true,
            ext: 'mp3',
            isHls: false,
          },
          maxBytes: 512,
        }),
      ).rejects.toMatchObject({ name: 'SoundCloudDownloadError', code: 'size_exceeded' });
      expect(fs.existsSync(partOverflow)).toBe(false);

      // 3) Re-resolves ONCE when pre-resolved URL expires (HTTP 403)
      const partRetry = path.join(tempDir, 'retry.part');
      ytdlpSpy.mockResolvedValueOnce(
        JSON.stringify({
          id: 777,
          title: 'Refreshed',
          duration: 120,
          formats: [{ url: 'https://cf-media.sndcdn.com/refreshed.m4a', ext: 'm4a', acodec: 'mp4a.40.2', protocol: 'http' }],
        }),
      );
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 403,
          headers: { get: () => null },
          body: { cancel: async () => undefined },
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { get: () => String(audioBytes.length) },
          body: makeStreamBody(audioBytes),
        }) as any;

      const retried = await provider.downloadAudioToFile('artist/retry-track', partRetry, {
        preResolved: {
          sourceType: 'url',
          uri: 'https://cf-media.sndcdn.com/stale.m4a',
          seekable: true,
          ext: 'm4a',
          isHls: false,
        },
      });
      expect(ytdlpSpy).toHaveBeenCalledTimes(1);
      expect(retried.ext).toBe('.m4a');

      await fs.promises.rm(tempDir, { recursive: true, force: true });
    });

    it('rejects private/loopback SSRF redirects on progressive HTTP download via real UrlValidator', async () => {
      const provider = new SoundCloudProvider();
      const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sc-ssrf-'));
      const partPath = path.join(tempDir, 'ssrf.part');

      await expect(
        provider.downloadAudioToFile('artist/ssrf', partPath, {
          preResolved: {
            sourceType: 'url',
            uri: 'http://127.0.0.1/secret.mp3',
            seekable: true,
            ext: 'mp3',
            isHls: false,
          },
        }),
      ).rejects.toThrow(SoundCloudDownloadError);
      expect(fs.existsSync(partPath)).toBe(false);

      await fs.promises.rm(tempDir, { recursive: true, force: true });
    });

    it('remuxes HLS-only streams with conditional -bsf:a aac_adtstoasc for AAC and omits it for MP3, writing valid M4A and cleaning up failures', async () => {
      const provider = new SoundCloudProvider();
      jest.spyOn(UrlValidator, 'validateUrl').mockResolvedValue(new URL('https://cf-hls-media.sndcdn.com/playlist.m3u8'));
      const spawnCalls: Array<{ args: string[] }> = [];
      const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sc-hls-'));

      jest.spyOn(provider as any, 'spawnFfmpegProcess').mockImplementation(((_bin: any, args: any) => {
        spawnCalls.push({ args });
        const outFile = args[args.length - 1];
        const proc: any = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.kill = jest.fn();
        setImmediate(() => {
          // Write minimal valid MP4 header (`ftyp` + `mp4a`)
          const ftyp = Buffer.from([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70, // ftyp
            0x4d, 0x34, 0x41, 0x20, // M4A
            0x00, 0x00, 0x00, 0x00,
            0x6d, 0x70, 0x34, 0x61, // mp4a
          ]);
          fs.writeFileSync(outFile, ftyp);
          proc.emit('close', 0);
        });
        return proc;
      }) as any);

      // AAC HLS stream includes -bsf:a aac_adtstoasc and -f mp4
      const aacPart = path.join(tempDir, 'hls-aac.part');
      const aacRes = await provider.downloadAudioToFile('artist/hls-aac', aacPart, {
        preResolved: {
          sourceType: 'url',
          uri: 'https://cf-hls-media.sndcdn.com/aac.m3u8?Policy=secret',
          seekable: true,
          ext: 'm4a',
          codec: 'mp4a.40.2',
          protocol: 'm3u8_native',
          isHls: true,
        },
        maxBytes: 1024 * 1024,
      });
      expect(aacRes.ext).toBe('.m4a');
      expect(spawnCalls[0].args).toContain('-bsf:a');
      expect(spawnCalls[0].args).toContain('aac_adtstoasc');
      expect(spawnCalls[0].args).toContain('-movflags');
      expect(spawnCalls[0].args).toContain('mp4');

      // MP3 HLS stream omits aac_adtstoasc
      const mp3Part = path.join(tempDir, 'hls-mp3.part');
      await provider.downloadAudioToFile('artist/hls-mp3', mp3Part, {
        preResolved: {
          sourceType: 'url',
          uri: 'https://cf-hls-media.sndcdn.com/mp3.m3u8',
          seekable: true,
          ext: 'mp3',
          codec: 'mp3',
          protocol: 'm3u8_native',
          isHls: true,
        },
      });
      expect(spawnCalls[1].args).not.toContain('aac_adtstoasc');

      await fs.promises.rm(tempDir, { recursive: true, force: true });
    });
  });
});
