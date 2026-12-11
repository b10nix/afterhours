import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from './redis-cache.service';

describe('RedisCacheService', () => {
  let service: RedisCacheService;
  let configService: ConfigService;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'redis.enabled') return false; // In-memory mode for unit tests
        if (key === 'redis.url') return 'redis://localhost:6379';
        return defaultValue;
      }),
    } as unknown as ConfigService;

    service = new RedisCacheService(configService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('should operate in in-memory mode when Redis is disabled', () => {
    expect(service.isUsingRedis()).toBe(false);
  });

  it('should store, retrieve, and delete items in cache', async () => {
    const key = 'test:key';
    const data = { id: '123', title: 'Test Song' };

    await service.set(key, data, 10);
    const cached = await service.get<typeof data>(key);
    expect(cached).toEqual(data);

    await service.del(key);
    const afterDel = await service.get(key);
    expect(afterDel).toBeNull();
  });

  it('should return null for expired cache items', async () => {
    const key = 'test:expired';
    const data = { hello: 'world' };

    // Set TTL of 1 second
    await service.set(key, data, 1);

    // Mock Date.now to 2 seconds later
    const realNow = Date.now;
    try {
      Date.now = jest.fn(() => realNow() + 2000);
      const cached = await service.get(key);
      expect(cached).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it('should generate standardized keys', () => {
    expect(RedisCacheService.getSearchKey('youtube', '  Chill Beats  ', 20)).toBe(
      'youtube:search:chill beats:20',
    );
    expect(RedisCacheService.getMetadataKey('youtube', 'dQw4w9WgXcQ')).toBe(
      'youtube:meta:dQw4w9WgXcQ',
    );
    expect(RedisCacheService.getStreamKey('youtube', 'dQw4w9WgXcQ')).toBe(
      'youtube:stream:dQw4w9WgXcQ',
    );
  });

  describe('Fail-Closed Distributed Coordination & ZSET Leases', () => {
    function buildRedisConfiguredService(mockClient?: any) {
      const cfg = {
        get: jest.fn((key: string, defaultValue?: any) => {
          if (key === 'redis.enabled') return true;
          if (key === 'redis.url') return 'redis://127.0.0.1:6379';
          return defaultValue;
        }),
      } as unknown as ConfigService;

      const svc = new RedisCacheService(cfg);
      try {
        (svc as any).client?.disconnect?.();
      } catch {
        // Ignore teardown of initial loopback client in offline unit tests
      }
      if (mockClient) {
        (svc as any).client = mockClient;
        (svc as any).isConnected = true;
      } else {
        (svc as any).client = null;
        (svc as any).isConnected = false;
      }
      return svc;
    }

    it('fails closed with 503 REDIS_COORDINATION_UNAVAILABLE when Redis is configured but disconnected or errors', async () => {
      const disconnectedSvc = buildRedisConfiguredService();

      await expect(disconnectedSvc.setIfNotExists('playlist_import:job_lock:j1', { token: 't1' }, 30)).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({ code: 'REDIS_COORDINATION_UNAVAILABLE' }),
      });
      await expect(
        disconnectedSvc.acquireImportCapacityLeases({
          globalKey: 'playlist_import:slots:global',
          userKey: 'playlist_import:slots:user:u1',
          globalMax: 2,
          userMax: 1,
          member: 'j1:e1',
          ttlSec: 60,
        }),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        disconnectedSvc.acquireZsetPermit({
          key: 'playlist_import:match_permits:global',
          maxPermits: 3,
          member: 'p1',
          ttlSec: 30,
        }),
      ).rejects.toMatchObject({ status: 503 });

      // Ordinary non-coordination cache still falls back gracefully
      await disconnectedSvc.set('search:cache:k1', { ok: true }, 10);
      expect(await disconnectedSvc.get('search:cache:k1')).toEqual({ ok: true });
      await disconnectedSvc.onModuleDestroy();

      // Command / Lua failure also fails closed
      const failingClient = {
        get: jest.fn().mockRejectedValue(new Error('READONLY You cannot write against a read only replica')),
        set: jest.fn().mockRejectedValue(new Error('ETIMEDOUT')),
        eval: jest.fn().mockRejectedValue(new Error('ERR Error running script')),
        zrem: jest.fn().mockRejectedValue(new Error('Connection is closed')),
        quit: jest.fn().mockResolvedValue('OK'),
        disconnect: jest.fn(),
      };
      const errorSvc = buildRedisConfiguredService(failingClient);
      await expect(errorSvc.inspectLockToken('k')).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({ code: 'REDIS_COORDINATION_UNAVAILABLE' }),
      });
      await expect(errorSvc.refreshLock('k', 'tok', 60)).rejects.toMatchObject({ status: 503 });
      await expect(errorSvc.releaseZsetPermit({ key: 'k', member: 'm' })).rejects.toMatchObject({
        status: 503,
      });
      await errorSvc.onModuleDestroy();
    });

    it('invokes atomic ioredis Lua scripts with expected keys/arguments for locks, ZSET leases, fenced writes, and permits', async () => {
      const store = new Map<string, string>();
      const evalCalls: Array<{ script: string; numKeys: number; args: any[] }> = [];
      const mockClient = {
        get: jest.fn(async (k: string) => store.get(k) ?? null),
        set: jest.fn(async (k: string, v: string, _ex?: string, _ttl?: number, nx?: string) => {
          if (nx === 'NX' && store.has(k)) return null;
          store.set(k, v);
          return 'OK';
        }),
        eval: jest.fn(async (script: string, numKeys: number, ...args: any[]) => {
          evalCalls.push({ script, numKeys, args });
          if (script.includes('ZCARD') && numKeys === 2) {
            return 1; // acquired
          }
          if (script.includes("redis.call('GET', KEYS[1]) ~= ARGV[1]")) {
            const lockVal = store.get(args[0]);
            if (lockVal !== args[2]) return 0;
            store.set(args[1], args[3]);
            return 1;
          }
          return 1;
        }),
        zrem: jest.fn().mockResolvedValue(1),
        quit: jest.fn().mockResolvedValue('OK'),
        disconnect: jest.fn(),
      };

      const svc = buildRedisConfiguredService(mockClient);
      expect(await svc.setIfNotExists('lock:j1', { token: 'tok-1' }, 60)).toBe(true);
      expect(await svc.setIfNotExists('lock:j1', { token: 'tok-2' }, 60)).toBe(false);

      // Fenced write rejects stale token, accepts owner token
      expect(
        await svc.saveFencedSnapshot('lock:j1', 'stale-tok', 'snap:j1', { stage: 'failed' }, 60),
      ).toBe(false);
      expect(
        await svc.saveFencedSnapshot('lock:j1', 'tok-1', 'snap:j1', { stage: 'completed' }, 60),
      ).toBe(true);

      await svc.acquireImportCapacityLeases({
        globalKey: 'playlist_import:slots:global',
        userKey: 'playlist_import:slots:user:u1',
        globalMax: 2,
        userMax: 1,
        member: 'j1:exec1',
        ttlSec: 180,
      });
      expect(evalCalls.some((c) => c.script.includes("redis.call('TIME')") && c.numKeys === 2)).toBe(
        true,
      );
      await svc.onModuleDestroy();
    });

    it('enforces atomic ZSET slot leases, duplicate acquire/release, stale worker immunity, and expired crash cleanup in memory mode', async () => {
      const realNow = Date.now;
      let fakeNow = 1_000_000;
      Date.now = jest.fn(() => fakeNow);

      try {
        // Atomic global+user acquisition prevents partial global leak
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u1',
            globalMax: 2,
            userMax: 1,
            member: 'jobA:exec1',
            ttlSec: 60,
          }),
        ).toBe('acquired');

        // Duplicate acquire by same execution attempt refreshes cleanly
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u1',
            globalMax: 2,
            userMax: 1,
            member: 'jobA:exec1',
            ttlSec: 60,
          }),
        ).toBe('acquired');

        // User 1 blocked by per-user limit (1), global count remains 1 (not leaked!)
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u1',
            globalMax: 2,
            userMax: 1,
            member: 'jobB:exec1',
            ttlSec: 60,
          }),
        ).toBe('user_limit');

        // User 2 acquires 2nd global slot
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u2',
            globalMax: 2,
            userMax: 1,
            member: 'jobC:exec1',
            ttlSec: 60,
          }),
        ).toBe('acquired');

        // User 3 hits global limit (2)
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u3',
            globalMax: 2,
            userMax: 1,
            member: 'jobD:exec1',
            ttlSec: 60,
          }),
        ).toBe('global_limit');

        // Old worker releasing stale execution token cannot remove new execution token
        await service.releaseImportCapacityLeases({ globalKey: 'g', userKey: 'u2', member: 'jobC:OLD_STALE' });
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u3',
            globalMax: 2,
            userMax: 1,
            member: 'jobD:exec1',
            ttlSec: 60,
          }),
        ).toBe('global_limit');

        // Renew extends jobA past initial 60s, while crashed jobC expires at +61s
        fakeNow += 40_000;
        expect(
          await service.renewImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u1',
            member: 'jobA:exec1',
            ttlSec: 60,
          }),
        ).toBe(true);

        fakeNow += 25_000; // now = 1,065,000 -> jobC (exp 1,060,000) crashed/expired; jobA (exp 1,100,000) still alive
        expect(
          await service.acquireImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u3',
            globalMax: 2,
            userMax: 1,
            member: 'jobD:exec1',
            ttlSec: 60,
          }),
        ).toBe('acquired');

        // Duplicate release is idempotent and does not affect remaining valid leases
        await service.releaseImportCapacityLeases({ globalKey: 'g', userKey: 'u3', member: 'jobD:exec1' });
        await service.releaseImportCapacityLeases({ globalKey: 'g', userKey: 'u3', member: 'jobD:exec1' });
        expect(
          await service.renewImportCapacityLeases({
            globalKey: 'g',
            userKey: 'u1',
            member: 'jobA:exec1',
            ttlSec: 60,
          }),
        ).toBe(true);
      } finally {
        Date.now = realNow;
      }
    });
  });
});
