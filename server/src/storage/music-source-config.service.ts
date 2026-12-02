import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemSetting, SystemSettingRevision } from '../database/entities';

export const MUSIC_SOURCES_POLICY_KEY = 'music.sources.policy';

export type YouTubeSourceMode = 'off' | 'fallback_only' | 'on';

export interface MusicSourcesPolicy {
  vaultEnabled: boolean;
  deezerEnabled: boolean;
  soundcloudEnabled: boolean;
  youtubeMode: YouTubeSourceMode;
}

export const DEFAULT_MUSIC_SOURCES_POLICY: MusicSourcesPolicy = {
  vaultEnabled: true,
  deezerEnabled: true,
  soundcloudEnabled: true,
  youtubeMode: 'on',
};

const CACHE_TTL_MS = 3000;

@Injectable()
export class MusicSourceConfigService {
  private readonly logger = new Logger(MusicSourceConfigService.name);
  private cached: {
    policy: MusicSourcesPolicy;
    version: number;
    updatedAt: string | null;
    expiresAt: number;
  } | null = null;
  private readonly onPolicyChangedListeners = new Set<() => void>();

  constructor(
    @Optional()
    @InjectRepository(SystemSetting)
    private readonly settingRepo?: Repository<SystemSetting>,
    @Optional()
    @InjectRepository(SystemSettingRevision)
    private readonly revisionRepo?: Repository<SystemSettingRevision>,
  ) {}

  public registerOnPolicyChanged(listener: () => void): () => void {
    this.onPolicyChangedListeners.add(listener);
    return () => {
      this.onPolicyChangedListeners.delete(listener);
    };
  }

  public clearCache(): void {
    this.cached = null;
  }

  public async getPolicyWithMeta(): Promise<{
    policy: MusicSourcesPolicy;
    version: number;
    updatedAt: string | null;
  }> {
    if (this.cached && this.cached.expiresAt > Date.now()) {
      return {
        policy: { ...this.cached.policy },
        version: this.cached.version,
        updatedAt: this.cached.updatedAt,
      };
    }

    if (!this.settingRepo) {
      return {
        policy: { ...DEFAULT_MUSIC_SOURCES_POLICY },
        version: 0,
        updatedAt: null,
      };
    }

    try {
      const row = await this.settingRepo.findOne({
        where: { key: MUSIC_SOURCES_POLICY_KEY },
      });

      const policy = this.normalizePolicy(row?.value);
      const version = row?.version ?? 0;
      const updatedAt = row?.updatedAt?.toISOString?.() ?? null;

      this.cached = {
        policy,
        version,
        updatedAt,
        expiresAt: Date.now() + CACHE_TTL_MS,
      };

      return { policy: { ...policy }, version, updatedAt };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to load music source policy: ${msg}`);
      return {
        policy: { ...DEFAULT_MUSIC_SOURCES_POLICY },
        version: 0,
        updatedAt: null,
      };
    }
  }

  public async getPolicy(): Promise<MusicSourcesPolicy> {
    const { policy } = await this.getPolicyWithMeta();
    return policy;
  }

  public async isVaultEnabled(): Promise<boolean> {
    const policy = await this.getPolicy();
    return policy.vaultEnabled;
  }

  public async updatePolicy(
    patch: Partial<MusicSourcesPolicy>,
    updatedByUserId?: string | null,
    expectedVersion?: number,
  ): Promise<{
    previousPolicy: MusicSourcesPolicy;
    policy: MusicSourcesPolicy;
    version: number;
    updatedAt: string;
  }> {
    const current = await this.getPolicyWithMeta();
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw new ConflictException(
        `Music source policy revision conflict (expected v${expectedVersion}, current v${current.version}). Refresh and retry.`,
      );
    }

    const nextPolicy: MusicSourcesPolicy = {
      vaultEnabled:
        typeof patch.vaultEnabled === 'boolean'
          ? patch.vaultEnabled
          : current.policy.vaultEnabled,
      deezerEnabled:
        typeof patch.deezerEnabled === 'boolean'
          ? patch.deezerEnabled
          : current.policy.deezerEnabled,
      soundcloudEnabled:
        typeof patch.soundcloudEnabled === 'boolean'
          ? patch.soundcloudEnabled
          : current.policy.soundcloudEnabled,
      youtubeMode: this.isValidYoutubeMode(patch.youtubeMode)
        ? patch.youtubeMode
        : current.policy.youtubeMode,
    };

    const nowIso = new Date().toISOString();

    if (!this.settingRepo) {
      const nextVer = current.version + 1;
      this.cached = {
        policy: nextPolicy,
        version: nextVer,
        updatedAt: nowIso,
        expiresAt: Date.now() + CACHE_TTL_MS,
      };
      this.notifyListeners();
      return {
        previousPolicy: current.policy,
        policy: { ...nextPolicy },
        version: nextVer,
        updatedAt: nowIso,
      };
    }

    let existing = await this.settingRepo.findOne({
      where: { key: MUSIC_SOURCES_POLICY_KEY },
    });
    const previousValue = existing?.value ?? null;

    if (!existing) {
      existing = this.settingRepo.create({
        key: MUSIC_SOURCES_POLICY_KEY,
        value: nextPolicy as unknown as Record<string, unknown>,
        updatedBy: updatedByUserId ?? null,
      });
    } else {
      existing.value = nextPolicy as unknown as Record<string, unknown>;
      existing.updatedBy = updatedByUserId ?? null;
    }

    const saved = await this.settingRepo.save(existing);

    if (this.revisionRepo) {
      const rev = this.revisionRepo.create({
        settingKey: MUSIC_SOURCES_POLICY_KEY,
        version: saved.version,
        previousValue,
        newValue: nextPolicy as unknown as Record<string, unknown>,
        changedBy: updatedByUserId ?? null,
      });
      await this.revisionRepo.save(rev);
    }

    const updatedAt = saved.updatedAt?.toISOString?.() ?? nowIso;
    this.cached = {
      policy: nextPolicy,
      version: saved.version,
      updatedAt,
      expiresAt: Date.now() + CACHE_TTL_MS,
    };

    this.notifyListeners();

    return {
      previousPolicy: current.policy,
      policy: { ...nextPolicy },
      version: saved.version,
      updatedAt,
    };
  }

  private notifyListeners(): void {
    for (const listener of this.onPolicyChangedListeners) {
      try {
        listener();
      } catch {}
    }
  }

  private isValidYoutubeMode(mode: unknown): mode is YouTubeSourceMode {
    return mode === 'off' || mode === 'fallback_only' || mode === 'on';
  }

  private normalizePolicy(raw?: Record<string, unknown> | null): MusicSourcesPolicy {
    if (!raw || typeof raw !== 'object') {
      return { ...DEFAULT_MUSIC_SOURCES_POLICY };
    }
    return {
      vaultEnabled:
        typeof raw.vaultEnabled === 'boolean'
          ? raw.vaultEnabled
          : DEFAULT_MUSIC_SOURCES_POLICY.vaultEnabled,
      deezerEnabled:
        typeof raw.deezerEnabled === 'boolean'
          ? raw.deezerEnabled
          : DEFAULT_MUSIC_SOURCES_POLICY.deezerEnabled,
      soundcloudEnabled:
        typeof raw.soundcloudEnabled === 'boolean'
          ? raw.soundcloudEnabled
          : DEFAULT_MUSIC_SOURCES_POLICY.soundcloudEnabled,
      youtubeMode: this.isValidYoutubeMode(raw.youtubeMode)
        ? raw.youtubeMode
        : DEFAULT_MUSIC_SOURCES_POLICY.youtubeMode,
    };
  }
}
