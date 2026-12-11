import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import {
  HotCacheEntry,
  HotCacheStatus,
  StorageMigrationCategory,
  StorageMigrationItem,
  StorageMigrationItemStatus,
  TrackAsset,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
  TrackAssetVerificationState,
} from '../database/entities';
import { VpsSettingsService } from '../vps-settings/vps-settings.service';
import { ActiveStreamRegistry } from './active-stream.registry';
import { PlaybackPerformanceMetricsService } from './playback-performance-metrics.service';
import { StorageReadableInput } from './storage-provider.interface';
import { StorageService } from './storage.service';

export interface HotCacheWriteMetadata {
  provider: string;
  externalId: string;
  canonicalTrackId?: string | null;
  trackAssetId?: string | null;
  title?: string | null;
  artistName?: string | null;
  codec?: string | null;
  container?: string | null;
  bitrateKbps?: number | null;
  durationMs?: number;
  isPreviewOnly?: boolean;
}

export interface HotCacheHitResult {
  entry: HotCacheEntry;
  readableInput: StorageReadableInput;
}

export interface EvictLruResult {
  evictedCount: number;
  freedBytes: number;
}

@Injectable()
export class HotCacheService implements OnModuleInit {
  private readonly logger = new Logger(HotCacheService.name);
  private readonly inFlightDownloads = new Map<string, Promise<HotCacheEntry | null>>();

  constructor(
    @Optional()
    @InjectRepository(HotCacheEntry)
    private readonly cacheRepo?: Repository<HotCacheEntry>,
    private readonly storageService?: StorageService,
    private readonly activeStreamRegistry?: ActiveStreamRegistry,
    @Optional()
    private readonly vpsSettingsService?: VpsSettingsService,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    @InjectRepository(TrackAsset)
    private readonly trackAssetRepo?: Repository<TrackAsset>,
    @Optional()
    private readonly perfMetrics?: PlaybackPerformanceMetricsService,
    @Optional()
    @InjectRepository(StorageMigrationItem)
    private readonly migrationItemRepo?: Repository<StorageMigrationItem>,
  ) {}

  public async onModuleInit(): Promise<void> {
    if (!this.cacheRepo) return;
    try {
      await this.cacheRepo
        .createQueryBuilder()
        .update(HotCacheEntry)
        .set({
          status: HotCacheStatus.Failed,
          lastError: 'Cache download interrupted by server restart',
        })
        .where('status IN (:...statuses)', {
          statuses: [HotCacheStatus.Downloading, HotCacheStatus.Evicting],
        })
        .execute();
    } catch {
      // Non-fatal during unit tests or before migration runs
    }
  }

  public getMaxTrackSizeBytes(): number {
    const maxTrackMb =
      this.vpsSettingsService?.getActiveConfig()?.hot_cache?.cache_max_track_size_mb ??
      100;
    return Math.max(1, maxTrackMb) * 1024 * 1024;
  }

  public isEnabled(): boolean {
    const vps = this.vpsSettingsService?.getActiveConfig();
    return vps?.hot_cache?.enable_hot_cache !== false;
  }

