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

import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';

interface MemoryCacheEntry<T> {
  value: T;
  expiresAt: number;
}

export function createRedisCoordinationUnavailableError(
  message = 'Playlist import coordination service is temporarily unavailable. Please try again shortly.',
): HttpException {
  return new HttpException(
    {
      code: 'REDIS_COORDINATION_UNAVAILABLE',
      message,
      retryable: true,
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

@Injectable()
export class RedisCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheService.name);
  private client: Redis | null = null;
  private isConnected = false;
  private destroyed = false;
  private readonly redisConfigured: boolean;
  private readonly memoryCache = new Map<string, MemoryCacheEntry<any>>();
  private readonly memoryZsets = new Map<string, Map<string, number>>();
  private readonly cleanupInterval: NodeJS.Timeout;

  constructor(@Optional() private readonly configService?: ConfigService) {
    const isRedisEnabled = this.configService?.get<boolean>('redis.enabled', true) ?? false;
    this.redisConfigured = Boolean(isRedisEnabled);
    const redisUrl = this.configService?.get<string>('redis.url', 'redis://localhost:6379') || 'redis://localhost:6379';

    if (isRedisEnabled) {
      try {
        const options: RedisOptions = {
          lazyConnect: true,
          connectTimeout: 3000,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          retryStrategy: (times: number) => {
            if (this.destroyed) {
              return null;
            }
            // Keep retrying across transient Redis outages/restarts with bounded exponential backoff
            // so coordination locks and playlist imports recover automatically without restarting NestJS.
            return Math.min(500 * Math.pow(2, Math.min(times - 1, 4)), 5000);
          },
        };

        this.client = new Redis(redisUrl, options);

        this.client.on('ready', () => {
          this.isConnected = true;
          this.logger.log('Connected to Redis server successfully');
        });

        this.client.on('error', (err) => {
          const wasConnected = this.isConnected;
          this.isConnected = false;
          if (wasConnected) {
            this.logger.warn(`Redis connection dropped (${err.message}). Coordination will fail closed until Redis reconnects.`);
          }
        });

        this.client.on('close', () => {
          this.isConnected = false;
        });

        this.client.on('end', () => {
          this.isConnected = false;
        });

        // Attempt non-blocking connection
        this.client.connect().catch((err) => {
          this.isConnected = false;
          this.logger.warn(`Redis unavailable at ${redisUrl} (${err.message}). Waiting for Redis reconnection.`);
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
    this.cleanupInterval.unref?.();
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

  public isRedisConfigured(): boolean {
    return this.redisConfigured;
  }

  private assertCoordinationReady(): Redis | null {
    if (!this.redisConfigured) {
      return null;
    }
    if (!this.client || !this.isConnected) {
      throw createRedisCoordinationUnavailableError();
    }
    return this.client;
  }

  private pruneMemoryZset(key: string, nowMs: number): Map<string, number> {
    let set = this.memoryZsets.get(key);
    if (!set) {
      set = new Map<string, number>();
      this.memoryZsets.set(key, set);
      return set;
    }
    for (const [member, expiresAt] of set.entries()) {
      if (expiresAt <= nowMs) {
        set.delete(member);
      }
    }
    if (set.size === 0) {
      this.memoryZsets.delete(key);
    }
    return set;
  }

  /**
   * Reads a coordination JSON record. Fails closed with 503 when Redis is configured
   * in production but unavailable or errors.
   */
  public async getCoordinationJson<T>(key: string): Promise<T | null> {
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const raw = await client.get(key);
        return raw !== null ? (JSON.parse(raw) as T) : null;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis coordination GET failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const entry = this.memoryCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.memoryCache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  /**
   * Writes a coordination JSON record. Fails closed with 503 when Redis is configured
   * in production but unavailable or errors.
   */
  public async setCoordinationJson<T>(key: string, value: T, ttlSec: number): Promise<void> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const serialized = JSON.stringify(value);
        await client.set(key, serialized, 'EX', effectiveTtl);
        return;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis coordination SET failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    this.memoryCache.set(key, {
      value,
      expiresAt: Date.now() + effectiveTtl * 1000,
    });
  }

  /**
   * Atomically sets a key only if it does not currently exist (SET NX EX).
   * Fails closed when Redis is configured in production but unavailable or errors.
   */
  public async setIfNotExists<T>(key: string, value: T, ttlSec: number): Promise<boolean> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const serialized = JSON.stringify(value);
        const res = await client.set(key, serialized, 'EX', effectiveTtl, 'NX');
        return res === 'OK';
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis setIfNotExists failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const existing = this.memoryCache.get(key);
    if (existing && now <= existing.expiresAt) {
      return false;
    }
    this.memoryCache.set(key, {
      value,
      expiresAt: now + effectiveTtl * 1000,
    });
    return true;
  }

  /**
   * Inspects the current lock token stored at `key` (`null` if missing/expired).
   * Fails closed when Redis is configured but unavailable or errors.
   */
  public async inspectLockToken(key: string): Promise<string | null> {
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const raw = await client.get(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { token?: string };
        return typeof parsed?.token === 'string' ? parsed.token : raw;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis inspectLockToken failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const existing = this.memoryCache.get(key);
    if (!existing || now > existing.expiresAt) {
      this.memoryCache.delete(key);
      return null;
    }
    const token = (existing.value as { token?: string })?.token;
    return typeof token === 'string' ? token : null;
  }

  /**
   * Atomically extends the TTL of a token-owned lock if its stored token matches.
   * Fails closed when Redis is configured but unavailable or errors.
   */
  public async refreshLock(
    key: string,
    expectedToken: string,
    ttlSec: number,
  ): Promise<boolean> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const expectedJson = JSON.stringify({ token: expectedToken });
        const res = await clientAny.eval(
          `local cur = redis.call('GET', KEYS[1])
if cur == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 0`,
          1,
          key,
          expectedJson,
          effectiveTtl,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis refreshLock failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const existing = this.memoryCache.get(key);
    if (!existing || now > existing.expiresAt) {
      this.memoryCache.delete(key);
      return false;
    }
    if ((existing.value as { token?: string })?.token !== expectedToken) {
      return false;
    }
    existing.expiresAt = now + effectiveTtl * 1000;
    return true;
  }

  /**
   * Atomically releases a lock only if it is still held by expectedToken.
   * Fails closed when Redis is configured but unavailable or errors.
   */
  public async releaseLock(key: string, expectedToken: string): Promise<boolean> {
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const expectedJson = JSON.stringify({ token: expectedToken });
        const res = await clientAny.eval(
          `local cur = redis.call('GET', KEYS[1])
if cur == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`,
          1,
          key,
          expectedJson,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis releaseLock failed for key "${key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const existing = this.memoryCache.get(key);
    if (!existing || now > existing.expiresAt) {
      this.memoryCache.delete(key);
      return false;
    }
    if ((existing.value as { token?: string })?.token === expectedToken) {
      this.memoryCache.delete(key);
      return true;
    }
    return false;
  }

  /**
   * Fenced snapshot persistence: writes `snapshotKey` ONLY if `lockKey` is currently
   * owned by `expectedToken`. Prevents stale workers from overwriting newer state.
   */
  public async saveFencedSnapshot<T>(
    lockKey: string,
    expectedToken: string,
    snapshotKey: string,
    snapshotValue: T,
    ttlSec: number,
  ): Promise<boolean> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const expectedJson = JSON.stringify({ token: expectedToken });
        const serializedSnapshot = JSON.stringify(snapshotValue);
        const res = await clientAny.eval(
          `if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', tonumber(ARGV[3]))
return 1`,
          2,
          lockKey,
          snapshotKey,
          expectedJson,
          serializedSnapshot,
          effectiveTtl,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis saveFencedSnapshot failed for "${snapshotKey}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const lockEntry = this.memoryCache.get(lockKey);
    if (!lockEntry || now > lockEntry.expiresAt) {
      this.memoryCache.delete(lockKey);
      return false;
    }
    if ((lockEntry.value as { token?: string })?.token !== expectedToken) {
      return false;
    }
    this.memoryCache.set(snapshotKey, {
      value: snapshotValue,
      expiresAt: now + effectiveTtl * 1000,
    });
    return true;
  }

  /**
   * Recovery snapshot persistence: writes `snapshotKey` ONLY if no active lock holds `lockKey`.
   */
  public async saveSnapshotIfLockMissing<T>(
    lockKey: string,
    snapshotKey: string,
    snapshotValue: T,
    ttlSec: number,
  ): Promise<boolean> {
    const effectiveTtl = Math.max(1, Math.floor(ttlSec));
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const serializedSnapshot = JSON.stringify(snapshotValue);
        const res = await clientAny.eval(
          `if redis.call('EXISTS', KEYS[1]) == 1 then
  return 0
end
redis.call('SET', KEYS[2], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1`,
          2,
          lockKey,
          snapshotKey,
          serializedSnapshot,
          effectiveTtl,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis saveSnapshotIfLockMissing failed for "${snapshotKey}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const now = Date.now();
    const lockEntry = this.memoryCache.get(lockKey);
    if (lockEntry && now <= lockEntry.expiresAt) {
      return false;
    }
    this.memoryCache.delete(lockKey);
    this.memoryCache.set(snapshotKey, {
      value: snapshotValue,
      expiresAt: now + effectiveTtl * 1000,
    });
    return true;
  }

  /**
   * Atomically acquires both global and user ZSET capacity leases with unique
   * execution member identity using Redis server TIME. Fails closed on Redis outage.
   */
  public async acquireImportCapacityLeases(params: {
    globalKey: string;
    userKey: string;
    globalMax: number;
    userMax: number;
    member: string;
    ttlSec: number;
  }): Promise<'acquired' | 'user_limit' | 'global_limit'> {
    const safeGlobalMax = Math.max(1, Math.floor(params.globalMax));
    const safeUserMax = Math.max(1, Math.floor(params.userMax));
    const ttlMs = Math.max(1000, Math.floor(params.ttlSec) * 1000);

    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const res = await clientAny.eval(
          `local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local nowStr = string.format('%.0f', nowMs)
local globalMax = tonumber(ARGV[1])
local userMax = tonumber(ARGV[2])
local ttlMs = tonumber(ARGV[3])
local member = ARGV[4]
local expStr = string.format('%.0f', nowMs + ttlMs)

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', nowStr)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', nowStr)

if redis.call('ZSCORE', KEYS[1], member) ~= false and redis.call('ZSCORE', KEYS[2], member) ~= false then
  redis.call('ZADD', KEYS[1], expStr, member)
  redis.call('ZADD', KEYS[2], expStr, member)
  redis.call('PEXPIRE', KEYS[1], ttlMs)
  redis.call('PEXPIRE', KEYS[2], ttlMs)
  return 1
end

if redis.call('ZCARD', KEYS[2]) >= userMax then
  return -1
end
if redis.call('ZCARD', KEYS[1]) >= globalMax then
  return -2
end

redis.call('ZADD', KEYS[1], expStr, member)
redis.call('ZADD', KEYS[2], expStr, member)
redis.call('PEXPIRE', KEYS[1], ttlMs)
redis.call('PEXPIRE', KEYS[2], ttlMs)
return 1`,
          2,
          params.globalKey,
          params.userKey,
          safeGlobalMax,
          safeUserMax,
          ttlMs,
          params.member,
        );
        const code = Number(res);
        if (code === 1) return 'acquired';
        if (code === -1) return 'user_limit';
        return 'global_limit';
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis acquireImportCapacityLeases failed: ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const nowMs = Date.now();
    const globalSet = this.pruneMemoryZset(params.globalKey, nowMs);
    const userSet = this.pruneMemoryZset(params.userKey, nowMs);
    const expiresAt = nowMs + ttlMs;

    if (globalSet.has(params.member) && userSet.has(params.member)) {
      globalSet.set(params.member, expiresAt);
      userSet.set(params.member, expiresAt);
      this.memoryZsets.set(params.globalKey, globalSet);
      this.memoryZsets.set(params.userKey, userSet);
      return 'acquired';
    }
    if (userSet.size >= safeUserMax) {
      return 'user_limit';
    }
    if (globalSet.size >= safeGlobalMax) {
      return 'global_limit';
    }
    globalSet.set(params.member, expiresAt);
    userSet.set(params.member, expiresAt);
    this.memoryZsets.set(params.globalKey, globalSet);
    this.memoryZsets.set(params.userKey, userSet);
    return 'acquired';
  }

  /**
   * Atomically renews both global and user ZSET capacity leases ONLY if both still
   * exist and are unexpired for `member`. Fails closed on Redis outage.
   */
  public async renewImportCapacityLeases(params: {
    globalKey: string;
    userKey: string;
    member: string;
    ttlSec: number;
  }): Promise<boolean> {
    const ttlMs = Math.max(1000, Math.floor(params.ttlSec) * 1000);
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const res = await clientAny.eval(
          `local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local nowStr = string.format('%.0f', nowMs)
local ttlMs = tonumber(ARGV[1])
local member = ARGV[2]
local expStr = string.format('%.0f', nowMs + ttlMs)

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', nowStr)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', nowStr)

if redis.call('ZSCORE', KEYS[1], member) == false or redis.call('ZSCORE', KEYS[2], member) == false then
  return 0
end

redis.call('ZADD', KEYS[1], expStr, member)
redis.call('ZADD', KEYS[2], expStr, member)
redis.call('PEXPIRE', KEYS[1], ttlMs)
redis.call('PEXPIRE', KEYS[2], ttlMs)
return 1`,
          2,
          params.globalKey,
          params.userKey,
          ttlMs,
          params.member,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis renewImportCapacityLeases failed: ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const nowMs = Date.now();
    const globalSet = this.pruneMemoryZset(params.globalKey, nowMs);
    const userSet = this.pruneMemoryZset(params.userKey, nowMs);
    if (!globalSet.has(params.member) || !userSet.has(params.member)) {
      return false;
    }
    const expiresAt = nowMs + ttlMs;
    globalSet.set(params.member, expiresAt);
    userSet.set(params.member, expiresAt);
    this.memoryZsets.set(params.globalKey, globalSet);
    this.memoryZsets.set(params.userKey, userSet);
    return true;
  }

  /**
   * Removes ONLY the exact execution `member` from both global and user ZSETs.
   * Duplicate or stale releases never affect another job's lease.
   */
  public async releaseImportCapacityLeases(params: {
    globalKey: string;
    userKey: string;
    member: string;
  }): Promise<void> {
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        await clientAny.eval(
          `redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1`,
          2,
          params.globalKey,
          params.userKey,
          params.member,
        );
        return;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis releaseImportCapacityLeases failed: ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const globalSet = this.memoryZsets.get(params.globalKey);
    if (globalSet) {
      globalSet.delete(params.member);
      if (globalSet.size === 0) this.memoryZsets.delete(params.globalKey);
    }
    const userSet = this.memoryZsets.get(params.userKey);
    if (userSet) {
      userSet.delete(params.member);
      if (userSet.size === 0) this.memoryZsets.delete(params.userKey);
    }
  }

  /**
   * Atomically acquires one distributed ZSET permit out of `maxPermits` using Redis TIME.
   */
  public async acquireZsetPermit(params: {
    key: string;
    maxPermits: number;
    member: string;
    ttlSec: number;
  }): Promise<boolean> {
    const safeMax = Math.max(1, Math.floor(params.maxPermits));
    const ttlMs = Math.max(1000, Math.floor(params.ttlSec) * 1000);
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const res = await clientAny.eval(
          `local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local nowStr = string.format('%.0f', nowMs)
local maxPermits = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local member = ARGV[3]
local expStr = string.format('%.0f', nowMs + ttlMs)

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', nowStr)
if redis.call('ZSCORE', KEYS[1], member) ~= false then
  redis.call('ZADD', KEYS[1], expStr, member)
  redis.call('PEXPIRE', KEYS[1], ttlMs)
  return 1
end
if redis.call('ZCARD', KEYS[1]) >= maxPermits then
  return 0
end
redis.call('ZADD', KEYS[1], expStr, member)
redis.call('PEXPIRE', KEYS[1], ttlMs)
return 1`,
          1,
          params.key,
          safeMax,
          ttlMs,
          params.member,
        );
        return Number(res) === 1;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis acquireZsetPermit failed for key "${params.key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const nowMs = Date.now();
    const zset = this.pruneMemoryZset(params.key, nowMs);
    const expiresAt = nowMs + ttlMs;
    if (zset.has(params.member)) {
      zset.set(params.member, expiresAt);
      this.memoryZsets.set(params.key, zset);
      return true;
    }
    if (zset.size >= safeMax) {
      return false;
    }
    zset.set(params.member, expiresAt);
    this.memoryZsets.set(params.key, zset);
    return true;
  }

  /**
   * Batch-renews owned ZSET permit tokens during active heartbeat.
   * Returns count of permits still owned & renewed.
   */
  public async renewZsetPermits(params: {
    key: string;
    members: string[];
    ttlSec: number;
  }): Promise<number> {
    if (params.members.length === 0) return 0;
    const ttlMs = Math.max(1000, Math.floor(params.ttlSec) * 1000);
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        const clientAny = client as unknown as {
          eval?: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<number>;
        };
        if (typeof clientAny.eval !== 'function') {
          throw new Error('Redis client does not support Lua eval');
        }
        const res = await clientAny.eval(
          `local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local nowStr = string.format('%.0f', nowMs)
local ttlMs = tonumber(ARGV[1])
local expStr = string.format('%.0f', nowMs + ttlMs)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', nowStr)
local renewed = 0
for i = 2, #ARGV do
  if redis.call('ZSCORE', KEYS[1], ARGV[i]) ~= false then
    redis.call('ZADD', KEYS[1], expStr, ARGV[i])
    renewed = renewed + 1
  end
end
if renewed > 0 then
  redis.call('PEXPIRE', KEYS[1], ttlMs)
end
return renewed`,
          1,
          params.key,
          ttlMs,
          ...params.members,
        );
        return Number(res) || 0;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis renewZsetPermits failed for key "${params.key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const nowMs = Date.now();
    const zset = this.pruneMemoryZset(params.key, nowMs);
    const expiresAt = nowMs + ttlMs;
    let renewed = 0;
    for (const member of params.members) {
      if (zset.has(member)) {
        zset.set(member, expiresAt);
        renewed += 1;
      }
    }
    if (zset.size > 0) {
      this.memoryZsets.set(params.key, zset);
    }
    return renewed;
  }

  /**
   * Releases a single owned ZSET permit member. Safe on duplicate/expired releases.
   */
  public async releaseZsetPermit(params: { key: string; member: string }): Promise<void> {
    const client = this.assertCoordinationReady();
    if (client) {
      try {
        await client.zrem(params.key, params.member);
        return;
      } catch (err: unknown) {
        if (err instanceof HttpException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redis releaseZsetPermit failed for key "${params.key}": ${msg}`);
        throw createRedisCoordinationUnavailableError();
      }
    }

    const zset = this.memoryZsets.get(params.key);
    if (zset) {
      zset.delete(params.member);
      if (zset.size === 0) this.memoryZsets.delete(params.key);
    }
  }

  private sweepExpiredMemoryCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.memoryCache.entries()) {
      if (now > entry.expiresAt) {
        this.memoryCache.delete(key);
      }
    }
    for (const key of Array.from(this.memoryZsets.keys())) {
      this.pruneMemoryZset(key, now);
    }
  }

  public async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    clearInterval(this.cleanupInterval);
    this.memoryCache.clear();
    this.memoryZsets.clear();
    if (this.client) {
      const client = this.client;
      this.client = null;
      this.isConnected = false;
      try {
        if (client.status === 'ready' || client.status === 'connect') {
          await client.quit();
        } else {
          client.disconnect();
        }
      } catch {
        client.disconnect();
      }
    }
  }
}
