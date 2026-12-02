import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import {
  HotCacheEntry,
  HotCacheStatus,
  MediaAsset,
  StorageMigrationCategory,
  StorageMigrationItem,
  StorageMigrationItemStatus,
  StorageMigrationJob,
  StorageMigrationJobStatus,
  VerificationStatus,
} from '../database/entities';
import { ActiveStreamRegistry } from './active-stream.registry';
import { LocalDiskProvider } from './local-disk.provider';
import { StorageMigrationService } from './storage-migration.service';
import { StorageProvider, StorageTarget } from './storage-provider.interface';

class InMemoryR2Mock implements StorageProvider {
  public readonly backend: StorageTarget = 'cloudflare_r2';
  public readonly objects = new Map<string, Buffer>();
  public failNextWrite = false;
  public corruptNextRead = false;

  async writeFromFile(key: string, localSourcePath: string) {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error('R2 network timeout');
    }
    const buf = await fs.promises.readFile(localSourcePath);
    this.objects.set(key, buf);
    return { sizeBytes: buf.length, lastModified: new Date() };
  }
  async writeBuffer(key: string, data: Buffer) {
    this.objects.set(key, Buffer.from(data));
    return { sizeBytes: data.length, lastModified: new Date() };
  }
  async readStream(key: string) {
    const buf = this.objects.get(key);
    if (!buf) throw new Error('NotFound');
    if (this.corruptNextRead) {
      this.corruptNextRead = false;
      return Readable.from([Buffer.from('corrupted-bytes')]);
    }
    return Readable.from([buf]);
  }
  async getReadableInput(key: string) {
    return { type: 'url' as const, target: `https://r2.mock/${key}` };
  }
  async delete(key: string) {
    return this.objects.delete(key);
  }
  async exists(key: string) {
    return this.objects.has(key);
  }
  async headObject(key: string) {
    const buf = this.objects.get(key);
    return buf ? { sizeBytes: buf.length, lastModified: new Date() } : null;
  }
  async healthCheck() {
    return { backend: this.backend, accessible: true, latencyMs: 1 };
  }
}

