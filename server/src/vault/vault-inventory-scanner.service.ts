import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { errors as teleprotoErrors } from 'teleproto';
import {
  AuditLog,
  VaultInventoryImportStatus,
  VaultInventoryItem,
  VaultInventoryScanStatus,
  VaultScanCheckpoint,
} from '../database/entities';
import { StartVaultScanDto, VaultInventoryQueryDto } from './dto/vault-inventory.dto';
import {
  TelegramVaultAdapter,
  TelegramVaultAudioMessageMeta,
} from './telegram-vault.adapter';

export interface VaultScanProgressDto {
  chatId: string | null;
  isConfigured: boolean;
  isConnected: boolean;
  isScanning: boolean;
  pauseRequested: boolean;
  status: 'unconfigured' | 'idle' | 'scanning' | 'paused' | 'completed' | 'failed';
  lastScannedMessageId: number;
  highestSeenMessageId: number;
  channelTotalMessages: number | null;
  totalMessagesScanned: number;
  totalAudioFound: number;
  lastScanError: string | null;
  floodWaitSeconds: number | null;
  floodWaitUntil: string | null;
  lastScanStartedAt: string | null;
  lastScanCompletedAt: string | null;
  lastBatchAt: string | null;
  scanMetrics?: {
    discovered: number;
    processed: number;
    skipped: number;
    failed: number;
  };
}

export interface VaultInventorySummaryDto {
  chatId: string | null;
  totalDiscovered: number;
  totalSizeBytes: string;
  formatBreakdown: {
    mp3: number;
    flac: number;
    m4a: number;
    other: number;
    byFormat: Record<string, number>;
  };
  statusBreakdown: Record<string, number>;
  checkpoint: VaultScanProgressDto;
}

export interface VaultInventoryItemDto {
  id: string;
  chatId: string;
  messageId: number;
  telegramDocumentId: string | null;
  fileUniqueId: string | null;
  filename: string | null;
  format: string | null;
  mimeType: string | null;
  fileSizeBytes: string | null;
  durationSec: number | null;
  title: string | null;
  artistName: string | null;
  albumName: string | null;
  messageDate: string | null;
  scanStatus: VaultInventoryScanStatus;
  importStatus: VaultInventoryImportStatus | null;
  importProgressPct: number;
  trackId: string | null;
  scannedAt: string;
  errorMessage: string | null;
  artworkStatus: string | null;
  artworkUrl: string | null;
  artworkMimeType: string | null;
  artworkSizeBytes: number | null;
  liveMetrics?: any | null;
}

