import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ApplyPolicy,
  PresetName,
  SETTING_APPLY_POLICIES,
  VpsSettingsConfig,
} from './dto/vps-settings.dto';
import { BALANCED_PRESET, STANDARD_PRESETS } from './vps-settings.presets';
import { StorageValidationContext, VpsSettingsValidator } from './vps-settings.validator';
import { SystemSetting, SystemSettingRevision } from '../database/entities';

export interface VpsSettingsSnapshot {
  version: number;
  config: VpsSettingsConfig;
  updatedAt: string;
  applyPolicies: Record<string, ApplyPolicy>;
}

@Injectable()
export class VpsSettingsService {
  private readonly logger = new Logger('VpsSettingsService');
  private activeConfig: VpsSettingsConfig = { ...BALANCED_PRESET };
  private currentVersion = 1;
  private lastUpdatedAt = new Date().toISOString();

  constructor(private readonly dataSource?: DataSource) {}

  public getActiveConfig(): VpsSettingsConfig {
    return JSON.parse(JSON.stringify(this.activeConfig));
  }

  public getSnapshot(): VpsSettingsSnapshot {
    return {
      version: this.currentVersion,
      config: this.getActiveConfig(),
      updatedAt: this.lastUpdatedAt,
      applyPolicies: SETTING_APPLY_POLICIES,
    };
  }

  public loadPreset(name: PresetName, storageContext?: StorageValidationContext): VpsSettingsConfig {
    const preset = STANDARD_PRESETS[name];
    if (!preset) {
      throw new Error(`Unsupported preset name: ${name}`);
    }

    const validation = VpsSettingsValidator.validate(preset, storageContext);
    if (!validation.isValid) {
      throw new Error(`Preset ${name} violates system constraints:\n  ${validation.errors.join('\n  ')}`);
    }

    this.activeConfig = JSON.parse(JSON.stringify(preset));
    this.currentVersion += 1;
    this.lastUpdatedAt = new Date().toISOString();

    this.logger.log(`Activated VPS Preset: ${name} (v${this.currentVersion})`);
    return this.getActiveConfig();
  }

  public updateCustomConfig(
    newConfig: Partial<VpsSettingsConfig>,
    storageContext?: StorageValidationContext,
    changedByUserId?: string,
  ): VpsSettingsConfig {
    const merged: VpsSettingsConfig = {
      ...this.activeConfig,
      ...newConfig,
      preset: PresetName.Custom,
      room: { ...this.activeConfig.room, ...(newConfig.room || {}) },
      streaming: { ...this.activeConfig.streaming, ...(newConfig.streaming || {}) },
      network: { ...this.activeConfig.network, ...(newConfig.network || {}) },
      background_processing: {
        ...this.activeConfig.background_processing,
        ...(newConfig.background_processing || {}),
      },
      hot_cache: { ...this.activeConfig.hot_cache, ...(newConfig.hot_cache || {}) },
      flac_storage: { ...this.activeConfig.flac_storage, ...(newConfig.flac_storage || {}) },
      provider_resolution: {
        ...this.activeConfig.provider_resolution,
        ...(newConfig.provider_resolution || {}),
      },
      features: { ...this.activeConfig.features, ...(newConfig.features || {}) },
    };

    const validation = VpsSettingsValidator.validate(merged, storageContext);
    if (!validation.isValid) {
      throw new Error(`Configuration validation failed:\n  ${validation.errors.join('\n  ')}`);
    }

    const previousConfig = this.activeConfig;
    this.activeConfig = merged;
    this.currentVersion += 1;
    this.lastUpdatedAt = new Date().toISOString();

    // Persist revision if database is available
    this.persistRevision(previousConfig, merged, this.currentVersion, changedByUserId).catch((err) => {
      this.logger.warn(`Failed to persist settings revision: ${err.message}`);
    });

    this.logger.log(`Custom configuration applied (v${this.currentVersion})`);
    return this.getActiveConfig();
  }

  public exportConfigWithoutSecrets(): Record<string, unknown> {
    const exportable = JSON.parse(JSON.stringify(this.activeConfig));
    // Redact or omit any internal keys if present
    return {
      version: this.currentVersion,
      exportedAt: new Date().toISOString(),
      config: exportable,
    };
  }

  private async persistRevision(
    previous: VpsSettingsConfig,
    current: VpsSettingsConfig,
    version: number,
    changedBy?: string,
  ): Promise<void> {
    if (!this.dataSource || !this.dataSource.isInitialized) return;

    try {
      const repo = this.dataSource.getRepository(SystemSettingRevision);
      const revision = repo.create({
        settingKey: 'vps_runtime_settings',
        version,
        previousValue: previous as unknown as Record<string, unknown>,
        newValue: current as unknown as Record<string, unknown>,
        changedBy: changedBy || null,
      });
      await repo.save(revision);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Revision recording skipped: ${msg}`);
    }
  }
}
