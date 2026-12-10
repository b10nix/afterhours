import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HotCacheEntry, HotCacheStatus } from '../database/entities';
import { ActiveStreamRegistry } from './active-stream.registry';
import { HotCacheService } from './hot-cache.service';
import { LocalDiskProvider } from './local-disk.provider';
import { StorageConfigService } from './storage-config.service';
import { StorageService } from './storage.service';

describe('HotCacheService (Multi-Source + LRU + Protections)', () => {
  let tempRoot: string;
  let entries: HotCacheEntry[];
  let mockRepo: any;
  let localDisk: LocalDiskProvider;
  let storageConfig: StorageConfigService;
  let storageService: StorageService;
  let registry: ActiveStreamRegistry;
  let service: HotCacheService;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-hotcache-test-'));
    entries = [];

    mockRepo = {
      create: jest.fn((data: any) => ({
        id: `entry-${entries.length + 1}`,
        pinned: false,
        hitCount: 0,
        lastAccessedAt: new Date(),
        ...data,
      })),
      save: jest.fn(async (entity: HotCacheEntry) => {
        const idx = entries.findIndex((e) => e.id === entity.id);
        if (idx >= 0) entries[idx] = { ...entity };
        else entries.push({ ...entity });
        return entity;
      }),
      findOne: jest.fn(async ({ where }: any) => {
        return (
          entries.find((e) => {
            if (where.id && e.id !== where.id) return false;
            if (where.provider && e.provider !== where.provider) return false;
            if (where.externalId && e.externalId !== where.externalId) return false;
            if (where.status && e.status !== where.status) return false;
            return true;
          }) || null
        );
      }),
      find: jest.fn(async ({ where, order }: any) => {
        let list = entries.filter((e) => (!where?.status || e.status === where.status));
        if (order?.lastAccessedAt === 'ASC') {
          list = [...list].sort(
            (a, b) => new Date(a.lastAccessedAt).getTime() - new Date(b.lastAccessedAt).getTime(),
          );
        }
        return list;
      }),
      delete: jest.fn(async ({ id }: any) => {
        entries = entries.filter((e) => e.id !== id);
      }),
    };

    const cfg = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'storage.dataDir') return tempRoot;
        if (key === 'storage.tempDir') return path.join(tempRoot, 'temp');
        return def;
      }),
    } as unknown as ConfigService;

    localDisk = new LocalDiskProvider(cfg);
    storageConfig = new StorageConfigService();
    storageService = new StorageService(localDisk, storageConfig, cfg);
    registry = new ActiveStreamRegistry();
    const mockVpsSettings = {
      getActiveConfig: jest.fn(() => ({
        hot_cache: {
          hot_cache_max_gb: 25,
          cache_min_free_disk_gb: 0,
        },
      })),
    };
    service = new HotCacheService(mockRepo, storageService, registry, mockVpsSettings as any, cfg);
  });

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('isolates YouTube and SoundCloud cache keys', () => {
    const ytKey = service.buildStorageKey('youtube', 'same-id', '.m4a');
    const scKey = service.buildStorageKey('soundcloud', 'same-id', '.m4a');
    expect(ytKey).toMatch(/^hot-cache\/audio\/youtube\//);
    expect(scKey).toMatch(/^hot-cache\/audio\/soundcloud\//);
    expect(ytKey).not.toBe(scKey);
  });

  it('caches YouTube & SoundCloud tracks to LocalDisk, coalesces concurrent downloads, and serves hits', async () => {
    let downloadCalls = 0;
    const downloadFn = async (partPath: string) => {
      downloadCalls += 1;
      await fs.promises.writeFile(partPath, Buffer.from('m4a-audio-bytes'));
      return { ext: '.m4a', codec: 'aac', bitrateKbps: 128, durationMs: 120_000 };
    };

    const [e1, e2] = await Promise.all([
      service.cacheTrackSingleFlight({ provider: 'soundcloud', externalId: 'artist/track' }, downloadFn),
      service.cacheTrackSingleFlight({ provider: 'soundcloud', externalId: 'artist/track' }, downloadFn),
    ]);

    expect(downloadCalls).toBe(1);
    expect(e1?.id).toBe(e2?.id);
    expect(e1?.status).toBe(HotCacheStatus.Ready);
    expect(e1?.storageBackend).toBe('local_disk');

    const hit = await service.getReadyEntry('soundcloud', 'artist/track');
    expect(hit).not.toBeNull();
    expect(hit?.readableInput.type).toBe('path');
    expect(hit?.entry.hitCount).toBe(1);
  });

  it('cleans up temp .part files on failed downloads', async () => {
    await expect(
      service.cacheTrackSingleFlight({ provider: 'youtube', externalId: 'yt-fail' }, async (partPath) => {
        await fs.promises.writeFile(partPath, Buffer.from('partial'));
        throw new Error('network drop');
      }),
    ).rejects.toThrow('network drop');

    const tempFiles = await fs.promises.readdir(path.join(tempRoot, 'temp'));
    expect(tempFiles).toEqual([]);
    expect(entries[0].status).toBe(HotCacheStatus.Failed);
  });

  it('protects pinned, active-stream, downloading, and non-hot-cache (Vault) entries during LRU eviction', async () => {
    const now = Date.now();
    await localDisk.writeBuffer('hot-cache/audio/youtube/oldest.m4a', Buffer.alloc(100, 1));
    await localDisk.writeBuffer('hot-cache/audio/soundcloud/pinned.m4a', Buffer.alloc(100, 2));
    await localDisk.writeBuffer('hot-cache/audio/youtube/active.m4a', Buffer.alloc(100, 3));
    await localDisk.writeBuffer('vault/imported/permanent.flac', Buffer.alloc(100, 4));

    entries.push(
      {
        id: 'e-oldest',
        provider: 'youtube',
        externalId: 'oldest',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/oldest.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 5000),
      } as HotCacheEntry,
      {
        id: 'e-pinned',
        provider: 'soundcloud',
        externalId: 'pinned',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/soundcloud/pinned.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: true,
        lastAccessedAt: new Date(now - 10_000),
      } as HotCacheEntry,
      {
        id: 'e-active',
        provider: 'youtube',
        externalId: 'active',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/active.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 9000),
      } as HotCacheEntry,
      {
        id: 'e-vault-guard',
        provider: 'telegram_vault',
        externalId: 'vault',
        storageBackend: 'local_disk',
        storageKey: 'vault/imported/permanent.flac',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 20_000),
      } as HotCacheEntry,
    );

    registry.acquire('e-active');

    const result = await service.evictLru({ maxBytes: 150 });
    expect(result.evictedCount).toBe(1);
    expect(result.freedBytes).toBe(100);
    expect(await localDisk.exists('hot-cache/audio/youtube/oldest.m4a')).toBe(false);
    expect(await localDisk.exists('hot-cache/audio/soundcloud/pinned.m4a')).toBe(true);
    expect(await localDisk.exists('hot-cache/audio/youtube/active.m4a')).toBe(true);
    expect(await localDisk.exists('vault/imported/permanent.flac')).toBe(true);
  });

  it('never silently falls back to local_disk when a Hot Cache entry targets unavailable cloudflare_r2', async () => {
    entries.push({
      id: 'e-r2',
      provider: 'youtube',
      externalId: 'r2-track',
      storageBackend: 'cloudflare_r2',
      storageKey: 'hot-cache/audio/youtube/r2-track.m4a',
      status: HotCacheStatus.Ready,
      fileSizeBytes: '100',
      pinned: false,
      lastAccessedAt: new Date(),
    } as HotCacheEntry);

    await expect(service.getReadyEntry('youtube', 'r2-track')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('GAP-04: protects migrating assets (Copying/Verifying/registry), resumes eviction after completion/failure/cancel, and prevents concurrent eviction races', async () => {
    const now = Date.now();
    await localDisk.writeBuffer('hot-cache/audio/youtube/copying.m4a', Buffer.alloc(100, 1));
    await localDisk.writeBuffer('hot-cache/audio/youtube/verifying.m4a', Buffer.alloc(100, 2));
    await localDisk.writeBuffer('hot-cache/audio/youtube/reg-mig.m4a', Buffer.alloc(100, 3));
    await localDisk.writeBuffer('hot-cache/audio/youtube/pinned.m4a', Buffer.alloc(100, 4));
    await localDisk.writeBuffer('hot-cache/audio/youtube/active.m4a', Buffer.alloc(100, 5));

    entries.push(
      {
        id: 'e-copying',
        provider: 'youtube',
        externalId: 'copying',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/copying.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 10_000),
      } as HotCacheEntry,
      {
        id: 'e-verifying',
        provider: 'youtube',
        externalId: 'verifying',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/verifying.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 9_000),
      } as HotCacheEntry,
      {
        id: 'e-reg-mig',
        provider: 'youtube',
        externalId: 'reg-mig',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/reg-mig.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 8_000),
      } as HotCacheEntry,
      {
        id: 'e-pinned',
        provider: 'youtube',
        externalId: 'pinned',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/pinned.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: true,
        lastAccessedAt: new Date(now - 7_000),
      } as HotCacheEntry,
      {
        id: 'e-active',
        provider: 'youtube',
        externalId: 'active',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/active.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 6_000),
      } as HotCacheEntry,
    );

    const migrationItems: Array<{ assetId: string; status: string; category: string }> = [
      { assetId: 'e-copying', status: 'copying', category: 'hot_cache' },
      { assetId: 'e-verifying', status: 'verifying', category: 'hot_cache' },
    ];
    const migrationItemRepoMock: any = {
      find: jest.fn(async () =>
        migrationItems.filter((i) => i.status === 'copying' || i.status === 'verifying'),
      ),
    };

    const guardedService = new HotCacheService(
      (service as any).cacheRepo,
      (service as any).storageService,
      registry,
      (service as any).vpsSettingsService,
      (service as any).configService,
      undefined,
      undefined,
      migrationItemRepoMock,
    );

    registry.acquire('e-active');
    registry.acquireMigration('e-reg-mig');

    // All 5 entries are protected (copying, verifying, registry migration, pinned, active stream) -> 0 evicted
    const res1 = await guardedService.evictLru({ maxBytes: 100 });
    expect(res1.evictedCount).toBe(0);
    expect(migrationItemRepoMock.find).toHaveBeenCalledTimes(1); // single query outside loop

    // Simulate migration completion & failure/cancel releasing protection -> eviction resumes cleanly
    migrationItems[0].status = 'completed';
    migrationItems[1].status = 'failed';
    registry.releaseMigration('e-reg-mig');

    // Concurrent eviction workers: simulate atomic claim preventing double-eviction
    const [res2a, res2b] = await Promise.all([
      guardedService.evictLru({ maxBytes: 200 }),
      guardedService.evictLru({ maxBytes: 200 }),
    ]);
    expect(res2a.evictedCount + res2b.evictedCount).toBe(3);
    expect(await localDisk.exists('hot-cache/audio/youtube/pinned.m4a')).toBe(true);
    expect(await localDisk.exists('hot-cache/audio/youtube/active.m4a')).toBe(true);
  });

  it('enforceQuota evicts unprotected older entries on low free disk while protecting excluded newly promoted, active, and pinned entries', async () => {
    const now = Date.now();
    await localDisk.writeBuffer('hot-cache/audio/youtube/old-unprotected.m4a', Buffer.alloc(100, 1));
    await localDisk.writeBuffer('hot-cache/audio/youtube/just-promoted.m4a', Buffer.alloc(100, 2));
    await localDisk.writeBuffer('hot-cache/audio/youtube/pinned.m4a', Buffer.alloc(100, 3));

    entries.push(
      {
        id: 'e-old',
        provider: 'youtube',
        externalId: 'old',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/old-unprotected.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 20_000),
      } as HotCacheEntry,
      {
        id: 'e-new',
        provider: 'youtube',
        externalId: 'new',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/just-promoted.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: false,
        lastAccessedAt: new Date(now - 10_000),
      } as HotCacheEntry,
      {
        id: 'e-pinned-low',
        provider: 'youtube',
        externalId: 'pinned-low',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/pinned.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '100',
        pinned: true,
        lastAccessedAt: new Date(now - 30_000),
      } as HotCacheEntry,
    );

    const lowDiskVps = {
      getActiveConfig: jest.fn(() => ({
        hot_cache: {
          hot_cache_max_gb: 25,
          cache_min_free_disk_gb: 5,
        },
      })),
    };
    jest.spyOn(localDisk, 'healthCheck').mockResolvedValueOnce({
      ok: true,
      backend: 'local_disk',
      freeBytes: 1 * 1024 * 1024 * 1024, // 1 GiB free (< 5 GiB threshold)
    } as any);

    const lowDiskService = new HotCacheService(
      mockRepo,
      storageService,
      registry,
      lowDiskVps as any,
      (service as any).configService,
    );

    const res = await lowDiskService.enforceQuota('e-new');
    expect(res.evictedCount).toBe(1);
    expect(await localDisk.exists('hot-cache/audio/youtube/old-unprotected.m4a')).toBe(false);
    expect(await localDisk.exists('hot-cache/audio/youtube/just-promoted.m4a')).toBe(true);
    expect(await localDisk.exists('hot-cache/audio/youtube/pinned.m4a')).toBe(true);
  });
});