  public buildStorageKey(provider: string, externalId: string, ext: string): string {
    const cleanProvider = String(provider || '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!cleanProvider) {
      throw new BadRequestException('Invalid provider for Hot Cache key');
    }
    const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    const safeId = String(externalId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const idHash = crypto
      .createHash('sha256')
      .update(`${cleanProvider}:${externalId}`)
      .digest('hex')
      .slice(0, 16);
    return `hot-cache/audio/${cleanProvider}/${safeId}_${idHash}${cleanExt}`;
  }

  public async getReadyEntryById(entryId: string): Promise<HotCacheEntry | null> {
    if (!entryId || !this.cacheRepo || !this.isEnabled()) {
      return null;
    }
    return this.cacheRepo.findOne({
      where: {
        id: entryId,
        status: HotCacheStatus.Ready,
      },
    });
  }

  public async getReadyEntry(
    provider: string,
    externalId: string,
  ): Promise<HotCacheHitResult | null> {
    if (!this.cacheRepo || !this.storageService || !this.isEnabled()) {
      return null;
    }

    const startedAt = Date.now();
    const cleanProvider = provider.toLowerCase();
    const entry = await this.cacheRepo.findOne({
      where: {
        provider: cleanProvider,
        externalId,
        status: HotCacheStatus.Ready,
      },
    });
    if (!entry) {
      this.perfMetrics?.recordTiming('storageLookupMs', Date.now() - startedAt);
      this.perfMetrics?.recordCacheMiss();
      return null;
    }

    // Never silently fall back to local_disk if the entry's configured backend (e.g. cloudflare_r2) is unavailable
    const storageProvider = this.storageService.getProvider(
      entry.storageBackend,
      'hot_cache',
    );
    const exists = await storageProvider.exists(entry.storageKey);
    if (!exists) {
      entry.status = HotCacheStatus.Failed;
      entry.lastError = 'Cached object missing from storage backend';
      await this.cacheRepo.save(entry).catch(() => {});
      this.perfMetrics?.recordTiming('storageLookupMs', Date.now() - startedAt);
      this.perfMetrics?.recordCacheMiss();
      return null;
    }

    const readableInput = await storageProvider.getReadableInput(entry.storageKey);
    const now = new Date();
    entry.lastAccessedAt = now;
    entry.hitCount = (entry.hitCount || 0) + 1;
    await this.cacheRepo.save(entry).catch(() => {});

    if (entry.trackAssetId && this.trackAssetRepo) {
      await this.trackAssetRepo
        .update({ id: entry.trackAssetId }, { lastAccessedAt: now })
        .catch(() => {});
    }

    this.perfMetrics?.recordTiming('storageLookupMs', Date.now() - startedAt);
    this.perfMetrics?.recordCacheHit();

    return { entry, readableInput };
  }

  private async isPreviewOnlyCandidate(
    provider: string,
    externalId: string,
    durationMs?: number | null,
    trackAssetId?: string | null,
  ): Promise<boolean> {
    const cleanProvider = (provider || '').toLowerCase();
    if (cleanProvider === 'deezer' && (durationMs || 0) > 0 && (durationMs || 0) <= 32_000) {
      return true;
    }
    if (!this.trackAssetRepo) {
      return false;
    }
    const linked = await this.trackAssetRepo
      .findOne({
        where: trackAssetId
          ? { id: trackAssetId }
          : { provider: cleanProvider, providerTrackId: externalId },
      })
      .catch(() => null);
    if (!linked) {
      return false;
    }
    return (
      linked.availabilityState === TrackAssetAvailabilityState.PreviewOnly ||
      linked.playbackCapability === TrackAssetPlaybackCapability.Preview ||
      linked.assetType === 'deezer_preview'
    );
  }

  /**
   * Resolves a ready Hot Cache entry across eligible enabled providers sharing a CanonicalTrack.
   * Never returns entries belonging to disabled providers, incomplete objects, or 30s previews.
   */
  public async findReadyCanonicalEntry(
    canonicalTrackId: string,
    eligibleProviders: string[],
  ): Promise<HotCacheHitResult | null> {
    if (
      !canonicalTrackId ||
      !eligibleProviders.length ||
      !this.cacheRepo ||
      !this.storageService ||
      !this.isEnabled()
    ) {
      return null;
    }

    const allowed = new Set(eligibleProviders.map((p) => p.toLowerCase()));
    const candidates = await this.cacheRepo.find({
      where: { status: HotCacheStatus.Ready },
      order: { lastAccessedAt: 'DESC' },
    });

    for (const candidate of candidates) {
      if (candidate.canonicalTrackId !== canonicalTrackId) continue;
      if (!allowed.has((candidate.provider || '').toLowerCase())) continue;
      if (
        await this.isPreviewOnlyCandidate(
          candidate.provider,
          candidate.externalId,
          candidate.durationMs,
          candidate.trackAssetId,
        )
      ) {
        continue;
      }

      const hit = await this.getReadyEntry(candidate.provider, candidate.externalId).catch(
        () => null,
      );
      if (hit) {
        return hit;
      }
    }

    return null;
  }

  /**
   * Coalesces concurrent downloads for the same (provider, externalId) and commits
   * the downloaded temp file atomically to the configured Hot Cache StorageProvider.
   */
  public async cacheTrackSingleFlight(
    meta: HotCacheWriteMetadata,
    downloadToPartFile: (partPath: string) => Promise<{
      ext: string;
      codec?: string | null;
      container?: string | null;
      bitrateKbps?: number | null;
      durationMs?: number;
      isPreviewOnly?: boolean;
    }>,
  ): Promise<HotCacheEntry | null> {
    if (!this.cacheRepo || !this.storageService || !this.isEnabled()) {
      return null;
    }

    const cleanProvider = meta.provider.toLowerCase();
    if (
      meta.isPreviewOnly ||
      (await this.isPreviewOnlyCandidate(
        cleanProvider,
        meta.externalId,
        meta.durationMs,
        meta.trackAssetId,
      ))
    ) {
      this.logger.debug(
        `Skipping Hot Cache write for preview-only stream ${cleanProvider}:${meta.externalId}`,
      );
      return null;
    }

    const flightKey = `${cleanProvider}:${meta.externalId}`;
    const existingFlight = this.inFlightDownloads.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }

    const runPromise = (async (): Promise<HotCacheEntry | null> => {
      const tempDir =
        this.configService?.get<string>('storage.tempDir') ||
        path.resolve(process.cwd(), 'data/temp');
      await fs.promises.mkdir(tempDir, { recursive: true });
      const partPath = path.join(
        tempDir,
        `hotcache-${cleanProvider}-${crypto.randomUUID()}.part`,
      );

      let entry = await this.cacheRepo!.findOne({
        where: { provider: cleanProvider, externalId: meta.externalId },
      });

      if (entry && entry.status === HotCacheStatus.Ready) {
        if (this.activeStreamRegistry?.isProtected?.(entry.id) || this.activeStreamRegistry?.isActive?.(entry.id)) {
          return entry;
        }
        const provider = this.storageService!.getProvider(
          entry.storageBackend,
          'hot_cache',
        );
        if (await provider.exists(entry.storageKey)) {
          return entry;
        }
      }

      const targetProvider = await this.storageService!.getHotCacheProvider();

      let resolvedCanonicalId = meta.canonicalTrackId ?? null;
      let resolvedAssetId = meta.trackAssetId ?? null;
      if ((!resolvedCanonicalId || !resolvedAssetId) && this.trackAssetRepo) {
        const linkedAsset = await this.trackAssetRepo
          .findOne({ where: { provider: cleanProvider, providerTrackId: meta.externalId } })
          .catch(() => null);
        if (linkedAsset) {
          resolvedCanonicalId = resolvedCanonicalId ?? linkedAsset.canonicalTrackId;
          resolvedAssetId = resolvedAssetId ?? linkedAsset.id;
        }
      }

      if (!entry) {
        entry = this.cacheRepo!.create({
          provider: cleanProvider,
          externalId: meta.externalId,
          canonicalTrackId: resolvedCanonicalId,
          trackAssetId: resolvedAssetId,
          storageBackend: targetProvider.backend,
          storageKey: this.buildStorageKey(cleanProvider, meta.externalId, '.tmp'),
          status: HotCacheStatus.Downloading,
          title: meta.title ?? null,
          artistName: meta.artistName ?? null,
        });
      } else {
        entry.status = HotCacheStatus.Downloading;
        entry.storageBackend = targetProvider.backend;
        entry.canonicalTrackId = entry.canonicalTrackId ?? resolvedCanonicalId;
        entry.trackAssetId = entry.trackAssetId ?? resolvedAssetId;
        entry.lastError = null;
      }
      entry = await this.cacheRepo!.save(entry);

      try {
        const dlStart = Date.now();
        const downloaded = await downloadToPartFile(partPath);
        this.perfMetrics?.recordTiming('cacheDownloadMs', Date.now() - dlStart);
        if (
          downloaded.isPreviewOnly ||
          (cleanProvider === 'deezer' &&
            (downloaded.durationMs ?? meta.durationMs ?? 0) > 0 &&
            (downloaded.durationMs ?? meta.durationMs ?? 0) <= 32_000)
        ) {
          throw new Error('Preview-only stream cannot populate full-track Hot Cache');
        }
        const stat = await fs.promises.stat(partPath).catch(() => null);
        if (!stat || !stat.isFile() || stat.size <= 0) {
          throw new Error('Downloaded Hot Cache file is empty or missing');
        }

        const maxTrackMb =
          this.vpsSettingsService?.getActiveConfig()?.hot_cache?.cache_max_track_size_mb ??
          100;
        if (stat.size > maxTrackMb * 1024 * 1024) {
          throw new Error(
            `Track size (${Math.round(stat.size / 1024 / 1024)} MB) exceeds cache_max_track_size_mb (${maxTrackMb} MB)`,
          );
        }

        const sha256 = await this.computeSha256(partPath);
        const finalKey = this.buildStorageKey(
          cleanProvider,
          meta.externalId,
          downloaded.ext || '.m4a',
        );

        const uploadStart = Date.now();
        const stored = await targetProvider.writeFromFile(finalKey, partPath);
        const verifiedExists = await targetProvider.exists(finalKey);
        if (!verifiedExists) {
          throw new Error(`Uploaded Hot Cache object missing verification for key ${finalKey}`);
        }
        if (targetProvider.backend === 'cloudflare_r2') {
          this.perfMetrics?.recordTiming('r2UploadMs', Date.now() - uploadStart);
        }

        entry.storageBackend = targetProvider.backend;
        entry.storageKey = finalKey;
        entry.status = HotCacheStatus.Ready;
        entry.codec = downloaded.codec ?? meta.codec ?? null;
        entry.container = downloaded.container ?? meta.container ?? null;
        entry.bitrateKbps = downloaded.bitrateKbps ?? meta.bitrateKbps ?? null;
        entry.durationMs = downloaded.durationMs ?? meta.durationMs ?? 0;
        entry.fileSizeBytes = String(stored.sizeBytes || stat.size);
        entry.sha256 = sha256;
        entry.lastError = null;
        entry.lastAccessedAt = new Date();
        entry = await this.cacheRepo!.save(entry);

        if (entry.trackAssetId && this.trackAssetRepo) {
          await this.trackAssetRepo
            .update(
              { id: entry.trackAssetId },
              {
                hotCacheEntryId: entry.id,
                storageBackend: entry.storageBackend,
                storageKey: entry.storageKey,
                codec: entry.codec,
                bitrateKbps: entry.bitrateKbps,
                fileSizeBytes: entry.fileSizeBytes,
                verificationState: TrackAssetVerificationState.Verified,
                lastVerifiedAt: entry.lastAccessedAt,
                lastAccessedAt: entry.lastAccessedAt,
              },
            )
            .catch(() => {});
        }

        await this.enforceQuota(entry.id).catch((err) => {
          this.logger.warn(`Hot Cache quota enforcement warning: ${err?.message}`);
        });

        return entry;
      } catch (err: any) {
        entry.status = HotCacheStatus.Failed;
        entry.lastError = err?.message || 'Hot Cache download failed';
        await this.cacheRepo!.save(entry).catch(() => {});
        throw err;
      } finally {
        await fs.promises.unlink(partPath).catch(() => {});
        this.inFlightDownloads.delete(flightKey);
      }
    })();

    this.inFlightDownloads.set(flightKey, runPromise);
    return runPromise;
  }

