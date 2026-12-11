import assert from 'node:assert/strict';
import { ChildProcess, fork } from 'node:child_process';
import crypto from 'node:crypto';
import { ConflictException, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { RedisCacheService } from '../src/providers/cache/redis-cache.service';
import {
  PlaylistImportJobSnapshotDto,
  PlaylistImportService,
} from '../src/playlists/playlist-import.service';
import { PlaylistsService } from '../src/playlists/playlists.service';

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6399';
const KEY_PREFIX = 'ah:sec3:';

function assertLocalTestRedis(urlStr: string): void {
  const parsed = new URL(urlStr);
  const host = parsed.hostname.toLowerCase();
  assert(host === '127.0.0.1' || host === 'localhost' || host === '::1');
  if (!process.env.ALLOW_NONSTANDARD_TEST_REDIS_PORT && parsed.port !== '6399') {
    throw new Error(`Expected isolated test Redis port 6399, got ${parsed.port}`);
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function createRedisCache(): RedisCacheService {
  const cfg = new ConfigService({
    redis: {
      enabled: true,
      url: REDIS_URL,
      keyPrefix: KEY_PREFIX,
    },
  });
  return new RedisCacheService(cfg);
}

async function waitForRedis(cache: RedisCacheService, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cache.isUsingRedis()) return;
    await sleep(80);
  }
  throw new Error('RedisCacheService failed to connect within timeout');
}

interface BuildServiceOptions {
  instanceTag: string;
  matchDelayMs?: number;
  trackCount?: number;
  unmatchedPosition?: number | null;
  retryUnmatchedFails?: boolean;
  onMatchStart?: (trk: { position: number; title: string }) => Promise<void>;
  onMatchEnd?: (trk: { position: number; title: string }) => Promise<void>;
  sharedState?: {
    playlists: Map<string, any>;
    itemsByPlaylist: Map<string, any[]>;
    extractCalls: number;
    matchCalls: number;
    retryMode?: boolean;
  };
}

function buildPlaylistImportInstance(cache: RedisCacheService, opts: BuildServiceOptions) {
  const shared = opts.sharedState ?? {
    playlists: new Map<string, any>(),
    itemsByPlaylist: new Map<string, any[]>(),
    extractCalls: 0,
    matchCalls: 0,
    retryMode: false,
  };
  let trackSeq = 0;

  const playlistsService: Partial<PlaylistsService> = {
    findImportedPlaylistByJobId: async (jobId: string, userId: string) => {
      for (const pl of shared.playlists.values()) {
        if (pl.importJobId === jobId && pl.userId === userId) {
          return { ...pl, items: [...(shared.itemsByPlaylist.get(pl.id) || [])] };
        }
      }
      return null;
    },
    createImportedPlaylist: async (userId: string, params: any) => {
      if (params.importJobId) {
        for (const existing of shared.playlists.values()) {
          if (existing.importJobId === params.importJobId) {
            const err: any = new Error('duplicate import_job_id');
            err.code = '23505';
            throw err;
          }
        }
      }
      const id = `${opts.instanceTag}-pl-${shared.playlists.size + 1}-${crypto.randomUUID().slice(0, 6)}`;
      const items = params.items.map((it: any, idx: number) => ({
        ...it,
        id: `${id}-item-${idx}-${crypto.randomUUID().slice(0, 6)}`,
      }));
      const pl = { id, userId, ...params, items };
      shared.playlists.set(id, pl);
      shared.itemsByPlaylist.set(id, items);
      return pl as any;
    },
    updateImportedPlaylistItem: async (plId: string, _userId: string, itemId: string, upd: any) => {
      const list = shared.itemsByPlaylist.get(plId) || [];
      const idx = list.findIndex((it) => it.id === itemId);
      if (idx === -1) return false;
      list[idx] = { ...list[idx], ...upd };
      return true;
    },
  };

  const trackCount = opts.trackCount ?? 4;
  const extractor: any = {
    detectPlaylistPlatform: (url: string) => ({
      platform: 'spotify',
      normalizedUrl: url,
      externalPlaylistId: 'sp-sec3',
      hostname: 'open.spotify.com',
    }),
    extractPlaylist: async () => {
      shared.extractCalls += 1;
      return {
        platform: 'spotify',
        sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        externalPlaylistId: 'sp-sec3',
        title: `Sec3 Playlist (${opts.instanceTag})`,
        coverUrl: null,
        tracks: Array.from({ length: trackCount }, (_, i) => ({
          position: i,
          title: `Track ${i}`,
          artist: `Artist ${i}`,
          durationMs: 200_000,
        })),
        isComplete: true,
        truncated: false,
        sourceTrackCount: trackCount,
        warnings: [],
      };
    },
  };

  const matcher: any = {
    matchTrack: async (trk: { position: number; title: string; artist: string; durationMs: number }) => {
      shared.matchCalls += 1;
      if (opts.onMatchStart) await opts.onMatchStart(trk);
      try {
        if (opts.matchDelayMs) {
          await sleep(opts.matchDelayMs);
        }
        const isUnmatched =
          opts.unmatchedPosition !== null &&
          opts.unmatchedPosition !== undefined &&
          trk.position === opts.unmatchedPosition &&
          (!shared.retryMode || Boolean(opts.retryUnmatchedFails));
        if (isUnmatched) {
          return {
            position: trk.position,
            originalTitle: trk.title,
            originalArtist: trk.artist,
            originalDurationMs: trk.durationMs,
            status: 'unmatched',
            provider: null,
            externalId: null,
            matchedTitle: null,
            matchedArtist: null,
            durationMs: 0,
            artworkUrl: null,
            matchTier: 'unmatched',
            matchMethod: 'none',
            confidence: 0,
            reason: 'No match',
          };
        }
        return {
          position: trk.position,
          originalTitle: trk.title,
          originalArtist: trk.artist,
          originalDurationMs: trk.durationMs,
          status: 'youtube_matched',
          provider: 'youtube',
          externalId: `yt-${trk.position}-${crypto.randomUUID().slice(0, 6)}`,
          matchedTitle: trk.title,
          matchedArtist: trk.artist,
          durationMs: trk.durationMs,
          artworkUrl: null,
          matchTier: 'verified_exact',
          matchMethod: 'youtube_verified_exact',
          confidence: 0.96,
          reason: 'Matched cleanly',
        };
      } finally {
        if (opts.onMatchEnd) await opts.onMatchEnd(trk);
      }
    },
  };

  const trackRepo: any = {
    create: (x: any) => x,
    save: async (x: any) => ({
      ...x,
      id: `00000000-0000-4000-8000-${String(++trackSeq).padStart(12, '0')}`,
    }),
  };
  const trackSourceRepo: any = {
    findOne: async () => null,
    create: (x: any) => x,
    save: async (x: any) => x,
  };
  const canonicalCatalog: any = {
    upsertProviderTrackAsset: async () => ({
      canonicalTrack: { id: `canon-${++trackSeq}` },
      asset: { id: `asset-${trackSeq}` },
    }),
  };

  const svc = new PlaylistImportService(
    trackRepo,
    trackSourceRepo,
    playlistsService as PlaylistsService,
    undefined,
    extractor,
    matcher,
    canonicalCatalog,
    cache,
  );

  return {
    svc,
    shared,
    setRetryMode: (v: boolean) => {
      shared.retryMode = v;
    },
  };
}

function spawnWorker(env: Record<string, string>): ChildProcess {
  const child = fork(__filename, [], {
    env: { ...process.env, ...env, RUN_WORKER: '1' },
    execArgv: ['-r', 'ts-node/register/transpile-only'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stderr?.on('data', (d) => process.stderr.write(`[sec3-worker:${env.WORKER_ID}] ${String(d)}`));
  return child;
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((res) => child.once('exit', () => res()));
}

async function runWorker(): Promise<void> {
  const mode = process.env.WORKER_MODE;
  const workerId = process.env.WORKER_ID || String(process.pid);
  const cache = createRedisCache();
  await waitForRedis(cache);
  const raw = new Redis(REDIS_URL);
  raw.on('error', () => {});

  try {
    if (mode === 'dup-start') {
      const idempKey = process.env.IDEMP_KEY!;
      const userId = process.env.USER_ID!;
      const extractCounterKey = process.env.EXTRACT_CNT_KEY!;
      const inst = buildPlaylistImportInstance(cache, {
        instanceTag: workerId,
        matchDelayMs: 60,
        trackCount: 3,
      });
      const origExtract = (inst.svc as any).urlExtractor.extractPlaylist;
      (inst.svc as any).urlExtractor.extractPlaylist = async () => {
        await raw.incr(extractCounterKey);
        return origExtract();
      };
      await new Promise<void>((res) => {
        process.once('message', (m: { go?: boolean }) => {
          if (m?.go) res();
        });
        process.send?.({ type: 'ready', workerId });
      });
      const res = await inst.svc.startUrlImport(userId, {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: idempKey,
        waitForCompletion: true,
      });
      process.send?.({ type: 'result', workerId, jobId: res.jobId, stage: res.stage });
      await inst.svc.onModuleDestroy();
    } else if (mode === 'sem-service') {
      const userId = process.env.USER_ID!;
      const activeKey = process.env.ACTIVE_KEY!;
      const peakKey = process.env.PEAK_KEY!;
      const inst = buildPlaylistImportInstance(cache, {
        instanceTag: workerId,
        matchDelayMs: 120,
        trackCount: 6,
        onMatchStart: async () => {
          const cur = await raw.incr(activeKey);
          await raw.eval(
            `local c = tonumber(ARGV[1]); local p = tonumber(redis.call('GET', KEYS[1]) or '0'); if c > p then redis.call('SET', KEYS[1], tostring(c)) end; return c`,
            1,
            peakKey,
            cur,
          );
        },
        onMatchEnd: async () => {
          await raw.decr(activeKey);
        },
      });
      await new Promise<void>((res) => {
        process.once('message', (m: { go?: boolean }) => {
          if (m?.go) res();
        });
        process.send?.({ type: 'ready', workerId });
      });
      const snap = await inst.svc.startUrlImport(userId, {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: `sem-${workerId}`,
        waitForCompletion: true,
      });
      process.send?.({ type: 'result', workerId, jobId: snap.jobId, stage: snap.stage });
      await inst.svc.onModuleDestroy();
    } else if (mode === 'crash-import') {
      const userId = process.env.USER_ID!;
      let signaled = false;
      const inst = buildPlaylistImportInstance(cache, {
        instanceTag: workerId,
        matchDelayMs: 3000,
        trackCount: 3,
        onMatchStart: async () => {
          if (!signaled) {
            signaled = true;
            process.send?.({ type: 'matching-started', pid: process.pid });
          }
        },
      });
      (inst.svc as any).heartbeatIntervalMs = 200;
      (inst.svc as any).jobLockTtlSec = 2;
      (inst.svc as any).slotTtlSec = 2;
      (inst.svc as any).matchPermitTtlSec = 2;
      const snap = await inst.svc.startUrlImport(userId, {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: `crash-${workerId}`,
        waitForCompletion: false,
      });
      process.send?.({ type: 'started', pid: process.pid, jobId: snap.jobId });
      await sleep(30_000);
      await inst.svc.onModuleDestroy();
    }
  } finally {
    raw.disconnect();
    await cache.onModuleDestroy();
  }
}

async function runCoordinator(): Promise<void> {
  assertLocalTestRedis(REDIS_URL);
  const raw = new Redis(REDIS_URL);
  raw.on('error', () => {});

  const cleanupPrefix = async () => {
    await raw.flushdb();
  };

  try {
    await cleanupPrefix();

    // ---- 3B-1: Multi-user & global capacity caps across 3 independent instances ----
    console.log('[3B-1] Testing user=1 & global=2 capacity caps across 3 instances...');
    {
      const cA = createRedisCache();
      const cB = createRedisCache();
      const cC = createRedisCache();
      await Promise.all([waitForRedis(cA), waitForRedis(cB), waitForRedis(cC)]);

      const instA = buildPlaylistImportInstance(cA, { instanceTag: 'A', matchDelayMs: 120, trackCount: 4 });
      (instA.svc as any).progressFlushIntervalMs = 50;
      const instB = buildPlaylistImportInstance(cB, { instanceTag: 'B', matchDelayMs: 120, trackCount: 4 });
      const instC = buildPlaylistImportInstance(cC, { instanceTag: 'C', matchDelayMs: 40, trackCount: 3 });

      try {
        const u1Job = await instA.svc.startUrlImport('sec3-u1', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'u1-k1',
          waitForCompletion: false,
        });
        assert.equal(u1Job.status, 'active');

        // Same user on Instance B -> 429 IMPORT_CAPACITY_EXCEEDED
        let userCapErr: unknown = null;
        try {
          await instB.svc.startUrlImport('sec3-u1', {
            url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
            idempotencyKey: 'u1-k2',
            waitForCompletion: false,
          });
        } catch (err) {
          userCapErr = err;
        }
        assert(userCapErr instanceof HttpException);
        assert.equal(userCapErr.getStatus(), HttpStatus.TOO_MANY_REQUESTS);
        assert.equal((userCapErr.getResponse() as any).code, 'IMPORT_CAPACITY_EXCEEDED');

        // User 2 on Instance B takes global slot #2
        const u2Job = await instB.svc.startUrlImport('sec3-u2', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'u2-k1',
          waitForCompletion: false,
        });
        assert.equal(u2Job.status, 'active');

        // User 3 on Instance C hits global_limit = 2 -> 429
        let globalCapErr: unknown = null;
        try {
          await instC.svc.startUrlImport('sec3-u3', {
            url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
            idempotencyKey: 'u3-k1',
            waitForCompletion: false,
          });
        } catch (err) {
          globalCapErr = err;
        }
        assert(globalCapErr instanceof HttpException);
        assert.equal(globalCapErr.getStatus(), HttpStatus.TOO_MANY_REQUESTS);

        // Poll from Instance C (cross-instance polling!) while A & B finish
        let seenActiveProgress = false;
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const poll1 = await instC.svc.getImportJob('sec3-u1', u1Job.jobId);
          if (poll1.status === 'active' && poll1.processedTracks > 0) seenActiveProgress = true;
          const poll2 = await instC.svc.getImportJob('sec3-u2', u2Job.jobId);
          if (poll1.stage === 'completed' && poll2.stage === 'completed') break;
          await sleep(40);
        }
        const final1 = await instC.svc.getImportJob('sec3-u1', u1Job.jobId);
        const final2 = await instC.svc.getImportJob('sec3-u2', u2Job.jobId);
        assert.equal(final1.stage, 'completed');
        assert.equal(final2.stage, 'completed');
        console.log(`[3B-1] Cross-instance polling ok (seenActiveProgress=${seenActiveProgress})`);

        // Now global capacity is released -> User 3 succeeds on Instance C
        const u3Job = await instC.svc.startUrlImport('sec3-u3', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'u3-k2',
          waitForCompletion: true,
        });
        assert.equal(u3Job.stage, 'completed');
      } finally {
        await Promise.all([instA.svc.onModuleDestroy(), instB.svc.onModuleDestroy(), instC.svc.onModuleDestroy()]);
        await Promise.all([cA.onModuleDestroy(), cB.onModuleDestroy(), cC.onModuleDestroy()]);
      }
    }
    console.log('[3B-1] PASSED.');

    await cleanupPrefix();

    // ---- 3B-2: Concurrent duplicate identical request across 3 independent OS processes ----
    console.log('[3B-2] Testing duplicate identical startUrlImport across 3 OS processes...');
    {
      const extractKey = 'sec3-raw:dup-extract-count';
      await raw.set(extractKey, '0');
      const workers = Array.from({ length: 3 }, (_, i) =>
        spawnWorker({
          WORKER_MODE: 'dup-start',
          WORKER_ID: `dup-w${i + 1}`,
          IDEMP_KEY: 'shared-idemp-key-1',
          USER_ID: 'dup-user-1',
          EXTRACT_CNT_KEY: extractKey,
        }),
      );
      await Promise.all(
        workers.map(
          (w) =>
            new Promise<void>((res, rej) => {
              w.on('message', (m: { type?: string }) => {
                if (m?.type === 'ready') res();
              });
              w.once('exit', (code) => {
                if (code) rej(new Error(`dup worker exited ${code}`));
              });
            }),
        ),
      );
      workers.forEach((w) => w.send({ go: true }));
      const results = await Promise.all(
        workers.map(
          (w) =>
            new Promise<{ workerId: string; jobId: string; stage: string }>((res, rej) => {
              w.on('message', (m: { type?: string; workerId: string; jobId: string; stage: string }) => {
                if (m?.type === 'result') res(m);
              });
              w.once('exit', (code) => {
                if (code) rej(new Error(`dup worker failed ${code}`));
              });
            }),
        ),
      );
      await Promise.all(workers.map(waitForExit));
      const uniqueJobIds = new Set(results.map((r) => r.jobId));
      const extracts = Number(await raw.get(extractKey));
      console.log(`[3B-2] Results: jobs=${JSON.stringify(Array.from(uniqueJobIds))}, extracts=${extracts}`);
      assert.equal(uniqueJobIds.size, 1, 'Expected all 3 OS processes to converge onto 1 jobId');
      assert.equal(extracts, 1, `Expected extraction to run strictly ONCE across 3 processes, ran ${extracts}`);
      assert(results.every((r) => r.stage === 'completed'));
    }
    console.log('[3B-2] PASSED.');

    await cleanupPrefix();

    // ---- 3B-3: Real multi-process global matching cap (<= 3) inside PlaylistImportService ----
    console.log('[3B-3] Testing PlaylistImportService global match cap <= 3 across 3 OS processes (Note: global job cap = 2 active jobs; spawning 2 simultaneous job workers = 6 parallel track demand capped to 3)...');
    {
      const activeKey = 'sec3-raw:svc-sem-active';
      const peakKey = 'sec3-raw:svc-sem-peak';
      await raw.set(activeKey, '0');
      await raw.set(peakKey, '0');
      // Two concurrent users (global job cap = 2), each with 3 local matching workers = 6 concurrent demand
      const workers = [
        spawnWorker({
          WORKER_MODE: 'sem-service',
          WORKER_ID: 's1',
          USER_ID: 'sem-u1',
          ACTIVE_KEY: activeKey,
          PEAK_KEY: peakKey,
        }),
        spawnWorker({
          WORKER_MODE: 'sem-service',
          WORKER_ID: 's2',
          USER_ID: 'sem-u2',
          ACTIVE_KEY: activeKey,
          PEAK_KEY: peakKey,
        }),
      ];
      await Promise.all(
        workers.map(
          (w) =>
            new Promise<void>((res, rej) => {
              w.on('message', (m: { type?: string }) => {
                if (m?.type === 'ready') res();
              });
              w.once('exit', (code) => {
                if (code) rej(new Error(`sem worker exited ${code}`));
              });
            }),
        ),
      );
      workers.forEach((w) => w.send({ go: true }));
      const results = await Promise.all(
        workers.map(
          (w) =>
            new Promise<{ jobId: string; stage: string }>((res) => {
              w.on('message', (m: { type?: string; jobId: string; stage: string }) => {
                if (m?.type === 'result') res(m);
              });
            }),
        ),
      );
      await Promise.all(workers.map(waitForExit));
      const peak = Number(await raw.get(peakKey));
      const leftover = Number(await raw.get(activeKey));
      console.log(`[3B-3] Multi-process PlaylistImportService peakActiveMatches=${peak}, leftover=${leftover}`);
      assert(peak >= 2 && peak <= 3, `Expected peak in [2,3], got ${peak}`);
      assert.equal(leftover, 0);
      assert(results.every((r) => r.stage === 'completed'));
    }
    console.log('[3B-3] PASSED.');

    await cleanupPrefix();

    // ---- 3B-4: Heartbeat renewal + stale heartbeat with valid lock + lock ownership loss + concurrent retry ----
    console.log('[3B-4] Testing heartbeat renewal, valid-lock stale-heartbeat immunity, ownership loss, & concurrent retry...');
    {
      const cA = createRedisCache();
      const cB = createRedisCache();
      await Promise.all([waitForRedis(cA), waitForRedis(cB)]);

      const instA = buildPlaylistImportInstance(cA, {
        instanceTag: 'hbA',
        matchDelayMs: 400,
        trackCount: 4,
        unmatchedPosition: 2,
      });
      const instB = buildPlaylistImportInstance(cB, {
        instanceTag: 'hbB',
        sharedState: instA.shared,
        matchDelayMs: 80,
        trackCount: 4,
      });
      // Configure short TTLs (2s) so 4 * 400ms (>1.6-2s total) requires active heartbeat renewal to survive
      (instA.svc as any).heartbeatIntervalMs = 250;
      (instA.svc as any).jobLockTtlSec = 2;
      (instA.svc as any).slotTtlSec = 2;
      (instA.svc as any).matchPermitTtlSec = 2;
      (instA.svc as any).progressFlushIntervalMs = 100;

      try {
        const started = await instA.svc.startUrlImport('user-hb', {
          url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
          idempotencyKey: 'hb-1',
          waitForCompletion: false,
        });

        await sleep(350);
        // Inject an artificially stale heartbeat (>45s old) while lock is actively renewed by instA
        const snapKey = `playlist_import:job:${started.jobId}`;
        const curSnap = await cB.getCoordinationJson<PlaylistImportJobSnapshotDto>(snapKey);
        if (curSnap && curSnap.status === 'active') {
          curSnap.lastHeartbeatAt = new Date(Date.now() - 90_000).toISOString();
          await cB.setCoordinationJson(snapKey, curSnap, 3600);
          const polled = await instB.svc.getImportJob('user-hb', started.jobId);
          assert.equal(polled.status, 'active', 'Valid Redis lock must protect active job even when lastHeartbeatAt > 45s old');
        }

        // Wait completion (1 track intentionally unmatched -> completed_with_warnings or partial)
        let finalSnap: PlaylistImportJobSnapshotDto | null = null;
        for (let i = 0; i < 60; i++) {
          finalSnap = await instB.svc.getImportJob('user-hb', started.jobId);
          if (finalSnap.status !== 'active') break;
          await sleep(100);
        }
        assert(finalSnap && finalSnap.stage === 'completed');
        assert.equal(finalSnap.summary.unmatched, 1);

        // Concurrent retries across Instance A and Instance B: lock allows one active retry at a time
        instA.setRetryMode(true);
        const [rA, rB] = await Promise.allSettled([
          instA.svc.retryImportJob('user-hb', started.jobId),
          instB.svc.retryImportJob('user-hb', started.jobId),
        ]);
        const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
        const rejected = [rA, rB].filter((r) => r.status === 'rejected');
        console.log(`[3B-4] Concurrent retry outcomes: fulfilled=${fulfilled.length}, rejected=${rejected.length}`);
        assert(fulfilled.length >= 1, 'At least one retry must succeed');

        const afterRetry = await instB.svc.getImportJob('user-hb', started.jobId);
        assert.equal(afterRetry.summary.unmatched, 0);

        // Test lock stealing / ownership loss mid-execution
        const lostInst = buildPlaylistImportInstance(cA, {
          instanceTag: 'lostA',
          matchDelayMs: 350,
          trackCount: 4,
          onMatchStart: async (trk) => {
            if (trk.position === 0) {
              // Steal lock directly in Redis to simulate lease split-brain
              const keys = await raw.keys('playlist_import:job_lock:*');
              assert(keys.length > 0, 'Expected active job_lock key in Redis before stealing');
              for (const k of keys) {
                await raw.set(k, JSON.stringify({ token: 'stolen-by-other-worker' }), 'EX', 30);
              }
            }
          },
        });
        (lostInst.svc as any).heartbeatIntervalMs = 100;
        let lostErr: unknown = null;
        try {
          await lostInst.svc.startUrlImport('user-lost', {
            url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
            idempotencyKey: 'lost-1',
            waitForCompletion: true,
          });
        } catch (err) {
          lostErr = err;
        }
        assert(lostErr instanceof ConflictException, `Expected ConflictException on lock loss, got ${String(lostErr)}`);
        assert.equal((lostErr.getResponse() as any).code, 'IMPORT_OWNERSHIP_LOST');
        assert.equal(lostInst.shared.playlists.size, 0, 'Lost-ownership job must NOT create playlist or overwrite');
        await lostInst.svc.onModuleDestroy();
      } finally {
        await Promise.all([instA.svc.onModuleDestroy(), instB.svc.onModuleDestroy()]);
        await Promise.all([cA.onModuleDestroy(), cB.onModuleDestroy()]);
      }
    }
    console.log('[3B-4] PASSED.');

    await cleanupPrefix();

    // ---- 3B-5: Abrupt SIGKILL crash during PlaylistImportService + recovery from Instance B ----
    console.log('[3B-5] Testing abrupt SIGKILL crash during PlaylistImportService and recovery from Instance B...');
    {
      const observerCache = createRedisCache();
      await waitForRedis(observerCache);
      const observerInst = buildPlaylistImportInstance(observerCache, { instanceTag: 'obsB' });

      const doomed = spawnWorker({
        WORKER_MODE: 'crash-import',
        WORKER_ID: 'c1',
        USER_ID: 'crash-user-sec3',
      });

      const info = await new Promise<{ pid: number; jobId: string }>((res, rej) => {
        let pid = 0;
        let jobId = '';
        let matching = false;
        doomed.on('message', (m: { type?: string; pid?: number; jobId?: string }) => {
          if (m.type === 'matching-started' && m.pid) {
            matching = true;
            pid = m.pid;
            if (jobId) res({ pid, jobId });
          }
          if (m.type === 'started' && m.jobId && m.pid) {
            pid = m.pid;
            jobId = m.jobId;
            if (matching) res({ pid, jobId });
          }
        });
        doomed.once('exit', (code) => rej(new Error(`Crash worker exited early: ${code}`)));
      });

      process.kill(info.pid, 'SIGKILL');
      await waitForExit(doomed);

      // Immediately after kill while TTL (2s) holds: observer sees active job cleanly
      const beforeExpiry = await observerInst.svc.getImportJob('crash-user-sec3', info.jobId);
      assert.equal(beforeExpiry.status, 'active');

      // Wait for 2s TTL expiry -> observer's recoverIfInterrupted runs safely when lock disappears
      await sleep(2400);
      const afterExpiry = await observerInst.svc.getImportJob('crash-user-sec3', info.jobId);
      console.log(`[3B-5] Post-SIGKILL recovery state: status=${afterExpiry.status}, stage=${afterExpiry.stage}, error=${afterExpiry.error}`);
      assert.equal(afterExpiry.status, 'failed');
      assert.equal(afterExpiry.stage, 'failed');
      assert(afterExpiry.error && afterExpiry.error.length > 0);

      // Also confirm capacity leases for crash-user-sec3 expired and new import works cleanly
      const freshAfterCrash = await observerInst.svc.startUrlImport('crash-user-sec3', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'after-crash-2',
        waitForCompletion: true,
      });
      assert.equal(freshAfterCrash.stage, 'completed');

      await observerInst.svc.onModuleDestroy();
      await observerCache.onModuleDestroy();
    }
    console.log('[3B-5] PASSED.');

    await cleanupPrefix();

    // ---- 3B-6: Graceful Shutdown (onModuleDestroy) Releases Lock & Capacity Leases ----
    console.log('[3B-6] Testing graceful shutdown (onModuleDestroy) lock & capacity release...');
    {
      const cA = createRedisCache();
      const cB = createRedisCache();
      await Promise.all([waitForRedis(cA), waitForRedis(cB)]);
      const shutInst = buildPlaylistImportInstance(cA, {
        instanceTag: 'shutA',
        matchDelayMs: 600,
        trackCount: 4,
      });
      const recInst = buildPlaylistImportInstance(cB, { instanceTag: 'recB', trackCount: 2 });

      const activeJob = await shutInst.svc.startUrlImport('shut-u1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'shut-key-1',
        waitForCompletion: false,
      });
      await sleep(80);
      await shutInst.svc.onModuleDestroy();

      // Immediately after graceful shutdown, Instance B observes interrupted/failed state and shut-u1 capacity is free
      const snapAfterShutdown = await recInst.svc.getImportJob('shut-u1', activeJob.jobId);
      assert.equal(snapAfterShutdown.status, 'failed');
      const replacement = await recInst.svc.startUrlImport('shut-u1', {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'shut-key-2',
        waitForCompletion: true,
      });
      assert.equal(replacement.stage, 'completed');

      await recInst.svc.onModuleDestroy();
      await cA.onModuleDestroy();
      await cB.onModuleDestroy();
    }
    console.log('[3B-6] PASSED.');

    console.log('ALL SECTION 3 MULTI-INSTANCE & MULTI-PROCESS PLAYLIST IMPORT CHECKS PASSED.');
  } finally {
    raw.disconnect();
  }
}

if (process.env.RUN_WORKER === '1') {
  runWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runCoordinator().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
