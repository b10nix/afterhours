import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from '../../providers/cache/redis-cache.service';

export type RateLimitCategory =
  | 'auth'
  | 'admin_auth'
  | 'search'
  | 'playback_init'
  | 'room_join'
  | 'playlist_import'
  | 'storage_migration'
  | 'upload'
  | 'default';

export interface RateLimitRule {
  limit: number;
  windowSec: number;
}

export interface RateLimitPolicyConfig {
  enabled: boolean;
  rules: Record<RateLimitCategory, RateLimitRule>;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  category: RateLimitCategory;
  limit: number;
  remaining: number;
  resetInSec: number;
}

export const DEFAULT_RATE_LIMIT_POLICY: RateLimitPolicyConfig = {
  enabled: true,
  rules: {
    auth: { limit: 20, windowSec: 60 },
    admin_auth: { limit: 10, windowSec: 60 },
    search: { limit: 60, windowSec: 60 },
    playback_init: { limit: 45, windowSec: 60 },
    room_join: { limit: 30, windowSec: 60 },
    playlist_import: { limit: 6, windowSec: 60 },
    storage_migration: { limit: 12, windowSec: 60 },
    upload: { limit: 15, windowSec: 60 },
    default: { limit: 240, windowSec: 60 },
  },
};

@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);
  private policy: RateLimitPolicyConfig;
  private readonly localCounters = new Map<string, { count: number; expiresAt: number }>();

  constructor(
    @Optional() private readonly redisCache?: RedisCacheService,
    @Optional() private readonly configService?: ConfigService,
  ) {
    const enabledEnv = this.configService?.get<string>('RATE_LIMIT_ENABLED');
    this.policy = {
      enabled: enabledEnv === undefined ? true : enabledEnv !== 'false',
      rules: {
        auth: { ...DEFAULT_RATE_LIMIT_POLICY.rules.auth },
        admin_auth: { ...DEFAULT_RATE_LIMIT_POLICY.rules.admin_auth },
        search: { ...DEFAULT_RATE_LIMIT_POLICY.rules.search },
        playback_init: { ...DEFAULT_RATE_LIMIT_POLICY.rules.playback_init },
        room_join: { ...DEFAULT_RATE_LIMIT_POLICY.rules.room_join },
        playlist_import: { ...DEFAULT_RATE_LIMIT_POLICY.rules.playlist_import },
        storage_migration: { ...DEFAULT_RATE_LIMIT_POLICY.rules.storage_migration },
        upload: { ...DEFAULT_RATE_LIMIT_POLICY.rules.upload },
        default: { ...DEFAULT_RATE_LIMIT_POLICY.rules.default },
      },
    };
  }

  public getPolicy(): RateLimitPolicyConfig {
    return {
      enabled: this.policy.enabled,
      rules: { ...this.policy.rules },
    };
  }

  public updatePolicy(partial: {
    enabled?: boolean;
    rules?: Partial<Record<RateLimitCategory, Partial<RateLimitRule>>>;
  }): RateLimitPolicyConfig {
    if (typeof partial.enabled === 'boolean') {
      this.policy.enabled = partial.enabled;
    }
    if (partial.rules) {
      for (const [cat, rule] of Object.entries(partial.rules) as Array<
        [RateLimitCategory, Partial<RateLimitRule> | undefined]
      >) {
        if (!rule || !this.policy.rules[cat]) continue;
        if (typeof rule.limit === 'number' && rule.limit >= 1 && rule.limit <= 10_000) {
          this.policy.rules[cat].limit = Math.floor(rule.limit);
        }
        if (typeof rule.windowSec === 'number' && rule.windowSec >= 1 && rule.windowSec <= 3600) {
          this.policy.rules[cat].windowSec = Math.floor(rule.windowSec);
        }
      }
    }
    return this.getPolicy();
  }

  public classifyRoute(method: string, urlPath: string): RateLimitCategory | null {
    const m = (method || 'GET').toUpperCase();
    const p = (urlPath || '').split('?')[0].toLowerCase();

    // Never throttle health probes or WebSocket upgrade paths
    if (p.startsWith('/api/health') || p.startsWith('/ws')) {
      return null;
    }

    if (p.startsWith('/api/admin/auth/login') || p.startsWith('/api/admin/auth/bootstrap')) {
      return 'admin_auth';
    }
    if (p.startsWith('/api/auth/')) {
      return 'auth';
    }
    if (
      p === '/api/search' ||
      p.startsWith('/api/artists/search') ||
      p.startsWith('/api/albums/search')
    ) {
      return 'search';
    }
    if (m === 'POST' && p.includes('/playback/play')) {
      return 'playback_init';
    }
    if (m === 'POST' && (p === '/api/rooms/join' || /^\/api\/rooms\/[^/]+\/join$/.test(p))) {
      return 'room_join';
    }
    if (
      m === 'POST' &&
      (p === '/api/playlists/import/url' || /^\/api\/playlists\/import\/jobs\/[^/]+\/retry$/.test(p))
    ) {
      return 'playlist_import';
    }
    if (m === 'POST' && p.startsWith('/api/admin/storage/migrations')) {
      return 'storage_migration';
    }
    if (m === 'POST' && (p.includes('/upload') || p.startsWith('/api/vault/import'))) {
      return 'upload';
    }

    return 'default';
  }

  public async consume(
    category: RateLimitCategory,
    subjectKey: string,
  ): Promise<RateLimitCheckResult> {
    const rule = this.policy.rules[category] || this.policy.rules.default;
    if (!this.policy.enabled) {
      return {
        allowed: true,
        category,
        limit: rule.limit,
        remaining: rule.limit,
        resetInSec: rule.windowSec,
      };
    }

    const bucketKey = `rl:${category}:${subjectKey}`;
    try {
      let count: number;
      let resetInSec: number;

      if (this.redisCache && typeof this.redisCache.incrementWindow === 'function') {
        const res = await this.redisCache.incrementWindow(bucketKey, rule.windowSec);
        count = res.count;
        resetInSec = res.resetInSec;
      } else {
        const now = Date.now();
        const existing = this.localCounters.get(bucketKey);
        if (!existing || now >= existing.expiresAt) {
          count = 1;
          resetInSec = rule.windowSec;
          this.localCounters.set(bucketKey, {
            count: 1,
            expiresAt: now + rule.windowSec * 1000,
          });
        } else {
          existing.count += 1;
          count = existing.count;
          resetInSec = Math.max(1, Math.ceil((existing.expiresAt - now) / 1000));
        }
      }

      const remaining = Math.max(0, rule.limit - count);
      return {
        allowed: count <= rule.limit,
        category,
        limit: rule.limit,
        remaining,
        resetInSec,
      };
    } catch (err: unknown) {
      // Fail open on unexpected store failure so Redis outages never break app functionality
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Rate limiter fallback open (${category}): ${msg}`);
      return {
        allowed: true,
        category,
        limit: rule.limit,
        remaining: rule.limit,
        resetInSec: rule.windowSec,
      };
    }
  }
}
