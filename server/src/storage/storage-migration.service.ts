import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource, In, Repository } from 'typeorm';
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
import { StorageProvider, StorageTarget } from './storage-provider.interface';
import { StorageService } from './storage.service';

export interface CreateMigrationJobInput {
  category: StorageMigrationCategory;
  sourceBackend: StorageTarget;
  destinationBackend: StorageTarget;
  initiatedBy?: string | null;
  concurrency?: number;
  assetIds?: string[];
  autoStart?: boolean;
}

export interface StorageMigrationOptions {
  minFreeDiskReserveBytes?: number;
  maxAttemptsPerItem?: number;
  retryDelayMs?: number;
}

const DEFAULT_MIN_FREE_DISK_RESERVE_BYTES = 256 * 1024 * 1024; // 256 MB safety reserve
const DEFAULT_MAX_ATTEMPTS = 3;

@Injectable()
export class StorageMigrationService implements OnModuleInit {
  private readonly logger = new Logger(StorageMigrationService.name);
  private readonly activeJobRunners = new Set<string>();
  private readonly cancelledJobs = new Set<string>();
  private readonly minFreeDiskReserveBytes: number;
  private readonly maxAttemptsPerItem: number;
  private readonly retryDelayMs: number;

  constructor(
    @Optional()
    @InjectRepository(StorageMigrationJob)
    private readonly jobRepo?: Repository<StorageMigrationJob>,
    @Optional()
    @InjectRepository(StorageMigrationItem)
    private readonly itemRepo?: Repository<StorageMigrationItem>,
    @Optional()
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo?: Repository<MediaAsset>,
    @Optional()
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo?: Repository<HotCacheEntry>,
    private readonly storageService?: StorageService,
    private readonly activeStreamRegistry?: ActiveStreamRegistry,
    @Optional()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    options?: StorageMigrationOptions,
  ) {
    this.minFreeDiskReserveBytes =
      options?.minFreeDiskReserveBytes ?? DEFAULT_MIN_FREE_DISK_RESERVE_BYTES;
    this.maxAttemptsPerItem = options?.maxAttemptsPerItem ?? DEFAULT_MAX_ATTEMPTS;
    this.retryDelayMs = options?.retryDelayMs ?? 250;
  }

  public async onModuleInit(): Promise<void> {
    if (!this.jobRepo || !this.itemRepo) return;
    try {
      const resumable = await this.jobRepo.find({
        where: {
          status: In([
            StorageMigrationJobStatus.Running,
            StorageMigrationJobStatus.Queued,
          ]),
        },
        order: { createdAt: 'ASC' },
      });

      for (const job of resumable) {
        await this.itemRepo
          .createQueryBuilder()
          .update(StorageMigrationItem)
          .set({ status: StorageMigrationItemStatus.Pending })
          .where('job_id = :jobId AND status IN (:...statuses)', {
            jobId: job.id,
            statuses: [
              StorageMigrationItemStatus.Copying,
              StorageMigrationItemStatus.Verifying,
            ],
          })
          .execute();

        this.logger.warn(
          `Resuming interrupted storage migration job ${job.id} (${job.category}: ${job.sourceBackend} -> ${job.destinationBackend})`,
        );
        void this.runJob(job.id);
      }
    } catch {
      // Non-fatal during unit tests or before migration runs
    }
  }

