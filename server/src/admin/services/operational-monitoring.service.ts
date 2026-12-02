import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  HotCacheEntry,
  HotCacheStatus,
  StorageMigrationJob,
  StorageMigrationJobStatus,
} from '../../database/entities';
import { AudioService } from '../../audio/audio.service';
import { HealthService } from '../../health/health.service';
import { RedisCacheService } from '../../providers/cache/redis-cache.service';
import { AdminAuditService } from './admin-audit.service';
import { PostgresBackupService } from './postgres-backup.service';

export interface TelegramAlertConfig {
  enabled: boolean; // Disabled by default in local development
  cooldownSec: number;
  sendRecoveryNotifications: boolean;
  minFreeDiskGbThreshold: number;
  botTokenConfigured: boolean;
  chatIdConfigured: boolean;
}

export interface AlertIncidentState {
  key: string;
  severity: 'warning' | 'critical';
  message: string;
  firstTriggeredAt: string;
  lastNotifiedAt: string | null;
}

export interface AlertDispatchResult {
  evaluatedAt: string;
  activeIncidents: AlertIncidentState[];
  dispatchedCount: number;
  resolvedCount: number;
  skippedReason?: string;
}

@Injectable()
export class OperationalMonitoringService {
  private readonly logger = new Logger(OperationalMonitoringService.name);
  private alertConfig: Omit<TelegramAlertConfig, 'botTokenConfigured' | 'chatIdConfigured'>;
  private readonly activeIncidents = new Map<string, AlertIncidentState>();

  constructor(
    @Optional() private readonly healthService?: HealthService,
    @Optional() private readonly redisCache?: RedisCacheService,
    @Optional() private readonly audioService?: AudioService,
    @Optional() private readonly backupService?: PostgresBackupService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly auditService?: AdminAuditService,
    @Optional()
    @InjectRepository(HotCacheEntry)
    private readonly hotCacheRepo?: Repository<HotCacheEntry>,
    @Optional()
    @InjectRepository(StorageMigrationJob)
    private readonly migrationJobRepo?: Repository<StorageMigrationJob>,
  ) {
    const enabledEnv = this.configService?.get<string>('TELEGRAM_ALERTS_ENABLED');
    this.alertConfig = {
      enabled: enabledEnv === 'true', // Explicitly opt-in only
      cooldownSec: 900,
      sendRecoveryNotifications: true,
      minFreeDiskGbThreshold: 5,
    };
  }

  public getAlertConfig(): TelegramAlertConfig {
    const botToken =
      this.configService?.get<string>('TELEGRAM_BOT_TOKEN') ||
      process.env.TELEGRAM_BOT_TOKEN ||
      '';
    const chatId =
      this.configService?.get<string>('TELEGRAM_ALERT_CHAT_ID') ||
      process.env.TELEGRAM_ALERT_CHAT_ID ||
      '';

    return {
      ...this.alertConfig,
      botTokenConfigured: Boolean(botToken.trim()),
      chatIdConfigured: Boolean(chatId.trim()),
    };
  }

  public async updateAlertConfig(
    partial: Partial<Omit<TelegramAlertConfig, 'botTokenConfigured' | 'chatIdConfigured'>>,
    actorUserId?: string | null,
  ): Promise<TelegramAlertConfig> {
    if (typeof partial.enabled === 'boolean') {
      this.alertConfig.enabled = partial.enabled;
    }
    if (
      typeof partial.cooldownSec === 'number' &&
      partial.cooldownSec >= 60 &&
      partial.cooldownSec <= 86400
    ) {
      this.alertConfig.cooldownSec = Math.floor(partial.cooldownSec);
    }
    if (typeof partial.sendRecoveryNotifications === 'boolean') {
      this.alertConfig.sendRecoveryNotifications = partial.sendRecoveryNotifications;
    }
    if (
      typeof partial.minFreeDiskGbThreshold === 'number' &&
      partial.minFreeDiskGbThreshold >= 1 &&
      partial.minFreeDiskGbThreshold <= 500
    ) {
      this.alertConfig.minFreeDiskGbThreshold = Math.floor(partial.minFreeDiskGbThreshold);
    }

    await this.auditService
      ?.record({
        actorUserId: actorUserId ?? null,
        action: 'admin.ops.alerts.update',
        targetType: 'alert_config',
        targetId: 'telegram_alerts',
        metadata: { ...this.alertConfig },
      })
      .catch(() => {});

    return this.getAlertConfig();
  }

  public async getMonitoringOverview() {
    const [health, backupSummary, hotCacheStats, migrationStats] = await Promise.all([
      this.healthService ? this.healthService.getFullHealth() : Promise.resolve(null),
      this.backupService ? this.backupService.getBackupStatusSummary() : Promise.resolve(null),
      this.getHotCacheSummary(),
      this.getMigrationSummary(),
    ]);

    const activeStreams = this.audioService?.getActiveStreamsSnapshot?.() ?? [];
    const redisConnected = this.redisCache?.isRedisConnected?.() ?? false;

    return {
      collectedAt: new Date().toISOString(),
      database: health?.checks?.database ?? { status: 'unknown' },
      redis: {
        connected: redisConnected,
        mode: redisConnected ? 'redis' : 'in_memory_fallback',
      },
      storage: health?.checks?.storage ?? null,
      hotCache: hotCacheStats,
      migrations: migrationStats,
      ffmpeg: {
        activeStreams: activeStreams.length,
        stuckStreams: activeStreams.filter((s: any) => s.isStuck).length,
      },
      backups: backupSummary,
      alerts: {
        config: this.getAlertConfig(),
        activeIncidents: Array.from(this.activeIncidents.values()),
      },
    };
  }

