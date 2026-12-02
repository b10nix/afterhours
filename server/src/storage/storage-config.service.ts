import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemSetting, SystemSettingRevision } from '../database/entities';
import { StorageTarget } from './storage-provider.interface';

export const STORAGE_POLICY_SETTING_KEY = 'storage.policy';

export interface StoragePolicyConfig {
  vaultTarget: StorageTarget;
  hotCacheTarget: StorageTarget;
}

export const DEFAULT_STORAGE_POLICY: StoragePolicyConfig = {
  vaultTarget: 'local_disk',
  hotCacheTarget: 'local_disk',
};

const VALID_TARGETS = new Set<StorageTarget>(['local_disk', 'cloudflare_r2']);

@Injectable()
export class StorageConfigService {
  private readonly logger = new Logger(StorageConfigService.name);

  constructor(
    @Optional()
    @InjectRepository(SystemSetting)
    private readonly systemSettingRepo?: Repository<SystemSetting>,
    @Optional()
    @InjectRepository(SystemSettingRevision)
    private readonly revisionRepo?: Repository<SystemSettingRevision>,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  public async getPolicy(): Promise<StoragePolicyConfig> {
    if (!this.systemSettingRepo) {
      return { ...DEFAULT_STORAGE_POLICY };
    }

    try {
      const existing = await this.systemSettingRepo.findOne({
        where: { key: STORAGE_POLICY_SETTING_KEY },
      });
      if (!existing || !existing.value) {
        return { ...DEFAULT_STORAGE_POLICY };
      }

      const raw = existing.value as Partial<StoragePolicyConfig>;
      return {
        vaultTarget: this.isValidTarget(raw.vaultTarget)
          ? raw.vaultTarget
          : DEFAULT_STORAGE_POLICY.vaultTarget,
        hotCacheTarget: this.isValidTarget(raw.hotCacheTarget)
          ? raw.hotCacheTarget
          : DEFAULT_STORAGE_POLICY.hotCacheTarget,
      };
    } catch (err: any) {
      this.logger.warn(
        `Failed to load ${STORAGE_POLICY_SETTING_KEY} from system_settings, using defaults: ${err?.message}`,
      );
      return { ...DEFAULT_STORAGE_POLICY };
    }
  }

  public async updatePolicy(
    patch: Partial<StoragePolicyConfig>,
    updatedByUserId?: string,
  ): Promise<StoragePolicyConfig> {
    const current = await this.getPolicy();
    const next: StoragePolicyConfig = {
      vaultTarget: patch.vaultTarget ?? current.vaultTarget,
      hotCacheTarget: patch.hotCacheTarget ?? current.hotCacheTarget,
    };

    if (!this.isValidTarget(next.vaultTarget)) {
      throw new BadRequestException(`Invalid vaultTarget: ${String(next.vaultTarget)}`);
    }
    if (!this.isValidTarget(next.hotCacheTarget)) {
      throw new BadRequestException(`Invalid hotCacheTarget: ${String(next.hotCacheTarget)}`);
    }

    if (this.configService) {
      if (
        next.vaultTarget === 'cloudflare_r2' &&
        !this.configService.get<boolean>('r2.isVaultConfigured')
      ) {
        throw new BadRequestException(
          'Cannot switch Telegram Vault to cloudflare_r2: R2 credentials, endpoint, or R2_VAULT_BUCKET are not configured.',
        );
      }
      if (
        next.hotCacheTarget === 'cloudflare_r2' &&
        !this.configService.get<boolean>('r2.isHotCacheConfigured')
      ) {
        throw new BadRequestException(
          'Cannot switch YouTube Hot Cache to cloudflare_r2: R2 credentials, endpoint, or R2_HOT_CACHE_BUCKET are not configured.',
        );
      }
    }

    if (!this.systemSettingRepo) {
      return next;
    }

    let setting = await this.systemSettingRepo.findOne({
      where: { key: STORAGE_POLICY_SETTING_KEY },
    });

    const previousValue = setting ? { ...setting.value } : null;

    if (!setting) {
      setting = this.systemSettingRepo.create({
        key: STORAGE_POLICY_SETTING_KEY,
        value: { ...next },
        updatedBy: updatedByUserId ?? null,
      });
    } else {
      setting.value = { ...next };
      setting.updatedBy = updatedByUserId ?? setting.updatedBy;
    }

    const saved = await this.systemSettingRepo.save(setting);

    if (this.revisionRepo) {
      await this.revisionRepo
        .save(
          this.revisionRepo.create({
            settingKey: STORAGE_POLICY_SETTING_KEY,
            version: saved.version,
            previousValue,
            newValue: { ...next },
            changedBy: updatedByUserId ?? null,
          }),
        )
        .catch((err) => {
          this.logger.warn(`Failed to record storage policy revision: ${err?.message}`);
        });
    }

    return next;
  }

  private isValidTarget(target: unknown): target is StorageTarget {
    return typeof target === 'string' && VALID_TARGETS.has(target as StorageTarget);
  }
}