  public async createJob(input: CreateMigrationJobInput): Promise<StorageMigrationJob> {
    if (!this.jobRepo || !this.itemRepo || !this.storageService || !this.dataSource) {
      throw new ServiceUnavailableException('StorageMigrationService dependencies are unavailable');
    }

    const { category, sourceBackend, destinationBackend } = input;
    if (
      category !== StorageMigrationCategory.Vault &&
      category !== StorageMigrationCategory.HotCache
    ) {
      throw new BadRequestException(`Invalid migration category: ${String(category)}`);
    }
    if (sourceBackend === destinationBackend) {
      throw new BadRequestException('Source and destination storage backends must be different');
    }

    const purpose = category === StorageMigrationCategory.Vault ? 'vault' : 'hot_cache';
    // Verify both providers are configured (never silently falls back)
    this.storageService.getProvider(sourceBackend, purpose);
    this.storageService.getProvider(destinationBackend, purpose);

    const existingActive = await this.jobRepo.findOne({
      where: {
        category,
        status: In([
          StorageMigrationJobStatus.Queued,
          StorageMigrationJobStatus.Running,
        ]),
      },
    });
    if (existingActive) {
      throw new ConflictException(
        `A ${category} storage migration job (${existingActive.id}) is already ${existingActive.status}`,
      );
    }

    const concurrency = Math.min(Math.max(input.concurrency ?? 2, 1), 4);
    const itemsToCreate = await this.snapshotEligibleItems(
      category,
      sourceBackend,
      destinationBackend,
      input.assetIds,
    );

    const savedJob = await this.dataSource.transaction(async (manager) => {
      const jobEntity = manager.create(StorageMigrationJob, {
        category,
        sourceBackend,
        destinationBackend,
        status:
          itemsToCreate.length === 0
            ? StorageMigrationJobStatus.Completed
            : StorageMigrationJobStatus.Queued,
        totalItems: itemsToCreate.length,
        completedItems: 0,
        failedItems: 0,
        skippedItems: 0,
        bytesTransferred: '0',
        currentOperation:
          itemsToCreate.length === 0 ? 'No eligible assets found to migrate' : 'Queued',
        concurrency,
        initiatedBy: input.initiatedBy ?? null,
        completedAt: itemsToCreate.length === 0 ? new Date() : null,
      });
      const persistedJob = await manager.save(StorageMigrationJob, jobEntity);

      if (itemsToCreate.length > 0) {
        const itemEntities = itemsToCreate.map((spec) =>
          manager.create(StorageMigrationItem, {
            jobId: persistedJob.id,
            category,
            assetId: spec.assetId,
            provider: spec.provider,
            sourceBackend,
            sourceKey: spec.sourceKey,
            destinationBackend,
            destinationKey: spec.destinationKey,
            expectedSizeBytes: spec.expectedSizeBytes,
            expectedSha256: spec.expectedSha256,
            sourcePreserved: true,
            verificationStatus: 'pending',
            status: StorageMigrationItemStatus.Pending,
          }),
        );
        await manager.save(StorageMigrationItem, itemEntities);
      }

      return persistedJob;
    });

    if (savedJob.totalItems > 0 && input.autoStart !== false) {
      void this.runJob(savedJob.id);
    }

    return savedJob;
  }

  public async getJobStatus(jobId: string, includeItems = false): Promise<StorageMigrationJob> {
    if (!this.jobRepo) {
      throw new ServiceUnavailableException('Migration repository unavailable');
    }
    const job = await this.jobRepo.findOne({
      where: { id: jobId },
      ...(includeItems ? { relations: ['items'] } : {}),
    });
    if (!job) {
      throw new NotFoundException(`Storage migration job ${jobId} not found`);
    }
    return job;
  }

  public async listJobs(category?: StorageMigrationCategory): Promise<StorageMigrationJob[]> {
    if (!this.jobRepo) return [];
    return this.jobRepo.find({
      where: category ? { category } : {},
      order: { createdAt: 'DESC' },
      take: 25,
    });
  }

  public async cancelJob(jobId: string): Promise<StorageMigrationJob> {
    const job = await this.getJobStatus(jobId);
    if (
      job.status !== StorageMigrationJobStatus.Queued &&
      job.status !== StorageMigrationJobStatus.Running
    ) {
      return job;
    }

    this.cancelledJobs.add(jobId);
    if (!this.activeJobRunners.has(jobId)) {
      job.status = StorageMigrationJobStatus.Cancelled;
      job.currentOperation = 'Cancelled';
      job.completedAt = new Date();
      await this.jobRepo!.save(job);
    }
    return job;
  }

