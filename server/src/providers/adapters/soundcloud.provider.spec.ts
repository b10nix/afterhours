import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  isSoundCloudPreview,
  parseSoundCloudJsonLines,
  selectBestSoundCloudFormat,
} from './soundcloud-preview.util';
import { SoundCloudPreviewOnlyError, SoundCloudProvider } from './soundcloud.provider';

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
      expect(resolved).toEqual({
        sourceType: 'url',
        uri: 'https://cf-media.sndcdn.com/real.m4a',
        bitrateKbps: 128,
        seekable: true,
        durationMs: 185000,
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
});
