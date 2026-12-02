import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  StorageMigrationCategory,
  StorageMigrationItemStatus,
} from '../database/entities';
import { AdminStorageController } from './controllers/admin-storage.controller';
import { StorageInventoryService } from './services/storage-inventory.service';

describe('M6.9B-7B Storage Inventory & Migration Item Fix', () => {
  describe('StorageInventoryService', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-inv-'));
      fs.mkdirSync(path.join(tempDir, 'vault', 'imported'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, 'hot-cache', 'audio', 'youtube'), {
        recursive: true,
      });

      // Active local vault file
      fs.writeFileSync(
        path.join(tempDir, 'vault', 'imported', 'active-track.flac'),
        Buffer.alloc(2048, 1),
      );
      // Retained local source after migration to R2
      fs.writeFileSync(
        path.join(tempDir, 'vault', 'imported', 'migrated-track.mp3'),
        Buffer.alloc(4096, 2),
      );
      // Orphan local hot-cache file
      fs.writeFileSync(
        path.join(tempDir, 'hot-cache', 'audio', 'youtube', 'orphan-vid.m4a'),
        Buffer.alloc(1024, 3),
      );
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('reconciles Local SSD and R2 objects into active, retained_source, missing, and orphan states', async () => {
      const mockLocalProvider = {
        getRootDir: () => tempDir,
      };
      const mockR2Vault = {
        isConfigured: () => true,
        listObjects: jest
          .fn()
          .mockResolvedValueOnce({
            objects: [
              {
                key: 'vault/imported/migrated-track.mp3',
                sizeBytes: 4096,
                lastModified: new Date('2026-11-29T10:00:00Z'),
                etag: 'etag-migrated',
              },
            ],
            nextContinuationToken: 'tok-2',
            isTruncated: true,
          })
          .mockResolvedValueOnce({
            objects: [],
            nextContinuationToken: null,
            isTruncated: false,
          }),
      };
      const mockR2HotCache = {
        isConfigured: () => true,
        listObjects: jest.fn().mockResolvedValue({
          objects: [],
          nextContinuationToken: null,
          isTruncated: false,
        }),
      };
      const mockStorageService = {
        getLocalDiskProvider: () => mockLocalProvider,
        getR2VaultProvider: () => mockR2Vault,
        getR2HotCacheProvider: () => mockR2HotCache,
      } as any;

      const mediaAssets = [
        {
          id: 'asset-active',
          storageBackend: 'local_disk',
          storageKey: 'vault/imported/active-track.flac',
          fileSizeBytes: '2048',
          codec: 'flac',
          sha256: 'sha-active',
          verificationStatus: 'verified',
        },
        {
          id: 'asset-migrated',
          storageBackend: 'cloudflare_r2',
          storageKey: 'vault/imported/migrated-track.mp3',
          fileSizeBytes: '4096',
          codec: 'mp3',
          sha256: 'sha-migrated',
          verificationStatus: 'verified',
        },
        {
          id: 'asset-missing',
          storageBackend: 'local_disk',
          storageKey: 'vault/imported/missing-file.flac',
          fileSizeBytes: '9999',
          codec: 'flac',
          sha256: 'sha-missing',
          verificationStatus: 'verified',
        },
      ];

      const trackSources = [
        { mediaAssetId: 'asset-missing', track: { title: 'Missing Song', artistName: 'Artist C' } },
      ];

      const service = new StorageInventoryService(
        mockStorageService,
        { find: jest.fn().mockResolvedValue(mediaAssets) } as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
        { find: jest.fn().mockResolvedValue(trackSources) } as any,
      );

      const res = await service.getInventory({ refresh: true });
      expect(mockR2Vault.listObjects).toHaveBeenCalledTimes(2);
      expect(res.summary.activeCount).toBe(2);
      expect(res.summary.retainedSourceCount).toBe(1);
      expect(res.summary.missingCount).toBe(1);
      expect(res.summary.orphanCount).toBe(1);

      const retained = res.items.find(
        (i) =>
          i.storageLocation === 'local_disk' &&
          i.storageKey === 'vault/imported/migrated-track.mp3',
      );
      expect(retained?.reconciliationState).toBe('retained_source');
      expect(retained?.activeDbBackend).toBe('cloudflare_r2');

      const missingOnly = await service.getInventory({ state: 'missing' });
      expect(missingOnly.total).toBe(1);
      expect(missingOnly.items[0].title).toBe('Missing Song');
    });

    it('rejects symlinks during Local SSD inventory walk', async () => {
      const outsideFile = path.join(os.tmpdir(), `ah-outside-${Date.now()}.txt`);
      fs.writeFileSync(outsideFile, 'secret');
      const linkPath = path.join(tempDir, 'vault', 'imported', 'escape-link.mp3');
      let symlinkCreated = false;
      try {
        fs.symlinkSync(outsideFile, linkPath);
        symlinkCreated = true;
      } catch {
        // Windows unprivileged symlink creation may be restricted
      }

      try {
        const service = new StorageInventoryService(
          {
            getLocalDiskProvider: () => ({ getRootDir: () => tempDir }),
            getR2VaultProvider: () => ({ isConfigured: () => false }),
            getR2HotCacheProvider: () => ({ isConfigured: () => false }),
          } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
        );

        const res = await service.getInventory({ refresh: true });
        if (symlinkCreated) {
          expect(res.items.some((i) => i.filename === 'escape-link.mp3')).toBe(false);
        }
      } finally {
        fs.rmSync(outsideFile, { force: true });
      }
    });

    it('normalizes legacy /app/data/ absolute storageKey paths and recognizes *_raw.* retained source files', async () => {
      const legacyId = '11111111-2222-3333-4444-555555555555';
      fs.writeFileSync(
        path.join(tempDir, 'vault', `${legacyId}_standard.m4a`),
        Buffer.alloc(3000, 5),
      );
      fs.writeFileSync(
        path.join(tempDir, 'vault', `${legacyId}_raw.flac`),
        Buffer.alloc(9000, 6),
      );

      const service = new StorageInventoryService(
        {
          getLocalDiskProvider: () => ({ getRootDir: () => tempDir }),
          getR2VaultProvider: () => ({ isConfigured: () => false }),
          getR2HotCacheProvider: () => ({ isConfigured: () => false }),
        } as any,
        {
          find: jest.fn().mockResolvedValue([
            {
              id: 'asset-legacy',
              storageBackend: 'local_disk',
              storageKey: `/app/data/vault/${legacyId}_standard.m4a`,
              fileSizeBytes: '3000',
              codec: 'aac',
              sha256: 'sha-legacy',
              verificationStatus: 'verified',
            },
          ]),
        } as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
      );

      const res = await service.getInventory({ refresh: true });
      const activeLegacy = res.items.find(
        (i) => i.storageKey === `vault/${legacyId}_standard.m4a`,
      );
      const rawRetained = res.items.find(
        (i) => i.storageKey === `vault/${legacyId}_raw.flac`,
      );

      expect(activeLegacy?.reconciliationState).toBe('active');
      expect(rawRetained?.reconciliationState).toBe('retained_source');
      expect(res.summary.missingCount).toBe(0);
    });
  });

  describe('AdminStorageController Migration Item Size & Verification Mapping', () => {
    it('returns real per-item file size and distinguishes verified, failed, pending, and legacy not_available states', async () => {
      const mockItems = [
        {
          id: 'item-verified',
          jobId: 'job-1',
          category: StorageMigrationCategory.Vault,
          sourceKey: 'vault/a.flac',
          destinationKey: 'vault/a.flac',
          expectedSizeBytes: '6100000',
          verifiedSizeBytes: '6100000',
          verifiedSha256: 'abcdef123456',
          verificationStatus: 'verified',
          status: StorageMigrationItemStatus.Completed,
        },
        {
          id: 'item-failed',
          jobId: 'job-1',
          category: StorageMigrationCategory.Vault,
          sourceKey: 'vault/b.flac',
          destinationKey: 'vault/b.flac',
          expectedSizeBytes: '5000000',
          verifiedSizeBytes: null,
          verifiedSha256: null,
          verificationStatus: 'failed',
          verificationError: 'Checksum mismatch',
          status: StorageMigrationItemStatus.Failed,
        },
        {
          id: 'item-legacy-completed',
          jobId: 'job-1',
          category: StorageMigrationCategory.Vault,
          sourceKey: 'vault/c.flac',
          destinationKey: 'vault/c.flac',
          expectedSizeBytes: '4200000',
          verifiedSizeBytes: null,
          verifiedSha256: null,
          verificationStatus: 'not_available',
          status: StorageMigrationItemStatus.Completed,
        },
      ];

      const controller = new AdminStorageController(
        {} as any,
        {} as any,
        { getJobStatus: jest.fn().mockResolvedValue({ id: 'job-1' }) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { findAndCount: jest.fn().mockResolvedValue([mockItems, 3]) } as any,
        {} as any,
      );

      const res = await controller.listMigrationItems('job-1', {});
      expect(res.items).toHaveLength(3);

      expect(res.items[0].bytesSize).toBe(6100000);
      expect(res.items[0].checksumVerified).toBe(true);
      expect(res.items[0].verificationStatus).toBe('verified');

      expect(res.items[1].bytesSize).toBe(5000000);
      expect(res.items[1].checksumVerified).toBe(false);
      expect(res.items[1].verificationStatus).toBe('failed');

      // Legacy completed record without verification metadata MUST NOT be inferred as verified
      expect(res.items[2].bytesSize).toBe(4200000);
      expect(res.items[2].checksumVerified).toBe(false);
      expect(res.items[2].verificationStatus).toBe('not_available');
    });
  });
});