export interface VaultInventoryPageDto {
  items: VaultInventoryItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface ActiveScanState {
  chatId: string;
  pauseRequested: boolean;
  floodWaitSeconds: number | null;
  floodWaitUntil: string | null;
  channelTotalMessages: number | null;
  lastBatchAt: string | null;
  runPromise: Promise<void>;
  cancelSleep?: () => void;
}

const DEFAULT_BATCH_SIZE = 50;
const INTER_BATCH_DELAY_MS = 350;
const MAX_CONSECUTIVE_FLOOD_WAITS = 5;
const NON_DOWNGRADABLE_SCAN_STATUSES = new Set<VaultInventoryScanStatus>([
  VaultInventoryScanStatus.Downloading,
  VaultInventoryScanStatus.Downloaded,
  VaultInventoryScanStatus.Verified,
  VaultInventoryScanStatus.Imported,
]);

@Injectable()
export class VaultInventoryScannerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VaultInventoryScannerService.name);

  private activeScan: ActiveScanState | null = null;
  private isShuttingDown = false;
  private lastChannelTotalMessages: number | null = null;
  private lastBatchAt: string | null = null;
  private lastScanMetrics = {
    discovered: 0,
    processed: 0,
    skipped: 0,
    failed: 0,
  };

  constructor(
    @InjectRepository(VaultInventoryItem)
    private readonly inventoryRepo: Repository<VaultInventoryItem>,
    @InjectRepository(VaultScanCheckpoint)
    private readonly checkpointRepo: Repository<VaultScanCheckpoint>,
    private readonly telegramVaultAdapter: TelegramVaultAdapter,
    @Optional()
    @InjectRepository(AuditLog)
    private readonly auditLogRepo?: Repository<AuditLog>,
  ) {}

  public async onModuleInit(): Promise<void> {
    const chatId = this.telegramVaultAdapter.getStatus().chatId;
    if (!chatId) return;

    try {
      const existing = await this.checkpointRepo.findOne({ where: { chatId } });
      if (existing && existing.lastScanStatus === 'scanning') {
        existing.lastScanStatus = 'paused';
        existing.lastScanError =
          'Previous historical scan was interrupted by server restart; ready to resume from checkpoint.';
        await this.checkpointRepo.save(existing);
        this.logger.warn(
          `Recovered interrupted historical Vault scan for chat ${chatId} at message ID ${existing.lastScannedMessageId}.`,
        );
      }
    } catch (err: unknown) {
      const safe = this.telegramVaultAdapter.redactSecrets(
        err instanceof Error ? err.message : String(err),
      );
      this.logger.warn(`Failed to check interrupted Vault checkpoint on startup: ${safe}`);
    }
  }

  public async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    const current = this.activeScan;
    if (current) {
      current.pauseRequested = true;
      current.cancelSleep?.();
      try {
        await current.runPromise;
      } catch {
        // Ignore errors during graceful shutdown
      }
    }
  }

  protected sleepInterruptible(
    ms: number,
    state: ActiveScanState,
  ): Promise<'completed' | 'interrupted'> {
    if (ms <= 0) {
      return Promise.resolve(state.pauseRequested || this.isShuttingDown ? 'interrupted' : 'completed');
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: 'completed' | 'interrupted') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (state.cancelSleep === cancel) {
          state.cancelSleep = undefined;
        }
        resolve(outcome);
      };
      const cancel = () => finish('interrupted');
      state.cancelSleep = cancel;
      const timer = setTimeout(() => finish('completed'), ms);
      if (state.pauseRequested || this.isShuttingDown) {
        finish('interrupted');
      }
    });
  }

  private getRequiredChatId(): string {
    const status = this.telegramVaultAdapter.getStatus();
    if (!status.isConfigured || !status.chatId) {
      throw new BadRequestException(
        'Telegram Vault MTProto User Session is not configured.',
      );
    }
    return status.chatId;
  }

  private async ensureReadyForScan(): Promise<string> {
    const chatId = this.getRequiredChatId();
    if (!this.telegramVaultAdapter.isConnected()) {
      const ok = await this.telegramVaultAdapter.connect();
      if (!ok) {
        const st = this.telegramVaultAdapter.getStatus();
        throw new BadRequestException(
          st.lastError || 'Telegram Vault User MTProto session is not connected.',
        );
      }
    }
    return chatId;
  }

  public async startScan(
    dto: StartVaultScanDto = {},
    actorUserId?: string,
  ): Promise<VaultScanProgressDto> {
    return this.launchScan('start', dto, actorUserId);
  }

  public async resumeScan(
    dto: StartVaultScanDto = {},
    actorUserId?: string,
  ): Promise<VaultScanProgressDto> {
    return this.launchScan('resume', dto, actorUserId);
  }

  private async launchScan(
    trigger: 'start' | 'resume',
    dto: StartVaultScanDto,
    actorUserId?: string,
  ): Promise<VaultScanProgressDto> {
    if (this.activeScan) {
      throw new ConflictException('A historical Vault scan is already in progress.');
    }

    const chatId = await this.ensureReadyForScan();
    let checkpoint = await this.checkpointRepo.findOne({ where: { chatId } });
    if (checkpoint?.lastScanStatus === 'scanning') {
      throw new ConflictException('A historical Vault scan is already marked as running.');
    }

    if (!checkpoint) {
      checkpoint = this.checkpointRepo.create({
        chatId,
        lastScannedMessageId: 0,
        highestSeenMessageId: 0,
        totalMessagesScanned: 0,
        totalAudioFound: 0,
        scanDirection: 'forward',
        lastScanStatus: 'scanning',
        lastScanError: null,
        lastScanStartedAt: new Date(),
        lastScanCompletedAt: null,
      });
    } else {
      checkpoint.scanDirection = 'forward';
      checkpoint.lastScanStatus = 'scanning';
      checkpoint.lastScanError = null;
      checkpoint.lastScanStartedAt = new Date();
      checkpoint.lastScanCompletedAt = null;
    }
    checkpoint = await this.checkpointRepo.save(checkpoint);

    const batchSize = Math.min(100, Math.max(10, dto.batchSize ?? DEFAULT_BATCH_SIZE));
    const maxMessages = dto.maxMessages;

    const state: ActiveScanState = {
      chatId,
      pauseRequested: false,
      floodWaitSeconds: null,
      floodWaitUntil: null,
      channelTotalMessages: this.lastChannelTotalMessages,
      lastBatchAt: this.lastBatchAt,
      runPromise: Promise.resolve(),
    };

    this.activeScan = state;
    state.runPromise = this.runScanLoop(state, checkpoint, {
      batchSize,
      maxMessages,
      trigger,
      actorUserId,
    });

    await this.recordAudit(actorUserId, `admin_vault_scan_${trigger}`, chatId, {
      resumeFromMessageId: checkpoint.lastScannedMessageId,
      batchSize,
      ...(maxMessages !== undefined ? { maxMessages } : {}),
    });

    return this.getScanProgress();
  }

  public async pauseScan(actorUserId?: string): Promise<VaultScanProgressDto> {
    if (!this.activeScan) {
      const chatId = this.telegramVaultAdapter.getStatus().chatId;
      if (chatId) {
        const cp = await this.checkpointRepo.findOne({ where: { chatId } });
        if (cp?.lastScanStatus === 'paused') {
          return this.getScanProgress();
        }
      }
      throw new ConflictException('No historical Vault scan is currently running.');
    }

    this.activeScan.pauseRequested = true;
    this.activeScan.cancelSleep?.();

    const cp = await this.checkpointRepo.findOne({
      where: { chatId: this.activeScan.chatId },
    });
    if (cp && cp.lastScanStatus === 'scanning') {
      cp.lastScanStatus = 'paused';
      await this.checkpointRepo.save(cp);
    }

    await this.recordAudit(actorUserId, 'admin_vault_scan_pause', this.activeScan.chatId, {
      checkpointMessageId: cp?.lastScannedMessageId ?? 0,
    });

    return this.getScanProgress();
  }

  private async runScanLoop(
    state: ActiveScanState,
    checkpoint: VaultScanCheckpoint,
    options: {
      batchSize: number;
      maxMessages?: number;
      trigger: 'start' | 'resume';
      actorUserId?: string;
    },
  ): Promise<void> {
    let remainingBudget = options.maxMessages;
    let consecutiveFloodWaits = 0;
    this.lastScanMetrics = { discovered: 0, processed: 0, skipped: 0, failed: 0 };

    try {
      while (!state.pauseRequested && !this.isShuttingDown) {
        if (remainingBudget !== undefined && remainingBudget <= 0) {
          break;
        }

        const currentLimit =
          remainingBudget !== undefined
            ? Math.min(options.batchSize, remainingBudget)
            : options.batchSize;

        let batch: Awaited<ReturnType<TelegramVaultAdapter['fetchChannelMessagesBatch']>>;
        try {
          batch = await this.telegramVaultAdapter.fetchChannelMessagesBatch({
            minId: checkpoint.lastScannedMessageId,
            limit: currentLimit,
          });
          consecutiveFloodWaits = 0;
          state.floodWaitSeconds = null;
          state.floodWaitUntil = null;
        } catch (err: unknown) {
          const floodSec = this.extractFloodWaitSeconds(err);
          if (floodSec !== null && consecutiveFloodWaits < MAX_CONSECUTIVE_FLOOD_WAITS) {
            consecutiveFloodWaits += 1;
            const waitSeconds = floodSec + 1;
            state.floodWaitSeconds = waitSeconds;
            state.floodWaitUntil = new Date(Date.now() + waitSeconds * 1000).toISOString();
            checkpoint.lastScanError = `Telegram FloodWait (${waitSeconds}s); retrying automatically at checkpoint ${checkpoint.lastScannedMessageId}.`;
            await this.checkpointRepo.save(checkpoint);

            this.logger.warn(
              `Telegram FloodWait during Vault scan for chat ${state.chatId}: waiting ${waitSeconds}s (attempt ${consecutiveFloodWaits}/${MAX_CONSECUTIVE_FLOOD_WAITS}).`,
            );

            const sleepResult = await this.sleepInterruptible(waitSeconds * 1000, state);
            state.floodWaitSeconds = null;
            state.floodWaitUntil = null;
            if (sleepResult === 'interrupted') {
              break;
            }
            continue;
          }

          throw err;
        }

        if (batch.totalInChannel !== null) {
          state.channelTotalMessages = batch.totalInChannel;
          this.lastChannelTotalMessages = batch.totalInChannel;
        }

        if (batch.inRangeMessages.length === 0) {
          checkpoint.lastScanStatus = 'completed';
          checkpoint.lastScanError = null;
          checkpoint.lastScanCompletedAt = new Date();
          await this.checkpointRepo.save(checkpoint);
          break;
        }

        // Persist discovered audio messages without downloading media payloads
        const audioMetas: TelegramVaultAudioMessageMeta[] = [];
        for (const msg of batch.inRangeMessages) {
          const meta = this.telegramVaultAdapter.extractAudioMessageMeta(state.chatId, msg);
          if (meta) {
            audioMetas.push(meta);
          }
        }

        await this.upsertAudioInventoryBatch(state.chatId, audioMetas);

        this.lastScanMetrics.processed += batch.inRangeMessages.length;
        this.lastScanMetrics.discovered += audioMetas.length;
        this.lastScanMetrics.skipped += Math.max(
          0,
          batch.inRangeMessages.length - audioMetas.length,
        );

        const maxBatchId = batch.maxMessageId ?? checkpoint.lastScannedMessageId;
        checkpoint.lastScannedMessageId = Math.max(checkpoint.lastScannedMessageId, maxBatchId);
        checkpoint.highestSeenMessageId = Math.max(
          checkpoint.highestSeenMessageId,
          maxBatchId,
        );
        checkpoint.totalMessagesScanned += batch.inRangeMessages.length;
        checkpoint.totalAudioFound = await this.inventoryRepo.count({
          where: { chatId: state.chatId },
        });
        checkpoint.lastScanError = null;

        const nowIso = new Date().toISOString();
        state.lastBatchAt = nowIso;
        this.lastBatchAt = nowIso;

        if (remainingBudget !== undefined) {
          remainingBudget -= batch.inRangeMessages.length;
        }

        const reachedBudget = remainingBudget !== undefined && remainingBudget <= 0;
        const reachedEnd = !batch.hasMore;

        if (state.pauseRequested || this.isShuttingDown) {
          checkpoint.lastScanStatus = 'paused';
          await this.checkpointRepo.save(checkpoint);
          break;
        }

        if (reachedEnd) {
          checkpoint.lastScanStatus = 'completed';
          checkpoint.lastScanCompletedAt = new Date();
          await this.checkpointRepo.save(checkpoint);
          break;
        }

        if (reachedBudget) {
          checkpoint.lastScanStatus = 'paused';
          await this.checkpointRepo.save(checkpoint);
          break;
        }

        await this.checkpointRepo.save(checkpoint);

        const delayOutcome = await this.sleepInterruptible(INTER_BATCH_DELAY_MS, state);
        if (delayOutcome === 'interrupted') {
          checkpoint.lastScanStatus = 'paused';
          await this.checkpointRepo.save(checkpoint);
          break;
        }
      }

      if ((state.pauseRequested || this.isShuttingDown) && checkpoint.lastScanStatus === 'scanning') {
        checkpoint.lastScanStatus = 'paused';
        await this.checkpointRepo.save(checkpoint);
      }

      if (checkpoint.lastScanStatus === 'completed') {
        await this.recordAudit(options.actorUserId, 'admin_vault_scan_complete', state.chatId, {
          lastScannedMessageId: checkpoint.lastScannedMessageId,
          totalMessagesScanned: checkpoint.totalMessagesScanned,
          totalAudioFound: checkpoint.totalAudioFound,
        });
      }
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg =
        this.telegramVaultAdapter.redactSecrets(rawMsg) || 'Historical Vault scan failed.';
      checkpoint.lastScanStatus = 'failed';
      checkpoint.lastScanError = safeMsg;
      try {
        await this.checkpointRepo.save(checkpoint);
      } catch (saveErr: unknown) {
        this.logger.error(
          `Failed to persist error checkpoint for chat ${state.chatId}: ${
            saveErr instanceof Error ? saveErr.message : String(saveErr)
          }`,
        );
      }
      this.logger.error(
        `Historical Vault scan failed at checkpoint ${checkpoint.lastScannedMessageId}: ${safeMsg}`,
      );
    } finally {
      if (this.activeScan === state) {
        this.activeScan = null;
      }
    }
  }

  public async upsertAudioInventoryBatch(
    chatId: string,
    audioMetas: TelegramVaultAudioMessageMeta[],
  ): Promise<void> {
    if (audioMetas.length === 0) return;

    const msgIds = audioMetas.map((m) => m.messageId);
    const existingRows = await this.inventoryRepo.find({
      where: {
        chatId,
        messageId: In(msgIds),
      },
    });
    const byMsgId = new Map<number, VaultInventoryItem>();
    for (const row of existingRows) {
      byMsgId.set(row.messageId, row);
    }

    const toSave: VaultInventoryItem[] = [];
    const seenInBatch = new Set<number>();

    for (const meta of audioMetas) {
      if (seenInBatch.has(meta.messageId)) continue;
      seenInBatch.add(meta.messageId);

      const existing = byMsgId.get(meta.messageId);
      if (existing) {
        existing.telegramDocumentId = meta.telegramDocumentId ?? existing.telegramDocumentId;
        existing.accessHash = meta.accessHash ?? existing.accessHash;
        existing.fileUniqueId = meta.fileUniqueId ?? existing.fileUniqueId;
        existing.mimeType = meta.mimeType ?? existing.mimeType;
        existing.fileSizeBytes = meta.fileSizeBytes ?? existing.fileSizeBytes;
        existing.durationSec = meta.durationSec ?? existing.durationSec;
        existing.filename = meta.filename ?? existing.filename;
        existing.title = meta.title ?? existing.title;
        existing.artistName = meta.performer ?? existing.artistName;
        existing.codec = meta.audioFormat ?? existing.codec;
        existing.messageDate = meta.messageDate ?? existing.messageDate;
        if (!NON_DOWNGRADABLE_SCAN_STATUSES.has(existing.scanStatus)) {
          existing.scanStatus = VaultInventoryScanStatus.Discovered;
          existing.errorMessage = null;
        }
        toSave.push(existing);
      } else {
        toSave.push(
          this.inventoryRepo.create({
            chatId: meta.chatId,
            messageId: meta.messageId,
            fileId: null,
            fileUniqueId: meta.fileUniqueId,
            telegramDocumentId: meta.telegramDocumentId,
            accessHash: meta.accessHash,
            mimeType: meta.mimeType,
            fileSizeBytes: meta.fileSizeBytes,
            durationSec: meta.durationSec,
            filename: meta.filename,
            title: meta.title,
            artistName: meta.performer,
            albumName: null,
            codec: meta.audioFormat,
            bitrateKbps: null,
            sha256: null,
            messageDate: meta.messageDate,
            scanStatus: VaultInventoryScanStatus.Discovered,
            importStatus: null,
            trackId: null,
            scannedAt: new Date(),
          }),
        );
      }
    }

    if (toSave.length > 0) {
      await this.inventoryRepo.save(toSave);
    }
  }

  public extractFloodWaitSeconds(err: unknown): number | null {
    if (!err || typeof err !== 'object') return null;
    const anyErr = err as Record<string, any>;

    if (err instanceof teleprotoErrors.FloodWaitError) {
      const sec = Number(anyErr.seconds);
      return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : 5;
    }

    const errMsg = String(anyErr.errorMessage || anyErr.message || '');
    if (
      anyErr.code === 420 &&
      (errMsg.includes('FLOOD') || typeof anyErr.seconds === 'number')
    ) {
      const sec = Number(anyErr.seconds);
      return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : 5;
    }

    const match = /FLOOD_WAIT_(\d+)/i.exec(errMsg);
    if (match) {
      const sec = parseInt(match[1], 10);
      return Number.isFinite(sec) && sec > 0 ? sec : 5;
    }

    return null;
  }

  public async getScanProgress(): Promise<VaultScanProgressDto> {
    const adapterStatus = this.telegramVaultAdapter.getStatus();
    const chatId = adapterStatus.chatId;

    const cp = chatId
      ? await this.checkpointRepo.findOne({ where: { chatId } })
      : null;

    const active = this.activeScan && this.activeScan.chatId === chatId ? this.activeScan : null;
    const totalAudioFound = chatId
      ? await this.inventoryRepo.count({ where: { chatId } })
      : 0;

    let status: VaultScanProgressDto['status'] = 'idle';
    if (!adapterStatus.isConfigured) {
      status = 'unconfigured';
    } else if (active) {
      status = 'scanning';
    } else if (cp?.lastScanStatus) {
      status = cp.lastScanStatus;
    }

    return {
      chatId,
      isConfigured: adapterStatus.isConfigured,
      isConnected: this.telegramVaultAdapter.isConnected(),
      isScanning: Boolean(active),
      pauseRequested: Boolean(active?.pauseRequested),
      status,
      lastScannedMessageId: cp?.lastScannedMessageId ?? 0,
      highestSeenMessageId: cp?.highestSeenMessageId ?? 0,
      channelTotalMessages: active?.channelTotalMessages ?? this.lastChannelTotalMessages,
      totalMessagesScanned: cp?.totalMessagesScanned ?? 0,
      totalAudioFound,
      lastScanError: cp?.lastScanError ?? null,
      floodWaitSeconds: active?.floodWaitSeconds ?? null,
      floodWaitUntil: active?.floodWaitUntil ?? null,
      lastScanStartedAt: cp?.lastScanStartedAt?.toISOString() ?? null,
      lastScanCompletedAt: cp?.lastScanCompletedAt?.toISOString() ?? null,
      lastBatchAt: active?.lastBatchAt ?? this.lastBatchAt,
      scanMetrics: { ...this.lastScanMetrics },
    };
  }

  public async getInventorySummary(): Promise<VaultInventorySummaryDto> {
    const progress = await this.getScanProgress();
    const chatId = progress.chatId;

    const qb = this.inventoryRepo.createQueryBuilder('item');
    if (chatId) {
      qb.where('item.chatId = :chatId', { chatId });
    }

    const agg = await qb
      .clone()
      .select('COUNT(*)', 'totalCount')
      .addSelect('COALESCE(SUM(item.fileSizeBytes), 0)', 'totalBytes')
      .getRawOne<{ totalCount: string; totalBytes: string }>();

    const formatRows = await qb
      .clone()
      .select("LOWER(COALESCE(item.codec, 'other'))", 'codec')
      .addSelect('COUNT(*)', 'cnt')
      .groupBy("LOWER(COALESCE(item.codec, 'other'))")
      .getRawMany<{ codec: string; cnt: string }>();

    const statusRows = await qb
      .clone()
      .select('item.scanStatus', 'scanStatus')
      .addSelect('COUNT(*)', 'cnt')
      .groupBy('item.scanStatus')
      .getRawMany<{ scanStatus: string; cnt: string }>();

    let mp3 = 0;
    let flac = 0;
    let m4a = 0;
    let other = 0;
    const byFormat: Record<string, number> = {};

    for (const row of formatRows) {
      const cnt = Number(row.cnt) || 0;
      const fmt = row.codec || 'other';
      byFormat[fmt] = cnt;
      if (fmt === 'mp3') mp3 += cnt;
      else if (fmt === 'flac') flac += cnt;
      else if (fmt === 'm4a' || fmt === 'aac') m4a += cnt;
      else other += cnt;
    }

    const statusBreakdown: Record<string, number> = {};
    for (const row of statusRows) {
      statusBreakdown[row.scanStatus] = Number(row.cnt) || 0;
    }

    return {
      chatId,
      totalDiscovered: Number(agg?.totalCount) || 0,
      totalSizeBytes: String(agg?.totalBytes ?? '0'),
      formatBreakdown: {
        mp3,
        flac,
        m4a,
        other,
        byFormat,
      },
      statusBreakdown,
      checkpoint: progress,
    };
  }

  public async listInventory(
    query: VaultInventoryQueryDto,
  ): Promise<VaultInventoryPageDto> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const search = (query.search || '').trim().toLowerCase();
    const format = (query.format || 'all').toLowerCase();
    const status = (query.status || 'all').toLowerCase();
    const chatId = this.telegramVaultAdapter.getStatus().chatId;

    const qb = this.inventoryRepo.createQueryBuilder('item');

    if (chatId) {
      qb.where('item.chatId = :chatId', { chatId });
    } else {
      qb.where('1 = 1');
    }

    if (search.length > 0) {
      qb.andWhere("LOWER(COALESCE(item.filename, '')) LIKE :q", {
        q: `%${search}%`,
      });
    }

    if (format !== 'all') {
      if (format === 'm4a') {
        qb.andWhere("LOWER(COALESCE(item.codec, '')) IN (:...m4aFormats)", {
          m4aFormats: ['m4a', 'aac'],
        });
      } else if (format === 'other') {
        qb.andWhere(
          "(item.codec IS NULL OR LOWER(item.codec) NOT IN ('mp3', 'flac', 'm4a', 'aac'))",
        );
      } else {
        qb.andWhere("LOWER(COALESCE(item.codec, '')) = :fmt", { fmt: format });
      }
    }

    if (status !== 'all') {
      qb.andWhere('item.scanStatus = :scanStatus', { scanStatus: status });
    }

    qb.orderBy('item.messageId', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();
    const totalPages = Math.max(1, Math.ceil(total / limit));

    return {
      items: rows.map((row) => ({
        id: row.id,
        chatId: row.chatId,
        messageId: row.messageId,
        telegramDocumentId: row.telegramDocumentId,
        fileUniqueId: row.fileUniqueId,
        filename: row.filename,
        format: row.codec,
        mimeType: row.mimeType,
        fileSizeBytes: row.fileSizeBytes,
        durationSec: row.durationSec,
        title: row.title,
        artistName: row.artistName,
        albumName: row.albumName,
        messageDate: row.messageDate?.toISOString() ?? null,
        scanStatus: row.scanStatus,
        importStatus: row.importStatus,
        importProgressPct: row.importProgressPct ?? 0,
        trackId: row.trackId,
        scannedAt: row.scannedAt.toISOString(),
        errorMessage: row.errorMessage,
        artworkStatus: row.artworkStatus ?? null,
        artworkUrl: row.artworkStorageKey
          ? `/api/static/artwork/${encodeURIComponent(row.artworkStorageKey.split('/').pop() || '')}${row.artworkSha256 ? `?v=${row.artworkSha256.slice(0, 8)}` : ''}`
          : null,
        artworkMimeType: row.artworkMimeType ?? null,
        artworkSizeBytes: row.artworkSizeBytes ?? null,
        liveMetrics: null,
      })),
      total,
      page,
      limit,
      totalPages,
    };
  }

  private async recordAudit(
    actorUserId: string | undefined,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!this.auditLogRepo) return;
    try {
      const entry = this.auditLogRepo.create({
        actorUserId: actorUserId || null,
        action,
        targetType: 'vault_scan',
        targetId,
        metadata,
      });
      await this.auditLogRepo.save(entry);
    } catch {
      // Never block scan controls on audit insert errors
    }
  }
}
