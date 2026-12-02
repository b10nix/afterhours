import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { promisify } from 'util';
import {
  Album,
  Artist,
  AssetType,
  AuditLog,
  MediaAsset,
  MediaStorageBackend,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
  VaultInventoryImportStatus,
  VaultInventoryItem,
  VaultInventoryScanStatus,
  VerificationStatus,
} from '../database/entities';
import { StorageService } from '../storage/storage.service';
import { TelegramVaultAdapter } from './telegram-vault.adapter';

const execFileAsync = promisify(execFile);

const MAX_CONCURRENT_IMPORTS = 2;
const SPEED_WINDOW_MS = 4000;
const MIN_SPEED_WARMUP_MS = 1200;
const DB_PROGRESS_THROTTLE_MS = 750;
const MAX_ARTWORK_BYTES = 5 * 1024 * 1024; // 5 MB

const SUPPORTED_AUDIO_CODECS = new Set([
  'flac',
  'mp3',
  'aac',
  'alac',
  'opus',
  'vorbis',
  'pcm_s16le',
  'pcm_s24le',
  'pcm_s32le',
  'wav',
]);

export type ArtworkSourceStatus =
  | 'embedded'
  | 'telegram_thumbnail'
  | 'telegram_group_photo'
  | 'admin_uploaded'
  | 'unavailable';

export interface LiveImportMetricsDto {
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number;
  speedBytesPerSecond: number | null;
  speedMBps: number | null;
  etaSeconds: number | null;
  speedStatus: 'calculating' | 'measuring' | 'stopped';
  etaStatus: 'calculating' | 'available' | 'unavailable' | 'stopped';
  startedAt: string | null;
  lastProgressAt: string | null;
}

interface RollingSpeedSample {
  timestampMs: number;
  bytesWritten: number;
}

interface InternalLiveMetricsState {
  inventoryId: string;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number;
  startedAtMs: number;
  lastProgressAtMs: number;
  smoothedSpeedBps: number | null;
  samples: RollingSpeedSample[];
  stopped: boolean;
}

export interface ProbedAudioVerification {
  codec: string;
  audioFormat: string;
  durationMs: number;
  bitrateKbps: number | null;
  sampleRateHz: number | null;
  channels: number | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  hasEmbeddedArtwork?: boolean;
  embeddedArtworkCodec?: string | null;
  embeddedArtworkStreamIndex?: number | null;
}

@Injectable()
export class VaultImportService implements OnModuleInit {
  private readonly logger = new Logger(VaultImportService.name);
  private readonly pendingQueue: string[] = [];
  private readonly activeAbortControllers = new Map<string, AbortController>();
  private readonly liveMetrics = new Map<string, InternalLiveMetricsState>();
  private activeCount = 0;

