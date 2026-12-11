/**
 * Isolated Real Redis (ioredis + Redis 7 Lua) Coordination Integration Harness
 *
 * Exercises RedisCacheService distributed locks, fenced snapshot persistence,
 * ZSET multi-constraint capacity leases (global=2, user=1), global matching permits (<=3),
 * TTL expiration crash recovery, and fail-closed outage behavior against a real Redis server.
 *
 * SAFETY: Refuses to run against non-local URLs unless ALLOW_REMOTE_TEST_REDIS=1 is explicitly set,
 * and cleans up its isolated test prefix keys upon exit.
 *
 * Usage (with isolated test Redis):
 *   $env:TEST_REDIS_URL="redis://127.0.0.1:6379"
 *   npx ts-node test/redis-coordination.integration.ts
 */

import * as assert from 'assert';
import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from '../src/providers/cache/redis-cache.service';

async function waitForRedisReady(svc: RedisCacheService, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (svc.isUsingRedis()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for RedisCacheService to connect to isolated test Redis.');
}

async function run(): Promise<void> {
  const redisUrl = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
  const parsed = new URL(redisUrl);
  const isLocal =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '::1';
  if (!isLocal && process.env.ALLOW_REMOTE_TEST_REDIS !== '1') {
    throw new Error(`Refusing to run against non-local Redis host "${parsed.hostname}".`);
  }

  const makeConfig = () =>
    ({
      get: (key: string, defaultVal?: unknown) => {
        if (key === 'redis.enabled') return true;
        if (key === 'redis.url') return redisUrl;
        return defaultVal;
      },
    }) as unknown as ConfigService;

  const clientA = new RedisCacheService(makeConfig());
  const clientB = new RedisCacheService(makeConfig());

  const runPrefix = `test_it:${Date.now()}`;
  const lockKey = `${runPrefix}:lock:job1`;
  const snapKey = `${runPrefix}:job:job1`;
  const globalSlotKey = `${runPrefix}:slots:global`;
  const userSlotKey1 = `${runPrefix}:slots:user:u1`;
  const userSlotKey2 = `${runPrefix}:slots:user:u2`;
  const userSlotKey3 = `${runPrefix}:slots:user:u3`;
  const permitKey = `${runPrefix}:match_permits:global`;

  try {
    await waitForRedisReady(clientA);
    await waitForRedisReady(clientB);

    // 1. Atomic lock ownership, fenced snapshot, and lock-missing recovery guard
    assert.strictEqual(await clientA.setIfNotExists(lockKey, { token: 'tokA' }, 5), true);
    assert.strictEqual(await clientB.setIfNotExists(lockKey, { token: 'tokB' }, 5), false);
    assert.strictEqual(await clientB.refreshLock(lockKey, 'tokB', 10), false);
    assert.strictEqual(await clientA.refreshLock(lockKey, 'tokA', 10), true);
    assert.strictEqual(
      await clientB.saveFencedSnapshot(lockKey, 'tokB', snapKey, { stage: 'stale' }, 30),
      false,
    );
    assert.strictEqual(
      await clientA.saveFencedSnapshot(lockKey, 'tokA', snapKey, { stage: 'completed' }, 30),
      true,
    );
    assert.strictEqual(
      await clientB.saveSnapshotIfLockMissing(lockKey, snapKey, { stage: 'failed' }, 30),
      false,
    );
    assert.strictEqual(await clientB.releaseLock(lockKey, 'tokB'), false);
    assert.strictEqual(await clientA.releaseLock(lockKey, 'tokA'), true);

    // 2. Atomic ZSET multi-constraint capacity leases across clientA & clientB + crash TTL expiry
    assert.strictEqual(
      await clientA.acquireImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey1,
        globalMax: 2,
        userMax: 1,
        member: 'job1:exec1',
        ttlSec: 2,
      }),
      'acquired',
    );
    assert.strictEqual(
      await clientB.acquireImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey1,
        globalMax: 2,
        userMax: 1,
        member: 'job2:exec1',
        ttlSec: 2,
      }),
      'user_limit',
    );
    assert.strictEqual(
      await clientB.acquireImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey2,
        globalMax: 2,
        userMax: 1,
        member: 'job3:exec1',
        ttlSec: 1,
      }),
      'acquired',
    );
    assert.strictEqual(
      await clientA.acquireImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey3,
        globalMax: 2,
        userMax: 1,
        member: 'job4:exec1',
        ttlSec: 2,
      }),
      'global_limit',
    );

    // Wait >1.1s for job3 (1s TTL) crash expiry while renewing job1
    assert.strictEqual(
      await clientA.renewImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey1,
        member: 'job1:exec1',
        ttlSec: 5,
      }),
      true,
    );
    await new Promise((r) => setTimeout(r, 1150));

    assert.strictEqual(
      await clientB.acquireImportCapacityLeases({
        globalKey: globalSlotKey,
        userKey: userSlotKey3,
        globalMax: 2,
        userMax: 1,
        member: 'job4:exec1',
        ttlSec: 5,
      }),
      'acquired',
    );

    // 3. Distributed global ZSET permit ceiling <= 3 across clientA and clientB
    const permitResults = await Promise.all([
      clientA.acquireZsetPermit({ key: permitKey, maxPermits: 3, member: 'p1', ttlSec: 5 }),
      clientB.acquireZsetPermit({ key: permitKey, maxPermits: 3, member: 'p2', ttlSec: 5 }),
      clientA.acquireZsetPermit({ key: permitKey, maxPermits: 3, member: 'p3', ttlSec: 5 }),
      clientB.acquireZsetPermit({ key: permitKey, maxPermits: 3, member: 'p4', ttlSec: 5 }),
      clientA.acquireZsetPermit({ key: permitKey, maxPermits: 3, member: 'p5', ttlSec: 5 }),
    ]);
    assert.strictEqual(permitResults.filter(Boolean).length, 3);
    assert.strictEqual(
      await clientA.renewZsetPermits({
        key: permitKey,
        members: ['p1', 'p2', 'p3', 'p4', 'p5'],
        ttlSec: 5,
      }),
      3,
    );

    // Clean up test keys before testing fail-closed disconnect
    await clientA.del(lockKey);
    await clientA.del(snapKey);
    await clientA.del(globalSlotKey);
    await clientA.del(userSlotKey1);
    await clientA.del(userSlotKey2);
    await clientA.del(userSlotKey3);
    await clientA.del(permitKey);

    // 4. Fail-closed verification on disconnected Redis
    await clientB.onModuleDestroy();
    let sawFailClosed = false;
    try {
      await clientB.setIfNotExists(lockKey, { token: 'x' }, 5);
    } catch (err: any) {
      sawFailClosed = err?.status === 503 && err?.response?.code === 'REDIS_COORDINATION_UNAVAILABLE';
    }
    assert.strictEqual(sawFailClosed, true);

    console.log('Real Redis (ioredis + Lua) integration checks PASSED.');
  } finally {
    await clientA.onModuleDestroy();
    await clientB.onModuleDestroy();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
