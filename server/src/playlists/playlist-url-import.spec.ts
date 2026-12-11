import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { EventEmitter } from 'events';
import * as dns from 'dns';
import Redis from 'ioredis';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { SoundCloudPreviewOnlyError } from '../providers/adapters/soundcloud.provider';
import { UrlValidator } from '../providers/security/url-validator';
import { PlaylistImportService } from './playlist-import.service';
import {
  PlaylistTrackMatcherService,
  evaluatePlaylistCandidate,
  hasStrictVersionParity,
} from './playlist-track-matcher.service';
import { PlaylistUrlExtractorService } from './playlist-url-extractor.service';
import { PlaylistsService } from './playlists.service';

interface MockHttpsPlan {
  statusCode: number;
  headers?: Record<string, string>;
  chunks?: Array<Buffer | string>;
  remoteAddress?: string;
  triggerTimeout?: boolean;
}

function mockPinnedHttpsSequence(plans: Array<MockHttpsPlan | ((opts: any) => MockHttpsPlan)>) {
  const recordedOptions: any[] = [];
  const pinnedResults: Array<{ address: string; family: number }> = [];
  let idx = 0;

  const spy = jest.spyOn(require('https'), 'request').mockImplementation((opts: any, cb: any) => {
    recordedOptions.push(opts);
    const planRaw = plans[Math.min(idx++, Math.max(0, plans.length - 1))];
    const plan = typeof planRaw === 'function' ? planRaw(opts) : planRaw;

    if (typeof opts.lookup === 'function') {
      opts.lookup(opts.hostname, { all: true }, (_err: any, list: any[]) => {
        if (Array.isArray(list) && list[0]) {
          pinnedResults.push({ address: list[0].address, family: list[0].family });
        }
      });
    }

    const req = new EventEmitter() as any;
    let timeoutCb: (() => void) | undefined;
    req.setTimeout = jest.fn((_ms: number, fn: () => void) => {
      timeoutCb = fn;
      return req;
    });
    req.destroy = jest.fn((err?: Error) => {
      if (err) {
        queueMicrotask(() => req.emit('error', err));
      }
      return req;
    });
    req.end = jest.fn(() => {
      queueMicrotask(() => {
        if (plan.triggerTimeout) {
          timeoutCb?.();
          return;
        }
        const res = new EventEmitter() as any;
        res.statusCode = plan.statusCode;
        res.headers = Object.fromEntries(
          Object.entries(plan.headers || { 'content-type': 'text/html; charset=utf-8' }).map(
            ([k, v]) => [k.toLowerCase(), v],
          ),
        );
        res.socket = { remoteAddress: plan.remoteAddress ?? '93.184.216.34' };
        res.resume = jest.fn();
        res.destroy = jest.fn(() => {
          res.__destroyed = true;
        });

        cb(res);
        queueMicrotask(() => {
          if (res.__destroyed) return;
          for (const chunk of plan.chunks || []) {
            if (res.__destroyed) return;
            res.emit('data', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          if (!res.__destroyed) {
            res.emit('end');
          }
        });
      });
    });
    return req;
  });

  return { spy, recordedOptions, pinnedResults };
}

function allowPublicDnsExpectPrivateReject() {
  const origLookup = dns.promises.lookup.bind(dns.promises);
  return jest.spyOn(dns.promises, 'lookup').mockImplementation(async (hostname: string, opts?: any) => {
    if (
      hostname === '127.0.0.1' ||
      hostname === '169.254.169.254' ||
      hostname === 'localhost' ||
      hostname === '10.0.0.1'
    ) {
      return origLookup(hostname, opts);
    }
    const list = [{ address: '93.184.216.34', family: 4 }];
    return opts?.all ? (list as any) : (list[0] as any);
  });
}

const mkTrack = (overrides: Partial<NormalizedTrack>): NormalizedTrack => ({
  id: `${overrides.provider || 'youtube'}:${overrides.externalId || 'id1'}`,
  provider: 'youtube',
  externalId: 'id1',
  title: 'Midnight City',
  artistName: 'M83',
  durationMs: 243_000,
  sourceAttribution: 'YouTube',
  isPlayable: true,
  isAvailable: true,
  isPreviewOnly: false,
  isOfficialArtist: true,
  playbackCapabilities: { streamType: 'direct_url', seekable: true },
  ...overrides,
});

function createMemoryCache(): RedisCacheService {
  const cache = new RedisCacheService({
    get: (key: string, defaultVal?: unknown) =>
      key === 'redis.enabled' ? false : defaultVal,
  } as any);
  const timer = (cache as any).cleanupInterval;
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  return cache;
}

describe('URL Playlist Import (YouTube-First + Deezer/SoundCloud Fallback)', () => {
  describe('PlaylistUrlExtractorService — Platform Detection & Extraction', () => {
    beforeEach(() => {
      allowPublicDnsExpectPrivateReject();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('detects Spotify, Apple Music, and YouTube playlist URLs and rejects invalid/unsupported URLs', () => {
      const extractor = new PlaylistUrlExtractorService();

      expect(
        extractor.detectPlaylistPlatform(
          'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc',
        ).platform,
      ).toBe('spotify');

      expect(
        extractor.detectPlaylistPlatform(
          'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb',
        ).platform,
      ).toBe('apple_music');

      const yt = extractor.detectPlaylistPlatform(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLMC9KNkIncKtPzgY-5rmhvj7fax8fdxoj',
      );
      expect(yt.platform).toBe('youtube');
      expect(yt.externalPlaylistId).toBe('PLMC9KNkIncKtPzgY-5rmhvj7fax8fdxoj');

      expect(() => extractor.detectPlaylistPlatform('https://evil.example.com/playlist/123')).toThrow(
        BadRequestException,
      );
      expect(() => extractor.detectPlaylistPlatform('http://127.0.0.1:8080/playlist')).toThrow(
        BadRequestException,
      );
    });

    it('extracts YouTube playlist tracks preserving order, duplicates, durations, and unavailable items', async () => {
      const mockRunner: any = {
        execute: jest.fn().mockResolvedValue(
          JSON.stringify({
            title: 'Midnight Coding',
            description: 'Chill synth selection',
            entries: [
              { id: 'vid1', title: 'M83 - Midnight City', duration: 243 },
              { id: 'vid2', title: '[Deleted video]', duration: 0 },
              { id: 'vid1', title: 'M83 - Midnight City', duration: 243 },
            ],
          }),
        ),
      };

      const extractor = new PlaylistUrlExtractorService(mockRunner);
      const res = await extractor.extractPlaylist(
        'https://www.youtube.com/playlist?list=PLMC9KNkIncKtPzgY-5rmhvj7fax8fdxoj',
      );

      expect(res.platform).toBe('youtube');
      expect(res.title).toBe('Midnight Coding');
      expect(res.tracks).toHaveLength(3);
      expect(res.tracks[0]).toMatchObject({
        position: 0,
        artist: 'M83',
        title: 'Midnight City',
        durationMs: 243000,
        sourceTrackId: 'vid1',
        isUnavailable: false,
      });
      expect(res.tracks[1].isUnavailable).toBe(true);
      expect(res.tracks[2]).toMatchObject({
        position: 2,
        title: 'Midnight City',
        sourceTrackId: 'vid1',
      });
    });

    it('extracts public Spotify embed playlist preserving duplicates and exact order', async () => {
      const nextData = {
        props: {
          pageProps: {
            state: {
              data: {
                entity: {
                  name: 'Afterhours Favorites',
                  subtitle: 'Spotify Curator',
                  coverArt: { sources: [{ url: 'https://i.scdn.co/cover.jpg' }] },
                  trackList: [
                    { title: 'Time', subtitle: 'Hans Zimmer', duration: 275000, uri: 'spotify:track:1' },
                    { title: 'Resonance', subtitle: 'HOME', duration: 212000, uri: 'spotify:track:2' },
                    { title: 'Time', subtitle: 'Hans Zimmer', duration: 275000, uri: 'spotify:track:1' },
                  ],
                },
              },
            },
          },
        },
      };
      const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`;
      mockPinnedHttpsSequence([{ statusCode: 200, chunks: [html] }]);

      const extractor = new PlaylistUrlExtractorService();
      const res = await extractor.extractPlaylist(
        'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      );

      expect(res.platform).toBe('spotify');
      expect(res.title).toBe('Afterhours Favorites');
      expect(res.coverUrl).toBe('https://i.scdn.co/cover.jpg');
      expect(res.isComplete).toBe(true);
      expect(res.truncated).toBe(false);
      expect(res.warnings).toEqual([]);
      expect(res.tracks).toHaveLength(3);
      expect(res.tracks.map((t) => t.title)).toEqual(['Time', 'Resonance', 'Time']);
      expect(res.tracks[0].artist).toBe('Hans Zimmer');
    });

    it('extracts public Apple Music playlist from JSON-LD metadata and handles serialized-server-data + partial truncation', async () => {
      const ldJson = {
        '@type': 'MusicPlaylist',
        name: 'Late Night Jazz',
        image: 'https://is1-mzstatic.com/cover.jpg',
        track: [
          { name: 'So What', byArtist: { name: 'Miles Davis' }, duration: 'PT9M22S' },
          { name: 'Blue in Green', byArtist: [{ name: 'Miles Davis' }], duration: 'PT5M27S' },
        ],
      };
      mockPinnedHttpsSequence([
        {
          statusCode: 200,
          chunks: [`<html><script type="application/ld+json">${JSON.stringify(ldJson)}</script></html>`],
        },
      ]);

      const extractor = new PlaylistUrlExtractorService();
      const res = await extractor.extractPlaylist(
        'https://music.apple.com/us/playlist/late-night-jazz/pl.1234567890abcdef',
      );

      expect(res.platform).toBe('apple_music');
      expect(res.title).toBe('Late Night Jazz');
      expect(res.isComplete).toBe(true);
      expect(res.tracks).toEqual([
        expect.objectContaining({ title: 'So What', artist: 'Miles Davis', durationMs: 562000 }),
        expect.objectContaining({ title: 'Blue in Green', artist: 'Miles Davis', durationMs: 327000 }),
      ]);

      // Serialized-server-data fallback with partial trackCount > extracted count
      const serverData = {
        data: [
          {
            kind: 'playlist-detail-header',
            title: 'Synth Archive',
            trackCount: 40,
            artwork: { url: 'https://is1-mzstatic.com/art/{w}x{h}bb.jpg' },
          },
          { title: 'Track 1', artistName: 'Artist 1', duration: 195000 },
        ],
      };
      mockPinnedHttpsSequence([
        {
          statusCode: 200,
          chunks: [`<html><script id="serialized-server-data">${JSON.stringify(serverData)}</script></html>`],
        },
      ]);
      const fallbackRes = await extractor.extractPlaylist(
        'https://music.apple.com/us/playlist/synth-archive/pl.9876543210abcdef',
      );
      expect(fallbackRes.title).toBe('Synth Archive');
      expect(fallbackRes.coverUrl).toBe('https://is1-mzstatic.com/art/600x600bb.jpg');
      expect(fallbackRes.isComplete).toBe(false);
      expect(fallbackRes.truncated).toBe(true);
      expect(fallbackRes.sourceTrackCount).toBe(40);
      expect(fallbackRes.warnings[0]).toContain('1 of 40');
    });

    it('supports Spotify continuation pages and reports partial extraction when public embed truncates', async () => {
      const page1 = {
        props: {
          pageProps: {
            state: {
              data: {
                entity: {
                  name: 'Multi-Page Mix',
                  totalTracks: 4,
                  nextPageUrl: '/embed/playlist/37i9dQZF1DXcBWIGoYBM5M?offset=2',
                  trackList: [
                    { title: 'One', subtitle: 'Artist 1', duration: 180000 },
                    { title: 'One', subtitle: 'Artist 1', duration: 180000 },
                  ],
                },
              },
            },
          },
        },
      };
      const page2 = {
        props: {
          pageProps: {
            state: {
              data: {
                entity: {
                  totalTracks: 4,
                  trackList: [{ title: 'Three', subtitle: 'Artist 3', duration: 200000 }],
                },
              },
            },
          },
        },
      };

      mockPinnedHttpsSequence([
        { statusCode: 200, chunks: [`<script id="__NEXT_DATA__">${JSON.stringify(page1)}</script>`] },
        { statusCode: 200, chunks: [`<script id="__NEXT_DATA__">${JSON.stringify(page2)}</script>`] },
      ]);

      const extractor = new PlaylistUrlExtractorService();
      const partialRes = await extractor.extractPlaylist(
        'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      );
      // Order and duplicates preserved across pages, and 3 < declared 4 triggers partial warning!
      expect(partialRes.tracks.map((t) => t.title)).toEqual(['One', 'One', 'Three']);
      expect(partialRes.isComplete).toBe(false);
      expect(partialRes.truncated).toBe(true);
      expect(partialRes.sourceTrackCount).toBe(4);
      expect(partialRes.warnings[0]).toContain('3 of 4');
    });

    it('detects YouTube >250 playlist truncation and preserves first 250 tracks with warning', async () => {
      const entries = Array.from({ length: 251 }, (_, i) => ({
        id: `vid_${i}`,
        title: `Artist ${i} - Track ${i}`,
        duration: 180,
      }));
      const mockRunner: any = {
        execute: jest.fn().mockResolvedValue(
          JSON.stringify({
            title: 'Massive Mix',
            playlist_count: 320,
            entries,
          }),
        ),
      };
      const extractor = new PlaylistUrlExtractorService(mockRunner);
      const res = await extractor.extractPlaylist(
        'https://www.youtube.com/playlist?list=PLMC9KNkIncKtPzgY-5rmhvj7fax8fdxoj',
      );
      expect(mockRunner.execute).toHaveBeenCalledWith(
        expect.arrayContaining(['--playlist-end', '251']),
        expect.any(Object),
      );
      expect(res.tracks).toHaveLength(250);
      expect(res.isComplete).toBe(false);
      expect(res.truncated).toBe(true);
      expect(res.sourceTrackCount).toBe(320);
      expect(res.warnings[0]).toContain('250');
    });
  });

  describe('PlaylistTrackMatcherService — YouTube First, Version Parity & Validated Fallback', () => {
    it('enforces strict version parity for Live, Remix, Acoustic, Instrumental, Karaoke, Cover, Slowed, Sped Up', () => {
      expect(hasStrictVersionParity('Midnight City', 'Midnight City (Live at Coachella)')).toBe(false);
      expect(hasStrictVersionParity('Midnight City', 'Midnight City - Eric Prydz Remix')).toBe(false);
      expect(hasStrictVersionParity('Midnight City', 'Midnight City (Acoustic Cover)')).toBe(false);
      expect(hasStrictVersionParity('Midnight City', 'Midnight City Karaoke Version')).toBe(false);
      expect(hasStrictVersionParity('Midnight City', 'Midnight City (Slowed + Reverb)')).toBe(false);
      expect(hasStrictVersionParity('Midnight City (Live)', 'Midnight City (Live at Red Rocks)')).toBe(true);
      expect(hasStrictVersionParity('Midnight City (Live)', 'Midnight City')).toBe(false);
    });

    it('Stage 1 accepts exact/verified/high-confidence YouTube match immediately without querying fallback providers', async () => {
      const youtubeProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({ externalId: 'yt-exact-1', title: 'Midnight City', artistName: 'M83' }),
        ]),
      };
      const soundcloudProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn(),
      };
      const deezerProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn(),
      };
      const providerManager: any = {
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        }),
      };

      const matcher = new PlaylistTrackMatcherService(
        providerManager,
        youtubeProvider,
        deezerProvider,
        soundcloudProvider,
      );

      const res = await matcher.matchTrack(
        { position: 0, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
        'spotify',
      );

      expect(res.status).toBe('youtube_matched');
      expect(res.provider).toBe('youtube');
      expect(res.externalId).toBe('yt-exact-1');
      expect(res.matchTier).toBe('verified_exact');
      expect(soundcloudProvider.searchTracks).not.toHaveBeenCalled();
      expect(deezerProvider.searchTracks).not.toHaveBeenCalled();
    });

    it('Stage 2 runs SoundCloud + Deezer concurrently when YouTube finds only cover/remix mismatch and prefers validated progressive SoundCloud over Deezer preview-only', async () => {
      const youtubeProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          // Cover mismatch — must be rejected
          mkTrack({ externalId: 'yt-cover', title: 'Midnight City (Acoustic Cover)', artistName: 'Random Cover' }),
        ]),
      };
      const soundcloudProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({
            provider: 'soundcloud',
            externalId: 'sc-full-1',
            title: 'Midnight City',
            artistName: 'M83',
            durationMs: 243_000,
          }),
        ]),
        resolvePlayback: jest.fn().mockResolvedValue({
          sourceType: 'url',
          uri: 'https://cf-media.sndcdn.com/full.m4a',
          seekable: true,
          durationMs: 243_000,
          isHls: false,
          isPreviewOnly: false,
        }),
      };
      const deezerProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({
            provider: 'deezer',
            externalId: 'dz-prev-1',
            title: 'Midnight City',
            artistName: 'M83',
            durationMs: 243_000,
            isPreviewOnly: true,
            isPlayable: false,
          }),
        ]),
      };
      const canonicalCatalog: any = {
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'canon-dz-1' },
          asset: { id: 'asset-1' },
        }),
      };
      const fullTrackResolver: any = {
        resolveCanonicalTrack: jest.fn().mockResolvedValue({
          canonicalTrackId: 'canon-dz-1',
          status: 'preview_only',
          playable: false,
          isPreviewOnly: true,
        }),
      };
      const providerManager: any = {
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        }),
      };

      const matcher = new PlaylistTrackMatcherService(
        providerManager,
        youtubeProvider,
        deezerProvider,
        soundcloudProvider,
        canonicalCatalog,
        fullTrackResolver,
      );

      const res = await matcher.matchTrack(
        { position: 0, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
        'spotify',
      );

      expect(res.status).toBe('fallback_matched');
      expect(res.provider).toBe('soundcloud');
      expect(res.externalId).toBe('sc-full-1');
      expect(res.matchMethod).toBe('soundcloud_fallback_progressive');
      expect(res.resolvedSource?.uri).toBe('https://cf-media.sndcdn.com/full.m4a');
    });

    it('rejects medium/low confidence fuzzy candidates and SoundCloud preview-only tracks -> unmatched', async () => {
      const youtubeProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({ externalId: 'yt-weak', title: 'Completely Different Song', artistName: 'Other' }),
        ]),
      };
      const soundcloudProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({
            provider: 'soundcloud',
            externalId: 'sc-snip',
            title: 'Rare Track',
            artistName: 'Rare Artist',
            durationMs: 200_000,
          }),
        ]),
        resolvePlayback: jest.fn().mockRejectedValue(new SoundCloudPreviewOnlyError()),
      };
      const providerManager: any = {
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        }),
      };

      const matcher = new PlaylistTrackMatcherService(
        providerManager,
        youtubeProvider,
        undefined,
        soundcloudProvider,
      );

      const res = await matcher.matchTrack(
        { position: 0, title: 'Rare Track', artist: 'Rare Artist', durationMs: 200_000 },
        'apple_music',
      );
      expect(res.status).toBe('unmatched');
      expect(res.provider).toBeNull();
    });

    it('rejects weak single-token candidates in evaluatePlaylistCandidate', () => {
      const weak = evaluatePlaylistCandidate(
        'Kendrick Lamar',
        'Alright',
        219_000,
        mkTrack({ title: 'Everything Is Alright', artistName: 'Motion City Soundtrack', durationMs: 223_000 }),
      );
      expect(weak).toBeNull();
    });
  });

  describe('PlaylistImportService — Order, Duplicates, Unmatched Preservation, Idempotency & Retry', () => {
    it('imports Spotify playlist automatically preserving order, duplicates, unmatched items, and supports retry', async () => {
      const createdPlaylists: any[] = [];
      const createdItems: any[] = [];

      const playlistsServiceMock: Partial<PlaylistsService> = {
        createImportedPlaylist: jest.fn(async (_uid, params) => {
          const persistedItems = params.items.map((it: any, idx: number) => ({
            ...it,
            id: `item-${idx}`,
          }));
          const pl = { id: 'pl-uuid-1', ...params, items: persistedItems };
          createdPlaylists.push(pl);
          createdItems.push(...persistedItems);
          return pl as any;
        }),
        updateImportedPlaylistItem: jest.fn(async (_plId, _uid, itemId, upd) => {
          const idx = createdItems.findIndex((it) => it.id === itemId);
          if (idx === -1) return false;
          createdItems[idx] = { ...createdItems[idx], ...upd };
          return true;
        }),
      };

      let trackSeq = 0;
      const trackRepo: any = {
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => ({ ...x, id: `00000000-0000-4000-8000-00000000000${++trackSeq}` })),
      };
      const trackSourceRepo: any = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => x),
      };

      const extractorMock: any = {
        detectPlaylistPlatform: (url: string) => ({
          platform: 'spotify',
          normalizedUrl: url,
          externalPlaylistId: 'sp123',
          hostname: 'open.spotify.com',
        }),
        extractPlaylist: jest.fn().mockResolvedValue({
          platform: 'spotify',
          sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          externalPlaylistId: '37i9dQZF1DXcBWIGoYBM5M',
          title: 'Night Drive',
          coverUrl: 'https://i.scdn.co/night.jpg',
          tracks: [
            { position: 0, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
            { position: 1, title: 'Ghost Track', artist: 'Unknown Nobody', durationMs: 190_000 },
            { position: 2, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
          ],
        }),
      };

      let retryPass = false;
      const matcherMock: any = {
        matchTrack: jest.fn(async (trk) => {
          if (trk.title === 'Midnight City') {
            return {
              position: trk.position,
              originalTitle: trk.title,
              originalArtist: trk.artist,
              originalDurationMs: trk.durationMs,
              status: 'youtube_matched',
              provider: 'youtube',
              externalId: 'yt-midnight',
              matchedTitle: 'Midnight City',
              matchedArtist: 'M83',
              durationMs: 243_000,
              artworkUrl: null,
              matchTier: 'verified_exact',
              matchMethod: 'youtube_verified_exact',
              confidence: 0.98,
              reason: 'Matched on YouTube',
            };
          }
          if (retryPass) {
            return {
              position: trk.position,
              originalTitle: trk.title,
              originalArtist: trk.artist,
              originalDurationMs: trk.durationMs,
              status: 'fallback_matched',
              provider: 'soundcloud',
              externalId: 'sc-ghost',
              matchedTitle: 'Ghost Track',
              matchedArtist: 'Unknown Nobody',
              durationMs: 190_000,
              artworkUrl: null,
              matchTier: 'high_confidence',
              matchMethod: 'soundcloud_fallback_progressive',
              confidence: 0.85,
              reason: 'Found on retry',
            };
          }
          return {
            position: trk.position,
            originalTitle: trk.title,
            originalArtist: trk.artist,
            originalDurationMs: trk.durationMs,
            status: 'unmatched',
            provider: null,
            externalId: null,
            matchedTitle: null,
            matchedArtist: null,
            durationMs: 0,
            artworkUrl: null,
            matchTier: null,
            matchMethod: 'unmatched',
            confidence: 0,
            reason: 'No match yet',
          };
        }),
      };

      const importService = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        playlistsServiceMock as PlaylistsService,
        undefined,
        extractorMock,
        matcherMock,
      );

      const job = await importService.startUrlImport('user-1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'key-1',
        waitForCompletion: true,
      });

      expect(job.stage).toBe('completed');
      expect(job.playlistId).toBe('pl-uuid-1');
      expect(job.summary).toEqual({
        youtubeMatched: 2,
        fallbackMatched: 0,
        unmatched: 1,
        failed: 0,
      });

      // Exact order + duplicate preserved + unmatched row preserved visibly
      expect(createdItems).toHaveLength(3);
      expect(createdItems[0].isAvailable).toBe(true);
      expect(createdItems[0].trackId).toBeTruthy();
      expect(createdItems[1]).toEqual({
        id: 'item-1',
        trackId: null,
        titleOverride: 'Ghost Track',
        artistOverride: 'Unknown Nobody',
        isAvailable: false,
      });
      // Duplicate at position 2 shares same Track UUID without stripping duplicate!
      expect(createdItems[2].trackId).toBe(createdItems[0].trackId);
      expect(createdItems[2].isAvailable).toBe(true);

      // Idempotency returns existing job instead of re-creating playlist
      const dupCall = await importService.startUrlImport('user-1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'key-1',
        waitForCompletion: true,
      });
      expect(dupCall.jobId).toBe(job.jobId);
      expect(createdPlaylists).toHaveLength(1);

      // Retry updates only previously unmatched item in place
      retryPass = true;
      const retried = await importService.retryImportJob('user-1', job.jobId);
      expect(retried.summary.fallbackMatched).toBe(1);
      expect(retried.summary.unmatched).toBe(0);
      expect(createdItems[1].isAvailable).toBe(true);
      expect(createdItems[1].trackId).toBeTruthy();
    });
  });

  describe('Security & Bounds — DNS Pinning, Redirect Validation, Content-Type, Streaming Body Cap & Covers', () => {
    beforeEach(() => {
      allowPublicDnsExpectPrivateReject();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('pins resolved public IP onto outbound TLS socket with SNI/cert verification intact (prevents DNS rebinding TOCTOU)', async () => {
      const nextData = {
        props: {
          pageProps: {
            state: {
              data: {
                entity: {
                  name: 'Pinned Safe',
                  trackList: [{ title: 'Track A', subtitle: 'Artist A', duration: 180000 }],
                },
              },
            },
          },
        },
      };
      // First DNS lookup yields public IP; any rogue second lookup would yield 127.0.0.1
      jest
        .spyOn(dns.promises, 'lookup')
        .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as any)
        .mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as any);

      const { recordedOptions, pinnedResults } = mockPinnedHttpsSequence([
        {
          statusCode: 200,
          remoteAddress: '93.184.216.34',
          chunks: [`<script id="__NEXT_DATA__">${JSON.stringify(nextData)}</script>`],
        },
      ]);

      const extractor = new PlaylistUrlExtractorService();
      const res = await extractor.extractPlaylist(
        'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      );
      expect(res.title).toBe('Pinned Safe');
      expect(recordedOptions[0].servername).toBe('open.spotify.com');
      expect(recordedOptions[0].rejectUnauthorized).toBe(true);
      expect(recordedOptions[0].headers.Host).toBe('open.spotify.com');
      expect(recordedOptions[0].agent).toBe(false);
      expect(pinnedResults).toEqual([{ address: '93.184.216.34', family: 4 }]);
    });

    it('rejects private/reserved connected socket peer IPs and unexpected Content-Types before parsing', async () => {
      const extractor = new PlaylistUrlExtractorService();

      // Socket remoteAddress is loopback even if request setup mocked
      mockPinnedHttpsSequence([
        {
          statusCode: 200,
          remoteAddress: '127.0.0.1',
          chunks: ['<html>ok</html>'],
        },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();

      // Reject non-HTML content types cleanly (application/json, application/octet-stream, image/png)
      for (const badCt of ['application/json', 'application/octet-stream', 'image/png', '']) {
        mockPinnedHttpsSequence([
          {
            statusCode: 200,
            headers: { 'content-type': badCt },
            chunks: ['{"binary":true}'],
          },
        ]);
        await expect(
          extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
        ).rejects.toThrow();
      }
    });

    it('rejects redirects to disallowed hosts and private/loopback IPs', async () => {
      const extractor = new PlaylistUrlExtractorService();

      mockPinnedHttpsSequence([
        { statusCode: 302, headers: { location: 'https://evil.example.com/steal' } },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();

      mockPinnedHttpsSequence([
        { statusCode: 302, headers: { location: 'https://127.0.0.1/internal' } },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();
    });

    it('rejects redirect loops, exceeding 4 redirect hops, and socket timeouts', async () => {
      const extractor = new PlaylistUrlExtractorService();

      // Redirect loop A -> B -> A
      mockPinnedHttpsSequence([
        { statusCode: 302, headers: { location: 'https://open.spotify.com/embed/playlist/loopB' } },
        {
          statusCode: 302,
          headers: { location: 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M' },
        },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();

      // > 4 redirects
      let hop = 0;
      mockPinnedHttpsSequence([
        () => ({
          statusCode: 302,
          headers: { location: `https://open.spotify.com/embed/playlist/hop${++hop}` },
        }),
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();

      // Request timeout
      mockPinnedHttpsSequence([{ statusCode: 200, triggerTimeout: true }]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();
    });

    it('aborts oversized HTML responses via streaming reader even with missing or misleading Content-Length', async () => {
      const extractor = new PlaylistUrlExtractorService();
      const bigChunk = Buffer.alloc(2 * 1024 * 1024, 65); // 2 MB x 2 = 4 MB > 3 MB cap

      mockPinnedHttpsSequence([
        {
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          chunks: [bigChunk, bigChunk],
        },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();

      mockPinnedHttpsSequence([
        {
          statusCode: 200,
          headers: { 'content-type': 'text/html', 'content-length': '512' },
          chunks: [bigChunk, bigChunk],
        },
      ]);
      await expect(
        extractor.extractPlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
      ).rejects.toThrow();
    });

    it('sanitizes unsafe coverUrl schemes/private IPs without failing playlist extraction', async () => {
      const extractor = new PlaylistUrlExtractorService();

      for (const unsafeCover of [
        'http://cdn.example.com/cover.jpg',
        'javascript:alert(1)',
        'https://127.0.0.1/secret.jpg',
        'https://user:pass@i.scdn.co/cover.jpg',
        'https://i.scdn.co:8443/cover.jpg',
      ]) {
        const nextData = {
          props: {
            pageProps: {
              state: {
                data: {
                  entity: {
                    name: 'Safe Playlist',
                    coverArt: { sources: [{ url: unsafeCover }] },
                    trackList: [{ title: 'Song A', subtitle: 'Artist A', duration: 180000 }],
                  },
                },
              },
            },
          },
        };
        mockPinnedHttpsSequence([
          {
            statusCode: 200,
            chunks: [
              `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`,
            ],
          },
        ]);

        const extracted = await extractor.extractPlaylist(
          'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        );
        expect(extracted.coverUrl).toBeNull();
        expect(extracted.tracks).toHaveLength(1);
      }
    });
  });

  describe('Admin youtubeMode Policy Enforcement (on / fallback_only / off)', () => {
    it('youtubeMode=off skips YouTube completely and matches via Deezer/SoundCloud fallback', async () => {
      const youtubeProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn(),
      };
      const soundcloudProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn().mockResolvedValue([
          mkTrack({
            provider: 'soundcloud',
            externalId: 'sc-off-1',
            title: 'Midnight City',
            artistName: 'M83',
            durationMs: 243_000,
          }),
        ]),
        resolvePlayback: jest.fn().mockResolvedValue({
          uri: 'https://cf-media.sndcdn.com/full.m4a',
          sourceType: 'direct_url',
        }),
      };
      const providerManager: any = {
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        }),
      };

      const matcher = new PlaylistTrackMatcherService(
        providerManager,
        youtubeProvider,
        undefined,
        soundcloudProvider,
      );
      const res = await matcher.matchTrack(
        { position: 0, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
        'spotify',
      );
      expect(youtubeProvider.searchTracks).not.toHaveBeenCalled();
      expect(res.status).toBe('fallback_matched');
      expect(res.provider).toBe('soundcloud');
    });

    it('youtubeMode=fallback_only tries Deezer/SoundCloud first and falls back to YouTube only when needed', async () => {
      const calls: string[] = [];
      const youtubeProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn(async () => {
          calls.push('youtube');
          return [mkTrack({ externalId: 'yt-fb-1', title: 'Midnight City', artistName: 'M83' })];
        }),
      };
      const soundcloudProvider: any = {
        isEnabled: () => true,
        searchTracks: jest.fn(async () => {
          calls.push('soundcloud');
          return [];
        }),
      };
      const providerManager: any = {
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'fallback_only',
        }),
      };

      const matcher = new PlaylistTrackMatcherService(
        providerManager,
        youtubeProvider,
        undefined,
        soundcloudProvider,
      );
      const res = await matcher.matchTrack(
        { position: 0, title: 'Midnight City', artist: 'M83', durationMs: 243_000 },
        'spotify',
      );
      expect(calls).toEqual(['soundcloud', 'youtube']);
      expect(res.status).toBe('fallback_matched');
      expect(res.provider).toBe('youtube');
      expect(res.matchMethod).toContain('youtube_fallback');
    });
  });

  describe('Redis-Authoritative Jobs, Restart Recovery, Concurrency Limits, Rate Limits & TrackAsset Linking', () => {
    function createDeps(cache: RedisCacheService, options?: { matchDelayMs?: number }) {
      const playlists: any[] = [];
      const itemsByPlaylist = new Map<string, any[]>();

      const playlistsService: Partial<PlaylistsService> = {
        createImportedPlaylist: jest.fn(async (_uid, params) => {
          const id = `pl-${playlists.length + 1}`;
          const items = params.items.map((it: any, idx: number) => ({
            ...it,
            id: `${id}-item-${idx}`,
          }));
          const pl = { id, ...params, items };
          playlists.push(pl);
          itemsByPlaylist.set(id, items);
          return pl as any;
        }),
        updateImportedPlaylistItem: jest.fn(async (plId, _uid, itemId, upd) => {
          const list = itemsByPlaylist.get(plId) || [];
          const idx = list.findIndex((it) => it.id === itemId);
          if (idx === -1) return false;
          list[idx] = { ...list[idx], ...upd };
          return true;
        }),
      };

      let trackSeq = 0;
      const trackRepo: any = {
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => ({
          ...x,
          id: `00000000-0000-4000-8000-00000000${String(++trackSeq).padStart(4, '0')}`,
        })),
      };
      const trackSourceRepo: any = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => x),
      };
      const canonicalCatalog: any = {
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'canon-1' },
          asset: { id: 'asset-1' },
        }),
      };

      let activeMatches = 0;
      let peakActiveMatches = 0;
      let retryMode = false;

      const extractor: any = {
        detectPlaylistPlatform: (url: string) => ({
          platform: 'spotify',
          normalizedUrl: url,
          externalPlaylistId: 'sp1',
          hostname: 'open.spotify.com',
        }),
        extractPlaylist: jest.fn(async () => ({
          platform: 'spotify',
          sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          externalPlaylistId: 'sp1',
          title: 'Resilience Mix',
          coverUrl: null,
          tracks: [
            { position: 0, title: 'Song Zero', artist: 'Artist A', durationMs: 200_000 },
            { position: 1, title: 'Song One', artist: 'Artist B', durationMs: 210_000 },
            { position: 2, title: 'Song Two', artist: 'Artist C', durationMs: 220_000 },
            { position: 3, title: 'Song Three', artist: 'Artist D', durationMs: 230_000 },
          ],
        })),
      };

      const matcher: any = {
        matchTrack: jest.fn(async (trk) => {
          activeMatches += 1;
          peakActiveMatches = Math.max(peakActiveMatches, activeMatches);
          try {
            if (options?.matchDelayMs) {
              await new Promise((r) => setTimeout(r, options.matchDelayMs));
            }
            if (trk.title === 'Song Two' && !retryMode) {
              return {
                position: trk.position,
                originalTitle: trk.title,
                originalArtist: trk.artist,
                originalDurationMs: trk.durationMs,
                status: 'unmatched',
                provider: null,
                externalId: null,
                matchedTitle: null,
                matchedArtist: null,
                durationMs: 0,
                artworkUrl: null,
                matchTier: null,
                matchMethod: 'unmatched',
                confidence: 0,
                reason: 'Temporarily unmatched',
              };
            }
            return {
              position: trk.position,
              originalTitle: trk.title,
              originalArtist: trk.artist,
              originalDurationMs: trk.durationMs,
              status: 'youtube_matched',
              provider: 'youtube',
              externalId: `yt-${trk.position}`,
              matchedTitle: trk.title,
              matchedArtist: trk.artist,
              durationMs: trk.durationMs,
              artworkUrl: null,
              matchTier: 'verified_exact',
              matchMethod: 'youtube_verified_exact',
              confidence: 0.96,
              reason: 'Matched',
            };
          } finally {
            activeMatches -= 1;
          }
        }),
      };

      const svc = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        playlistsService as PlaylistsService,
        undefined,
        extractor,
        matcher,
        canonicalCatalog,
        cache,
      );

      return {
        svc,
        playlists,
        itemsByPlaylist,
        canonicalCatalog,
        playlistsService,
        setRetryMode: (v: boolean) => {
          retryMode = v;
        },
        getPeakActiveMatches: () => peakActiveMatches,
        makeFreshInstance: () =>
          new PlaylistImportService(
            trackRepo,
            trackSourceRepo,
            playlistsService as PlaylistsService,
            undefined,
            extractor,
            matcher,
            canonicalCatalog,
            cache,
          ),
      };
    }

    it('recovers jobs & idempotency across service restarts, enforces cross-user 403, and links TrackAsset.legacyTrackId', async () => {
      const cache = createMemoryCache();
      const deps = createDeps(cache);

      // Simultaneous identical calls with idempotencyKey create only one playlist & job
      const [j1, j2] = await Promise.all([
        deps.svc.startUrlImport('user-1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'same-key-1',
          waitForCompletion: true,
        }),
        deps.svc.startUrlImport('user-1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'same-key-1',
          waitForCompletion: true,
        }),
      ]);
      expect(j1.jobId).toBe(j2.jobId);
      expect(deps.playlists).toHaveLength(1);

      // Links TrackAsset.legacyTrackId after Track row save
      expect(deps.canonicalCatalog.upsertProviderTrackAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'youtube',
          legacyTrackId: expect.stringMatching(/^00000000-/),
        }),
      );

      // Simulate restart: new PlaylistImportService instance recovers job & honors idempotency
      const freshSvc = deps.makeFreshInstance();
      const recovered = await freshSvc.getImportJob('user-1', j1.jobId);
      expect(recovered.jobId).toBe(j1.jobId);
      expect(recovered.stage).toBe('completed');

      const idempAfterRestart = await freshSvc.startUrlImport('user-1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'same-key-1',
        waitForCompletion: true,
      });
      expect(idempAfterRestart.jobId).toBe(j1.jobId);
      expect(deps.playlists).toHaveLength(1);

      // Cross-user access fails with 403 Forbidden
      await expect(freshSvc.getImportJob('user-other', j1.jobId)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(freshSvc.retryImportJob('user-other', j1.jobId)).rejects.toThrow(
        ForbiddenException,
      );

      // Reorder & remove item-0 in playlist, then retry on freshSvc: targets exact PlaylistItem.id (pl-1-item-2)
      const list = deps.itemsByPlaylist.get('pl-1')!;
      const reordered = [list[2], list[1], list[3]]; // item-2 moved to index 0, item-0 deleted!
      deps.itemsByPlaylist.set('pl-1', reordered);

      deps.setRetryMode(true);
      const retried = await freshSvc.retryImportJob('user-1', j1.jobId);
      expect(retried.summary.unmatched).toBe(0);
      expect(reordered[0].id).toBe('pl-1-item-2');
      expect(reordered[0].isAvailable).toBe(true);
      expect(reordered[0].trackId).toBeTruthy();
      expect(deps.playlistsService.updateImportedPlaylistItem).toHaveBeenCalledWith(
        'pl-1',
        'user-1',
        'pl-1-item-2',
        expect.objectContaining({ isAvailable: true }),
      );
    });

    it('marks interrupted active jobs as recoverable failed after worker restart/shutdown', async () => {
      const cache = createMemoryCache();
      const deps = createDeps(cache);
      await cache.set(
        'playlist_import:job:interrupted-job-1',
        {
          jobId: 'interrupted-job-1',
          userId: 'user-1',
          sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          platform: 'spotify',
          status: 'active',
          stage: 'matching',
          playlistTitle: 'Half Done',
          playlistDescription: null,
          coverUrl: null,
          playlistId: null,
          totalTracks: 2,
          processedTracks: 0,
          summary: { youtubeMatched: 0, fallbackMatched: 0, unmatched: 0, failed: 0 },
          tracks: [],
          extractedTracks: [
            { position: 0, title: 'Song Zero', artist: 'Artist A', durationMs: 200_000 },
          ],
          error: null,
          createdAt: new Date(Date.now() - 120_000).toISOString(),
          updatedAt: new Date(Date.now() - 120_000).toISOString(),
          workerInstanceId: 'dead-worker-99',
          lastHeartbeatAt: Date.now() - 120_000,
        },
        3600,
      );

      const recovered = await deps.svc.getImportJob('user-1', 'interrupted-job-1');
      expect(recovered.stage).toBe('failed');
      expect(recovered.error).toContain('interrupted');

      deps.setRetryMode(true);
      const resumed = await deps.svc.retryImportJob('user-1', 'interrupted-job-1');
      expect(resumed.stage).toBe('completed');
      expect(resumed.playlistId).toBeTruthy();
    });

    it('enforces concurrent retry 409 conflict, per-user (1) & global (2) import capacity (429), match semaphore (<=3), and 6/min rate limit', async () => {
      const cache = createMemoryCache();
      const deps = createDeps(cache, { matchDelayMs: 120 });
      const secondInstance = deps.makeFreshInstance();

      // Start background job for user-1 (active)
      const bgJob1 = await deps.svc.startUrlImport('user-1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'u1-job-a',
        waitForCompletion: false,
      });

      // Concurrent retry while job is active fails with 409
      await expect(secondInstance.retryImportJob('user-1', bgJob1.jobId)).rejects.toThrow(
        ConflictException,
      );

      // Per-user active limit = 1 -> 429 IMPORT_CAPACITY_EXCEEDED (distinct request key)
      try {
        await secondInstance.startUrlImport('user-1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'u1-job-b',
          waitForCompletion: false,
        });
        throw new Error('Expected 429');
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
        expect((err as HttpException).getResponse()).toEqual(
          expect.objectContaining({ code: 'IMPORT_CAPACITY_EXCEEDED' }),
        );
      }

      // Second user occupies slot #2 (global limit = 2)
      const bgJob2 = await secondInstance.startUrlImport('user-2', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'u2-job-a',
        waitForCompletion: false,
      });

      // Third user hits global capacity limit = 2 -> 429
      try {
        await secondInstance.startUrlImport('user-3', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'u3-job-a',
          waitForCompletion: false,
        });
        throw new Error('Expected global 429');
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      }

      await deps.svc.onModuleDestroy();
      await secondInstance.onModuleDestroy();
      expect(bgJob1.jobId).not.toBe(bgJob2.jobId);
      expect(deps.getPeakActiveMatches()).toBeLessThanOrEqual(3);

      // RateLimitService classification and 6/min cap for playlist_import
      const rateLimit = new RateLimitService(cache);
      expect(rateLimit.classifyRoute('POST', '/api/playlists/import/url')).toBe('playlist_import');
      expect(rateLimit.classifyRoute('POST', '/api/playlists/import/jobs/job-1/retry')).toBe(
        'playlist_import',
      );
      for (let i = 0; i < 6; i++) {
        const chk = await rateLimit.consume('playlist_import', 'user:user-rate');
        expect(chk.allowed).toBe(true);
      }
      const blocked = await rateLimit.consume('playlist_import', 'user:user-rate');
      expect(blocked.allowed).toBe(false);
    });

    it('keeps active job alive >45s via periodic heartbeat & incremental progress, and aborts without stale overwrite when lock ownership is lost', async () => {
      const cache = createMemoryCache();
      const deps = createDeps(cache, { matchDelayMs: 35 });
      const svc = deps.svc as any;
      svc.heartbeatIntervalMs = 15;
      svc.progressFlushIntervalMs = 1;

      const refreshSpy = jest.spyOn(cache, 'refreshLock');
      const renewSlotsSpy = jest.spyOn(cache, 'renewImportCapacityLeases');

      const started = await deps.svc.startUrlImport('user-hb', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'hb-alive',
        waitForCompletion: false,
      });

      // Wait briefly so at least one heartbeat tick & intermediate snapshot flush run during matching
      await new Promise((r) => setTimeout(r, 60));

      // Even if a poll saw an old heartbeat >45s ago, valid lock keeps job active (never falsely marks failed)
      const snap = await cache.getCoordinationJson<any>(`playlist_import:job:${started.jobId}`);
      if (snap && snap.status === 'active') {
        snap.lastHeartbeatAt = new Date(Date.now() - 90_000).toISOString();
        await cache.setCoordinationJson(`playlist_import:job:${started.jobId}`, snap, 3600);
        const recoveredWhileLocked = await deps.makeFreshInstance().getImportJob('user-hb', started.jobId);
        expect(recoveredWhileLocked.status).toBe('active');
      }

      // Wait for completion
      for (let i = 0; i < 30; i++) {
        const cur = await deps.svc.getImportJob('user-hb', started.jobId);
        if (cur.stage === 'completed') break;
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(refreshSpy).toHaveBeenCalled();
      expect(renewSlotsSpy).toHaveBeenCalled();

      // Now test lost ownership: steal/fail lock during matching -> aborts cleanly & cannot overwrite newer snapshot
      const svc2Deps = createDeps(cache, { matchDelayMs: 40 });
      (svc2Deps.svc as any).heartbeatIntervalMs = 15;
      refreshSpy.mockResolvedValue(false);

      const errPromise = svc2Deps.svc
        .startUrlImport('user-lost', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'hb-lost',
          waitForCompletion: true,
        })
        .catch((e) => e);

      const caught = await errPromise;
      expect(caught).toBeInstanceOf(ConflictException);
      expect((caught.getResponse() as any).code).toBe('IMPORT_OWNERSHIP_LOST');
      expect(svc2Deps.playlists).toHaveLength(0);
    });

    it('enforces strict global matching cap <= 3 across 3 independent simulated instances even without sharing process-local counters', async () => {
      // Create 3 distinct RedisCacheService instances that share the same underlying backing store (simulating 3 separate pods)
      const sharedStore = new Map<string, { value: any; expiresAt: number }>();
      const sharedZsets = new Map<string, Map<string, number>>();
      const makeSharedCache = () => {
        const c = createMemoryCache();
        (c as any).memoryCache = sharedStore;
        (c as any).memoryZsets = sharedZsets;
        return c;
      };

      const cacheA = makeSharedCache();
      const cacheB = makeSharedCache();
      const cacheC = makeSharedCache();

      let globalInFlight = 0;
      let peakGlobalInFlight = 0;

      const buildPod = (cache: RedisCacheService, prefix: string) => {
        let seq = 0;
        const playlistsService: Partial<PlaylistsService> = {
          createImportedPlaylist: jest.fn(async (_uid, params) => ({
            id: `${prefix}-pl-${++seq}`,
            ...params,
            items: params.items.map((it: any, idx: number) => ({ ...it, id: `${prefix}-it-${idx}` })),
          })) as any,
          updateImportedPlaylistItem: jest.fn().mockResolvedValue(true),
        };
        const extractor: any = {
          detectPlaylistPlatform: (url: string) => ({
            platform: 'spotify',
            normalizedUrl: url,
            externalPlaylistId: 'sp1',
            hostname: 'open.spotify.com',
          }),
          extractPlaylist: jest.fn(async () => ({
            platform: 'spotify',
            sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
            externalPlaylistId: 'sp1',
            title: `${prefix} Mix`,
            coverUrl: null,
            tracks: Array.from({ length: 6 }, (_, i) => ({
              position: i,
              title: `${prefix}-Track-${i}`,
              artist: `Artist ${i}`,
              durationMs: 200_000,
            })),
            isComplete: true,
            truncated: false,
            sourceTrackCount: 6,
            warnings: [],
          })),
        };
        const matcher: any = {
          matchTrack: jest.fn(async (trk) => {
            globalInFlight += 1;
            peakGlobalInFlight = Math.max(peakGlobalInFlight, globalInFlight);
            try {
              await new Promise((r) => setTimeout(r, 25));
              return {
                position: trk.position,
                originalTitle: trk.title,
                originalArtist: trk.artist,
                originalDurationMs: 200_000,
                status: 'youtube_matched',
                provider: 'youtube',
                externalId: `yt-${prefix}-${trk.position}`,
                matchedTitle: trk.title,
                matchedArtist: trk.artist,
                durationMs: 200_000,
                artworkUrl: null,
                matchTier: 'verified_exact',
                matchMethod: 'youtube_verified_exact',
                confidence: 0.96,
                reason: 'Matched',
              };
            } finally {
              globalInFlight -= 1;
            }
          }),
        };
        const svc = new PlaylistImportService(
          {
            create: (x: any) => x,
            save: async (x: any) => ({ ...x, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}` }),
          } as any,
          { findOne: async () => null, create: (x: any) => x, save: async (x: any) => x } as any,
          playlistsService as PlaylistsService,
          undefined,
          extractor,
          matcher,
          undefined,
          cache,
        );
        return svc;
      };

      const podA = buildPod(cacheA, 'podA');
      const podB = buildPod(cacheB, 'podB');
      const podC = buildPod(cacheC, 'podC');

      const [resA, resB] = await Promise.all([
        podA.startUrlImport('user-pod-a', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'pod-a-1',
          waitForCompletion: true,
        }),
        podB.startUrlImport('user-pod-b', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'pod-b-1',
          waitForCompletion: true,
        }),
      ]);

      expect(resA.stage).toBe('completed');
      expect(resB.stage).toBe('completed');
      // Even with 2 simultaneous jobs trying 3 workers each (6 parallel demand), global ZSET cap strictly holds <= 3!
      expect(peakGlobalInFlight).toBeLessThanOrEqual(3);

      await Promise.all([podA.onModuleDestroy(), podB.onModuleDestroy(), podC.onModuleDestroy()]);
    });

    it('closes PostgreSQL/Redis crash window via durable import_job_id (prevents duplicate playlists on post-DB-commit crash & partial item recovery)', async () => {
      const cache = createMemoryCache();
      const dbPlaylists = new Map<string, any>();
      const dbItems = new Map<string, any[]>();
      let plSeq = 0;

      const plRepo: any = {
        create: jest.fn((x) => ({ ...x })),
        save: jest.fn(async (entity) => {
          if (entity.importJobId) {
            for (const existing of dbPlaylists.values()) {
              if (existing.importJobId === entity.importJobId) {
                const err: any = new Error('duplicate key value violates unique constraint');
                err.code = '23505';
                throw err;
              }
            }
          }
          const saved = { ...entity, id: entity.id || `db-pl-${++plSeq}` };
          dbPlaylists.set(saved.id, saved);
          return saved;
        }),
        findOne: jest.fn(async ({ where }: any) => {
          for (const pl of dbPlaylists.values()) {
            if (where?.importJobId && pl.importJobId === where.importJobId && pl.userId === where.userId) {
              return { ...pl, items: [...(dbItems.get(pl.id) || [])] };
            }
            if (where?.id && pl.id === where.id) {
              return { ...pl, items: [...(dbItems.get(pl.id) || [])] };
            }
          }
          return null;
        }),
      };
      const itemRepo: any = {
        create: jest.fn((x) => ({ ...x, id: `db-item-${Math.random().toString(36).slice(2, 8)}` })),
        save: jest.fn(async (rowsOrItem: any) => {
          if (Array.isArray(rowsOrItem)) {
            if (rowsOrItem.length === 0) return [];
            const plId = rowsOrItem[0].playlistId;
            const prev = dbItems.get(plId) || [];
            dbItems.set(plId, [...prev, ...rowsOrItem]);
            return rowsOrItem;
          }
          const list = dbItems.get(rowsOrItem.playlistId) || [];
          const idx = list.findIndex((i) => i.id === rowsOrItem.id);
          if (idx >= 0) {
            list[idx] = { ...rowsOrItem };
          } else {
            list.push({ ...rowsOrItem });
          }
          dbItems.set(rowsOrItem.playlistId, list);
          return rowsOrItem;
        }),
        findOne: jest.fn(async ({ where }: any) => {
          const list = dbItems.get(where?.playlistId) || [];
          return list.find((i) => i.id === where?.id) ?? null;
        }),
        find: jest.fn(async ({ where }: any) => {
          const list = dbItems.get(where?.playlistId) || [];
          return list.slice().sort((a, b) => a.position - b.position);
        }),
      };

      const realPlaylistsService = new PlaylistsService(
        plRepo,
        itemRepo,
        {} as any,
      );

      // Simulate DB committed BEFORE Redis snapshot learned playlistId!
      const jobId = 'crash-window-job-1';
      const committed = await realPlaylistsService.createImportedPlaylist('user-db', {
        title: 'Crash Resilient Mix',
        importJobId: jobId,
        items: [
          { trackId: 'tr-1', isAvailable: true },
          { trackId: null, titleOverride: 'Missing One', artistOverride: 'Artist', isAvailable: false },
        ],
      });
      expect(dbPlaylists.size).toBe(1);

      // Simulate partial-item crash scenario (only pos 0 persisted): reconcile fills pos 1 without duplicating playlist or pos 0
      const partialPlaylistId = committed.id;
      dbItems.set(partialPlaylistId, [dbItems.get(partialPlaylistId)![0]]);
      const reconciled = await realPlaylistsService.createImportedPlaylist('user-db', {
        title: 'Crash Resilient Mix',
        importJobId: jobId,
        items: [
          { trackId: 'tr-1', isAvailable: true },
          { trackId: null, titleOverride: 'Missing One', artistOverride: 'Artist', isAvailable: false },
        ],
      });
      expect(reconciled.id).toBe(partialPlaylistId);
      expect(dbPlaylists.size).toBe(1);
      expect(dbItems.get(partialPlaylistId)).toHaveLength(2);

      // Simulate Redis snapshot pre-commit (`playlistId: null`) + worker retry -> reconciles existing DB playlist without calling createImportedPlaylist twice!
      await cache.setCoordinationJson(
        `${'playlist_import:job:'}${jobId}`,
        {
          jobId,
          userId: 'user-db',
          sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          platform: 'spotify',
          stage: 'failed',
          status: 'failed',
          playlistTitle: 'Crash Resilient Mix',
          playlistDescription: 'crash recovery',
          coverUrl: null,
          playlistId: null,
          idempotencyKey: null,
          workerInstanceId: 'crashed-pod',
          lastHeartbeatAt: new Date(Date.now() - 90_000).toISOString(),
          totalTracks: 2,
          processedTracks: 2,
          summary: { youtubeMatched: 1, fallbackMatched: 0, unmatched: 1, failed: 0 },
          tracks: [
            {
              position: 0,
              playlistItemId: null,
              title: 'Track 1',
              artist: 'Artist',
              durationMs: 200_000,
              status: 'youtube_matched',
              provider: 'youtube',
              externalId: 'yt-1',
              trackId: 'tr-1',
              matchTier: 'verified_exact',
              matchMethod: 'youtube_verified_exact',
              confidence: 0.99,
              reason: 'Matched',
              isDuplicate: false,
            },
            {
              position: 1,
              playlistItemId: null,
              title: 'Missing One',
              artist: 'Artist',
              durationMs: 200_000,
              status: 'unmatched',
              provider: null,
              externalId: null,
              trackId: null,
              matchTier: null,
              matchMethod: 'unmatched',
              confidence: 0,
              reason: 'Retrying',
              isDuplicate: false,
            },
          ],
          error: 'Interrupted',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        3600,
      );

      let tSeq = 1;
      const trackRepo: any = {
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => ({ ...x, id: `tr-${++tSeq}` })),
      };
      const importSvc = new PlaylistImportService(
        trackRepo,
        { findOne: jest.fn().mockResolvedValue(null), create: jest.fn((x) => x), save: jest.fn(async (x) => x) } as any,
        realPlaylistsService,
        undefined,
        { detectPlaylistPlatform: jest.fn(), extractPlaylist: jest.fn() } as any,
        {
          matchTrack: jest.fn().mockResolvedValue({
            position: 1,
            originalTitle: 'Missing One',
            originalArtist: 'Artist',
            originalDurationMs: 200_000,
            status: 'fallback_matched',
            provider: 'soundcloud',
            externalId: 'sc-found-1',
            matchedTitle: 'Missing One',
            matchedArtist: 'Artist',
            durationMs: 200_000,
            artworkUrl: null,
            matchTier: 'exact',
            matchMethod: 'soundcloud_fallback_progressive',
            confidence: 0.95,
            reason: 'Found on retry',
          }),
        } as any,
        undefined,
        cache,
      );

      const retried = await importSvc.retryImportJob('user-db', jobId);
      expect(retried.stage).toBe('completed');
      expect(retried.playlistId).toBe(partialPlaylistId);
      expect(dbPlaylists.size).toBe(1);
      expect(dbItems.get(partialPlaylistId)![1].isAvailable).toBe(true);
      expect(dbItems.get(partialPlaylistId)![1].trackId).toBe('tr-2');
    });

    it('enriches Apple Music JSON-LD tracks missing byArtist using serialized-server-data artists & exact durations', async () => {
      const ldJson = {
        '@context': 'https://schema.org',
        '@type': 'MusicPlaylist',
        name: "Today's Hits",
        numTracks: 2,
        track: [
          {
            '@type': 'MusicRecording',
            name: 'VOGUE',
            url: 'https://music.apple.com/us/song/vogue/6842594052',
            duration: 'PT3M7S',
          },
          {
            '@type': 'MusicRecording',
            name: 'Nicole Kidman',
            url: 'https://music.apple.com/us/song/nicole-kidman/6792884088',
            duration: 'PT3M1S',
          },
        ],
      };
      const serializedServerData = [
        {
          itemKind: 'trackLockup',
          items: [
            {
              title: 'VOGUE',
              artistName: 'Don Toliver',
              subtitleLinks: [{ title: 'Don Toliver' }],
              duration: 187907,
              contentDescriptor: { identifiers: { storeAdamID: '6842594052' } },
            },
            {
              title: 'Nicole Kidman',
              artistName: 'ADELA',
              subtitleLinks: [{ title: 'ADELA' }],
              duration: 181270,
              contentDescriptor: { identifiers: { storeAdamID: '6792884088' } },
            },
          ],
        },
      ];
      const html = `
        <html>
          <script type="application/ld+json">${JSON.stringify(ldJson)}</script>
          <script id="serialized-server-data" type="application/json">${JSON.stringify(serializedServerData)}</script>
        </html>
      `;
      jest.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '151.101.195.6', family: 4 }] as any);
      mockPinnedHttpsSequence([{ statusCode: 200, remoteAddress: '151.101.195.6', chunks: [html] }]);

      const extractor = new PlaylistUrlExtractorService();
      const extracted = await extractor.extractPlaylist(
        'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb',
      );
      expect(extracted.tracks).toEqual([
        expect.objectContaining({
          position: 0,
          title: 'VOGUE',
          artist: 'Don Toliver',
          durationMs: 187907,
        }),
        expect.objectContaining({
          position: 1,
          title: 'Nicole Kidman',
          artist: 'ADELA',
          durationMs: 181270,
        }),
      ]);
      expect(extracted.isComplete).toBe(true);
    });

    it('awaits remote worker completion when waitForCompletion=true hits existing active job and refuses to clobber active idempotency claims', async () => {
      const sharedStore = new Map<string, { value: any; expiresAt: number }>();
      const sharedZsets = new Map<string, Map<string, number>>();
      const makeCache = () => {
        const c = createMemoryCache();
        (c as any).memoryCache = sharedStore;
        (c as any).memoryZsets = sharedZsets;
        return c;
      };
      const cacheA = makeCache();
      const cacheB = makeCache();

      let extractCount = 0;
      let plSeq = 0;
      const makeInstance = (cache: RedisCacheService, delayMs: number) => {
        const playlistsService: Partial<PlaylistsService> = {
          createImportedPlaylist: jest.fn(async (_uid, params) => ({
            id: `rem-pl-${++plSeq}`,
            ...params,
            items: params.items.map((it: any, idx: number) => ({ ...it, id: `rem-it-${idx}` })),
          })) as any,
          updateImportedPlaylistItem: jest.fn().mockResolvedValue(true),
        };
        const extractor: any = {
          detectPlaylistPlatform: (url: string) => ({
            platform: 'spotify',
            normalizedUrl: url,
            externalPlaylistId: 'sp-rem',
            hostname: 'open.spotify.com',
          }),
          extractPlaylist: jest.fn(async () => {
            extractCount += 1;
            return {
              platform: 'spotify',
              sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
              externalPlaylistId: 'sp-rem',
              title: 'Remote Wait Playlist',
              coverUrl: null,
              tracks: [{ position: 0, title: 'Song One', artist: 'Artist One', durationMs: 200_000 }],
              isComplete: true,
              truncated: false,
              sourceTrackCount: 1,
              warnings: [],
            };
          }),
        };
        const matcher: any = {
          matchTrack: jest.fn(async (trk) => {
            await new Promise((r) => setTimeout(r, delayMs));
            return {
              position: trk.position,
              originalTitle: trk.title,
              originalArtist: trk.artist,
              originalDurationMs: 200_000,
              status: 'youtube_matched',
              provider: 'youtube',
              externalId: 'yt-rem-1',
              matchedTitle: trk.title,
              matchedArtist: trk.artist,
              durationMs: 200_000,
              artworkUrl: null,
              matchTier: 'verified_exact',
              matchMethod: 'youtube_verified_exact',
              confidence: 0.99,
              reason: 'Matched',
            };
          }),
        };
        return new PlaylistImportService(
          { create: (x: any) => x, save: async (x: any) => ({ ...x, id: `tr-rem-${++plSeq}` }) } as any,
          { findOne: async () => null, create: (x: any) => x, save: async (x: any) => x } as any,
          playlistsService as PlaylistsService,
          undefined,
          extractor,
          matcher,
          undefined,
          cache,
        );
      };

      const podA = makeInstance(cacheA, 60);
      const podB = makeInstance(cacheB, 60);

      const [resA, resB] = await Promise.all([
        podA.startUrlImport('remote-u1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'remote-same-key',
          waitForCompletion: true,
        }),
        podB.startUrlImport('remote-u1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'remote-same-key',
          waitForCompletion: true,
        }),
      ]);

      expect(extractCount).toBe(1);
      expect(resA.jobId).toBe(resB.jobId);
      expect(resA.stage).toBe('completed');
      expect(resB.stage).toBe('completed');
      expect(resB.playlistId).toBe(resA.playlistId);

      await Promise.all([podA.onModuleDestroy(), podB.onModuleDestroy()]);
    });

    it('keeps Redis retryStrategy retrying with bounded backoff across >3 attempts until onModuleDestroy()', async () => {
      const connectSpy = jest.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
      const quitSpy = jest.spyOn(Redis.prototype, 'quit').mockResolvedValue('OK');
      const discSpy = jest.spyOn(Redis.prototype, 'disconnect').mockImplementation(() => undefined);

      const cache = new RedisCacheService({
        get: (key: string, defaultVal?: unknown) =>
          key === 'redis.enabled' ? true : key === 'redis.url' ? 'redis://127.0.0.1:6399' : defaultVal,
      } as any);

      try {
        const client = (cache as any).client as any;
        expect(client).toBeDefined();
        const retryStrategy = client.options.retryStrategy as (times: number) => number | null;
        expect(retryStrategy(1)).toBe(500);
        expect(retryStrategy(4)).toBe(4000);
        expect(retryStrategy(10)).toBe(5000);
        expect(retryStrategy(100)).toBe(5000);

        await cache.onModuleDestroy();
        expect(retryStrategy(1)).toBeNull();
      } finally {
        connectSpy.mockRestore();
        quitSpy.mockRestore();
        discSpy.mockRestore();
      }
    });
  });
});