  constructor(
    @InjectRepository(VaultInventoryItem)
    private readonly inventoryRepo: Repository<VaultInventoryItem>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo: Repository<MediaAsset>,
    @InjectRepository(Artist)
    private readonly artistRepo: Repository<Artist>,
    @InjectRepository(Album)
    private readonly albumRepo: Repository<Album>,
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    private readonly configService: ConfigService,
    @Optional() private readonly telegramAdapter?: TelegramVaultAdapter,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  public async onModuleInit(): Promise<void> {
    // Interrupted job recovery: any items stuck in downloading/verifying/queued on restart
    // are safely reset to failed (with .part cleanup) so Admin can inspect or retry.
    try {
      const stuck = await this.inventoryRepo.find({
        where: {
          importStatus: In([
            VaultInventoryImportStatus.Downloading,
            VaultInventoryImportStatus.Verifying,
            VaultInventoryImportStatus.Queued,
            VaultInventoryImportStatus.Importing,
          ]),
        },
      });
      for (const item of stuck) {
        const partPath = this.getPartFilePath(item);
        await fs.promises.unlink(partPath).catch(() => {});
        item.importStatus = VaultInventoryImportStatus.Failed;
        item.importProgressPct = 0;
        item.errorMessage = 'Import interrupted by server restart. Click Retry to resume.';
        await this.inventoryRepo.save(item);
      }
      if (stuck.length > 0) {
        this.logger.warn(`Recovered ${stuck.length} interrupted Telegram Vault import(s) on startup.`);
      }
    } catch {
      // Non-fatal during unit tests or initial boot before migrations
    }
  }

  public getDataDir(): string {
    return this.configService.get<string>('storage.dataDir') || path.resolve(process.cwd(), 'data');
  }

  public getImportedVaultDir(): string {
    return path.resolve(this.getDataDir(), 'vault', 'imported');
  }

  public getArtworkVaultDir(): string {
    return path.resolve(this.getDataDir(), 'vault', 'artwork');
  }

  public buildPublicArtworkUrl(storageKey: string | null | undefined, sha256?: string | null): string | null {
    if (!storageKey) return null;
    const filename = path.basename(storageKey);
    const version = sha256 ? `?v=${sha256.slice(0, 8)}` : '';
    return `/api/static/artwork/${encodeURIComponent(filename)}${version}`;
  }

  /**
   * Records a chunk-level progress sample using a 4s rolling window + EMA smoothing.
   */
  public recordDownloadProgress(
    inventoryId: string,
    downloadedBytes: number,
    totalBytes: number | null,
    nowMs = Date.now(),
  ): LiveImportMetricsDto {
    let state = this.liveMetrics.get(inventoryId);
    if (!state) {
      state = {
        inventoryId,
        downloadedBytes: Math.max(0, downloadedBytes),
        totalBytes: totalBytes && totalBytes > 0 ? totalBytes : null,
        progressPercent: 0,
        startedAtMs: nowMs,
        lastProgressAtMs: nowMs,
        smoothedSpeedBps: null,
        samples: [{ timestampMs: nowMs, bytesWritten: Math.max(0, downloadedBytes) }],
        stopped: false,
      };
      this.liveMetrics.set(inventoryId, state);
    } else {
      state.downloadedBytes = Math.max(state.downloadedBytes, downloadedBytes);
      if (totalBytes && totalBytes > 0) {
        state.totalBytes = totalBytes;
      }
      state.lastProgressAtMs = nowMs;
      state.samples.push({ timestampMs: nowMs, bytesWritten: state.downloadedBytes });
      const cutoff = nowMs - SPEED_WINDOW_MS;
      while (state.samples.length > 2 && state.samples[0].timestampMs < cutoff) {
        state.samples.shift();
      }
    }

    if (state.totalBytes && state.totalBytes > 0) {
      state.progressPercent = Math.min(99, Math.floor((state.downloadedBytes / state.totalBytes) * 100));
    }

    const elapsedSinceStart = nowMs - state.startedAtMs;
    const oldest = state.samples[0];
    const windowElapsedSec = (nowMs - oldest.timestampMs) / 1000;
    const windowBytes = state.downloadedBytes - oldest.bytesWritten;

    if (elapsedSinceStart >= MIN_SPEED_WARMUP_MS && state.samples.length >= 2 && windowElapsedSec > 0.2) {
      const instantBps = Math.max(0, windowBytes / windowElapsedSec);
      state.smoothedSpeedBps =
        state.smoothedSpeedBps === null
          ? instantBps
          : state.smoothedSpeedBps * 0.65 + instantBps * 0.35;
    }

    return this.toLiveMetricsDto(state);
  }

  public stopLiveMetrics(inventoryId: string): void {
    const state = this.liveMetrics.get(inventoryId);
    if (!state) return;
    state.stopped = true;
    state.smoothedSpeedBps = null;
  }

  public clearLiveMetrics(inventoryId: string): void {
    this.liveMetrics.delete(inventoryId);
  }

  public getLiveImportMetrics(inventoryId: string): LiveImportMetricsDto | null {
    const state = this.liveMetrics.get(inventoryId);
    return state ? this.toLiveMetricsDto(state) : null;
  }

  public getAllLiveImportMetrics(): Map<string, LiveImportMetricsDto> {
    const out = new Map<string, LiveImportMetricsDto>();
    for (const [id, state] of this.liveMetrics.entries()) {
      out.set(id, this.toLiveMetricsDto(state));
    }
    return out;
  }

  private toLiveMetricsDto(state: InternalLiveMetricsState): LiveImportMetricsDto {
    if (state.stopped) {
      return {
        downloadedBytes: state.downloadedBytes,
        totalBytes: state.totalBytes,
        progressPercent: 100,
        speedBytesPerSecond: null,
        speedMBps: null,
        etaSeconds: null,
        speedStatus: 'stopped',
        etaStatus: 'stopped',
        startedAt: new Date(state.startedAtMs).toISOString(),
        lastProgressAt: new Date(state.lastProgressAtMs).toISOString(),
      };
    }

    const bps = state.smoothedSpeedBps;
    const isMeasuring = bps !== null;
    const speedBps = isMeasuring ? Math.round(bps) : null;
    const speedMBps = isMeasuring ? Number((bps / (1024 * 1024)).toFixed(2)) : null;

    let etaSeconds: number | null = null;
    let etaStatus: LiveImportMetricsDto['etaStatus'] = 'calculating';

    if (!state.totalBytes || state.totalBytes <= 0) {
      etaStatus = 'unavailable';
    } else if (!isMeasuring) {
      etaStatus = 'calculating';
    } else if (bps <= 0) {
      etaStatus = 'unavailable';
    } else {
      const remaining = Math.max(0, state.totalBytes - state.downloadedBytes);
      etaSeconds = Math.ceil(remaining / bps);
      etaStatus = 'available';
    }

    return {
      downloadedBytes: state.downloadedBytes,
      totalBytes: state.totalBytes,
      progressPercent: state.progressPercent,
      speedBytesPerSecond: speedBps,
      speedMBps,
      etaSeconds,
      speedStatus: isMeasuring ? 'measuring' : 'calculating',
      etaStatus,
      startedAt: new Date(state.startedAtMs).toISOString(),
      lastProgressAt: new Date(state.lastProgressAtMs).toISOString(),
    };
  }

  private getPartFilePath(item: VaultInventoryItem): string {
    return path.join(
      this.getImportedVaultDir(),
      `${item.chatId}_${item.messageId}.part`,
    );
  }

  private buildPortableStorageKey(
    item: VaultInventoryItem,
    ext: string,
    sha256: string,
  ): string {
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    return `vault/imported/${item.chatId}_${item.messageId}_${sha256.slice(0, 12)}${cleanExt}`;
  }

  public resolveStorageKeyToAbsolutePath(storageKey: string): string {
    if (this.storageService) {
      return this.storageService.getLocalDiskProvider().resolveLegacyOrKeyPath(storageKey);
    }
    if (path.isAbsolute(storageKey)) return storageKey;
    return path.resolve(this.getDataDir(), storageKey);
  }

  private async recordAudit(
    userId: string,
    action: string,
    targetId: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.auditRepo.save(
        this.auditRepo.create({
          actorUserId: userId,
          action,
          targetType: 'vault_import',
          targetId,
          metadata: metadata ?? {},
        }),
      );
    } catch {
      // Non-fatal audit log
    }
  }

