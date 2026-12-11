import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { AudioService } from '../../audio/audio.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { HotCacheEntry, HotCacheStatus, PersonalPlayback, Track, TrackAsset, TrackSource } from '../../database/entities';
import { ProviderManagerService } from '../../providers/provider-manager.service';
import { ActiveStreamRegistry } from '../../storage/active-stream.registry';
import { CloudflareR2Provider } from '../../storage/cloudflare-r2.provider';
import { HotCacheService } from '../../storage/hot-cache.service';
import { LocalDiskProvider } from '../../storage/local-disk.provider';
import { StorageService } from '../../storage/storage.service';
import { WsBroadcasterService } from '../gateway/ws-broadcaster.service';
import { PersonalPlaybackController } from './personal-playback.controller';
import { PersonalPlaybackService } from '../services/personal-playback.service';
import { RoomsPlaybackService } from '../services/rooms-playback.service';

describe('Personal Direct Play & HTTP Range End-to-End Verification', () => {
  let tmpDir: string;
  let app: NestFastifyApplication;
  let localDisk: LocalDiskProvider;
  let activeStreamRegistry: ActiveStreamRegistry;
  let audioService: { startStream: jest.Mock; stopStream: jest.Mock; markSessionType: jest.Mock };
  let r2GetCalls: Array<{ Key?: string; Range?: string; Bucket?: string }>;
  let r2BodyBytes: Buffer;
  let allowAuth = true;
  let currentTrackForUser = '11111111-1111-4111-a111-111111111101';

  const trackLocal: any = {
    id: '11111111-1111-4111-a111-111111111101',
    title: 'Local Cached Song',
    artistName: 'Afterhours Artist',
    durationMs: 200_000,
    sources: [
      {
        provider: 'youtube',
        externalId: 'yt-local-1',
        sourceType: 'external',
        status: 'active',
      },
    ],
  };

  const trackR2: any = {
    id: '22222222-2222-4222-a222-222222222202',
    title: 'R2 Cached Song',
    artistName: 'Afterhours Artist',
    durationMs: 210_000,
    sources: [
      {
        provider: 'soundcloud',
        externalId: 'sc-r2-1',
        sourceType: 'external',
        status: 'active',
      },
    ],
  };

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-direct-play-'));
    localDisk = new LocalDiskProvider({
      get: (key: string) => (key === 'storage.dataDir' ? tmpDir : undefined),
    } as any);

    // Build a deterministic M4A header (ftyp M4A + mp4a atom) + payload file in local_disk hot-cache
    const sampleBytes = Buffer.concat([
      Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34, 0x61]),
      Buffer.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
    ]);
    const localKey = 'hot-cache/audio/youtube/yt-local-1_hash.m4a';
    const localAbs = path.join(tmpDir, localKey);
    fs.mkdirSync(path.dirname(localAbs), { recursive: true });
    fs.writeFileSync(localAbs, sampleBytes);

    r2BodyBytes = Buffer.concat([
      Buffer.from('ID3\x03\x00\x00'),
      Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'),
    ]);
    r2GetCalls = [];

    const mockS3Client = {
      send: jest.fn(async (cmd: any) => {
        if (cmd.constructor.name === 'HeadObjectCommand') {
          return {
            ContentLength: r2BodyBytes.length,
            ETag: '"r2-etag-1"',
            ContentType: 'audio/mpeg',
          };
        }
        if (cmd.constructor.name === 'GetObjectCommand') {
          r2GetCalls.push(cmd.input);
          let slice = r2BodyBytes;
          if (cmd.input.Range) {
            const m = /^bytes=(\d+)-(\d+)$/.exec(cmd.input.Range);
            if (m) {
              slice = r2BodyBytes.subarray(Number(m[1]), Number(m[2]) + 1);
            }
          }
          const bodyStream = new PassThrough();
          process.nextTick(() => bodyStream.end(slice));
          return { Body: bodyStream };
        }
        throw new Error(`Unexpected S3 command ${cmd.constructor.name}`);
      }),
    } as any;

    const r2HotCache = new CloudflareR2Provider({
      purpose: 'hot_cache',
      bucket: 'afterhours-hot-cache-test',
      s3Client: mockS3Client,
    });

    activeStreamRegistry = new ActiveStreamRegistry();
    audioService = {
      startStream: jest.fn(),
      stopStream: jest.fn(),
      markSessionType: jest.fn(),
    };

    const storageService: Partial<StorageService> = {
      getLocalDiskProvider: () => localDisk,
      getProvider: (backend: string) =>
        backend === 'cloudflare_r2' ? r2HotCache : localDisk,
      getHotCacheProvider: async () => localDisk,
    };

    const hcLocalEntry: any = {
      id: 'hc-local-id',
      provider: 'youtube',
      externalId: 'yt-local-1',
      storageBackend: 'local_disk',
      storageKey: localKey,
      status: HotCacheStatus.Ready,
      codec: 'aac',
      container: 'mp4',
      fileSizeBytes: String(sampleBytes.length),
      durationMs: 200_000,
      pinned: false,
      lastAccessedAt: new Date(Date.now() - 10_000),
    };
    const hcR2Entry: any = {
      id: 'hc-r2-id',
      provider: 'soundcloud',
      externalId: 'sc-r2-1',
      storageBackend: 'cloudflare_r2',
      storageKey: 'hot-cache/audio/soundcloud/sc-r2-1_hash.mp3',
      status: HotCacheStatus.Ready,
      codec: 'mp3',
      container: 'mp3',
      fileSizeBytes: String(r2BodyBytes.length),
      durationMs: 210_000,
      pinned: false,
      lastAccessedAt: new Date(Date.now() - 5_000),
    };

    const cacheEntries = [hcLocalEntry, hcR2Entry];
    const cacheRepo: any = {
      findOne: jest.fn(async ({ where }: any) =>
        cacheEntries.find(
          (e) =>
            (!where.id || e.id === where.id) &&
            (!where.provider || e.provider === where.provider) &&
            (!where.externalId || e.externalId === where.externalId) &&
            (!where.status || e.status === where.status),
        ) || null,
      ),
      find: jest.fn(async ({ where }: any) =>
        cacheEntries.filter((e) => !where?.status || e.status === where.status),
      ),
      create: jest.fn((d) => ({ ...d, id: `hc-${Math.random()}` })),
      save: jest.fn(async (d) => d),
      delete: jest.fn(async ({ id }: any) => {
        const idx = cacheEntries.findIndex((e) => e.id === id);
        if (idx >= 0) cacheEntries.splice(idx, 1);
      }),
    };

    const hotCacheService = new HotCacheService(
      cacheRepo,
      storageService as StorageService,
      activeStreamRegistry,
      {
        getActiveConfig: () => ({
          hot_cache: { hot_cache_max_gb: 25, cache_min_free_disk_gb: 0 },
        }),
      } as any,
      { get: () => tmpDir } as any,
    );

    const trackRepo: any = {
      findOne: jest.fn(async ({ where }: any) =>
        where.id === '22222222-2222-4222-a222-222222222202' ? trackR2 : where.id === '11111111-1111-4111-a111-111111111101' ? trackLocal : null,
      ),
    };
    const playbackRepo: any = {
      findOne: jest.fn(async ({ where }: any) => ({
        userId: where.userId,
        trackId: currentTrackForUser,
        isPlaying: true,
        basePositionMs: 0,
        streamGeneration: 2,
      })),
      create: jest.fn((d) => d),
      save: jest.fn(async (d) => d),
      update: jest.fn(async () => ({ affected: 1 })),
    };

    const mockAuthGuard: CanActivate = {
      canActivate(ctx: ExecutionContext) {
        if (!allowAuth) return false;
        const req = ctx.switchToHttp().getRequest();
        req.user = { id: 'user-direct-1' };
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [PersonalPlaybackController],
      providers: [
        PersonalPlaybackService,
        { provide: getRepositoryToken(PersonalPlayback), useValue: playbackRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: AudioService, useValue: audioService },
        { provide: WsBroadcasterService, useValue: { broadcastSystem: jest.fn() } },
        { provide: StorageService, useValue: storageService },
        { provide: ActiveStreamRegistry, useValue: activeStreamRegistry },
        {
          provide: RoomsPlaybackService,
          useFactory: () =>
            new RoomsPlaybackService(
              {} as any,
              {} as any,
              trackRepo,
              { findOne: jest.fn() } as any,
              audioService as any,
              { broadcastSystem: jest.fn() } as any,
              { getProvider: jest.fn() } as unknown as ProviderManagerService,
              undefined,
              undefined,
              undefined,
              undefined,
              { get: (k: string) => (k === 'storage.dataDir' ? tmpDir : undefined) } as any,
              storageService as StorageService,
              hotCacheService,
            ),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(mockAuthGuard)
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    (app as any).__testHotCacheService = hotCacheService;
    (app as any).__testCacheRepo = cacheRepo;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves Local SSD Hot Cache via HTTP 200, 206 (explicit/open/suffix), 416, and HEAD without calling FFmpeg', async () => {
    allowAuth = true;
    currentTrackForUser = '11111111-1111-4111-a111-111111111101';

    const playRes = await app.inject({
      method: 'POST',
      url: '/me/playback/play',
      payload: { trackId: '11111111-1111-4111-a111-111111111101' },
    });
    expect(playRes.statusCode).toBe(200);
    const playJson = playRes.json();
    expect(playJson.transportMode).toBe('direct');
    expect(playJson.streamUrl).toContain('/api/me/playback/stream');
    expect(audioService.startStream).not.toHaveBeenCalled();

    // Active playback protects entry from LRU eviction
    const hotCacheService: HotCacheService = (app as any).__testHotCacheService;
    const evictWhilePlaying = await hotCacheService.evictLru({ maxBytes: 1 });
    expect(evictWhilePlaying.evictedCount).toBe(0);

    // Full 200 GET
    const fullRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
    });
    expect(fullRes.statusCode).toBe(200);
    expect(fullRes.headers['accept-ranges']).toBe('bytes');
    expect(fullRes.headers['content-type']).toBe('audio/mp4');
    expect(fullRes.rawPayload.length).toBe(52);

    // HEAD request
    const headRes = await app.inject({
      method: 'HEAD',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
    });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers['content-length']).toBe('52');
    expect(headRes.rawPayload.length).toBe(0);

    // Standard byte range 206
    const rangeRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
      headers: { range: 'bytes=16-25' },
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.headers['content-range']).toBe('bytes 16-25/52');
    expect(rangeRes.headers['content-length']).toBe('10');
    expect(rangeRes.body).toBe('ABCDEFGHIJ');

    // Open-ended byte range 206
    const openRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
      headers: { range: 'bytes=42-' },
    });
    expect(openRes.statusCode).toBe(206);
    expect(openRes.headers['content-range']).toBe('bytes 42-51/52');
    expect(openRes.body).toBe('0123456789');

    // Suffix byte range 206
    const suffixRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
      headers: { range: 'bytes=-5' },
    });
    expect(suffixRes.statusCode).toBe(206);
    expect(suffixRes.headers['content-range']).toBe('bytes 47-51/52');
    expect(suffixRes.body).toBe('56789');

    // Unsatisfiable 416
    const invalidRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
      headers: { range: 'bytes=500-600' },
    });
    expect(invalidRes.statusCode).toBe(416);
    expect(invalidRes.headers['content-range']).toBe('bytes */52');

    // Unauthorized rejection
    allowAuth = false;
    const unauthRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=11111111-1111-4111-a111-111111111101',
    });
    expect(unauthRes.statusCode).toBe(403);
    allowAuth = true;

    // Stop releases eviction lease cleanly
    await app.inject({ method: 'POST', url: '/me/playback/stop' });
    expect(activeStreamRegistry.isProtected('hc-local-id')).toBe(false);
    expect(audioService.startStream).not.toHaveBeenCalled();
  });

  it('streams R2 Hot Cache byte ranges through backend without exposing R2 URLs or invoking FFmpeg', async () => {
    allowAuth = true;
    currentTrackForUser = '22222222-2222-4222-a222-222222222202';

    const playRes = await app.inject({
      method: 'POST',
      url: '/me/playback/play',
      payload: { trackId: '22222222-2222-4222-a222-222222222202' },
    });
    expect(playRes.statusCode).toBe(200);
    expect(playRes.json().storageBackend).toBe('cloudflare_r2');
    expect(playRes.json().streamUrl).not.toContain('r2.cloudflarestorage');

    const r2RangeRes = await app.inject({
      method: 'GET',
      url: '/me/playback/stream?trackId=22222222-2222-4222-a222-222222222202',
      headers: { range: 'bytes=6-15' },
    });
    expect(r2RangeRes.statusCode).toBe(206);
    expect(r2RangeRes.headers['content-type']).toBe('audio/mpeg');
    expect(r2RangeRes.headers['content-range']).toBe('bytes 6-15/42');
    expect(r2RangeRes.body).toBe('0123456789');
    expect(r2GetCalls).toEqual([
      expect.objectContaining({
        Bucket: 'afterhours-hot-cache-test',
        Key: 'hot-cache/audio/soundcloud/sc-r2-1_hash.mp3',
        Range: 'bytes=6-15',
      }),
    ]);
    expect(audioService.startStream).not.toHaveBeenCalled();
  });

  it('coalesces concurrent cache-miss downloads and never marks partial failure as Ready', async () => {
    const mockProv: any = {
      backend: 'local_disk',
      writeFromFile: jest.fn(async (key: string, srcPath: string) => localDisk.writeFromFile(key, srcPath)),
      exists: jest.fn(async (key: string) => localDisk.exists(key)),
    };
    const entries = new Map<string, any>();
    const repo: any = {
      findOne: jest.fn(async ({ where }: any) => entries.get(`${where.provider}:${where.externalId}`) || null),
      create: jest.fn((d) => ({ ...d, id: 'hc-miss-1' })),
      save: jest.fn(async (d) => {
        entries.set(`${d.provider}:${d.externalId}`, { ...d });
        return d;
      }),
    };
    const hc = new HotCacheService(
      repo,
      { getProvider: () => mockProv, getHotCacheProvider: async () => mockProv } as any,
      activeStreamRegistry,
      {
        getActiveConfig: () => ({
          hot_cache: { hot_cache_max_gb: 25, cache_min_free_disk_gb: 0 },
        }),
      } as any,
      { get: () => tmpDir } as any,
    );

    // Failed download -> status becomes Failed, not Ready
    await expect(
      hc.cacheTrackSingleFlight(
        { provider: 'youtube', externalId: 'fail-vid', durationMs: 180_000 },
        async (partPath) => {
          fs.writeFileSync(partPath, Buffer.from('partial'));
          throw new Error('Network aborted mid-transfer');
        },
      ),
    ).rejects.toThrow('Network aborted');
    expect(entries.get('youtube:fail-vid')?.status).toBe(HotCacheStatus.Failed);

    // Concurrent single-flight download -> only invokes downloader once and promotes cleanly
    let downloadCalls = 0;
    const downloader = async (partPath: string) => {
      downloadCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      fs.writeFileSync(partPath, Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 1, 2, 3, 4]));
      return { ext: '.m4a', codec: 'aac', container: 'mp4', durationMs: 180_000 };
    };
    const [a, b] = await Promise.all([
      hc.cacheTrackSingleFlight({ provider: 'youtube', externalId: 'ok-vid', durationMs: 180_000 }, downloader),
      hc.cacheTrackSingleFlight({ provider: 'youtube', externalId: 'ok-vid', durationMs: 180_000 }, downloader),
    ]);
    expect(downloadCalls).toBe(1);
    expect(a?.status).toBe(HotCacheStatus.Ready);
    expect(b?.status).toBe(HotCacheStatus.Ready);
  });

  it('rejects ALAC-in-.m4a files via binary header codec inspection (never trusts extension alone)', async () => {
    allowAuth = true;
    currentTrackForUser = '11111111-1111-4111-a111-111111111101';

    const localKey = 'hot-cache/audio/youtube/yt-local-1_hash.m4a';
    const alacBytes = Buffer.concat([
      Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
      Buffer.from('\x00\x00\x00\x10alac\x00\x00PAYLOAD_BYTES', 'latin1'),
    ]);
    await localDisk.writeBuffer(localKey, alacBytes);

    const playRes = await app.inject({
      method: 'POST',
      url: '/me/playback/play',
      payload: { trackId: '11111111-1111-4111-a111-111111111101' },
    });
    expect(playRes.statusCode).toBe(422);
    expect(playRes.json().message).toContain('not browser-compatible');
    expect(audioService.startStream).not.toHaveBeenCalled();
  });

  it('scales playing lease TTL beyond 15m for long tracks and releases per-request stream refs on disconnect/stop', async () => {
    const svc = app.get(PersonalPlaybackService);
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    allowAuth = true;
    currentTrackForUser = '11111111-1111-4111-a111-111111111101';
    trackLocal.durationMs = 25 * 60_000; // 25 minute mix

    try {
      const playRes = await app.inject({
        method: 'POST',
        url: '/me/playback/play',
        payload: { trackId: '11111111-1111-4111-a111-111111111101' },
      });
      expect(playRes.statusCode).toBe(200);
      expect(activeStreamRegistry.isProtected('hc-local-id')).toBe(true);

      const leaseCalls = setTimeoutSpy.mock.calls.filter(
        ([, delay]) => typeof delay === 'number' && delay >= 30 * 60_000,
      );
      expect(leaseCalls.length).toBeGreaterThanOrEqual(1);

      const getRefCount = (id: string) =>
        ((activeStreamRegistry as any).refCounts.get(id) as number | undefined) ?? 0;
      const opened = await svc.openPersonalDirectStream('user-direct-1', '11111111-1111-4111-a111-111111111101');
      expect(getRefCount('hc-local-id')).toBe(2);
      opened.releaseRef();
      opened.releaseRef(); // idempotent
      expect(getRefCount('hc-local-id')).toBe(1);

      await app.inject({ method: 'POST', url: '/me/playback/stop' });
      expect(activeStreamRegistry.isProtected('hc-local-id')).toBe(false);
    } finally {
      trackLocal.durationMs = 200_000;
      setTimeoutSpy.mockRestore();
    }
  });

  it('destroys upstream R2 range stream and releases ActiveStreamRegistry lock on client disconnect abort', async () => {
    allowAuth = true;
    currentTrackForUser = '22222222-2222-4222-a222-222222222202';
    const controller = app.get(PersonalPlaybackController);

    const closeHandlers: Array<() => void> = [];
    let sentStream: any = null;
    const mockReply: any = {
      header: jest.fn(),
      code: jest.fn(),
      send: jest.fn((payload: any) => {
        sentStream = payload;
      }),
      raw: {
        once: jest.fn((ev: string, fn: () => void) => {
          if (ev === 'close') closeHandlers.push(fn);
        }),
        off: jest.fn(),
        writableEnded: false,
      },
    };

    await controller.getDirectStream(
      { id: 'user-direct-1' } as any,
      mockReply,
      'bytes=0-25',
      '22222222-2222-4222-a222-222222222202',
    );
    const getRefCount = (id: string) =>
      ((activeStreamRegistry as any).refCounts.get(id) as number | undefined) ?? 0;
    expect(sentStream).toBeDefined();
    expect(getRefCount('hc-r2-id')).toBe(2); // session lease + request stream ref
    expect(closeHandlers.length).toBeGreaterThanOrEqual(1);

    // Simulate client aborting connection mid-stream
    closeHandlers.forEach((fn) => fn());
    expect(sentStream.destroyed).toBe(true);
    expect(getRefCount('hc-r2-id')).toBe(1); // request ref released cleanly

    await app.inject({ method: 'POST', url: '/me/playback/stop' });
    expect(getRefCount('hc-r2-id')).toBe(0);
  });
});