  public async setPinned(entryId: string, pinned: boolean): Promise<HotCacheEntry | null> {
    if (!this.cacheRepo) return null;
    const entry = await this.cacheRepo.findOne({ where: { id: entryId } });
    if (!entry) return null;
    entry.pinned = pinned;
    return this.cacheRepo.save(entry);
  }

  public async enforceQuota(excludeEntryId?: string): Promise<EvictLruResult> {
    const vps = this.vpsSettingsService?.getActiveConfig();
    const maxGb = vps?.hot_cache?.hot_cache_max_gb ?? 25;
    const minFreeGb = vps?.hot_cache?.cache_min_free_disk_gb ?? 5;
    return this.evictLru({
      maxBytes: Math.max(0, maxGb) * 1024 * 1024 * 1024,
      minFreeDiskBytes: Math.max(0, minFreeGb) * 1024 * 1024 * 1024,
      ...(excludeEntryId ? { excludeEntryIds: new Set([excludeEntryId]) } : {}),
    });
  }

  /**
   * LRU eviction strictly scoped to hot_cache_entries (hot-cache/* keys).
   * Protects pinned entries, active streams, and downloading/evicting entries.
   * Telegram Vault assets are NEVER queried or touched.
   */
  public async evictLru(options: {
    maxBytes: number;
    minFreeDiskBytes?: number;
    excludeEntryIds?: Set<string>;
  }): Promise<EvictLruResult> {
    if (!this.cacheRepo || !this.storageService) {
      return { evictedCount: 0, freedBytes: 0 };
    }

    const readyEntries = await this.cacheRepo.find({
      where: { status: HotCacheStatus.Ready },
      order: { lastAccessedAt: 'ASC' },
    });

    let totalBytes = readyEntries.reduce(
      (sum, e) => sum + Number(e.fileSizeBytes || 0),
      0,
    );

    let diskShortfallBytes = 0;
    if (options.minFreeDiskBytes && options.minFreeDiskBytes > 0) {
      const targetProvider = await this.storageService.getHotCacheProvider().catch(() => null);
      if (targetProvider?.backend === 'local_disk') {
        const health = await targetProvider.healthCheck();
        if (typeof health.freeBytes === 'number' && health.freeBytes < options.minFreeDiskBytes) {
          diskShortfallBytes = options.minFreeDiskBytes - health.freeBytes;
        }
      }
    }

    const excessByQuota = Math.max(0, totalBytes - options.maxBytes);
    let bytesToFree = Math.max(excessByQuota, diskShortfallBytes);
    if (bytesToFree <= 0) {
      return { evictedCount: 0, freedBytes: 0 };
    }

    const protectedIds = new Set(
      this.activeStreamRegistry?.getProtectedIds?.() ??
        this.activeStreamRegistry?.getActiveIds() ??
        [],
    );
    if (this.migrationItemRepo) {
      const activeMigrations = await this.migrationItemRepo
        .find({
          where: {
            category: StorageMigrationCategory.HotCache,
            status: In([
              StorageMigrationItemStatus.Copying,
              StorageMigrationItemStatus.Verifying,
            ]),
          },
          select: ['assetId'],
        })
        .catch(() => []);
      for (const mig of activeMigrations) {
        if (mig.assetId) {
          protectedIds.add(mig.assetId);
        }
      }
    }

    let evictedCount = 0;
    let freedBytes = 0;

    for (const candidate of readyEntries) {
      if (bytesToFree <= 0) break;
      if (candidate.pinned) continue;
      if (options.excludeEntryIds?.has(candidate.id)) continue;
      if (protectedIds.has(candidate.id)) continue;
      if (
        this.activeStreamRegistry?.isProtected?.(candidate.id) ||
        this.activeStreamRegistry?.isActive(candidate.id)
      ) {
        continue;
      }
      if (!candidate.storageKey.startsWith('hot-cache/')) {
        this.logger.error(
          `Refusing to evict non-hot-cache key "${candidate.storageKey}" (id=${candidate.id})`,
        );
        continue;
      }

      if (typeof this.cacheRepo.createQueryBuilder === 'function') {
        const claim = await this.cacheRepo
          .createQueryBuilder()
          .update(HotCacheEntry)
          .set({ status: HotCacheStatus.Evicting })
          .where('id = :id AND status = :ready', {
            id: candidate.id,
            ready: HotCacheStatus.Ready,
          })
          .execute();
        if (!claim?.affected) {
          continue;
        }
        candidate.status = HotCacheStatus.Evicting;
      } else {
        if (candidate.status !== HotCacheStatus.Ready) {
          continue;
        }
        candidate.status = HotCacheStatus.Evicting;
        await this.cacheRepo.save(candidate);
      }

      // Re-check registry after claim to eliminate migration/playback race window
      if (
        this.activeStreamRegistry?.isProtected?.(candidate.id) ||
        this.activeStreamRegistry?.isActive(candidate.id)
      ) {
        candidate.status = HotCacheStatus.Ready;
        await this.cacheRepo.save(candidate).catch(() => {});
        continue;
      }

      try {
        const provider = this.storageService.getProvider(
          candidate.storageBackend,
          'hot_cache',
        );
        await provider.delete(candidate.storageKey);
        const size = Number(candidate.fileSizeBytes || 0);
        if (candidate.trackAssetId && this.trackAssetRepo) {
          await this.trackAssetRepo
            .update(
              { id: candidate.trackAssetId },
              { hotCacheEntryId: null, storageKey: null, storageBackend: null },
            )
            .catch(() => {});
        }
        await this.cacheRepo.delete({ id: candidate.id });
        evictedCount += 1;
        freedBytes += size;
        totalBytes -= size;
        bytesToFree -= size;
      } catch (err: any) {
        candidate.status = HotCacheStatus.Ready;
        candidate.lastError = `Eviction failed: ${err?.message || 'unknown error'}`;
        await this.cacheRepo.save(candidate).catch(() => {});
      }
    }

    this.perfMetrics?.recordEvictions(evictedCount);
    return { evictedCount, freedBytes };
  }

  private computeSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }
}