  /**
   * Queues one or more Telegram Vault inventory items for manual download + verification.
   */
  public async queueImports(
    inventoryIds: string[],
    adminUserId: string,
  ): Promise<{ queuedIds: string[]; skippedIds: string[] }> {
    const uniqueIds = Array.from(new Set((inventoryIds || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('At least one inventory item ID is required.');
    }

    const items = await this.inventoryRepo.find({
      where: { id: In(uniqueIds) },
    });
    if (items.length === 0) {
      throw new NotFoundException('No matching Vault inventory items found.');
    }

    const queuedIds: string[] = [];
    const skippedIds: string[] = [];

    for (const item of items) {
      if (
        item.importStatus === VaultInventoryImportStatus.Ready ||
        item.importStatus === VaultInventoryImportStatus.Imported
      ) {
        skippedIds.push(item.id);
        continue;
      }

      if (
        item.importStatus === VaultInventoryImportStatus.Queued ||
        item.importStatus === VaultInventoryImportStatus.Downloading ||
        item.importStatus === VaultInventoryImportStatus.Verifying ||
        this.activeAbortControllers.has(item.id) ||
        this.pendingQueue.includes(item.id)
      ) {
        skippedIds.push(item.id);
        continue;
      }

      // Duplicate prevention by stable Telegram source identity (chatId+messageId or telegramDocumentId)
      const duplicateReady = await this.findExistingReadyByTelegramSource(item);
      if (duplicateReady && duplicateReady.id !== item.id) {
        skippedIds.push(item.id);
        continue;
      }

      item.importStatus = VaultInventoryImportStatus.Queued;
      item.importProgressPct = 0;
      item.errorMessage = null;
      item.importedByUserId = adminUserId;
      await this.inventoryRepo.save(item);

      this.pendingQueue.push(item.id);
      queuedIds.push(item.id);
    }

    await this.recordAudit(adminUserId, 'admin_vault_import_queue', queuedIds.join(','), {
      queuedCount: queuedIds.length,
      skippedCount: skippedIds.length,
    });

    this.pumpQueue();
    return { queuedIds, skippedIds };
  }

  public async retryImport(inventoryId: string, adminUserId: string) {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }
    if (
      item.importStatus === VaultInventoryImportStatus.Downloading ||
      item.importStatus === VaultInventoryImportStatus.Verifying
    ) {
      throw new ConflictException('Import is already in progress.');
    }

    item.importStatus = VaultInventoryImportStatus.NotImported;
    item.errorMessage = null;
    item.importProgressPct = 0;
    await this.inventoryRepo.save(item);

    return this.queueImports([inventoryId], adminUserId);
  }

  public async cancelImport(
    inventoryId: string,
    adminUserId: string,
  ): Promise<{ cancelled: boolean; status: VaultInventoryImportStatus }> {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }

    const qIdx = this.pendingQueue.indexOf(inventoryId);
    if (qIdx >= 0) {
      this.pendingQueue.splice(qIdx, 1);
    }

    const controller = this.activeAbortControllers.get(inventoryId);
    if (controller) {
      controller.abort();
      this.activeAbortControllers.delete(inventoryId);
    }

    await fs.promises.unlink(this.getPartFilePath(item)).catch(() => {});

    if (
      item.importStatus === VaultInventoryImportStatus.Queued ||
      item.importStatus === VaultInventoryImportStatus.Downloading
    ) {
      item.importStatus = VaultInventoryImportStatus.NotImported;
      item.importProgressPct = 0;
      item.errorMessage = 'Cancelled by administrator.';
      await this.inventoryRepo.save(item);
      await this.recordAudit(adminUserId, 'admin_vault_import_cancel', inventoryId);
      return { cancelled: true, status: item.importStatus };
    }

    return {
      cancelled: false,
      status: item.importStatus ?? VaultInventoryImportStatus.NotImported,
    };
  }

  /**
   * Explicit Admin deletion of an imported local Vault file.
   * Preserves Track, Playlist, Lyrics, and original Telegram VaultInventoryItem metadata for re-import.
   */
  public async deleteImportedFile(
    inventoryId: string,
    adminUserId: string,
  ): Promise<{ deleted: boolean; inventoryId: string }> {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }

    const sources = await this.trackSourceRepo.find({
      where: [
        { telegramChatId: item.chatId, telegramMessageId: item.messageId },
        ...(item.mediaAssetId ? [{ mediaAssetId: item.mediaAssetId }] : []),
      ],
      relations: ['mediaAsset'],
    });

    for (const src of sources) {
      if (src.mediaAsset?.storageKey) {
        if (this.storageService) {
          await this.storageService
            .getProvider(src.mediaAsset.storageBackend)
            .delete(src.mediaAsset.storageKey)
            .catch(() => {});
        } else {
          const absPath = this.resolveStorageKeyToAbsolutePath(src.mediaAsset.storageKey);
          await fs.promises.unlink(absPath).catch(() => {});
        }
      }
      src.status = TrackSourceStatus.Inactive;
      src.mediaAssetId = null;
      await this.trackSourceRepo.save(src);
    }

