import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CanonicalTrack,
  HotCacheEntry,
  HotCacheStatus,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetVerificationState,
} from '../database/entities';
import { ActiveStreamRegistry } from './active-stream.registry';
import { HotCacheService } from './hot-cache.service';
import { LocalDiskProvider } from './local-disk.provider';
import { PlaybackPerformanceMetricsService } from './playback-performance-metrics.service';
import { StorageConfigService } from './storage-config.service';
import { StorageService } from './storage.service';

describe('M6.9D/E Canonical Hot Cache, Fast Playback & Safety Integration', () => {
  let tempRoot: string;
  let entries: HotCacheEntry[];
  let assets: TrackAsset[];
  let mockCacheRepo: any;
  let mockAssetRepo: any;
  let localDisk: LocalDiskProvider;
  let storageConfig: StorageConfigService;
  let storageService: StorageService;
  let registry: ActiveStreamRegistry;
  let metrics: PlaybackPerformanceMetricsService;
  let service: HotCacheService;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-m69de-'));
    entries = [];
    assets = [];

    mockCacheRepo = {
      create: jest.fn((data: any) => ({
        id: `hc-${entries.length + 1}`,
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
        } else if (order?.lastAccessedAt === 'DESC') {
          list = [...list].sort(
            (a, b) => new Date(b.lastAccessedAt).getTime() - new Date(a.lastAccessedAt).getTime(),
          );
        }
        return list;
      }),
      delete: jest.fn(async ({ id }: any) => {
        entries = entries.filter((e) => e.id !== id);
      }),
    };

    mockAssetRepo = {
      findOne: jest.fn(async ({ where }: any) => {
        return (
          assets.find(
            (a) => a.provider === where.provider && a.providerTrackId === where.providerTrackId,
          ) || null
        );
      }),
      update: jest.fn(async (where: any, patch: any) => {
        const target = assets.find((a) => a.id === where.id);
        if (target) Object.assign(target, patch);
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
    metrics = new PlaybackPerformanceMetricsService();

    const mockVpsSettings = {
      getActiveConfig: jest.fn(() => ({
        hot_cache: {
          hot_cache_max_gb: 25,
          cache_min_free_disk_gb: 0,
        },
      })),
    };

    service = new HotCacheService(
      mockCacheRepo,
      storageService,
      registry,
      mockVpsSettings as any,
      cfg,
      mockAssetRepo,
      metrics,
    );
  });

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('links HotCacheEntry <-> CanonicalTrack <-> TrackAsset and supports Deezer + sibling lookup respecting enabled providers', async () => {
    const canonId = 'canon-100';
    assets.push({
      id: 'asset-sc-1',
      canonicalTrackId: canonId,
      provider: 'soundcloud',
      providerTrackId: 'artist/song-1',
      verificationState: TrackAssetVerificationState.Unverified,
    } as TrackAsset);

    const entry = await service.cacheTrackSingleFlight(
      {
        provider: 'soundcloud',
        externalId: 'artist/song-1',
        title: 'Song 1',
        artistName: 'Artist',
      },
      async (partPath) => {
        await fs.promises.writeFile(partPath, Buffer.from('soundcloud-stream-bytes'));
        return { ext: '.mp3', codec: 'mp3', bitrateKbps: 256, durationMs: 180_000 };
      },
    );

    expect(entry?.canonicalTrackId).toBe(canonId);
    expect(entry?.trackAssetId).toBe('asset-sc-1');
    expect(assets[0].hotCacheEntryId).toBe(entry?.id);
    expect(assets[0].verificationState).toBe(TrackAssetVerificationState.Verified);

    // Sibling lookup finds SoundCloud cached entry when SoundCloud is eligible
    const hitAllowed = await service.findReadyCanonicalEntry(canonId, ['soundcloud', 'deezer']);
    expect(hitAllowed?.entry.id).toBe(entry?.id);

    // Sibling lookup NEVER returns SoundCloud entry when SoundCloud is disabled
    const hitBlocked = await service.findReadyCanonicalEntry(canonId, ['deezer']);
    expect(hitBlocked).toBeNull();

    // Deezer 30s preview MUST NOT populate full-track Hot Cache or overwrite an existing full-track entry
    const dzEntry = await service.cacheTrackSingleFlight(
      {
        provider: 'deezer',
        externalId: 'dz-999',
        canonicalTrackId: canonId,
        durationMs: 30_000,
        isPreviewOnly: true,
      },
      async (partPath) => {
        await fs.promises.writeFile(partPath, Buffer.from('deezer-preview-bytes'));
        return { ext: '.mp3', codec: 'mp3', bitrateKbps: 128, durationMs: 30_000, isPreviewOnly: true };
      },
    );
    expect(dzEntry).toBeNull();

    // Even if a preview entry were inserted in DB directly, findReadyCanonicalEntry MUST skip it
    assets.push({
      id: 'asset-dz-preview',
      canonicalTrackId: canonId,
      provider: 'deezer',
      providerTrackId: 'dz-preview-1',
      assetType: 'deezer_preview',
      availabilityState: TrackAssetAvailabilityState.PreviewOnly,
      playbackCapability: TrackAssetPlaybackCapability.Preview,
    } as TrackAsset);
    entries.push({
      id: 'hc-dz-preview',
      canonicalTrackId: canonId,
      trackAssetId: 'asset-dz-preview',
      provider: 'deezer',
      externalId: 'dz-preview-1',
      storageBackend: 'local_disk',
      storageKey: 'hot-cache/audio/deezer/dz-preview-1.mp3',
      durationMs: 30_000,
      status: HotCacheStatus.Ready,
      lastAccessedAt: new Date(Date.now() + 10_000),
    } as HotCacheEntry);
    await localDisk.writeBuffer('hot-cache/audio/deezer/dz-preview-1.mp3', Buffer.from('preview'));

    const previewCanonicalHit = await service.findReadyCanonicalEntry(canonId, ['deezer']);
    expect(previewCanonicalHit).toBeNull();
    expect(metrics.getSnapshot().cacheHits).toBe(1);
    expect(metrics.getSnapshot().timings.cacheDownloadMs.count).toBe(1);
  });

  it('verifies R2 uploads before marking Ready and rejects incomplete objects cleanly on R2 failure', async () => {
    const fakeR2Provider = {
      backend: 'cloudflare_r2',
      writeFromFile: jest.fn(async () => ({ sizeBytes: 128 })),
      exists: jest.fn(async () => false), // simulates missing verification after upload
      getReadableInput: jest.fn(),
      delete: jest.fn(),
      healthCheck: jest.fn(),
    };
    jest.spyOn(storageService, 'getHotCacheProvider').mockResolvedValue(fakeR2Provider as any);

    await expect(
      service.cacheTrackSingleFlight(
        { provider: 'youtube', externalId: 'yt-r2-fail' },
        async (partPath) => {
          await fs.promises.writeFile(partPath, Buffer.from('audio-payload'));
          return { ext: '.m4a', codec: 'aac' };
        },
      ),
    ).rejects.toThrow(/missing verification/i);

    expect(entries[0].status).toBe(HotCacheStatus.Failed);
    const tempFiles = await fs.promises.readdir(path.join(tempRoot, 'temp'));
    expect(tempFiles).toEqual([]);
  });

  it('protects active streams during LRU eviction until released and cleans up missing storage objects safely', async () => {
    await localDisk.writeBuffer('hot-cache/audio/youtube/active.m4a', Buffer.alloc(120, 1));
    await localDisk.writeBuffer('hot-cache/audio/youtube/idle.m4a', Buffer.alloc(120, 2));
    await localDisk.writeBuffer('vault/imported/permanent.flac', Buffer.alloc(120, 3));

    const older = new Date(Date.now() - 60_000);
    const newer = new Date(Date.now() - 10_000);

    entries.push(
      {
        id: 'hc-active',
        provider: 'youtube',
        externalId: 'active',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/active.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '120',
        pinned: false,
        lastAccessedAt: older,
      } as HotCacheEntry,
      {
        id: 'hc-idle',
        provider: 'youtube',
        externalId: 'idle',
        storageBackend: 'local_disk',
        storageKey: 'hot-cache/audio/youtube/idle.m4a',
        status: HotCacheStatus.Ready,
        fileSizeBytes: '120',
        pinned: false,
        lastAccessedAt: newer,
      } as HotCacheEntry,
    );

    // Acquire active stream lock
    registry.acquire('hc-active');
    const firstEvict = await service.evictLru({ maxBytes: 150 });
    expect(firstEvict.evictedCount).toBe(1);
    expect(entries.map((e) => e.id)).toEqual(['hc-active']);
    expect(await localDisk.exists('vault/imported/permanent.flac')).toBe(true);

    // Release active stream lock and evict remaining eligible entry
    registry.release('hc-active');
    const secondEvict = await service.evictLru({ maxBytes: 0 });
    expect(secondEvict.evictedCount).toBe(1);
    expect(entries).toEqual([]);
    expect(metrics.getSnapshot().evictionCount).toBe(2);

    // Missing physical file marks entry Failed gracefully instead of throwing
    entries.push({
      id: 'hc-missing-file',
      provider: 'youtube',
      externalId: 'gone',
      storageBackend: 'local_disk',
      storageKey: 'hot-cache/audio/youtube/gone.m4a',
      status: HotCacheStatus.Ready,
      fileSizeBytes: '120',
      pinned: false,
      lastAccessedAt: new Date(),
    } as HotCacheEntry);
    const missHit = await service.getReadyEntry('youtube', 'gone');
    expect(missHit).toBeNull();
    expect(entries.find((e) => e.id === 'hc-missing-file')?.status).toBe(HotCacheStatus.Failed);
  });
});