  private async getHotCacheSummary() {
    if (!this.hotCacheRepo) {
      return { ready: 0, failed: 0, downloading: 0, totalBytes: 0 };
    }
    const rows = await this.hotCacheRepo.find();
    return {
      ready: rows.filter((r) => r.status === HotCacheStatus.Ready).length,
      failed: rows.filter((r) => r.status === HotCacheStatus.Failed).length,
      downloading: rows.filter((r) => r.status === HotCacheStatus.Downloading).length,
      totalBytes: rows.reduce((sum, r) => sum + Number(r.fileSizeBytes || 0), 0),
    };
  }

  private async getMigrationSummary() {
    if (!this.migrationJobRepo) {
      return { queued: 0, running: 0, failed: 0, completed: 0 };
    }
    const jobs = await this.migrationJobRepo.find({ take: 100 });
    return {
      queued: jobs.filter((j) => j.status === StorageMigrationJobStatus.Queued).length,
      running: jobs.filter((j) => j.status === StorageMigrationJobStatus.Running).length,
      failed: jobs.filter(
        (j) =>
          j.status === StorageMigrationJobStatus.Failed ||
          j.status === StorageMigrationJobStatus.CompletedWithErrors,
      ).length,
      completed: jobs.filter((j) => j.status === StorageMigrationJobStatus.Completed).length,
    };
  }

  protected async sendTelegramMessage(_text: string): Promise<void> {
    const botToken =
      this.configService?.get<string>('TELEGRAM_BOT_TOKEN') ||
      process.env.TELEGRAM_BOT_TOKEN ||
      '';
    const chatId =
      this.configService?.get<string>('TELEGRAM_ALERT_CHAT_ID') ||
      process.env.TELEGRAM_ALERT_CHAT_ID ||
      '';

    if (!this.alertConfig.enabled || !botToken.trim() || !chatId.trim()) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: _text,
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        this.logger.warn(`Telegram alert delivery returned HTTP ${resp.status}`);
      }
    } catch {
      this.logger.warn('Telegram alert delivery failed (network/timeout)');
    } finally {
      clearTimeout(timer);
    }
  }

  public async evaluateAlerts(
    overviewOverride?: Awaited<ReturnType<OperationalMonitoringService['getMonitoringOverview']>>,
  ): Promise<AlertDispatchResult> {
    const overview = overviewOverride || (await this.getMonitoringOverview());
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const detected = new Map<string, { severity: 'warning' | 'critical'; message: string }>();
    if ((overview.database as any)?.status === 'disconnected') {
      detected.set('db_disconnected', {
        severity: 'critical',
        message: 'PostgreSQL database is disconnected.',
      });
    }
    if (overview.storage?.r2Vault?.status === 'unavailable') {
      detected.set('r2_vault_unhealthy', {
        severity: 'critical',
        message: 'Cloudflare R2 Vault bucket health check failed.',
      });
    }
    const freeGb = overview.storage?.dataRoot?.freeGb;
    if (typeof freeGb === 'number' && freeGb < this.alertConfig.minFreeDiskGbThreshold) {
      detected.set('low_disk_space', {
        severity: 'warning',
        message: `Local disk free space low (${freeGb.toFixed(1)} GB < ${this.alertConfig.minFreeDiskGbThreshold} GB).`,
      });
    }
    if ((overview.ffmpeg?.stuckStreams ?? 0) > 0) {
      detected.set('stuck_ffmpeg', {
        severity: 'warning',
        message: `${overview.ffmpeg.stuckStreams} stuck FFmpeg stream(s) detected.`,
      });
    }
    if ((overview.backups?.failedCount ?? 0) > 0 && !overview.backups?.latestVerified) {
      detected.set('backup_failed', {
        severity: 'warning',
        message: 'Database backups have failures with no verified backup.',
      });
    }

    const cfg = this.getAlertConfig();
    const canSend = cfg.enabled && cfg.botTokenConfigured && cfg.chatIdConfigured;
    let dispatchedCount = 0;
    let resolvedCount = 0;

    // Resolve cleared incidents
    for (const [key, existing] of Array.from(this.activeIncidents.entries())) {
      if (!detected.has(key)) {
        this.activeIncidents.delete(key);
        resolvedCount += 1;
        if (canSend && cfg.sendRecoveryNotifications) {
          await this.sendTelegramMessage(`[RESOLVED] ${key}: ${existing.message}`);
          dispatchedCount += 1;
        }
      }
    }

    // Trigger / deduplicate active incidents
    for (const [key, info] of detected.entries()) {
      const existing = this.activeIncidents.get(key);
      const lastMs = existing?.lastNotifiedAt ? Date.parse(existing.lastNotifiedAt) : 0;
      const withinCooldown = Boolean(existing && now - lastMs < cfg.cooldownSec * 1000);

      const state: AlertIncidentState = existing || {
        key,
        severity: info.severity,
        message: info.message,
        firstTriggeredAt: nowIso,
        lastNotifiedAt: null,
      };
      state.severity = info.severity;
      state.message = info.message;

      if (canSend && !withinCooldown) {
        await this.sendTelegramMessage(`[${info.severity.toUpperCase()}] ${key}: ${info.message}`);
        state.lastNotifiedAt = nowIso;
        dispatchedCount += 1;
      }
      this.activeIncidents.set(key, state);
    }

    return {
      evaluatedAt: nowIso,
      activeIncidents: Array.from(this.activeIncidents.values()),
      dispatchedCount,
      resolvedCount,
      ...(!canSend
        ? {
            skippedReason: !cfg.enabled
              ? 'alerts_disabled'
              : 'telegram_credentials_not_configured',
          }
        : {}),
    };
  }
}