    if (item.mediaAssetId) {
      const asset = await this.mediaAssetRepo.findOne({ where: { id: item.mediaAssetId } });
      if (asset?.storageKey) {
        if (this.storageService) {
          await this.storageService
            .getProvider(asset.storageBackend)
            .delete(asset.storageKey)
            .catch(() => {});
        } else {
          const absPath = this.resolveStorageKeyToAbsolutePath(asset.storageKey);
          await fs.promises.unlink(absPath).catch(() => {});
        }
      }
      if (asset) {
        asset.verificationStatus = VerificationStatus.Failed;
        await this.mediaAssetRepo.save(asset);
      }
    }

    item.importStatus = VaultInventoryImportStatus.NotImported;
    item.scanStatus = VaultInventoryScanStatus.Discovered;
    item.mediaAssetId = null;
    item.importProgressPct = 0;
    item.errorMessage = null;
    await this.inventoryRepo.save(item);

    await this.recordAudit(adminUserId, 'admin_vault_import_delete', inventoryId, {
      chatId: item.chatId,
      messageId: item.messageId,
      trackId: item.trackId,
    });

    return { deleted: true, inventoryId };
  }

  public async getImportDetails(inventoryId: string) {
    const item = await this.inventoryRepo.findOne({
      where: { id: inventoryId },
      relations: ['track', 'track.artist', 'track.album'],
    });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }
    const mediaAsset = item.mediaAssetId
      ? await this.mediaAssetRepo.findOne({ where: { id: item.mediaAssetId } })
      : null;

    return {
      item,
      mediaAsset,
      liveMetrics: this.getLiveImportMetrics(item.id),
      artworkUrl: this.buildPublicArtworkUrl(item.artworkStorageKey, item.artworkSha256),
    };
  }

  private async findExistingReadyByTelegramSource(
    item: VaultInventoryItem,
  ): Promise<VaultInventoryItem | null> {
    const byMsg = await this.inventoryRepo.findOne({
      where: {
        chatId: item.chatId,
        messageId: item.messageId,
        importStatus: In([
          VaultInventoryImportStatus.Ready,
          VaultInventoryImportStatus.Imported,
        ]),
      },
    });
    if (byMsg) return byMsg;

    if (item.telegramDocumentId) {
      const byDoc = await this.inventoryRepo.findOne({
        where: {
          telegramDocumentId: item.telegramDocumentId,
          importStatus: In([
            VaultInventoryImportStatus.Ready,
            VaultInventoryImportStatus.Imported,
          ]),
        },
      });
      if (byDoc) return byDoc;
    }

    return null;
  }

  private pumpQueue(): void {
    while (this.activeCount < MAX_CONCURRENT_IMPORTS && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift()!;
      this.activeCount += 1;
      void this.processSingleImport(nextId).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.pumpQueue();
      });
    }
  }

  public async processSingleImport(inventoryId: string): Promise<void> {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) return;

    const controller = new AbortController();
    this.activeAbortControllers.set(inventoryId, controller);
    const partPath = this.getPartFilePath(item);

    try {
      if (!this.telegramAdapter) {
        throw new Error('TelegramVaultAdapter is unavailable.');
      }

      item.importStatus = VaultInventoryImportStatus.Downloading;
      item.importProgressPct = 0;
      item.errorMessage = null;
      await this.inventoryRepo.save(item);

      let lastDbUpdateAt = 0;
      let lastReportedPct = -1;
      const expectedBytes = item.fileSizeBytes ? Number(item.fileSizeBytes) : null;

      // Initialize live metrics (reconstruct from existing .part file if present & smaller than expected)
      const existingPartStat = await fs.promises.stat(partPath).catch(() => null);
      const initialBytes =
        existingPartStat?.isFile() &&
        existingPartStat.size > 0 &&
        (!expectedBytes || existingPartStat.size <= expectedBytes)
          ? existingPartStat.size
          : 0;
      this.recordDownloadProgress(item.id, initialBytes, expectedBytes);

      const { bytesWritten } = await this.telegramAdapter.downloadMessageToFile(
        item.chatId,
        item.messageId,
        partPath,
        {
          signal: controller.signal,
          expectedSizeBytes: expectedBytes ?? undefined,
          onProgress: (downloaded, total) => {
            const metrics = this.recordDownloadProgress(
              item.id,
              downloaded,
              total > 0 ? total : expectedBytes,
            );
            const now = Date.now();
            if (
              now - lastDbUpdateAt >= DB_PROGRESS_THROTTLE_MS ||
              metrics.progressPercent >= lastReportedPct + 5
            ) {
              lastDbUpdateAt = now;
              lastReportedPct = metrics.progressPercent;
              void this.inventoryRepo
                .update({ id: item.id }, { importProgressPct: metrics.progressPercent })
                .catch(() => {});
            }
          },
        },
      );

      if (controller.signal.aborted) {
        throw new Error('Import cancelled.');
      }

      // Transition to VERIFYING — stop transfer speed & ETA immediately
      this.stopLiveMetrics(item.id);
      item.importStatus = VaultInventoryImportStatus.Verifying;
      item.importProgressPct = 100;
      item.downloadedAt = new Date();
      await this.inventoryRepo.save(item);

      // 1. Verify file existence & expected size
      const stat = await fs.promises.stat(partPath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error('Downloaded file is empty or missing.');
      }
      if (expectedBytes && expectedBytes > 0 && Math.abs(stat.size - expectedBytes) > 1024) {
        throw new Error(
          `Downloaded size mismatch: expected ${expectedBytes} bytes, got ${stat.size} bytes.`,
        );
      }

      // 2. Calculate SHA-256
      const sha256 = await this.computeSha256(partPath);

      // 3. FFprobe audio integrity & metadata extraction
      const probed = await this.probeAudioFile(partPath);

      // 4. Atomic rename into persistent VPS storage
      const ext = this.resolveExtensionFromFormat(probed.audioFormat, item.filename);
      const storageKey = this.buildPortableStorageKey(item, ext, sha256);
      const finalPath = this.resolveStorageKeyToAbsolutePath(storageKey);
      await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });
      await fs.promises.rename(partPath, finalPath);

      // 5. Persist MediaAsset + Track + TrackSource (preserving exact Telegram source IDs)
      const assetType =
        probed.audioFormat === 'flac' ? AssetType.Flac : AssetType.StandardAudio;

      const mediaAsset = await this.mediaAssetRepo.save(
        this.mediaAssetRepo.create({
          assetType,
          storageBackend: MediaStorageBackend.LocalDisk,
          storageKey,
          codec: probed.codec,
          durationMs: probed.durationMs,
          fileSizeBytes: String(stat.size || bytesWritten),
          sha256,
          verificationStatus: VerificationStatus.Verified,
          verifiedAt: new Date(),
        }),
      );

      const track = await this.ensureCatalogTrackForImport(item, probed);

      // 6. Attempt Artwork Extraction Pipeline (Optional — never fails valid audio import)
      await this.runArtworkExtractionPipeline(item, track, finalPath, probed);

      let source = await this.trackSourceRepo.findOne({
        where: {
          telegramChatId: item.chatId,
          telegramMessageId: item.messageId,
        },
      });

      if (source) {
        source.trackId = track.id;
        source.mediaAssetId = mediaAsset.id;
        source.sourceType = TrackSourceType.LocalFlac;
        source.provider = 'telegram_vault';
        source.status = TrackSourceStatus.Active;
        source.lastVerifiedAt = new Date();
        await this.trackSourceRepo.save(source);
      } else {
        await this.trackSourceRepo.save(
          this.trackSourceRepo.create({
            trackId: track.id,
            sourceType: TrackSourceType.LocalFlac,
            provider: 'telegram_vault',
            externalId: `tg:${item.chatId}:${item.messageId}`,
            telegramChatId: item.chatId,
            telegramMessageId: item.messageId,
            telegramFileUniqueId: item.fileUniqueId,
            mediaAssetId: mediaAsset.id,
            priority: 1,
            status: TrackSourceStatus.Active,
            lastVerifiedAt: new Date(),
          }),
        );
      }

      // 6. Mark READY only after complete verification succeeds
      item.sha256 = sha256;
      item.codec = probed.audioFormat;
      item.bitrateKbps = probed.bitrateKbps;
      item.sampleRateHz = probed.sampleRateHz;
      item.channels = probed.channels;
      item.durationSec = Math.round(probed.durationMs / 1000) || item.durationSec;
      item.mediaAssetId = mediaAsset.id;
      item.trackId = track.id;
      item.importStatus = VaultInventoryImportStatus.Ready;
      item.scanStatus = VaultInventoryScanStatus.Imported;
      item.importedAt = new Date();
      item.errorMessage = null;
      await this.inventoryRepo.save(item);
      this.clearLiveMetrics(item.id);
    } catch (err: any) {
      this.clearLiveMetrics(item.id);
      await fs.promises.unlink(partPath).catch(() => {});
      const message = err?.message || 'Vault import failed.';
      this.logger.warn(`Import failed for ${item.chatId}:${item.messageId}: ${message}`);
      item.importStatus = VaultInventoryImportStatus.Failed;
      item.importProgressPct = 0;
      item.retryCount = (item.retryCount || 0) + 1;
      item.errorMessage = message;
      await this.inventoryRepo.save(item).catch(() => {});
    } finally {
      this.activeAbortControllers.delete(inventoryId);
    }
  }

  private async ensureCatalogTrackForImport(
    item: VaultInventoryItem,
    probed: ProbedAudioVerification,
  ): Promise<Track> {
    if (item.trackId) {
      const existing = await this.trackRepo.findOne({ where: { id: item.trackId } });
      if (existing) {
        existing.audioFormat = probed.audioFormat;
        existing.bitrateKbps = probed.bitrateKbps;
        if (probed.durationMs > 0) existing.durationMs = probed.durationMs;
        return this.trackRepo.save(existing);
      }
    }

    const finalTitle = probed.title || item.title || item.filename || `Vault Track ${item.messageId}`;
    const finalArtist = probed.artist || item.artistName || 'Unknown Artist';
    const finalAlbum = probed.album || item.albumName || null;

    const artistNorm = finalArtist.toLowerCase().trim().replace(/\s+/g, ' ');
    let artist = await this.artistRepo.findOne({ where: { nameNormalized: artistNorm } });
    if (!artist) {
      artist = await this.artistRepo.save(
        this.artistRepo.create({
          name: finalArtist,
          nameNormalized: artistNorm,
          bio: null,
          artworkUrl: null,
        }),
      );
    }

    let album: Album | null = null;
    if (finalAlbum) {
      const albumNorm = finalAlbum.toLowerCase().trim().replace(/\s+/g, ' ');
      album = await this.albumRepo.findOne({
        where: { titleNormalized: albumNorm, artistId: artist.id },
      });
      if (!album) {
        album = await this.albumRepo.save(
          this.albumRepo.create({
            title: finalAlbum,
            titleNormalized: albumNorm,
            artistId: artist.id,
            releaseYear: null,
            coverUrl: null,
          }),
        );
      }
    }

    return this.trackRepo.save(
      this.trackRepo.create({
        title: finalTitle,
        artistId: artist.id,
        artistName: artist.name,
        albumId: album?.id ?? null,
        albumTitle: album?.title ?? finalAlbum,
        durationMs: probed.durationMs || (item.durationSec ? item.durationSec * 1000 : 0),
        audioFormat: probed.audioFormat,
        bitrateKbps: probed.bitrateKbps,
        metadataStatus: 'verified',
      }),
    );
  }

  private resolveExtensionFromFormat(audioFormat: string, filename?: string | null): string {
    const fmt = (audioFormat || '').toLowerCase();
    if (fmt === 'flac') return '.flac';
    if (fmt === 'mp3') return '.mp3';
    if (fmt === 'm4a' || fmt === 'aac') return '.m4a';
    if (fmt === 'opus') return '.opus';
    if (fmt === 'ogg') return '.ogg';
    if (fmt === 'wav') return '.wav';
    const ext = filename ? path.extname(filename).toLowerCase() : '';
    return ext || '.audio';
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

  public async probeAudioFile(filePath: string): Promise<ProbedAudioVerification> {
    const ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe';
    const { stdout } = await execFileAsync(ffprobeBin, [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);

    const probeData = JSON.parse(stdout || '{}');
    const streams: any[] = Array.isArray(probeData.streams) ? probeData.streams : [];
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    if (!audioStream) {
      throw new Error('FFprobe verification failed: no valid audio stream found.');
    }

    const codec = String(audioStream.codec_name || '').toLowerCase();
    if (!SUPPORTED_AUDIO_CODECS.has(codec)) {
      throw new Error(`Unsupported audio codec: ${codec || 'unknown'}`);
    }

    const format = probeData.format || {};
    const formatName = String(format.format_name || '').toLowerCase();
    let audioFormat = codec.toUpperCase();
    if (codec === 'flac') audioFormat = 'FLAC';
    else if (codec === 'mp3') audioFormat = 'MP3';
    else if (codec === 'aac' || codec === 'alac' || formatName.includes('mp4') || formatName.includes('m4a')) {
      audioFormat = 'M4A';
    } else if (codec === 'opus') audioFormat = 'OPUS';
    else if (codec === 'vorbis') audioFormat = 'OGG';
    else if (codec.startsWith('pcm_')) audioFormat = 'WAV';

    const durationSec = parseFloat(format.duration || audioStream.duration || '0');
    const durationMs = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : 0;
    const rawBitrate = parseInt(format.bit_rate || audioStream.bit_rate || '0', 10);
    const bitrateKbps = Number.isFinite(rawBitrate) && rawBitrate > 0 ? Math.round(rawBitrate / 1000) : null;
    const sampleRateHz = parseInt(audioStream.sample_rate || '0', 10) || null;
    const channels = parseInt(audioStream.channels || '0', 10) || null;
    const tags = format.tags || {};

    const attachedPic = streams.find(
      (s) =>
        s.codec_type === 'video' &&
        (s.disposition?.attached_pic === 1 ||
          ['mjpeg', 'png', 'webp', 'bmp'].includes(String(s.codec_name || '').toLowerCase())),
    );

    return {
      codec,
      audioFormat: audioFormat.toLowerCase(),
      durationMs,
      bitrateKbps,
      sampleRateHz,
      channels,
      title: tags.title || tags.TITLE || null,
      artist: tags.artist || tags.ARTIST || tags.album_artist || tags.ALBUM_ARTIST || null,
      album: tags.album || tags.ALBUM || null,
      hasEmbeddedArtwork: Boolean(attachedPic),
      embeddedArtworkCodec: attachedPic ? String(attachedPic.codec_name || '').toLowerCase() : null,
      embeddedArtworkStreamIndex:
        attachedPic && typeof attachedPic.index === 'number' ? attachedPic.index : null,
    };
  }

  /**
   * Priority 1 -> 2 -> 3 Artwork Extraction Pipeline.
   * Artwork is strictly optional; extraction errors never fail an otherwise valid audio import.
   */
  public async runArtworkExtractionPipeline(
    item: VaultInventoryItem,
    track: Track,
    audioFilePath: string,
    probed?: ProbedAudioVerification,
  ): Promise<void> {
    const tempArtPath = path.join(
      this.getArtworkVaultDir(),
      `tmp_${item.chatId}_${item.messageId}_${Date.now()}.bin`,
    );

    try {
      await fs.promises.mkdir(this.getArtworkVaultDir(), { recursive: true });

      // Priority 1: Embedded audio artwork (MP3 APIC, FLAC PICTURE, M4A covr)
      if (!probed || probed.hasEmbeddedArtwork !== false) {
        const extracted = await this.extractEmbeddedArtwork(
          audioFilePath,
          tempArtPath,
          probed?.embeddedArtworkCodec,
          probed?.embeddedArtworkStreamIndex,
        );
        if (extracted) {
          await this.commitArtworkFile(item, track, tempArtPath, 'embedded');
          return;
        }
      }

      // Priority 2: Telegram document thumbnail
      if (this.telegramAdapter) {
        const thumbRes = await this.telegramAdapter.downloadMessageThumbnail(
          item.chatId,
          item.messageId,
          tempArtPath,
        );
        if (thumbRes.downloaded) {
          const valid = await this.validateImageFile(tempArtPath);
          if (valid) {
            await this.commitArtworkFile(item, track, tempArtPath, 'telegram_thumbnail');
            return;
          }
          await fs.promises.unlink(tempArtPath).catch(() => {});
        }

        // Priority 3: Related Telegram media-group photo cover
        const groupRes = await this.telegramAdapter.downloadMediaGroupCover(
          item.chatId,
          item.messageId,
          tempArtPath,
        );
        if (groupRes.downloaded) {
          const valid = await this.validateImageFile(tempArtPath);
          if (valid) {
            await this.commitArtworkFile(item, track, tempArtPath, 'telegram_group_photo');
            return;
          }
          await fs.promises.unlink(tempArtPath).catch(() => {});
        }
      }

      // Fallback: mark artwork unavailable cleanly
      item.artworkStatus = 'unavailable';
      await this.inventoryRepo.save(item).catch(() => {});
    } catch (err: any) {
      this.logger.warn(
        `Optional artwork extraction skipped for ${item.chatId}:${item.messageId}: ${err?.message || err}`,
      );
      item.artworkStatus = 'unavailable';
      await this.inventoryRepo.save(item).catch(() => {});
    } finally {
      await fs.promises.unlink(tempArtPath).catch(() => {});
    }
  }

  public async extractEmbeddedArtwork(
    audioFilePath: string,
    destTempPath: string,
    embeddedCodec?: string | null,
    streamIndex?: number | null,
  ): Promise<boolean> {
    const ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg';
    const mapTarget = typeof streamIndex === 'number' ? `0:${streamIndex}` : '0:v:0';
    let targetFormat = 'mjpeg';
    let vcodec = 'mjpeg';
    if (embeddedCodec === 'png') {
      targetFormat = 'image2';
      vcodec = 'copy';
    } else if (embeddedCodec === 'webp') {
      targetFormat = 'webp';
      vcodec = 'copy';
    } else if (embeddedCodec === 'mjpeg') {
      targetFormat = 'mjpeg';
      vcodec = 'copy';
    }
    try {
      await execFileAsync(ffmpegBin, [
        '-v',
        'error',
        '-y',
        '-i',
        audioFilePath,
        '-map',
        mapTarget,
        '-an',
        '-frames:v',
        '1',
        '-vcodec',
        vcodec,
        ...(vcodec === 'mjpeg' ? ['-q:v', '2'] : []),
        '-f',
        targetFormat,
        destTempPath,
      ]);
      const valid = await this.validateImageFile(destTempPath);
      if (!valid) {
        await fs.promises.unlink(destTempPath).catch(() => {});
        return false;
      }
      return true;
    } catch {
      await fs.promises.unlink(destTempPath).catch(() => {});
      // Fallback: if stream copy failed (e.g. BMP/TIFF/unusual embedded codec), transcode to JPEG
      if (vcodec === 'copy') {
        try {
          await execFileAsync(ffmpegBin, [
            '-v',
            'error',
            '-y',
            '-i',
            audioFilePath,
            '-map',
            mapTarget,
            '-an',
            '-frames:v',
            '1',
            '-vcodec',
            'mjpeg',
            '-q:v',
            '2',
            '-f',
            'mjpeg',
            destTempPath,
          ]);
          const valid = await this.validateImageFile(destTempPath);
          if (valid) {
            return true;
          }
          await fs.promises.unlink(destTempPath).catch(() => {});
        } catch {
          await fs.promises.unlink(destTempPath).catch(() => {});
        }
      }
      return false;
    }
  }

  public detectImageFormatFromBuffer(buf: Buffer): { mimeType: string; ext: string } | null {
    if (!buf || buf.length < 12) return null;
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return { mimeType: 'image/jpeg', ext: '.jpg' };
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return { mimeType: 'image/png', ext: '.png' };
    }
    // WebP: RIFF....WEBP
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { mimeType: 'image/webp', ext: '.webp' };
    }
    return null;
  }

  public async validateImageFile(
    filePath: string,
  ): Promise<{ mimeType: string; ext: string; sizeBytes: number } | null> {
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ARTWORK_BYTES) {
        return null;
      }
      const fd = await fs.promises.open(filePath, 'r');
      try {
        const header = Buffer.alloc(16);
        await fd.read(header, 0, 16, 0);
        const detected = this.detectImageFormatFromBuffer(header);
        if (!detected) return null;
        return { ...detected, sizeBytes: stat.size };
      } finally {
        await fd.close();
      }
    } catch {
      return null;
    }
  }

  private async commitArtworkFile(
    item: VaultInventoryItem,
    track: Track | null,
    tempArtPath: string,
    sourceStatus: ArtworkSourceStatus,
  ): Promise<{ artworkUrl: string; storageKey: string }> {
    const validated = await this.validateImageFile(tempArtPath);
    if (!validated) {
      throw new BadRequestException('Invalid or oversized artwork image (JPEG, PNG, or WebP up to 5 MB required).');
    }

    const sha256 = await this.computeSha256(tempArtPath);
    const filename = `${item.chatId}_${item.messageId}_${sha256.slice(0, 8)}${validated.ext}`;
    const storageKey = `vault/artwork/${filename}`;
    const finalPath = this.resolveStorageKeyToAbsolutePath(storageKey);

    await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });

    // Avoid duplicate storage write when identical content-addressed artwork already exists
    if (item.artworkStorageKey === storageKey && fs.existsSync(finalPath)) {
      await fs.promises.unlink(tempArtPath).catch(() => {});
    } else {
      // Remove previous artwork file if filename changed
      if (item.artworkStorageKey && item.artworkStorageKey !== storageKey) {
        const oldPath = this.resolveStorageKeyToAbsolutePath(item.artworkStorageKey);
        await fs.promises.unlink(oldPath).catch(() => {});
      }

      await fs.promises.rename(tempArtPath, finalPath);
    }

    item.artworkStatus = sourceStatus;
    item.artworkStorageKey = storageKey;
    item.artworkMimeType = validated.mimeType;
    item.artworkSizeBytes = validated.sizeBytes;
    item.artworkSha256 = sha256;
    await this.inventoryRepo.save(item);

    const artworkUrl = this.buildPublicArtworkUrl(storageKey, sha256)!;
    if (track) {
      track.coverUrl = artworkUrl;
      await this.trackRepo.save(track);
      if (track.albumId) {
        const album = await this.albumRepo.findOne({ where: { id: track.albumId } });
        if (album && (!album.coverUrl || sourceStatus === 'admin_uploaded')) {
          album.coverUrl = artworkUrl;
          await this.albumRepo.save(album);
        }
      }
    }

    return { artworkUrl, storageKey };
  }

  /**
   * Priority 4: Admin Manual Artwork Upload / Replacement (JPEG, PNG, WebP up to 5 MB).
   * Keeps the verified audio file completely untouched.
   */
  public async uploadManualArtwork(
    inventoryId: string,
    adminUserId: string,
    payload: { dataBase64: string; mimeType?: string; filename?: string },
  ): Promise<{ artworkUrl: string; artworkStatus: ArtworkSourceStatus }> {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }

    const cleanB64 = String(payload.dataBase64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    if (!cleanB64) {
      throw new BadRequestException('Artwork image payload is empty.');
    }

    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0 || buf.length > MAX_ARTWORK_BYTES) {
      throw new BadRequestException('Artwork image must be between 1 byte and 5 MB.');
    }

    const detected = this.detectImageFormatFromBuffer(buf);
    if (!detected) {
      throw new BadRequestException('Unsupported artwork format. Allowed formats: JPEG, PNG, WebP.');
    }

    const tempArtPath = path.join(
      this.getArtworkVaultDir(),
      `upload_${item.chatId}_${item.messageId}_${Date.now()}${detected.ext}`,
    );
    await fs.promises.mkdir(path.dirname(tempArtPath), { recursive: true });
    await fs.promises.writeFile(tempArtPath, buf);

    try {
      const track = item.trackId
        ? await this.trackRepo.findOne({ where: { id: item.trackId } })
        : null;
      const { artworkUrl } = await this.commitArtworkFile(item, track, tempArtPath, 'admin_uploaded');
      await this.recordAudit(adminUserId, 'admin_vault_artwork_upload', inventoryId, {
        mimeType: detected.mimeType,
        sizeBytes: buf.length,
      });
      return { artworkUrl, artworkStatus: 'admin_uploaded' };
    } finally {
      await fs.promises.unlink(tempArtPath).catch(() => {});
    }
  }

  /**
   * Retries artwork extraction on an already-verified audio item without re-downloading audio.
   */
  public async retryArtworkExtraction(
    inventoryId: string,
    adminUserId: string,
  ): Promise<{ artworkStatus: string | null; artworkUrl: string | null }> {
    const item = await this.inventoryRepo.findOne({ where: { id: inventoryId } });
    if (!item) {
      throw new NotFoundException(`Vault inventory item ${inventoryId} not found.`);
    }
    if (!item.mediaAssetId) {
      throw new BadRequestException('Audio must be imported before retrying artwork extraction.');
    }
    const asset = await this.mediaAssetRepo.findOne({ where: { id: item.mediaAssetId } });
    if (!asset?.storageKey) {
      throw new NotFoundException('Imported audio asset not found.');
    }
    const audioPath = this.resolveStorageKeyToAbsolutePath(asset.storageKey);
    if (!fs.existsSync(audioPath)) {
      throw new NotFoundException('Imported audio file is missing from persistent storage.');
    }
    const track = item.trackId
      ? await this.trackRepo.findOne({ where: { id: item.trackId } })
      : null;
    if (!track) {
      throw new NotFoundException('Catalog track not found for imported item.');
    }

    const probed = await this.probeAudioFile(audioPath).catch(() => undefined);
    await this.runArtworkExtractionPipeline(item, track, audioPath, probed);
    await this.recordAudit(adminUserId, 'admin_vault_artwork_retry', inventoryId, {
      artworkStatus: item.artworkStatus,
    });

    return {
      artworkStatus: item.artworkStatus,
      artworkUrl: this.buildPublicArtworkUrl(item.artworkStorageKey, item.artworkSha256),
    };
  }
}