  public async retryJob(jobId: string, autoStart = true): Promise<StorageMigrationJob> {
    const job = await this.getJobStatus(jobId);
    if (
      job.status === StorageMigrationJobStatus.Queued ||
      job.status === StorageMigrationJobStatus.Running
    ) {
      throw new ConflictException(`Job ${jobId} is currently ${job.status}`);
    }

    this.cancelledJobs.delete(jobId);
    await this.itemRepo!
      .createQueryBuilder()
      .update(StorageMigrationItem)
      .set({
        status: StorageMigrationItemStatus.Pending,
        errorMessage: null,
        skipReason: null,
      })
      .where('job_id = :jobId AND status IN (:...statuses)', {
        jobId,
        statuses: [
          StorageMigrationItemStatus.Failed,
          StorageMigrationItemStatus.Skipped,
        ],
      })
      .execute();

    job.status = StorageMigrationJobStatus.Queued;
    job.completedAt = null;
    job.lastError = null;
    job.currentOperation = 'Queued for retry';
    await this.recomputeJobCounters(job);

    if (autoStart) {
      void this.runJob(job.id);
    }
    return job;
  }

  /**
   * Executes a queued/resumed migration job with bounded concurrency.
   * Safe to invoke directly in tests with autoStart: false.
   */
  public async runJob(jobId: string): Promise<StorageMigrationJob> {
    if (!this.jobRepo || !this.itemRepo || !this.storageService) {
      throw new ServiceUnavailableException('StorageMigrationService dependencies are unavailable');
    }
    if (this.activeJobRunners.has(jobId)) {
      return this.getJobStatus(jobId);
    }

    this.activeJobRunners.add(jobId);
    try {
      const job = await this.getJobStatus(jobId);
      if (job.status === StorageMigrationJobStatus.Cancelled) {
        return job;
      }

      job.status = StorageMigrationJobStatus.Running;
      job.startedAt = job.startedAt || new Date();
      job.currentOperation = 'Starting migration';
      await this.jobRepo.save(job);

      const pendingItems = await this.itemRepo.find({
        where: { jobId, status: StorageMigrationItemStatus.Pending },
        order: { createdAt: 'ASC' },
      });

      let cursor = 0;
      const workerCount = Math.min(Math.max(job.concurrency || 2, 1), 4);
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (this.cancelledJobs.has(jobId)) {
            return;
          }
          const idx = cursor++;
          if (idx >= pendingItems.length) {
            return;
          }
          const item = pendingItems[idx];
          await this.processItemWithRetries(job, item);
        }
      });

      await Promise.all(workers);
      await this.recomputeJobCounters(job);

      if (this.cancelledJobs.has(jobId)) {
        job.status = StorageMigrationJobStatus.Cancelled;
        job.currentOperation = 'Cancelled by request';
      } else if (job.failedItems > 0 && job.completedItems === 0 && job.skippedItems === 0) {
        job.status = StorageMigrationJobStatus.Failed;
        job.currentOperation = 'Migration failed';
      } else if (job.failedItems > 0 || job.skippedItems > 0) {
        job.status = StorageMigrationJobStatus.CompletedWithErrors;
        job.currentOperation = `Completed with ${job.failedItems} failed and ${job.skippedItems} skipped`;
      } else {
        job.status = StorageMigrationJobStatus.Completed;
        job.currentOperation = 'Completed';
      }

      job.completedAt = new Date();
      await this.jobRepo.save(job);
      return job;
    } finally {
      this.activeJobRunners.delete(jobId);
      this.cancelledJobs.delete(jobId);
    }
  }

  private async processItemWithRetries(
    job: StorageMigrationJob,
    item: StorageMigrationItem,
  ): Promise<void> {
    let lastErr: Error | null = null;
    for (let attempt = 1; attempt <= this.maxAttemptsPerItem; attempt++) {
      if (this.cancelledJobs.has(job.id)) {
        return;
      }
      item.attempts += 1;
      try {
        await this.migrateSingleItem(job, item);
        await this.recomputeJobCounters(job);
        return;
      } catch (err: any) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        const isTransient = this.isTransientError(lastErr);
        if (!isTransient || attempt >= this.maxAttemptsPerItem) {
          break;
        }
        await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
      }
    }

    item.status = StorageMigrationItemStatus.Failed;
    item.errorMessage = lastErr?.message?.slice(0, 500) || 'Migration item failed';
    item.completedAt = new Date();
    await this.itemRepo!.save(item);
    job.lastError = item.errorMessage;
    await this.recomputeJobCounters(job);
  }

  private async migrateSingleItem(
    job: StorageMigrationJob,
    item: StorageMigrationItem,
  ): Promise<void> {
    const purpose =
      job.category === StorageMigrationCategory.Vault ? 'vault' : 'hot_cache';
    const sourceProvider = this.storageService!.getProvider(
      item.sourceBackend,
      purpose,
    );
    const destProvider = this.storageService!.getProvider(
      item.destinationBackend,
      purpose,
    );

    // 1. Hot Cache safety checks: never migrate active, downloading, or evicting entries
    let migrationAcquired = false;
    if (job.category === StorageMigrationCategory.HotCache && this.hotCacheRepo) {
      if (this.activeStreamRegistry?.isActive(item.assetId)) {
        await this.markItemSkipped(item, 'Active playback stream in progress');
        return;
      }
      const cacheEntry = await this.hotCacheRepo.findOne({ where: { id: item.assetId } });
      if (!cacheEntry) {
        await this.markItemSkipped(item, 'Hot Cache entry no longer exists');
        return;
      }
      if (cacheEntry.status !== HotCacheStatus.Ready) {
        await this.markItemSkipped(
          item,
          `Hot Cache entry status is "${cacheEntry.status}" (not ready)`,
        );
        return;
      }
      this.activeStreamRegistry?.acquireMigration(item.assetId);
      migrationAcquired = true;
    }

    try {
    // 2. Check source object
    item.status = StorageMigrationItemStatus.Copying;
    item.startedAt = item.startedAt || new Date();
    item.errorMessage = null;
    await this.itemRepo!.save(item);

    const sourceStat = await sourceProvider.headObject(item.sourceKey);
    if (!sourceStat) {
      throw new Error(`Source object missing (${item.sourceBackend}:${item.sourceKey})`);
    }

    // 3. Check local disk capacity when destination is local_disk
    if (destProvider.backend === 'local_disk') {
      const health = await destProvider.healthCheck();
      if (!health.accessible) {
        throw new Error('Local disk destination is inaccessible');
      }
      if (
        typeof health.freeBytes === 'number' &&
        health.freeBytes < sourceStat.sizeBytes + this.minFreeDiskReserveBytes
      ) {
        throw new Error(
          `Insufficient local disk space (free=${health.freeBytes}, required=${sourceStat.sizeBytes + this.minFreeDiskReserveBytes})`,
        );
      }
    }

    const tempDir =
      this.configService?.get<string>('storage.tempDir') ||
      path.resolve(process.cwd(), 'data/temp');
    await fs.promises.mkdir(tempDir, { recursive: true });
    const partPath = path.join(tempDir, `migrate-${item.id}-${crypto.randomUUID()}.part`);

    try {
      // 4. Stream source to temporary .part file while computing SHA-256
      const sourceStream = await sourceProvider.readStream(item.sourceKey);
      const { bytesRead, sha256: sourceSha256 } = await this.streamToFileWithSha256(
        sourceStream,
        partPath,
      );

      if (bytesRead !== sourceStat.sizeBytes) {
        throw new Error(
          `Source stream size mismatch (expected=${sourceStat.sizeBytes}, read=${bytesRead})`,
        );
      }
      if (item.expectedSha256 && sourceSha256 !== item.expectedSha256) {
        throw new Error('Source SHA-256 checksum mismatch against database metadata');
      }

      // 5. Check destination collision safely (never overwrite blindly)
      const existingDest = await destProvider.headObject(item.destinationKey);
      if (existingDest) {
        const destVerify = await this.verifyDestinationObject(
          destProvider,
          item.destinationKey,
          bytesRead,
          sourceSha256,
        );
        if (!destVerify.matches) {
          throw new Error(
            `Destination object already exists at "${item.destinationKey}" with mismatched size/checksum`,
          );
        }
      } else {
        await destProvider.writeFromFile(item.destinationKey, partPath);
      }

      // 6. Verify destination object size & streaming SHA-256 before DB switch
      item.status = StorageMigrationItemStatus.Verifying;
      await this.itemRepo!.save(item);

      const verified = await this.verifyDestinationObject(
        destProvider,
        item.destinationKey,
        bytesRead,
        sourceSha256,
      );
      if (!verified.matches) {
        const errMsg = `Destination verification failed for "${item.destinationKey}" (size=${verified.sizeBytes}, expected=${bytesRead})`;
        item.verificationStatus = 'failed';
        item.verificationError = errMsg;
        item.verifiedAt = new Date();
        await this.itemRepo!.save(item);
        throw new Error(errMsg);
      }

      // 7. Atomically update DB pointer (never delete source object!)
      await this.dataSource!.transaction(async (manager) => {
        if (job.category === StorageMigrationCategory.Vault) {
          const asset = await manager.findOne(MediaAsset, { where: { id: item.assetId } });
          if (!asset) {
            throw new Error(`MediaAsset ${item.assetId} no longer exists`);
          }
          if (asset.storageBackend !== item.sourceBackend) {
            throw new Error(
              `MediaAsset ${item.assetId} storageBackend changed concurrently to "${asset.storageBackend}"`,
            );
          }
          asset.storageBackend = item.destinationBackend;
          asset.storageKey = item.destinationKey;
          await manager.save(MediaAsset, asset);
        } else {
          if (this.activeStreamRegistry?.isActive(item.assetId)) {
            throw new ActivePlaybackSkipSignal('Active playback started during migration');
          }
          const cacheEntry = await manager.findOne(HotCacheEntry, {
            where: { id: item.assetId },
          });
          if (!cacheEntry || cacheEntry.status !== HotCacheStatus.Ready) {
            throw new ActivePlaybackSkipSignal('Hot Cache entry became non-ready during migration');
          }
          cacheEntry.storageBackend = item.destinationBackend;
          cacheEntry.storageKey = item.destinationKey;
          await manager.save(HotCacheEntry, cacheEntry);
        }

        item.status = StorageMigrationItemStatus.Completed;
        item.verifiedSizeBytes = String(verified.sizeBytes);
        item.verifiedSha256 = verified.sha256;
        item.verificationStatus = 'verified';
        item.verifiedAt = new Date();
        item.verificationError = null;
        item.sourcePreserved = true;
        item.errorMessage = null;
        item.completedAt = new Date();
        await manager.save(StorageMigrationItem, item);
      });
    } catch (err) {
      if (err instanceof ActivePlaybackSkipSignal) {
        await this.markItemSkipped(item, err.message);
        return;
      }
      throw err;
    } finally {
      await fs.promises.unlink(partPath).catch(() => {});
    }
    } finally {
      if (migrationAcquired) {
        this.activeStreamRegistry?.releaseMigration(item.assetId);
      }
    }
  }

  private async verifyDestinationObject(
    destProvider: StorageProvider,
    key: string,
    expectedBytes: number,
    expectedSha256: string,
  ): Promise<{ matches: boolean; sizeBytes: number; sha256: string }> {
    const head = await destProvider.headObject(key);
    if (!head || head.sizeBytes !== expectedBytes) {
      return { matches: false, sizeBytes: head?.sizeBytes ?? 0, sha256: '' };
    }
    const stream = await destProvider.readStream(key);
    const { bytesRead, sha256 } = await this.computeStreamSha256(stream);
    return {
      matches: bytesRead === expectedBytes && sha256 === expectedSha256,
      sizeBytes: bytesRead,
      sha256,
    };
  }

  private async markItemSkipped(item: StorageMigrationItem, reason: string): Promise<void> {
    item.status = StorageMigrationItemStatus.Skipped;
    item.skipReason = reason.slice(0, 255);
    item.completedAt = new Date();
    await this.itemRepo!.save(item);
  }

  private async recomputeJobCounters(job: StorageMigrationJob): Promise<void> {
    const items = await this.itemRepo!.find({ where: { jobId: job.id } });
    let completed = 0;
    let failed = 0;
    let skipped = 0;
    let bytes = 0;

    for (const it of items) {
      if (it.status === StorageMigrationItemStatus.Completed) {
        completed += 1;
        bytes += Number(it.verifiedSizeBytes || it.expectedSizeBytes || 0);
      } else if (it.status === StorageMigrationItemStatus.Failed) {
        failed += 1;
      } else if (it.status === StorageMigrationItemStatus.Skipped) {
        skipped += 1;
      }
    }

    job.totalItems = items.length;
    job.completedItems = completed;
    job.failedItems = failed;
    job.skippedItems = skipped;
    job.bytesTransferred = String(bytes);
    await this.jobRepo!.save(job);
  }

  private async snapshotEligibleItems(
    category: StorageMigrationCategory,
    sourceBackend: StorageTarget,
    destinationBackend: StorageTarget,
    assetIds?: string[],
  ): Promise<
    Array<{
      assetId: string;
      provider: string | null;
      sourceKey: string;
      destinationKey: string;
      expectedSizeBytes: string;
      expectedSha256: string | null;
    }>
  > {
    const localDisk = this.storageService!.getLocalDiskProvider();

    if (category === StorageMigrationCategory.Vault) {
      const assets = await this.mediaAssetRepo!.find({
        where: {
          storageBackend: sourceBackend,
          verificationStatus: VerificationStatus.Verified,
          ...(assetIds && assetIds.length > 0 ? { id: In(assetIds) } : {}),
        },
        order: { createdAt: 'ASC' },
      });

      return assets.map((asset) => ({
        assetId: asset.id,
        provider: 'telegram_vault',
        sourceKey: asset.storageKey,
        destinationKey: this.normalizeDestinationKey(
          asset.storageKey,
          'vault/imported',
          localDisk.getRootDir(),
          destinationBackend,
        ),
        expectedSizeBytes: String(asset.fileSizeBytes || '0'),
        expectedSha256: asset.sha256 || null,
      }));
    }

    const entries = await this.hotCacheRepo!.find({
      where: {
        storageBackend: sourceBackend,
        status: HotCacheStatus.Ready,
        ...(assetIds && assetIds.length > 0 ? { id: In(assetIds) } : {}),
      },
      order: { createdAt: 'ASC' },
    });

    return entries.map((entry) => ({
      assetId: entry.id,
      provider: entry.provider,
      sourceKey: entry.storageKey,
      destinationKey: this.normalizeDestinationKey(
        entry.storageKey,
        `hot-cache/audio/${entry.provider}`,
        localDisk.getRootDir(),
        destinationBackend,
      ),
      expectedSizeBytes: String(entry.fileSizeBytes || '0'),
      expectedSha256: entry.sha256 || null,
    }));
  }

  private normalizeDestinationKey(
    sourceKey: string,
    fallbackPrefix: string,
    localRootDir: string,
    _destinationBackend: StorageTarget,
  ): string {
    if (!sourceKey || sourceKey.includes('\0') || sourceKey.includes('..')) {
      throw new BadRequestException(`Unsafe storage key cannot be migrated: ${sourceKey}`);
    }

    if (!path.isAbsolute(sourceKey)) {
      return sourceKey.replace(/\\/g, '/').replace(/^\/+/, '');
    }

    const resolved = path.resolve(sourceKey);
    const root = path.resolve(localRootDir);
    if (resolved.startsWith(root + path.sep)) {
      return path.relative(root, resolved).replace(/\\/g, '/');
    }

    return `${fallbackPrefix}/${path.basename(resolved)}`;
  }

  private streamToFileWithSha256(
    stream: NodeJS.ReadableStream,
    destPath: string,
  ): Promise<{ bytesRead: number; sha256: string }> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const writer = fs.createWriteStream(destPath);
      let bytesRead = 0;

      stream.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytesRead += buf.length;
        hash.update(buf);
      });
      stream.on('error', (err) => {
        writer.destroy();
        reject(err);
      });
      writer.on('error', reject);
      writer.on('finish', () => {
        resolve({ bytesRead, sha256: hash.digest('hex') });
      });
      stream.pipe(writer);
    });
  }

  private computeStreamSha256(
    stream: NodeJS.ReadableStream,
  ): Promise<{ bytesRead: number; sha256: string }> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      let bytesRead = 0;
      stream.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytesRead += buf.length;
        hash.update(buf);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve({ bytesRead, sha256: hash.digest('hex') }));
    });
  }

  private isTransientError(err: Error): boolean {
    if (err instanceof ServiceUnavailableException) return true;
    const msg = err.message.toLowerCase();
    return (
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('etimedout') ||
      msg.includes('econnreset') ||
      msg.includes('eai_again') ||
      msg.includes('service unavailable')
    );
  }
}

class ActivePlaybackSkipSignal extends Error {}
