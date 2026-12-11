import assert from 'node:assert/strict';
import { ChildProcess, execFileSync, fork } from 'node:child_process';
import crypto from 'node:crypto';
import { HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { RedisCacheService } from '../src/providers/cache/redis-cache.service';

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6399';
const CONTAINER_NAME = process.env.TEST_REDIS_CONTAINER || 'afterhours-final-redis-test';

function assertLocalTestRedis(urlStr: string): void {
  const parsed = new URL(urlStr);
  const host = parsed.hostname.toLowerCase();
  assert(
    host === '127.0.0.1' || host === 'localhost' || host === '::1',
    `Refusing non-loopback Redis URL: ${urlStr}`,
  );
  if (!process.env.ALLOW_NONSTANDARD_TEST_REDIS_PORT && parsed.port !== '6399') {
    throw new Error(`Refusing unexpected Redis port (${parsed.port}); expected isolated container on 6399`);
  }
}

function createService(urlStr = REDIS_URL): RedisCacheService {
  const config = new ConfigService({
    redis: {
      enabled: true,
      url: urlStr,
      keyPrefix: 'ah:sec2:',
    },
  });
  return new RedisCacheService(config);
}

async function waitForReady(svc: RedisCacheService, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (svc.isUsingRedis()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return svc.isUsingRedis();
}

function assert503RedisUnavailable(err: unknown, context: string): void {
  if (!(err instanceof HttpException)) {
    throw new AssertionErrorLike(`${context}: expected HttpException, got ${String(err)}`);
  }
  assert.equal(err.getStatus(), HttpStatus.SERVICE_UNAVAILABLE, `${context}: expected 503`);
  const resp = err.getResponse() as { code?: string };
  assert.equal(
    resp?.code,
    'REDIS_COORDINATION_UNAVAILABLE',
    `${context}: expected REDIS_COORDINATION_UNAVAILABLE, got ${JSON.stringify(resp)}`,
  );
}

class AssertionErrorLike extends Error {}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function runChildWorker(): Promise<void> {
  const mode = process.env.WORKER_MODE;
  const workerId = process.env.WORKER_ID || String(process.pid);
  const svc = createService(REDIS_URL);
  const ready = await waitForReady(svc);
  if (!ready) {
    process.send?.({ type: 'error', workerId, message: 'Redis failed to connect in worker' });
    process.exit(2);
  }
  const rawRedis = new Redis(REDIS_URL);

  try {
    if (mode === 'lock-race') {
      const key = process.env.RACE_KEY!;
      await new Promise<void>((resolve) => {
        process.once('message', (m: { go?: boolean }) => {
          if (m?.go) resolve();
        });
        process.send?.({ type: 'ready', workerId });
      });
      const acquired = await svc.setIfNotExists(key, { token: workerId }, 5);
      process.send?.({ type: 'result', workerId, acquired });
    } else if (mode === 'capacity-race') {
      const globalKey = process.env.GLOBAL_KEY!;
      const userKey = process.env.USER_KEY!;
      const member = `member-${workerId}`;
      await new Promise<void>((resolve) => {
        process.once('message', (m: { go?: boolean }) => {
          if (m?.go) resolve();
        });
        process.send?.({ type: 'ready', workerId });
      });
      const outcome = await svc.acquireImportCapacityLeases({
        globalKey,
        userKey,
        globalMax: 2,
        userMax: 1,
        member,
        ttlSec: 10,
      });
      process.send?.({ type: 'result', workerId, outcome });
      if (outcome === 'acquired') {
        await sleep(300);
        await svc.releaseImportCapacityLeases({ globalKey, userKey, member });
      }
    } else if (mode === 'semaphore-race') {
      const semKey = process.env.SEM_KEY!;
      const activeKey = process.env.ACTIVE_KEY!;
      const peakKey = process.env.PEAK_KEY!;
      const waves = Number(process.env.WAVES || '4');
      await new Promise<void>((resolve) => {
        process.once('message', (m: { go?: boolean }) => {
          if (m?.go) resolve();
        });
        process.send?.({ type: 'ready', workerId });
      });

      const completed: Array<{ start: number; end: number; observedActive: number }> = [];
      for (let i = 0; i < waves; i += 1) {
        const member = `${workerId}-wave-${i}-${crypto.randomUUID()}`;
        let acquired = false;
        const deadline = Date.now() + 12_000;
        while (Date.now() < deadline) {
          acquired = await svc.acquireZsetPermit({
            key: semKey,
            maxPermits: 3,
            member,
            ttlSec: 3,
          });
          if (acquired) break;
          await sleep(15);
        }
        assert(acquired, `Worker ${workerId} timed out waiting for ZSET permit`);

        const start = Date.now();
        const curActive = await rawRedis.incr(activeKey);
        await rawRedis.eval(
          `local cur = tonumber(ARGV[1])
local prev = tonumber(redis.call('GET', KEYS[1]) or '0')
if cur > prev then redis.call('SET', KEYS[1], tostring(cur)) end
return cur`,
          1,
          peakKey,
          curActive,
        );
        try {
          await sleep(140);
          const renewed = await svc.renewZsetPermits({
            key: semKey,
            members: [member],
            ttlSec: 3,
          });
          assert.equal(renewed, 1, 'Expected permit renewal to return 1');
          completed.push({ start, end: Date.now(), observedActive: curActive });
        } finally {
          await rawRedis.decr(activeKey);
          await svc.releaseZsetPermit({ key: semKey, member });
        }
      }
      process.send?.({ type: 'result', workerId, completedCount: completed.length, completed });
    } else if (mode === 'crash-holder') {
      const lockKey = process.env.LOCK_KEY!;
      const globalKey = process.env.GLOBAL_KEY!;
      const userKey = process.env.USER_KEY!;
      const semKey = process.env.SEM_KEY!;
      const member = `crash-${workerId}`;

      const okLock = await svc.setIfNotExists(lockKey, { token: 'crash-token' }, 2);
      assert.equal(okLock, true);
      const cap = await svc.acquireImportCapacityLeases({
        globalKey,
        userKey,
        globalMax: 2,
        userMax: 1,
        member,
        ttlSec: 2,
      });
      assert.equal(cap, 'acquired');
      const perm1 = await svc.acquireZsetPermit({
        key: semKey,
        maxPermits: 3,
        member: `${member}-p1`,
        ttlSec: 2,
      });
      const perm2 = await svc.acquireZsetPermit({
        key: semKey,
        maxPermits: 3,
        member: `${member}-p2`,
        ttlSec: 2,
      });
      assert.equal(perm1 && perm2, true);
      process.send?.({ type: 'held', pid: process.pid, member });
      await sleep(60_000);
    }
  } finally {
    rawRedis.disconnect();
    await svc.onModuleDestroy();
  }
}

function spawnWorker(env: Record<string, string>): ChildProcess {
  const child = fork(__filename, [], {
    env: {
      ...process.env,
      ...env,
      RUN_WORKER: '1',
    },
    execArgv: ['-r', 'ts-node/register/transpile-only'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stderr?.on('data', (chunk) => {
    process.stderr.write(`[worker:${env.WORKER_ID}] ${String(chunk)}`);
  });
  return child;
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((res) => child.once('exit', () => res()));
}

async function waitForReadyWorkers(workers: ChildProcess[]): Promise<void> {
  await Promise.all(
    workers.map(
      (w) =>
        new Promise<void>((res, rej) => {
          if (w.exitCode !== null || w.signalCode !== null) {
            return rej(new Error(`Worker exited before ready: ${w.exitCode ?? w.signalCode}`));
          }
          w.on('message', (m: { type?: string; message?: string }) => {
            if (m?.type === 'ready') res();
            if (m?.type === 'error') rej(new Error(m.message));
          });
          w.once('exit', (code, sig) => {
            if (code !== 0) rej(new Error(`Worker exited before ready: ${code ?? sig}`));
          });
        }),
    ),
  );
}

function waitForResult<T>(w: ChildProcess): Promise<T> {
  return new Promise<T>((res, rej) => {
    let resolved = false;
    w.on('message', (m: { type?: string; message?: string } & T) => {
      if (m?.type === 'result') {
        resolved = true;
        res(m);
      } else if (m?.type === 'error') {
        resolved = true;
        rej(new Error(m.message));
      }
    });
    w.once('exit', (code, sig) => {
      if (!resolved) {
        rej(new Error(`Worker exited without result: code=${code}, sig=${sig}`));
      }
    });
  });
}

async function runCoordinator(): Promise<void> {
  assertLocalTestRedis(REDIS_URL);
  const raw = new Redis(REDIS_URL);
  raw.on('error', () => {
    // Expected during deliberate outage stop/restart tests
  });
  const svc = createService(REDIS_URL);
  const prefix = 'ah:sec2:';

  try {
    const ok = await waitForReady(svc);
    assert(ok, 'Coordinator RedisCacheService failed to connect');
    const oldKeys = await raw.keys(`${prefix}*`);
    if (oldKeys.length > 0) await raw.del(...oldKeys);
    const auxKeys = await raw.keys('sec2-raw:*');
    if (auxKeys.length > 0) await raw.del(...auxKeys);

    // ---- 2B: Every Lua Coordination Primitive ----
    console.log('[2B] Testing every Lua coordination primitive against real Redis 7...');
    const lKey = 'import:job:2b:lock';
    const snapKey = 'import:job:2b:snap';
    assert.equal(await svc.setIfNotExists(lKey, { token: 'tok-A' }, 10), true);
    assert.equal(await svc.setIfNotExists(lKey, { token: 'tok-B' }, 10), false);
    assert.equal(await svc.inspectLockToken(lKey), 'tok-A');

    assert.equal(await svc.refreshLock(lKey, 'wrong-tok', 10), false);
    assert.equal(await svc.refreshLock(lKey, 'tok-A', 12), true);

    assert.equal(await svc.saveFencedSnapshot(lKey, 'wrong-tok', snapKey, { step: 99 }, 60), false);
    assert.equal(await svc.getCoordinationJson(snapKey), null);

    assert.equal(await svc.saveFencedSnapshot(lKey, 'tok-A', snapKey, { step: 1 }, 60), true);
    assert.deepEqual(await svc.getCoordinationJson(snapKey), { step: 1 });

    assert.equal(await svc.saveSnapshotIfLockMissing(lKey, snapKey, { step: 2 }, 60), false);
    assert.equal(await svc.releaseLock(lKey, 'wrong-tok'), false);
    assert.equal(await svc.inspectLockToken(lKey), 'tok-A');
    assert.equal(await svc.releaseLock(lKey, 'tok-A'), true);
    assert.equal(await svc.inspectLockToken(lKey), null);

    assert.equal(await svc.saveSnapshotIfLockMissing(lKey, snapKey, { step: 2 }, 60), true);
    assert.deepEqual(await svc.getCoordinationJson(snapKey), { step: 2 });

    const gCap = 'cap:global:2b';
    const u1Cap = 'cap:user:u1:2b';
    const u2Cap = 'cap:user:u2:2b';
    const u3Cap = 'cap:user:u3:2b';
    assert.equal(
      await svc.acquireImportCapacityLeases({
        globalKey: gCap,
        userKey: u1Cap,
        globalMax: 2,
        userMax: 1,
        member: 'job-u1-1',
        ttlSec: 15,
      }),
      'acquired',
    );
    assert.equal(
      await svc.acquireImportCapacityLeases({
        globalKey: gCap,
        userKey: u1Cap,
        globalMax: 2,
        userMax: 1,
        member: 'job-u1-2',
        ttlSec: 15,
      }),
      'user_limit',
    );
    assert.equal(
      await svc.acquireImportCapacityLeases({
        globalKey: gCap,
        userKey: u2Cap,
        globalMax: 2,
        userMax: 1,
        member: 'job-u2-1',
        ttlSec: 15,
      }),
      'acquired',
    );
    assert.equal(
      await svc.acquireImportCapacityLeases({
        globalKey: gCap,
        userKey: u3Cap,
        globalMax: 2,
        userMax: 1,
        member: 'job-u3-1',
        ttlSec: 15,
      }),
      'global_limit',
    );
    assert.equal(
      await svc.renewImportCapacityLeases({
        globalKey: gCap,
        userKey: u1Cap,
        member: 'job-u1-1',
        ttlSec: 15,
      }),
      true,
    );
    assert.equal(
      await svc.renewImportCapacityLeases({
        globalKey: gCap,
        userKey: u1Cap,
        member: 'missing-member',
        ttlSec: 15,
      }),
      false,
    );
    await svc.releaseImportCapacityLeases({ globalKey: gCap, userKey: u1Cap, member: 'job-u1-1' });
    await svc.releaseImportCapacityLeases({ globalKey: gCap, userKey: u1Cap, member: 'job-u1-1' });
    assert.equal(
      await svc.acquireImportCapacityLeases({
        globalKey: gCap,
        userKey: u3Cap,
        globalMax: 2,
        userMax: 1,
        member: 'job-u3-1',
        ttlSec: 15,
      }),
      'acquired',
    );
    await svc.releaseImportCapacityLeases({ globalKey: gCap, userKey: u2Cap, member: 'job-u2-1' });
    await svc.releaseImportCapacityLeases({ globalKey: gCap, userKey: u3Cap, member: 'job-u3-1' });

    const zKey = 'perm:2b';
    assert.equal(await svc.acquireZsetPermit({ key: zKey, maxPermits: 3, member: 'm1', ttlSec: 10 }), true);
    assert.equal(await svc.acquireZsetPermit({ key: zKey, maxPermits: 3, member: 'm2', ttlSec: 10 }), true);
    assert.equal(await svc.acquireZsetPermit({ key: zKey, maxPermits: 3, member: 'm3', ttlSec: 10 }), true);
    assert.equal(await svc.acquireZsetPermit({ key: zKey, maxPermits: 3, member: 'm4', ttlSec: 10 }), false);
    assert.equal(
      await svc.renewZsetPermits({ key: zKey, members: ['m1', 'm2', 'nonexistent'], ttlSec: 10 }),
      2,
    );
    await svc.releaseZsetPermit({ key: zKey, member: 'm2' });
    assert.equal(await svc.acquireZsetPermit({ key: zKey, maxPermits: 3, member: 'm4', ttlSec: 10 }), true);
    await svc.releaseZsetPermit({ key: zKey, member: 'm1' });
    await svc.releaseZsetPermit({ key: zKey, member: 'm3' });
    await svc.releaseZsetPermit({ key: zKey, member: 'm4' });
    console.log('[2B] PASSED.');

    // ---- 2C: Real Multi-Process Concurrency (4 independent Node processes) ----
    console.log('[2C-1] Multi-process lock race across 4 OS processes...');
    {
      const raceKey = 'lock:race:2c';
      const workers = Array.from({ length: 4 }, (_, i) =>
        spawnWorker({ WORKER_MODE: 'lock-race', WORKER_ID: `w${i + 1}`, RACE_KEY: raceKey }),
      );
      await waitForReadyWorkers(workers);
      workers.forEach((w) => w.send({ go: true }));
      const results = await Promise.all(
        workers.map((w) => waitForResult<{ workerId: string; acquired: boolean }>(w)),
      );
      const winners = results.filter((r) => r.acquired);
      assert.equal(winners.length, 1, `Expected 1 lock winner across 4 processes, got ${JSON.stringify(results)}`);
      await Promise.all(workers.map(waitForExit));
    }

    console.log('[2C-2] Multi-process capacity race (global=2, user=1) across 4 OS processes...');
    {
      const gKey = 'cap:race:global';
      const uWorkers = Array.from({ length: 4 }, (_, i) =>
        spawnWorker({
          WORKER_MODE: 'capacity-race',
          WORKER_ID: `u${i + 1}`,
          GLOBAL_KEY: gKey,
          USER_KEY: `cap:race:user:u${i + 1}`,
        }),
      );
      await waitForReadyWorkers(uWorkers);
      uWorkers.forEach((w) => w.send({ go: true }));
      const gRes = await Promise.all(
        uWorkers.map((w) => waitForResult<{ workerId: string; outcome: string }>(w)),
      );
      assert.equal(gRes.filter((r) => r.outcome === 'acquired').length, 2, `Expected global=2 acquired: ${JSON.stringify(gRes)}`);
      assert.equal(gRes.filter((r) => r.outcome === 'global_limit').length, 2, `Expected 2 global_limit: ${JSON.stringify(gRes)}`);
      await Promise.all(uWorkers.map(waitForExit));

      const sameWorkers = Array.from({ length: 4 }, (_, i) =>
        spawnWorker({
          WORKER_MODE: 'capacity-race',
          WORKER_ID: `same-${i + 1}`,
          GLOBAL_KEY: gKey,
          USER_KEY: 'cap:race:same-user',
        }),
      );
      await waitForReadyWorkers(sameWorkers);
      sameWorkers.forEach((w) => w.send({ go: true }));
      const sRes = await Promise.all(
        sameWorkers.map((w) => waitForResult<{ workerId: string; outcome: string }>(w)),
      );
      assert.equal(sRes.filter((r) => r.outcome === 'acquired').length, 1, `Expected user=1 acquired: ${JSON.stringify(sRes)}`);
      assert.equal(sRes.filter((r) => r.outcome === 'user_limit').length, 3, `Expected 3 user_limit: ${JSON.stringify(sRes)}`);
      await Promise.all(sameWorkers.map(waitForExit));
    }

    console.log('[2C-3] Multi-process global matching semaphore (limit=3) across 4 OS processes...');
    {
      const semKey = 'sem:race:2c';
      const activeKey = 'sec2-raw:sem-active';
      const peakKey = 'sec2-raw:sem-peak';
      await raw.set(activeKey, '0');
      await raw.set(peakKey, '0');

      const workers = Array.from({ length: 4 }, (_, i) =>
        spawnWorker({
          WORKER_MODE: 'semaphore-race',
          WORKER_ID: `sem-w${i + 1}`,
          SEM_KEY: semKey,
          ACTIVE_KEY: activeKey,
          PEAK_KEY: peakKey,
          WAVES: '4',
        }),
      );
      await waitForReadyWorkers(workers);
      workers.forEach((w) => w.send({ go: true }));
      const semRes = await Promise.all(
        workers.map((w) => waitForResult<{ workerId: string; completedCount: number }>(w)),
      );
      await Promise.all(workers.map(waitForExit));
      const peak = Number(await raw.get(peakKey));
      const leftoverActive = Number(await raw.get(activeKey));
      const zcardAfter = await raw.zcard(`${prefix}${semKey}`);
      console.log(
        `[2C-3] Multi-process semaphore results: totalUnits=${semRes.reduce((s, r) => s + r.completedCount, 0)}, observedPeakActive=${peak}, leftoverActive=${leftoverActive}, zcardAfter=${zcardAfter}`,
      );
      assert(peak >= 2 && peak <= 3, `Expected observed multi-process peak in [2,3], got ${peak}`);
      assert.equal(leftoverActive, 0);
      assert.equal(zcardAfter, 0);
    }

    // ---- 2D: Lock Ownership & Fencing ----
    console.log('[2D] Testing lock expiry + takeover + fencing...');
    {
      const lockKey = 'fence:2d:lock';
      const snapKey = 'fence:2d:snap';
      assert.equal(await svc.setIfNotExists(lockKey, { token: 'worker-A' }, 1), true);
      assert.equal(await svc.saveFencedSnapshot(lockKey, 'worker-A', snapKey, { owner: 'A', v: 1 }, 60), true);
      await sleep(1250);
      assert.equal(await svc.setIfNotExists(lockKey, { token: 'worker-B' }, 10), true);
      assert.equal(await svc.saveFencedSnapshot(lockKey, 'worker-B', snapKey, { owner: 'B', v: 2 }, 60), true);

      assert.equal(await svc.refreshLock(lockKey, 'worker-A', 10), false);
      assert.equal(await svc.saveFencedSnapshot(lockKey, 'worker-A', snapKey, { owner: 'A-stale', v: 99 }, 60), false);
      assert.equal(await svc.releaseLock(lockKey, 'worker-A'), false);

      assert.equal(await svc.inspectLockToken(lockKey), 'worker-B');
      assert.deepEqual(await svc.getCoordinationJson(snapKey), { owner: 'B', v: 2 });
      assert.equal(await svc.releaseLock(lockKey, 'worker-B'), true);
      console.log('[2D] PASSED.');
    }

    // ---- 2F: Abrupt Worker Crash (SIGKILL) Recovery ----
    console.log('[2F] Testing abrupt SIGKILL worker crash lease recovery...');
    {
      const lockKey = 'crash:2f:lock';
      const gKey = 'crash:2f:global';
      const uKey = 'crash:2f:user';
      const semKey = 'crash:2f:sem';
      const snapKey = 'crash:2f:snap';

      const holder = spawnWorker({
        WORKER_MODE: 'crash-holder',
        WORKER_ID: 'doomed',
        LOCK_KEY: lockKey,
        GLOBAL_KEY: gKey,
        USER_KEY: uKey,
        SEM_KEY: semKey,
      });

      const held = await new Promise<{ pid: number; member: string }>((res, rej) => {
        holder.on('message', (m: { type?: string; pid: number; member: string; message?: string }) => {
          if (m?.type === 'held') res(m);
          if (m?.type === 'error') rej(new Error(m.message));
        });
        holder.on('exit', (code) => rej(new Error(`Holder exited early: ${code}`)));
      });

      process.kill(held.pid, 'SIGKILL');
      await waitForExit(holder);

      assert.equal(await svc.inspectLockToken(lockKey), 'crash-token');
      assert.equal(
        await svc.acquireImportCapacityLeases({
          globalKey: gKey,
          userKey: uKey,
          globalMax: 2,
          userMax: 1,
          member: 'survivor',
          ttlSec: 5,
        }),
        'user_limit',
      );
      await sleep(2300);
      assert.equal(await svc.inspectLockToken(lockKey), null);
      assert.equal(
        await svc.acquireImportCapacityLeases({
          globalKey: gKey,
          userKey: uKey,
          globalMax: 2,
          userMax: 1,
          member: 'survivor',
          ttlSec: 5,
        }),
        'acquired',
      );
      assert.equal(await svc.saveSnapshotIfLockMissing(lockKey, snapKey, { recovered: true }, 30), true);
      assert.equal(await svc.acquireZsetPermit({ key: semKey, maxPermits: 3, member: 's1', ttlSec: 5 }), true);
      assert.equal(await svc.acquireZsetPermit({ key: semKey, maxPermits: 3, member: 's2', ttlSec: 5 }), true);
      assert.equal(await svc.acquireZsetPermit({ key: semKey, maxPermits: 3, member: 's3', ttlSec: 5 }), true);
      await svc.releaseZsetPermit({ key: semKey, member: 's1' });
      await svc.releaseZsetPermit({ key: semKey, member: 's2' });
      await svc.releaseZsetPermit({ key: semKey, member: 's3' });
      await svc.releaseImportCapacityLeases({ globalKey: gKey, userKey: uKey, member: 'survivor' });
      console.log('[2F] PASSED.');
    }

    // ---- 2E: Redis Fail-Closed & Outage Recovery ----
    console.log('[2E] Testing Redis outage fail-closed (503) and reconnection after 5s outage...');
    try {
      execFileSync('docker', ['stop', CONTAINER_NAME], { stdio: 'pipe' });
      await sleep(500);

      for (const [label, op] of [
        ['setIfNotExists', () => svc.setIfNotExists('outage:lock', { token: 'x' }, 10)],
        [
          'acquireImportCapacityLeases',
          () =>
            svc.acquireImportCapacityLeases({
              globalKey: 'outage:g',
              userKey: 'outage:u',
              globalMax: 2,
              userMax: 1,
              member: 'm',
              ttlSec: 10,
            }),
        ],
        [
          'acquireZsetPermit',
          () => svc.acquireZsetPermit({ key: 'outage:p', maxPermits: 3, member: 'm', ttlSec: 10 }),
        ],
        [
          'saveFencedSnapshot',
          () => svc.saveFencedSnapshot('outage:lock', 'x', 'outage:snap', { ok: true }, 10),
        ],
      ] as Array<[string, () => Promise<unknown>]>) {
        let caught: unknown = null;
        try {
          await op();
        } catch (err: unknown) {
          caught = err;
        }
        assert503RedisUnavailable(caught, `During outage ${label}`);
      }
      console.log('[2E] Fail-closed 503 REDIS_COORDINATION_UNAVAILABLE verified during outage.');

      await sleep(4500);
      execFileSync('docker', ['start', CONTAINER_NAME], { stdio: 'pipe' });

      const reconnected = await waitForReady(svc, 10_000);
      console.log(`[2E] After restart + 10s wait: isUsingRedis()=${reconnected}`);
      assert.equal(reconnected, true, 'Expected existing RedisCacheService to automatically reconnect after >4.5s outage');
      const postRestartLock = await svc.setIfNotExists('post:restart:lock', { token: 'ok' }, 5);
      assert.equal(postRestartLock, true);
      await svc.releaseLock('post:restart:lock', 'ok');
      console.log('[2E-midrun] Reconnection + coordination recovery PASSED.');

      // Also verify service booted while Redis is down connects cleanly once Redis recovers >3s later
      execFileSync('docker', ['stop', CONTAINER_NAME], { stdio: 'pipe' });
      await sleep(300);
      const bootSvc = createService(REDIS_URL);
      try {
        assert.equal(bootSvc.isUsingRedis(), false);
        await sleep(3200);
        execFileSync('docker', ['start', CONTAINER_NAME], { stdio: 'pipe' });
        const bootRecovered = await waitForReady(bootSvc, 10_000);
        assert.equal(bootRecovered, true, 'Expected RedisCacheService booted during outage to connect after Redis starts');
        assert.equal(await bootSvc.setIfNotExists('post:boot:lock', { token: 'ok2' }, 5), true);
        await bootSvc.releaseLock('post:boot:lock', 'ok2');
        console.log('[2E-boot] Outage-at-boot delayed reconnection PASSED.');
      } finally {
        await bootSvc.onModuleDestroy();
      }
    } finally {
      try {
        execFileSync('docker', ['start', CONTAINER_NAME], { stdio: 'pipe' });
      } catch {
        // ignore if already running
      }
    }
  } finally {
    raw.disconnect();
    await svc.onModuleDestroy();
  }
}

if (process.env.RUN_WORKER === '1') {
  runChildWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runCoordinator().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
