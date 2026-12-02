import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import {
  HotCacheEntry,
  MediaAsset,
  StorageMigrationItem,
  TrackSource,
} from '../../database/entities';
import { StorageTarget } from '../../storage/storage-provider.interface';
import { StorageService } from '../../storage/storage.service';

export type InventoryCategory = 'vault' | 'hot_cache';
export type InventoryReconciliationState =
  | 'active'
  | 'retained_source'
  | 'missing'
  | 'orphan';

export interface StorageInventoryItemDto {
  id: string;
  category: InventoryCategory;
  provider: string;
  title: string | null;
  artistName: string | null;
  filename: string;
  storageKey: string;
  storageLocation: StorageTarget;
  physicalExists: boolean;
  activeDbBackend: StorageTarget | null;
  reconciliationState: InventoryReconciliationState;
  fileSizeBytes: number;
  format: string | null;
  lastModifiedAt: string | null;
  checksum: string | null;
  verificationStatus: string | null;
  relatedMigrationJobId: string | null;
}

export interface StorageInventoryQuery {
  location?: 'all' | StorageTarget;
  category?: 'all' | InventoryCategory;
  provider?: 'all' | 'vault' | 'youtube' | 'soundcloud';
  state?: 'all' | InventoryReconciliationState;
  search?: string;
  page?: number;
  limit?: number;
  refresh?: boolean;
}

export interface StorageInventorySnapshot {
  items: StorageInventoryItemDto[];
  summary: {
    totalObjects: number;
    localCount: number;
    r2Count: number;
    activeCount: number;
    retainedSourceCount: number;
    missingCount: number;
    orphanCount: number;
  };
  r2Available: boolean;
  r2Error: string | null;
  collectedAt: string;
}

interface PhysicalObjectEntry {
  storageLocation: StorageTarget;
  category: InventoryCategory;
  storageKey: string;
  sizeBytes: number;
  lastModifiedAt: string | null;
  etag: string | null;
}

const MAX_LOCAL_FILES_PER_ROOT = 2000;
const MAX_R2_PAGES_PER_BUCKET = 5;
const R2_PAGE_SIZE = 200;
const INVENTORY_CACHE_TTL_MS = 15_000;

@Injectable()
export class StorageInventoryService {
  private readonly logger = new Logger(StorageInventoryService.name);
  private cachedSnapshot: { data: StorageInventorySnapshot; expiresAt: number } | null = null;

  constructor(
    private readonly storageService: StorageService,
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo: Repository<MediaAsset>,
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo: Repository<HotCacheEntry>,
    @Optional()
    @InjectRepository(StorageMigrationItem)
    private readonly migrationItemRepo?: Repository<StorageMigrationItem>,
    @Optional()
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo?: Repository<TrackSource>,
  ) {}

