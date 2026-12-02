import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  SystemSetting,
  SystemSettingRevision,
} from '../database/entities';

export const VAULT_ONLY_MODE_KEY = 'operations.vault_only_mode';
export const MAINTENANCE_MODE_KEY = 'operations.maintenance_mode';

export interface SwitchState {
  enabled: boolean;
  reason: string | null;
  updatedAt: string | null;
}

export interface OperationalSwitchesSnapshot {
  vaultOnlyMode: SwitchState;
  maintenanceMode: SwitchState;
}

interface CachedSwitch {
  state: SwitchState;
  expiresAt: number;
}

const CACHE_TTL_MS = 5000;

@Injectable()
export class OperationalSwitchesService {
  private readonly logger = new Logger(OperationalSwitchesService.name);
  private readonly cache = new Map<string, CachedSwitch>();

  constructor(
    @Optional()
    @InjectRepository(SystemSetting)
    private readonly settingRepo?: Repository<SystemSetting>,
    @Optional()
    @InjectRepository(SystemSettingRevision)
    private readonly revisionRepo?: Repository<SystemSettingRevision>,
  ) {}

  public async getState(): Promise<OperationalSwitchesSnapshot> {
    const [vaultOnlyMode, maintenanceMode] = await Promise.all([
      this.getSwitchState(VAULT_ONLY_MODE_KEY),
      this.getSwitchState(MAINTENANCE_MODE_KEY),
    ]);

    return {
      vaultOnlyMode,
      maintenanceMode,
    };
  }

  public async isVaultOnlyMode(): Promise<boolean> {
    const state = await this.getSwitchState(VAULT_ONLY_MODE_KEY);
    return state.enabled;
  }

  public async isMaintenanceMode(): Promise<boolean> {
    const state = await this.getSwitchState(MAINTENANCE_MODE_KEY);
    return state.enabled;
  }

  public async setVaultOnlyMode(
    enabled: boolean,
    reason?: string | null,
    updatedByUserId?: string | null,
  ): Promise<SwitchState> {
    const state = await this.persistSwitchState(
      VAULT_ONLY_MODE_KEY,
      enabled,
      reason ?? null,
      updatedByUserId ?? null,
    );
    this.logger.warn(
      `Vault-Only Mode ${enabled ? 'ENABLED' : 'DISABLED'} by ${updatedByUserId || 'system'}${reason ? ` (reason: ${reason})` : ''}`,
    );
    return state;
  }

  public async setMaintenanceMode(
    enabled: boolean,
    reason?: string | null,
    updatedByUserId?: string | null,
  ): Promise<SwitchState> {
    const state = await this.persistSwitchState(
      MAINTENANCE_MODE_KEY,
      enabled,
      reason ?? null,
      updatedByUserId ?? null,
    );
    this.logger.warn(
      `Maintenance Mode ${enabled ? 'ENABLED' : 'DISABLED'} by ${updatedByUserId || 'system'}${reason ? ` (reason: ${reason})` : ''}`,
    );
    return state;
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private async getSwitchState(key: string): Promise<SwitchState> {
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.state;
    }

    const fallback: SwitchState = {
      enabled: false,
      reason: null,
      updatedAt: null,
    };

    if (!this.settingRepo) {
      return fallback;
    }

    try {
      const row = await this.settingRepo.findOne({ where: { key } });
      if (!row || !row.value || typeof row.value !== 'object') {
        this.cache.set(key, { state: fallback, expiresAt: Date.now() + CACHE_TTL_MS });
        return fallback;
      }

      const raw = row.value as Record<string, unknown>;
      const state: SwitchState = {
        enabled: raw.enabled === true,
        reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
        updatedAt:
          typeof raw.updatedAt === 'string'
            ? raw.updatedAt
            : row.updatedAt?.toISOString?.() || null,
      };
      this.cache.set(key, { state, expiresAt: Date.now() + CACHE_TTL_MS });
      return state;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to read operational switch ${key}: ${msg}`);
      return fallback;
    }
  }

  private async persistSwitchState(
    key: string,
    enabled: boolean,
    reason: string | null,
    updatedByUserId: string | null,
  ): Promise<SwitchState> {
    const nowIso = new Date().toISOString();
    const cleanReason = reason && reason.trim() ? reason.trim().slice(0, 300) : null;
    const nextState: SwitchState = {
      enabled: Boolean(enabled),
      reason: cleanReason,
      updatedAt: nowIso,
    };

    if (!this.settingRepo) {
      this.cache.set(key, { state: nextState, expiresAt: Date.now() + CACHE_TTL_MS });
      return nextState;
    }

    let existing = await this.settingRepo.findOne({ where: { key } });
    const previousValue = existing?.value ?? null;
    const nextVersion = (existing?.version ?? 0) + 1;

    if (!existing) {
      existing = this.settingRepo.create({
        key,
        value: nextState as unknown as Record<string, unknown>,
        updatedBy: updatedByUserId,
      });
    } else {
      existing.value = nextState as unknown as Record<string, unknown>;
      existing.updatedBy = updatedByUserId;
    }

    const saved = await this.settingRepo.save(existing);

    if (this.revisionRepo) {
      const rev = this.revisionRepo.create({
        settingKey: key,
        version: saved.version ?? nextVersion,
        previousValue,
        newValue: nextState as unknown as Record<string, unknown>,
        changedBy: updatedByUserId,
      });
      await this.revisionRepo.save(rev);
    }

    this.cache.set(key, { state: nextState, expiresAt: Date.now() + CACHE_TTL_MS });
    return nextState;
  }
}