describe('StorageMigrationService (M6.9B-5)', () => {
  let tempRoot: string;
  let localDisk: LocalDiskProvider;
  let r2VaultMock: InMemoryR2Mock;
  let r2HotCacheMock: InMemoryR2Mock;
  let registry: ActiveStreamRegistry;

  let jobs: StorageMigrationJob[];
  let items: StorageMigrationItem[];
  let mediaAssets: MediaAsset[];
  let hotCacheEntries: HotCacheEntry[];
  let service: StorageMigrationService;

  const sha256Of = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-mig-test-'));
    const cfg = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'storage.dataDir') return tempRoot;
        if (key === 'storage.tempDir') return path.join(tempRoot, 'temp');
        return def;
      }),
    } as unknown as ConfigService;

    localDisk = new LocalDiskProvider(cfg);
    r2VaultMock = new InMemoryR2Mock();
    r2HotCacheMock = new InMemoryR2Mock();
    registry = new ActiveStreamRegistry();

    jobs = [];
    items = [];
    mediaAssets = [];
    hotCacheEntries = [];

    const makeRepo = <T extends { id?: string }>(store: T[], prefix: string) => ({
      create: jest.fn((data: any) => ({
        id: data.id || `${prefix}-${store.length + 1}`,
        createdAt: new Date(),
        attempts: 0,
        ...data,
      })),
      save: jest.fn(async (entity: any) => {
        const list = Array.isArray(entity) ? entity : [entity];
        for (const e of list) {
          if (!e.id) e.id = `${prefix}-${store.length + 1}`;
          const idx = store.findIndex((x) => x.id === e.id);
          if (idx >= 0) store[idx] = { ...e };
          else store.push({ ...e });
        }
        return entity;
      }),
      findOne: jest.fn(async ({ where }: any) => {
        return (
          store.find((x: any) => {
            if (where.id && x.id !== where.id) return false;
            if (where.category && x.category !== where.category) return false;
            if (where.status && typeof where.status === 'string' && x.status !== where.status) return false;
            if (where.status?._value && !where.status._value.includes(x.status)) return false;
            return true;
          }) || null
        );
      }),
      find: jest.fn(async ({ where }: any = {}) => {
        return store.filter((x: any) => {
          if (!where) return true;
          if (where.jobId && x.jobId !== where.jobId) return false;
          if (where.storageBackend && x.storageBackend !== where.storageBackend) return false;
          if (where.verificationStatus && x.verificationStatus !== where.verificationStatus) return false;
          if (where.status && typeof where.status === 'string' && x.status !== where.status) return false;
          if (where.status?._value && !where.status._value.includes(x.status)) return false;
          return true;
        });
      }),
      createQueryBuilder: jest.fn(() => {
        let updateSet: any = {};
        let filterJobId: string | undefined;
        let filterStatuses: string[] | undefined;
        const qb: any = {
          update: () => qb,
          set: (s: any) => {
            updateSet = s;
            return qb;
          },
          where: (_sql: string, params: any) => {
            filterJobId = params?.jobId;
            filterStatuses = params?.statuses;
            return qb;
          },
          execute: async () => {
            for (const it of items) {
              if (
                (!filterJobId || it.jobId === filterJobId) &&
                (!filterStatuses || filterStatuses.includes(it.status))
              ) {
                Object.assign(it, updateSet);
              }
            }
          },
        };
        return qb;
      }),
    });

    const jobRepo = makeRepo(jobs, 'job');
    const itemRepo = makeRepo(items, 'item');
    const mediaRepo = makeRepo(mediaAssets, 'asset');
    const hcRepo = makeRepo(hotCacheEntries, 'hc');

    const storageService = {
      getLocalDiskProvider: () => localDisk,
      getProvider: jest.fn((backend: string, purpose: string) => {
        if (backend === 'local_disk') return localDisk;
        if (backend === 'cloudflare_r2') {
          return purpose === 'hot_cache' ? r2HotCacheMock : r2VaultMock;
        }
        throw new Error(`Unsupported backend: ${backend}`);
      }),
    };

    const dataSource = {
      transaction: async (cb: (mgr: any) => Promise<any>) => {
        const mgr = {
          create: (_cls: any, data: any) => ({ ...data }),
          save: async (cls: any, entity: any) => {
            if (cls === StorageMigrationJob) return jobRepo.save(entity);
            if (cls === StorageMigrationItem) return itemRepo.save(entity);
            if (cls === MediaAsset) return mediaRepo.save(entity);
            if (cls === HotCacheEntry) return hcRepo.save(entity);
            return entity;
          },
          findOne: async (cls: any, opts: any) => {
            if (cls === MediaAsset) return mediaRepo.findOne(opts);
            if (cls === HotCacheEntry) return hcRepo.findOne(opts);
            return null;
          },
        };
        return cb(mgr);
      },
    };

    service = new StorageMigrationService(
      jobRepo as any,
      itemRepo as any,
      mediaRepo as any,
      hcRepo as any,
      storageService as any,
      registry,
      dataSource as any,
      cfg,
      { minFreeDiskReserveBytes: 0, maxAttemptsPerItem: 2, retryDelayMs: 1 },
    );
  });

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('migrates Telegram Vault Local SSD -> R2 with SHA-256 verification and preserves source file', async () => {
    const payload = Buffer.from('vault-flac-audio-data-12345');
    const sha = sha256Of(payload);
    await localDisk.writeBuffer('vault/imported/track1.flac', payload);

    mediaAssets.push({
      id: 'asset-1',
      storageBackend: 'local_disk',
      storageKey: 'vault/imported/track1.flac',
      fileSizeBytes: String(payload.length),
      sha256: sha,
      verificationStatus: VerificationStatus.Verified,
    } as MediaAsset);

    const job = await service.createJob({
      category: StorageMigrationCategory.Vault,
      sourceBackend: 'local_disk',
      destinationBackend: 'cloudflare_r2',
      autoStart: false,
    });
    const completed = await service.runJob(job.id);

    expect(completed.status).toBe(StorageMigrationJobStatus.Completed);
    expect(completed.completedItems).toBe(1);
    expect(completed.failedItems).toBe(0);
    expect(mediaAssets[0].storageBackend).toBe('cloudflare_r2');
    expect(mediaAssets[0].storageKey).toBe('vault/imported/track1.flac');
    expect(r2VaultMock.objects.get('vault/imported/track1.flac')).toEqual(payload);
    // Source file MUST remain preserved!
    expect(await localDisk.exists('vault/imported/track1.flac')).toBe(true);
    expect(items[0].sourcePreserved).toBe(true);
    expect(items[0].verifiedSha256).toBe(sha);
  });

  it('migrates Hot Cache (YouTube & SoundCloud) R2 -> Local SSD, preserving pinned flag and skipping active streams', async () => {
    const ytBuf = Buffer.from('youtube-m4a-bytes');
    const scBuf = Buffer.from('soundcloud-m4a-bytes');
    const activeBuf = Buffer.from('active-stream-bytes');

    await r2HotCacheMock.writeBuffer('hot-cache/audio/youtube/yt1.m4a', ytBuf);
    await r2HotCacheMock.writeBuffer('hot-cache/audio/soundcloud/sc1.m4a', scBuf);
    await r2HotCacheMock.writeBuffer('hot-cache/audio/youtube/active.m4a', activeBuf);

    hotCacheEntries.push(
      {
        id: 'hc-yt',
        provider: 'youtube',
        externalId: 'yt1',
        storageBackend: 'cloudflare_r2',
        storageKey: 'hot-cache/audio/youtube/yt1.m4a',
        status: HotCacheStatus.Ready,
        pinned: true,
        fileSizeBytes: String(ytBuf.length),
        sha256: sha256Of(ytBuf),
      } as HotCacheEntry,
      {
        id: 'hc-sc',
        provider: 'soundcloud',
        externalId: 'sc1',
        storageBackend: 'cloudflare_r2',
        storageKey: 'hot-cache/audio/soundcloud/sc1.m4a',
        status: HotCacheStatus.Ready,
        pinned: false,
        fileSizeBytes: String(scBuf.length),
        sha256: sha256Of(scBuf),
      } as HotCacheEntry,
      {
        id: 'hc-active',
        provider: 'youtube',
        externalId: 'active',
        storageBackend: 'cloudflare_r2',
        storageKey: 'hot-cache/audio/youtube/active.m4a',
        status: HotCacheStatus.Ready,
        pinned: false,
        fileSizeBytes: String(activeBuf.length),
        sha256: sha256Of(activeBuf),
      } as HotCacheEntry,
    );

    registry.acquire('hc-active');

    const job = await service.createJob({
      category: StorageMigrationCategory.HotCache,
      sourceBackend: 'cloudflare_r2',
      destinationBackend: 'local_disk',
      autoStart: false,
    });
    const result = await service.runJob(job.id);

    expect(result.status).toBe(StorageMigrationJobStatus.CompletedWithErrors);
    expect(result.completedItems).toBe(2);
    expect(result.skippedItems).toBe(1);
    expect(hotCacheEntries[0].storageBackend).toBe('local_disk');
    expect(hotCacheEntries[0].pinned).toBe(true);
    expect(hotCacheEntries[1].storageBackend).toBe('local_disk');
    // Active stream stayed on R2 and was skipped safely
    expect(hotCacheEntries[2].storageBackend).toBe('cloudflare_r2');
    // R2 source objects preserved
    expect(await r2HotCacheMock.exists('hot-cache/audio/youtube/yt1.m4a')).toBe(true);
    expect(await localDisk.exists('hot-cache/audio/youtube/yt1.m4a')).toBe(true);
    expect(await localDisk.exists('hot-cache/audio/soundcloud/sc1.m4a')).toBe(true);
  });

  it('rejects duplicate active migration jobs for the same category', async () => {
    jobs.push({
      id: 'existing-running',
      category: StorageMigrationCategory.Vault,
      status: StorageMigrationJobStatus.Running,
    } as StorageMigrationJob);

    await expect(
      service.createJob({
        category: StorageMigrationCategory.Vault,
        sourceBackend: 'local_disk',
        destinationBackend: 'cloudflare_r2',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('keeps DB pointer unchanged on checksum verification failure and does not overwrite mismatched destination', async () => {
    const payload = Buffer.from('original-vault-bytes');
    await localDisk.writeBuffer('vault/imported/conflict.flac', payload);
    await r2VaultMock.writeBuffer('vault/imported/conflict.flac', Buffer.from('different-existing-object'));

    mediaAssets.push({
      id: 'asset-conflict',
      storageBackend: 'local_disk',
      storageKey: 'vault/imported/conflict.flac',
      fileSizeBytes: String(payload.length),
      sha256: sha256Of(payload),
      verificationStatus: VerificationStatus.Verified,
    } as MediaAsset);

    const job = await service.createJob({
      category: StorageMigrationCategory.Vault,
      sourceBackend: 'local_disk',
      destinationBackend: 'cloudflare_r2',
      autoStart: false,
    });
    const failedJob = await service.runJob(job.id);

    expect(failedJob.status).toBe(StorageMigrationJobStatus.Failed);
    expect(failedJob.failedItems).toBe(1);
    expect(mediaAssets[0].storageBackend).toBe('local_disk');
    expect(r2VaultMock.objects.get('vault/imported/conflict.flac')?.toString()).toBe(
      'different-existing-object',
    );
  });

  it('retries transient R2 failures and resumes interrupted jobs on startup', async () => {
    const payload = Buffer.from('resumable-vault-bytes');
    await localDisk.writeBuffer('vault/imported/resume.flac', payload);

    mediaAssets.push({
      id: 'asset-resume',
      storageBackend: 'local_disk',
      storageKey: 'vault/imported/resume.flac',
      fileSizeBytes: String(payload.length),
      sha256: sha256Of(payload),
      verificationStatus: VerificationStatus.Verified,
    } as MediaAsset);

    jobs.push({
      id: 'interrupted-job',
      category: StorageMigrationCategory.Vault,
      sourceBackend: 'local_disk',
      destinationBackend: 'cloudflare_r2',
      status: StorageMigrationJobStatus.Running,
      concurrency: 1,
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      skippedItems: 0,
      bytesTransferred: '0',
    } as StorageMigrationJob);

    items.push({
      id: 'item-resume',
      jobId: 'interrupted-job',
      category: StorageMigrationCategory.Vault,
      assetId: 'asset-resume',
      provider: 'telegram_vault',
      sourceBackend: 'local_disk',
      sourceKey: 'vault/imported/resume.flac',
      destinationBackend: 'cloudflare_r2',
      destinationKey: 'vault/imported/resume.flac',
      expectedSizeBytes: String(payload.length),
      expectedSha256: sha256Of(payload),
      sourcePreserved: true,
      status: StorageMigrationItemStatus.Copying,
      attempts: 1,
    } as StorageMigrationItem);

    r2VaultMock.failNextWrite = true; // First retry hits transient timeout, second attempt succeeds
    await service.onModuleInit();
    const deadline = Date.now() + 2000;
    while (jobs[0].status !== StorageMigrationJobStatus.Completed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(jobs[0].status).toBe(StorageMigrationJobStatus.Completed);
    expect(mediaAssets[0].storageBackend).toBe('cloudflare_r2');
    expect(items[0].status).toBe(StorageMigrationItemStatus.Completed);
  });

  it('GAP-04: acquires migration protection during Hot Cache migration and releases it on failure or cancellation', async () => {
    const payload = Buffer.from('hotcache-mig-payload');
    await localDisk.writeBuffer('hot-cache/audio/youtube/mig-hc.m4a', payload);

    hotCacheEntries.push({
      id: 'hc-mig-1',
      provider: 'youtube',
      externalId: 'mig-hc',
      storageBackend: 'local_disk',
      storageKey: 'hot-cache/audio/youtube/mig-hc.m4a',
      status: HotCacheStatus.Ready,
      fileSizeBytes: String(payload.length),
      sha256: sha256Of(payload),
      pinned: false,
    } as HotCacheEntry);

    let observedProtectedDuringWrite = false;
    const origWrite = r2HotCacheMock.writeFromFile.bind(r2HotCacheMock);
    r2HotCacheMock.writeFromFile = async (key: string, filePath: string) => {
      observedProtectedDuringWrite = registry.isMigrating('hc-mig-1');
      return origWrite(key, filePath);
    };

    const job = await service.createJob({
      category: StorageMigrationCategory.HotCache,
      sourceBackend: 'local_disk',
      destinationBackend: 'cloudflare_r2',
      autoStart: false,
    });
    const completed = await service.runJob(job.id);

    expect(observedProtectedDuringWrite).toBe(true);
    expect(registry.isMigrating('hc-mig-1')).toBe(false);
    expect(completed.status).toBe(StorageMigrationJobStatus.Completed);

    // Failure case also releases migration lock cleanly
    r2HotCacheMock.readStream = async () => {
      observedProtectedDuringWrite = registry.isMigrating('hc-mig-1');
      throw new Error('R2 read failure');
    };
    const job2 = await service.createJob({
      category: StorageMigrationCategory.HotCache,
      sourceBackend: 'cloudflare_r2',
      destinationBackend: 'local_disk',
      autoStart: false,
    });
    const failedJob = await service.runJob(job2.id);
    expect(observedProtectedDuringWrite).toBe(true);
    expect(failedJob.status).toBe(StorageMigrationJobStatus.Failed);
    expect(registry.isMigrating('hc-mig-1')).toBe(false);
  });
});