  public async getInventory(query: StorageInventoryQuery = {}) {
    const snapshot = await this.getOrBuildSnapshot(Boolean(query.refresh));
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 30)));
    const searchLower = (query.search || '').trim().toLowerCase();

    const filtered = snapshot.items.filter((item) => {
      if (query.location && query.location !== 'all' && item.storageLocation !== query.location) {
        return false;
      }
      if (query.category && query.category !== 'all' && item.category !== query.category) {
        return false;
      }
      if (query.provider && query.provider !== 'all' && item.provider !== query.provider) {
        return false;
      }
      if (query.state && query.state !== 'all' && item.reconciliationState !== query.state) {
        return false;
      }
      if (searchLower) {
        const hay = [
          item.title || '',
          item.artistName || '',
          item.filename,
          item.storageKey,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(searchLower)) {
          return false;
        }
      }
      return true;
    });

    const total = filtered.length;
    const start = (page - 1) * limit;
    const paged = filtered.slice(start, start + limit);

    return {
      items: paged,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      summary: snapshot.summary,
      r2Available: snapshot.r2Available,
      r2Error: snapshot.r2Error,
      collectedAt: snapshot.collectedAt,
    };
  }

  private async getOrBuildSnapshot(forceRefresh: boolean): Promise<StorageInventorySnapshot> {
    if (!forceRefresh && this.cachedSnapshot && this.cachedSnapshot.expiresAt > Date.now()) {
      return this.cachedSnapshot.data;
    }

    const [localObjects, r2Result, mediaAssets, hotCacheEntries, migrationItems, trackSources] =
      await Promise.all([
        this.scanLocalSsdObjects(),
        this.scanR2Objects(),
        this.mediaAssetRepo.find({
          take: 5000,
        }),
        this.hotCacheRepo.find({ take: 5000 }),
        this.migrationItemRepo
          ? this.migrationItemRepo.find({
              order: { updatedAt: 'DESC' },
              take: 2000,
            })
          : Promise.resolve([] as StorageMigrationItem[]),
        this.trackSourceRepo
          ? this.trackSourceRepo.find({
              relations: { track: true },
              take: 5000,
            })
          : Promise.resolve([] as TrackSource[]),
      ]);

    const trackByAssetId = new Map<string, { title: string | null; artistName: string | null }>();
    for (const ts of trackSources) {
      if (ts.mediaAssetId && ts.track && !trackByAssetId.has(ts.mediaAssetId)) {
        trackByAssetId.set(ts.mediaAssetId, {
          title: ts.track.title ?? null,
          artistName: ts.track.artistName ?? null,
        });
      }
    }

    const latestMigrationByAssetId = new Map<string, StorageMigrationItem>();
    const retainedKeysByStorageAndKey = new Map<string, StorageMigrationItem>();
    for (const migItem of migrationItems) {
      if (!latestMigrationByAssetId.has(migItem.assetId)) {
        latestMigrationByAssetId.set(migItem.assetId, migItem);
      }
      if (migItem.sourcePreserved && migItem.sourceKey) {
        retainedKeysByStorageAndKey.set(
          `${migItem.sourceBackend}:${migItem.sourceKey}`,
          migItem,
        );
      }
    }

    const localRoot = this.storageService.getLocalDiskProvider().getRootDir();
    const assetByBackendAndKey = new Map<string, MediaAsset>();
    const assetByKeyOnly = new Map<string, MediaAsset>();
    const assetByUuidPrefix = new Map<string, MediaAsset>();
    for (const asset of mediaAssets) {
      if (!asset.storageKey) continue;
      const normKey =
        asset.storageBackend === 'local_disk'
          ? this.normalizeLocalStorageKey(asset.storageKey, localRoot)
          : asset.storageKey;
      assetByBackendAndKey.set(`${asset.storageBackend}:${normKey}`, asset);
      assetByKeyOnly.set(normKey, asset);
      const prefixMatch = path.basename(normKey).match(/^([0-9a-f-]{36})_/i);
      if (prefixMatch) {
        assetByUuidPrefix.set(prefixMatch[1].toLowerCase(), asset);
      }
    }

    const hcByBackendAndKey = new Map<string, HotCacheEntry>();
    const hcByKeyOnly = new Map<string, HotCacheEntry>();
    for (const hc of hotCacheEntries) {
      if (!hc.storageKey) continue;
      hcByBackendAndKey.set(`${hc.storageBackend}:${hc.storageKey}`, hc);
      hcByKeyOnly.set(hc.storageKey, hc);
    }

    const physicalList = [...localObjects, ...r2Result.objects];
    const physicalLookup = new Set(
      physicalList.map((p) => `${p.storageLocation}:${p.storageKey}`),
    );

    const inventoryItems: StorageInventoryItemDto[] = [];

    for (const phys of physicalList) {
      const lookupKey = `${phys.storageLocation}:${phys.storageKey}`;
      const migRef = retainedKeysByStorageAndKey.get(lookupKey);

      if (phys.category === 'vault') {
        const activeAsset = assetByBackendAndKey.get(lookupKey);
        const baseMatch = path.basename(phys.storageKey).match(/^([0-9a-f-]{36})_raw\./i);
        const rawSourceAsset = baseMatch
          ? assetByUuidPrefix.get(baseMatch[1].toLowerCase())
          : undefined;
        const anyAsset = activeAsset || assetByKeyOnly.get(phys.storageKey) || rawSourceAsset;
        const migJobId =
          (anyAsset ? latestMigrationByAssetId.get(anyAsset.id)?.jobId : null) ??
          migRef?.jobId ??
          null;

        let reconciliationState: InventoryReconciliationState = 'orphan';
        if (activeAsset) {
          reconciliationState = 'active';
        } else if (anyAsset || migRef) {
          reconciliationState = 'retained_source';
        }

        const trackMeta = anyAsset ? trackByAssetId.get(anyAsset.id) : undefined;

        inventoryItems.push({
          id: `${phys.storageLocation}:vault:${phys.storageKey}`,
          category: 'vault',
          provider: 'vault',
          title: trackMeta?.title ?? null,
          artistName: trackMeta?.artistName ?? null,
          filename: path.basename(phys.storageKey),
          storageKey: phys.storageKey,
          storageLocation: phys.storageLocation,
          physicalExists: true,
          activeDbBackend: (anyAsset?.storageBackend as StorageTarget) ?? null,
          reconciliationState,
          fileSizeBytes: phys.sizeBytes,
          format: anyAsset?.codec ?? this.inferExt(phys.storageKey),
          lastModifiedAt: phys.lastModifiedAt,
          checksum: anyAsset?.sha256 ?? phys.etag ?? null,
          verificationStatus: anyAsset?.verificationStatus ?? null,
          relatedMigrationJobId: migJobId,
        });
      } else {
        const activeHc = hcByBackendAndKey.get(lookupKey);
        const anyHc = activeHc || hcByKeyOnly.get(phys.storageKey);
        const migJobId =
          (anyHc ? latestMigrationByAssetId.get(anyHc.id)?.jobId : null) ??
          migRef?.jobId ??
          null;

        let reconciliationState: InventoryReconciliationState = 'orphan';
        if (activeHc) {
          reconciliationState = 'active';
        } else if (anyHc || migRef) {
          reconciliationState = 'retained_source';
        }

        inventoryItems.push({
          id: `${phys.storageLocation}:hot_cache:${phys.storageKey}`,
          category: 'hot_cache',
          provider: anyHc?.provider || this.inferProviderFromKey(phys.storageKey),
          title: anyHc?.title ?? null,
          artistName: anyHc?.artistName ?? null,
          filename: path.basename(phys.storageKey),
          storageKey: phys.storageKey,
          storageLocation: phys.storageLocation,
          physicalExists: true,
          activeDbBackend: (anyHc?.storageBackend as StorageTarget) ?? null,
          reconciliationState,
          fileSizeBytes: phys.sizeBytes,
          format: anyHc?.container || anyHc?.codec || this.inferExt(phys.storageKey),
          lastModifiedAt: phys.lastModifiedAt,
          checksum: phys.etag ?? null,
          verificationStatus: anyHc?.status ?? null,
          relatedMigrationJobId: migJobId,
        });
      }
    }

    // Detect missing DB references (skip R2 missing checks if R2 listing failed)
    for (const asset of mediaAssets) {
      if (!asset.storageKey) continue;
      if (asset.storageBackend !== 'local_disk' && asset.storageBackend !== 'cloudflare_r2') {
        continue;
      }
      if (asset.storageBackend === 'cloudflare_r2' && !r2Result.r2VaultListed) {
        continue;
      }
      const normKey =
        asset.storageBackend === 'local_disk'
          ? this.normalizeLocalStorageKey(asset.storageKey, localRoot)
          : asset.storageKey;
      const key = `${asset.storageBackend}:${normKey}`;
      if (!physicalLookup.has(key)) {
        const trackMeta = trackByAssetId.get(asset.id);
        inventoryItems.push({
          id: `missing:vault:${asset.id}`,
          category: 'vault',
          provider: 'vault',
          title: trackMeta?.title ?? null,
          artistName: trackMeta?.artistName ?? null,
          filename: path.basename(normKey),
          storageKey: normKey,
          storageLocation: asset.storageBackend as StorageTarget,
          physicalExists: false,
          activeDbBackend: asset.storageBackend as StorageTarget,
          reconciliationState: 'missing',
          fileSizeBytes: Number(asset.fileSizeBytes || 0),
          format: asset.codec ?? this.inferExt(asset.storageKey),
          lastModifiedAt: asset.updatedAt?.toISOString?.() ?? null,
          checksum: asset.sha256 ?? null,
          verificationStatus: asset.verificationStatus ?? null,
          relatedMigrationJobId: latestMigrationByAssetId.get(asset.id)?.jobId ?? null,
        });
      }
    }

    for (const hc of hotCacheEntries) {
      if (!hc.storageKey || hc.status !== 'ready') continue;
      if (hc.storageBackend !== 'local_disk' && hc.storageBackend !== 'cloudflare_r2') {
        continue;
      }
      if (hc.storageBackend === 'cloudflare_r2' && !r2Result.r2HotCacheListed) {
        continue;
      }
      const key = `${hc.storageBackend}:${hc.storageKey}`;
      if (!physicalLookup.has(key)) {
        inventoryItems.push({
          id: `missing:hot_cache:${hc.id}`,
          category: 'hot_cache',
          provider: hc.provider,
          title: hc.title ?? null,
          artistName: hc.artistName ?? null,
          filename: path.basename(hc.storageKey),
          storageKey: hc.storageKey,
          storageLocation: hc.storageBackend as StorageTarget,
          physicalExists: false,
          activeDbBackend: hc.storageBackend as StorageTarget,
          reconciliationState: 'missing',
          fileSizeBytes: Number(hc.fileSizeBytes || 0),
          format: hc.container || hc.codec || this.inferExt(hc.storageKey),
          lastModifiedAt: hc.updatedAt?.toISOString?.() ?? null,
          checksum: null,
          verificationStatus: hc.status,
          relatedMigrationJobId: latestMigrationByAssetId.get(hc.id)?.jobId ?? null,
        });
      }
    }

    const summary = {
      totalObjects: inventoryItems.length,
      localCount: inventoryItems.filter((i) => i.storageLocation === 'local_disk' && i.physicalExists).length,
      r2Count: inventoryItems.filter((i) => i.storageLocation === 'cloudflare_r2' && i.physicalExists).length,
      activeCount: inventoryItems.filter((i) => i.reconciliationState === 'active').length,
      retainedSourceCount: inventoryItems.filter((i) => i.reconciliationState === 'retained_source').length,
      missingCount: inventoryItems.filter((i) => i.reconciliationState === 'missing').length,
      orphanCount: inventoryItems.filter((i) => i.reconciliationState === 'orphan').length,
    };

    const snapshot: StorageInventorySnapshot = {
      items: inventoryItems,
      summary,
      r2Available: r2Result.r2VaultListed || r2Result.r2HotCacheListed,
      r2Error: r2Result.error,
      collectedAt: new Date().toISOString(),
    };

    this.cachedSnapshot = {
      data: snapshot,
      expiresAt: Date.now() + INVENTORY_CACHE_TTL_MS,
    };
    return snapshot;
  }

  private async scanLocalSsdObjects(): Promise<PhysicalObjectEntry[]> {
    const localProvider = this.storageService.getLocalDiskProvider();
    const rootDir = localProvider.getRootDir();
    const results: PhysicalObjectEntry[] = [];

    const roots: Array<{ category: InventoryCategory; subdir: string }> = [
      { category: 'vault', subdir: 'vault' },
      { category: 'hot_cache', subdir: 'hot-cache' },
    ];

    for (const { category, subdir } of roots) {
      const targetRoot = path.resolve(rootDir, subdir);
      if (!fs.existsSync(targetRoot)) continue;
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(targetRoot);
      } catch {
        continue;
      }
      this.walkSafeLocalDir(realRoot, rootDir, category, results);
    }

    return results;
  }

  private walkSafeLocalDir(
    dirPath: string,
    baseRoot: string,
    category: InventoryCategory,
    out: PhysicalObjectEntry[],
  ): void {
    if (out.length >= MAX_LOCAL_FILES_PER_ROOT) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (out.length >= MAX_LOCAL_FILES_PER_ROOT) break;
      if (entry.isSymbolicLink()) continue; // Reject symlinks/junctions

      const fullPath = path.join(dirPath, entry.name);
      let realFullPath: string;
      try {
        const lstat = fs.lstatSync(fullPath);
        if (lstat.isSymbolicLink()) continue;
        realFullPath = fs.realpathSync(fullPath);
        if (
          realFullPath !== baseRoot &&
          !realFullPath.startsWith(baseRoot + path.sep)
        ) {
          continue; // Escape guard
        }

        if (lstat.isDirectory()) {
          this.walkSafeLocalDir(realFullPath, baseRoot, category, out);
        } else if (lstat.isFile()) {
          const relKey = path.relative(baseRoot, realFullPath).replace(/\\/g, '/');
          out.push({
            storageLocation: 'local_disk',
            category,
            storageKey: relKey,
            sizeBytes: lstat.size,
            lastModifiedAt: lstat.mtime.toISOString(),
            etag: null,
          });
        }
      } catch {
        continue;
      }
    }
  }

  private async scanR2Objects(): Promise<{
    objects: PhysicalObjectEntry[];
    r2VaultListed: boolean;
    r2HotCacheListed: boolean;
    error: string | null;
  }> {
    const objects: PhysicalObjectEntry[] = [];
    let r2VaultListed = false;
    let r2HotCacheListed = false;
    const errors: string[] = [];

    const vaultProvider = this.storageService.getR2VaultProvider();
    if (vaultProvider.isConfigured()) {
      try {
        let token: string | undefined;
        for (let page = 0; page < MAX_R2_PAGES_PER_BUCKET; page++) {
          const res = await vaultProvider.listObjects({
            prefix: 'vault/',
            continuationToken: token,
            maxKeys: R2_PAGE_SIZE,
          });
          for (const obj of res.objects) {
            objects.push({
              storageLocation: 'cloudflare_r2',
              category: 'vault',
              storageKey: obj.key,
              sizeBytes: obj.sizeBytes,
              lastModifiedAt: obj.lastModified ? obj.lastModified.toISOString() : null,
              etag: obj.etag,
            });
          }
          if (!res.isTruncated || !res.nextContinuationToken) break;
          token = res.nextContinuationToken;
        }
        r2VaultListed = true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`R2 Vault inventory listing skipped: ${msg}`);
        errors.push(`R2 Vault: ${msg}`);
      }
    }

    const hcProvider = this.storageService.getR2HotCacheProvider();
    if (hcProvider.isConfigured()) {
      try {
        let token: string | undefined;
        for (let page = 0; page < MAX_R2_PAGES_PER_BUCKET; page++) {
          const res = await hcProvider.listObjects({
            prefix: 'hot-cache/',
            continuationToken: token,
            maxKeys: R2_PAGE_SIZE,
          });
          for (const obj of res.objects) {
            objects.push({
              storageLocation: 'cloudflare_r2',
              category: 'hot_cache',
              storageKey: obj.key,
              sizeBytes: obj.sizeBytes,
              lastModifiedAt: obj.lastModified ? obj.lastModified.toISOString() : null,
              etag: obj.etag,
            });
          }
          if (!res.isTruncated || !res.nextContinuationToken) break;
          token = res.nextContinuationToken;
        }
        r2HotCacheListed = true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`R2 Hot Cache inventory listing skipped: ${msg}`);
        errors.push(`R2 Hot Cache: ${msg}`);
      }
    }

    return {
      objects,
      r2VaultListed,
      r2HotCacheListed,
      error: errors.length > 0 ? errors.join(' | ') : null,
    };
  }

  private normalizeLocalStorageKey(rawKey: string, localRoot: string): string {
    const normalized = rawKey.replace(/\\/g, '/').trim();
    const rootNorm = localRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (rootNorm && normalized.startsWith(`${rootNorm}/`)) {
      return normalized.slice(rootNorm.length + 1);
    }
    if (normalized.startsWith('/app/data/')) {
      return normalized.slice('/app/data/'.length);
    }
    return normalized.replace(/^\/+/, '');
  }

  private inferExt(key: string): string | null {
    const ext = path.extname(key).replace(/^\./, '').toLowerCase();
    return ext || null;
  }

  private inferProviderFromKey(key: string): string {
    if (key.includes('/youtube/')) return 'youtube';
    if (key.includes('/soundcloud/')) return 'soundcloud';
    return 'hot_cache';
  }
}
