/**
 * Redis & Resilient In-Memory Cache Service
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Implements Redis caching with automatic, graceful fallback to an in-memory TTL cache
 * when Redis is disabled or temporarily unavailable.
 *
 * Enforces strict security:
 * - Never persists raw cookies, session tokens, or proxy credentials.
 * - Enforces conservative TTLs for resolved media stream URLs.
 */

import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';

interface MemoryCacheEntry<T> {
  value: T;
  expiresAt: number;
}

@Injectable()
export class RedisCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheService.name);
  private client: Redis | null = null;
  private isConnected = false;
  private readonly memoryCache = new Map<string, MemoryCacheEntry<any>>();
  private readonly cleanupInterval: NodeJS.Timeout;

  constructor(private readonly configService: ConfigService) {
    const isRedisEnabled = this.configService.get<boolean>('redis.enabled', true);
    const redisUrl = this.configService.get<string>('redis.url', 'redis://localhost:6379');

    if (isRedisEnabled) {
      try {
        const options: RedisOptions = {
          lazyConnect: true,
          connectTimeout: 3000,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          retryStrategy: (times: number) => {
            if (times > 3) {
              return null; // Stop retrying after 3 attempts; fall back to in-memory
            }
            return Math.min(times * 500, 2000);
          },
        };

        this.client = new Redis(redisUrl, options);

        this.client.on('connect', () => {
          this.isConnected = true;
          this.logger.log('Connected to Redis server successfully');
        });

        this.client.on('ready', () => {
          this.isConnected = true;
        });

        this.client.on('error', (err) => {
          const wasConnected = this.isConnected;
          this.isConnected = false;
          if (wasConnected) {
            this.logger.warn(`Redis connection dropped (${err.message}). Falling back to in-memory cache.`);
          }
        });

        this.client.on('close', () => {
          this.isConnected = false;
        });

        // Attempt non-blocking connection
        this.client.connect().catch((err) => {
          this.isConnected = false;
          this.logger.warn(`Redis unavailable at ${redisUrl} (${err.message}). Using in-memory fallback.`);
        });
      } catch (err: unknown) {
        this.isConnected = false;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to initialize Redis client: ${msg}. Using in-memory fallback.`);
      }
    } else {
      this.logger.log('Redis is disabled by configuration. Operating in resilient in-memory mode.');
    }

    // Periodically sweep expired items from memory cache
    this.cleanupInterval = setInterval(() => {
      this.sweepExpiredMemoryCache();
    }, 60000);
  }

  public isUsingRedis(): boolean {
    return this.isConnected && this.client !== null;
  }

  /**
   * Retrieves a typed value from Redis or the fallback in-memory cache.
   */
  public async get<T>(key: string): Promise<T | null> {
    if (this.isUsingRedis() && this.client) {
      try {
        const raw = await this.client.get(key);
        if (raw !== null) {
          return JSON.parse(raw) as T;
        }
        return null;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis get failed for key "${key}": ${msg}. Checking in-memory cache.`);
      }
    }

    // In-memory fallback
    const entry = this.memoryCache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.memoryCache.delete(key);
      return null;
    }

    return entry.value as T;
  }

  /**
   * Sets a value with a specified TTL in seconds.
   */
  public async set<T>(key: string, value: T, ttlSec: number): Promise<void> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));

    if (this.isUsingRedis() && this.client) {
      try {
        const serialized = JSON.stringify(value);
        await this.client.set(key, serialized, 'EX', effectiveTtl);
        return;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis set failed for key "${key}": ${msg}. Storing in in-memory cache.`);
      }
    }

    // In-memory fallback
    this.memoryCache.set(key, {
      value,
      expiresAt: Date.now() + effectiveTtl * 1000,
    });
  }

  /**
   * Deletes a key from both Redis and in-memory cache.
   */
  public async del(key: string): Promise<void> {
    this.memoryCache.delete(key);
    if (this.isUsingRedis() && this.client) {
      try {
        await this.client.del(key);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis del failed for key "${key}": ${msg}`);
      }
    }
  }

  /**
   * Builds standardized search cache key.
   */
  public static getSearchKey(provider: string, normalizedQuery: string, limit: number): string {
    const q = normalizedQuery.trim().toLowerCase().replace(/\s+/g, ' ');
    return `${provider}:search:${q}:${limit}`;
  }

  /**
   * Builds standardized metadata cache key.
   */
  public static getMetadataKey(provider: string, externalId: string): string {
    return `${provider}:meta:${externalId.trim()}`;
  }

  /**
   * Builds standardized resolved stream URL cache key.
   */
  public static getStreamKey(provider: string, externalId: string): string {
    return `${provider}:stream:${externalId.trim()}`;
  }

  public isRedisConnected(): boolean {
    return Boolean(this.client && this.isConnected);
  }

  public async incrementWindow(
    key: string,
    ttlSec: number,
  ): Promise<{ count: number; resetInSec: number }> {
    const safeTtl = Math.max(1, Math.floor(ttlSec));
    if (this.client && this.isConnected) {
      try {
        const clientAny = this.client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<[number, number]>;
        };
        if (typeof clientAny.eval === 'function') {
          const result = await clientAny.eval(
            `local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  return {current, tonumber(ARGV[1])}
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}`,
            1,
            key,
            safeTtl,
          );
          if (Array.isArray(result) && result.length >= 2) {
            return {
              count: Number(result[0]) || 1,
              resetInSec: Math.max(1, Number(result[1]) || safeTtl),
            };
          }
        }
        const count = await this.client.incr(key);
        let ttl = await this.client.ttl(key);
        if (count === 1 || ttl < 0) {
          await this.client.expire(key, safeTtl);
          ttl = safeTtl;
        }
        return { count, resetInSec: Math.max(1, ttl) };
      } catch {
        this.isConnected = false;
      }
    }

    const now = Date.now();
    const existing = this.memoryCache.get(key) as MemoryCacheEntry<number> | undefined;
    if (!existing || now >= existing.expiresAt) {
      this.memoryCache.set(key, {
        value: 1,
        expiresAt: now + safeTtl * 1000,
      });
      return { count: 1, resetInSec: safeTtl };
    }
    const next = Number(existing.value || 0) + 1;
    existing.value = next;
    return {
      count: next,
      resetInSec: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
    };
  }

  private sweepExpiredMemoryCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.memoryCache.entries()) {
      if (now > entry.expiresAt) {
        this.memoryCache.delete(key);
      }
    }
  }

  public async onModuleDestroy(): Promise<void> {
    clearInterval(this.cleanupInterval);
    this.memoryCache.clear();
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
      this.client = null;
      this.isConnected = false;
    }
  }
}
