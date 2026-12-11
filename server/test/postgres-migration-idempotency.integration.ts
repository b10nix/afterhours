import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { DataSource, MigrationInterface } from 'typeorm';
import {
  DOMAIN_ENTITIES,
  Playlist,
  PlaylistItem,
  Track,
  TrackSource,
  User,
} from '../src/database/entities';
import { PlaylistImportIdempotency1700000000024 } from '../src/database/migrations/1700000000024-PlaylistImportIdempotency';
import { RedisCacheService } from '../src/providers/cache/redis-cache.service';
import { PlaylistImportService } from '../src/playlists/playlist-import.service';
import { PlaylistsService } from '../src/playlists/playlists.service';

const PG_URL =
  process.env.TEST_DATABASE_URL ||
  'postgresql://ah_test:ah_test_pw@127.0.0.1:5499/afterhours_final_test';
const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6399';

function assertIsolatedTargets(pgUrl: string, redisUrl: string): void {
  const pg = new URL(pgUrl);
  assert(
    pg.hostname === '127.0.0.1' || pg.hostname === 'localhost',
    `Refusing non-loopback Postgres target: ${pg.hostname}`,
  );
  assert.equal(
    pg.port,
    '5499',
    `Refusing unexpected Postgres port ${pg.port}; expected disposable container 5499`,
  );
  assert.equal(pg.pathname, '/afterhours_final_test');

  const rd = new URL(redisUrl);
  assert(
    rd.hostname === '127.0.0.1' || rd.hostname === 'localhost',
    `Refusing non-loopback Redis target: ${rd.hostname}`,
  );
  assert.equal(
    rd.port,
    '6399',
    `Refusing unexpected Redis port ${rd.port}; expected disposable container 6399`,
  );
}

function loadMigrationClasses(upToTimestampPrefix: string): Array<new () => MigrationInterface> {
  const migrationsDir = path.resolve(__dirname, '../src/database/migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => /^\d+-.+\.ts$/.test(f) && !f.endsWith('.spec.ts'))
    .sort();

  const classes: Array<new () => MigrationInterface> = [];
  for (const file of files) {
    const ts = file.split('-')[0];
    if (ts > upToTimestampPrefix) continue;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(path.join(migrationsDir, file));
    for (const exported of Object.values(mod)) {
      if (typeof exported === 'function' && exported.prototype?.up && exported.prototype?.down) {
        classes.push(exported as new () => MigrationInterface);
      }
    }
  }
  return classes;
}

async function waitForRedis(cache: RedisCacheService, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cache.isUsingRedis()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('RedisCacheService did not become ready');
}

async function main(): Promise<void> {
  assertIsolatedTargets(PG_URL, REDIS_URL);

  const rawRedis = new Redis(REDIS_URL);
  rawRedis.on('error', () => {});
  await rawRedis.flushdb();

  // ---- 4A: Clean DB Bootstrap & Run Migrations 0000..0023 first ----
  console.log('[4A] Resetting clean schema & executing baseline migrations 0000..0023...');
  const adminDs = new DataSource({
    type: 'postgres',
    url: PG_URL,
    entities: [],
    migrations: [],
    synchronize: false,
  });
  await adminDs.initialize();

  let uuidOsspRequiredManually = false;
  try {
    await adminDs.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  } finally {
    await adminDs.destroy();
  }

  // First attempt baseline migrations 0000..0023 directly to test whether uuid-ossp is created automatically
  const pre24Classes = loadMigrationClasses('1700000000023');
  assert.equal(pre24Classes.length, 24, `Expected 24 baseline migrations (0000..0023), found ${pre24Classes.length}`);

  const baselineDs = new DataSource({
    type: 'postgres',
    url: PG_URL,
    entities: DOMAIN_ENTITIES,
    migrations: pre24Classes,
    synchronize: false,
  });
  await baselineDs.initialize();
  try {
    try {
      await baselineDs.runMigrations();
    } catch (err: any) {
      if (String(err?.message || '').includes('uuid_generate_v4')) {
        uuidOsspRequiredManually = true;
        console.log(
          '[4A] Observed clean Postgres 16 DB requires pre-existing uuid-ossp extension before migration 0013 (production has uuid-ossp installed). Installing uuid-ossp on disposable DB and continuing...',
        );
        await baselineDs.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');
        await baselineDs.runMigrations();
      } else {
        throw err;
      }
    }
    console.log(`[4A] Baseline migrations 0000..0023 complete (uuidOsspRequiredManually=${uuidOsspRequiredManually}).`);

    // Seed an ordinary user + two ordinary user playlists (pre-0024, import_job_id will be NULL) + a baseline Track
    const userRepo = baselineDs.getRepository(User);
    const seedUser = await userRepo.save(userRepo.create({}));
    const ordinaryId1 = crypto.randomUUID();
    const ordinaryId2 = crypto.randomUUID();
    await baselineDs.query(
      `INSERT INTO "playlists" ("id", "user_id", "title", "description", "is_public") VALUES ($1, $2, $3, $4, true), ($5, $2, $6, $7, false)`,
      [ordinaryId1, seedUser.id, 'Ordinary Existing Mix 1', 'Pre-0024 playlist', ordinaryId2, 'Ordinary Existing Mix 2', null],
    );
    console.log(`[4A] Seeded ordinary user playlists pre-0024: userId=${seedUser.id}, pl1=${ordinaryId1}, pl2=${ordinaryId2}`);
  } finally {
    await baselineDs.destroy();
  }

  // ---- Execute 0024 Migration up() ----
  console.log('[4A] Executing 1700000000024-PlaylistImportIdempotency UP...');
  const migDs = new DataSource({
    type: 'postgres',
    url: PG_URL,
    entities: DOMAIN_ENTITIES,
    migrations: [...pre24Classes, PlaylistImportIdempotency1700000000024],
    synchronize: false,
  });
  await migDs.initialize();

  const cache = new RedisCacheService(
    new ConfigService({ redis: { enabled: true, url: REDIS_URL } }),
  );
  await waitForRedis(cache);

  try {
    const applied = await migDs.runMigrations();
    assert.equal(applied.length, 1, `Expected strictly 1 pending migration (0024), got ${applied.length}`);
    assert.equal(applied[0].name, 'PlaylistImportIdempotency1700000000024');

    const migrationRows = await migDs.query(
      `SELECT "name" FROM "migrations" ORDER BY "id" DESC LIMIT 3`,
    );
    console.log('[4A] Latest rows in migrations table:', JSON.stringify(migrationRows));
    assert.equal(migrationRows[0]?.name, 'PlaylistImportIdempotency1700000000024');

    // ---- 4B: PostgreSQL Catalog Inspection ----
    console.log('[4B] Inspecting actual PostgreSQL catalog...');
    const colRows = await migDs.query(`
      SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'playlists' AND column_name = 'import_job_id'
    `);
    console.log('[4B] Column metadata:', JSON.stringify(colRows));
    assert.equal(colRows.length, 1);
    assert.equal(colRows[0].data_type, 'character varying');
    assert.equal(colRows[0].character_maximum_length, 64);
    assert.equal(colRows[0].is_nullable, 'YES');

    const idxRows = await migDs.query(`
      SELECT
        i.relname AS index_name,
        ix.indisunique AS is_unique,
        pg_get_indexdef(ix.indexrelid) AS index_def
      FROM pg_class t
      JOIN pg_index ix ON t.oid = ix.indrelid
      JOIN pg_class i ON i.oid = ix.indexrelid
      WHERE t.relname = 'playlists' AND i.relname = 'UQ_playlists_import_job_id'
    `);
    console.log('[4B] Index metadata:', JSON.stringify(idxRows));
    assert.equal(idxRows.length, 1);
    assert.equal(idxRows[0].is_unique, true);
    assert(/WHERE\s*\(?"?import_job_id"?\s+IS NOT NULL\)?/i.test(idxRows[0].index_def));

    const fkRows = await migDs.query(`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'playlist_items'::regclass AND contype = 'f'
    `);
    console.log('[4B] playlist_items foreign keys:', JSON.stringify(fkRows));

    // Verify multiple ordinary playlists with import_job_id IS NULL coexist cleanly
    const plRepo = migDs.getRepository(Playlist);
    const piRepo = migDs.getRepository(PlaylistItem);
    const trackRepo = migDs.getRepository(Track);
    const trackSourceRepo = migDs.getRepository(TrackSource);
    const userRepo = migDs.getRepository(User);
    const [seedUser] = await userRepo.find({ take: 1 });
    assert(seedUser);

    const ordinaryRows = await plRepo.find({ where: { userId: seedUser.id } });
    assert.equal(ordinaryRows.length, 2);
    assert(ordinaryRows.every((p) => p.importJobId === null));

    const playlistsService = new PlaylistsService(plRepo, piRepo, trackRepo);

    // ---- 4C-1: Real PostgreSQL unique violation 23505 recovery in createImportedPlaylist ----
    console.log('[4C-1] Testing real Postgres 23505 recovery & duplicate tracks preservation...');
    const job1Id = `pg-job-${crypto.randomUUID().slice(0, 12)}`;
    const tExisting = await trackRepo.save(
      trackRepo.create({
        title: 'Seed Real Track',
        artistName: 'Real Artist',
        durationMs: 185_000,
      }),
    );

    const firstPl = await playlistsService.createImportedPlaylist(seedUser.id, {
      title: 'First PG Import',
      isPublic: true,
      importJobId: job1Id,
      items: [
        { trackId: tExisting.id, isAvailable: true },
        { trackId: null, titleOverride: 'Missing Track', artistOverride: 'Ghost', isAvailable: false },
        { trackId: tExisting.id, isAvailable: true }, // duplicate track occurrence!
      ],
    });
    assert.equal(firstPl.items.length, 3);
    assert.equal(firstPl.items[0].trackId, tExisting.id);
    assert.equal(firstPl.items[1].trackId, null);
    assert.equal(firstPl.items[1].isAvailable, false);
    assert.equal(firstPl.items[2].trackId, tExisting.id);
    assert.notEqual(firstPl.items[0].id, firstPl.items[2].id);

    // Second createImportedPlaylist with same importJobId recovers existing playlist cleanly (no duplicate row)
    const recoveredPl = await playlistsService.createImportedPlaylist(seedUser.id, {
      title: 'Duplicate Race Attempt',
      isPublic: true,
      importJobId: job1Id,
      items: [
        { trackId: tExisting.id, isAvailable: true },
        { trackId: null, titleOverride: 'Missing Track', artistOverride: 'Ghost', isAvailable: false },
        { trackId: tExisting.id, isAvailable: true },
      ],
    });
    assert.equal(recoveredPl.id, firstPl.id);
    const countJob1 = await plRepo.count({ where: { importJobId: job1Id } });
    assert.equal(countJob1, 1);

    // Simulate a partial item state on an existing imported playlist (only item 0 saved, missing 1 & 2) -> reconcileExistingImportedPlaylist inserts ONLY missing positions cleanly without duplicating item 0
    const partialJobId = `pg-partial-${crypto.randomUUID().slice(0, 10)}`;
    const partialPlId = crypto.randomUUID();
    await migDs.query(
      `INSERT INTO "playlists" ("id", "user_id", "title", "is_public", "import_job_id") VALUES ($1, $2, 'Partial Pre-Committed', true, $3)`,
      [partialPlId, seedUser.id, partialJobId],
    );
    await piRepo.save(
      piRepo.create({
        playlistId: partialPlId,
        trackId: tExisting.id,
        position: 0,
        isAvailable: true,
      }),
    );
    const reconciledPartial = await playlistsService.createImportedPlaylist(seedUser.id, {
      title: 'Partial Pre-Committed',
      isPublic: true,
      importJobId: partialJobId,
      items: [
        { trackId: tExisting.id, isAvailable: true },
        { trackId: null, titleOverride: 'Missing Track 2', artistOverride: 'Artist 2', isAvailable: false },
        { trackId: tExisting.id, isAvailable: true },
      ],
    });
    assert.equal(reconciledPartial.id, partialPlId);
    assert.equal(reconciledPartial.items.length, 3);
    assert.deepEqual(
      reconciledPartial.items.map((i) => i.position),
      [0, 1, 2],
    );

    // Verify raw SQL INSERT duplicate import_job_id DOES fail with Postgres 23505 at DB level
    let pg23505 = '';
    try {
      await migDs.query(
        `INSERT INTO "playlists" ("id", "user_id", "title", "is_public", "import_job_id") VALUES ($1, $2, 'Raw Dup', true, $3)`,
        [crypto.randomUUID(), seedUser.id, job1Id],
      );
    } catch (err: any) {
      pg23505 = err?.code || err?.driverError?.code || '';
    }
    assert.equal(pg23505, '23505', `Expected Postgres SQLSTATE 23505, got "${pg23505}"`);
    console.log('[4C-1] PASSED (Postgres 23505 enforced + service recovered cleanly).');

    // ---- 4C-2: Post-DB-Commit / Pre-Redis-Snapshot Crash Window + Reorder/Delete Item Retry ----
    console.log('[4C-2] Testing post-DB-commit/pre-Redis-snapshot crash window & item reorder/delete retry...');
    {
      let retryMode = false;
      const extractor: any = {
        detectPlaylistPlatform: (url: string) => ({
          platform: 'spotify',
          normalizedUrl: url,
          externalPlaylistId: 'pg-crash-1',
          hostname: 'open.spotify.com',
        }),
        extractPlaylist: async () => ({
          platform: 'spotify',
          sourceUrl: 'https://open.spotify.com/playlist/pgcrash',
          externalPlaylistId: 'pg-crash-1',
          title: 'Crash Window Playlist',
          coverUrl: null,
          tracks: [
            { position: 0, title: 'Song A', artist: 'Artist A', durationMs: 200_000 },
            { position: 1, title: 'Song B', artist: 'Artist B', durationMs: 210_000 },
            { position: 2, title: 'Song A', artist: 'Artist A', durationMs: 200_000 }, // intentional duplicate
          ],
          isComplete: true,
          truncated: false,
          sourceTrackCount: 3,
          warnings: [],
        }),
      };
      const matcher: any = {
        matchTrack: async (trk: any) => {
          if (trk.position === 1 && !retryMode) {
            return {
              position: 1,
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
              reason: 'Unmatched on pass 1',
            };
          }
          return {
            position: trk.position,
            originalTitle: trk.title,
            originalArtist: trk.artist,
            originalDurationMs: trk.durationMs,
            status: 'youtube_matched',
            provider: 'youtube',
            externalId: trk.position === 1 ? 'yt-song-b-fixed' : 'yt-song-a-dup',
            matchedTitle: trk.title,
            matchedArtist: trk.artist,
            durationMs: trk.durationMs,
            artworkUrl: null,
            matchTier: 'verified_exact',
            matchMethod: 'youtube_verified_exact',
            confidence: 0.98,
            reason: 'Matched',
          };
        },
      };

      // Simulate worker 1 committing to PostgreSQL via playlistsService BEFORE persisting 'completed' snapshot to Redis!
      const wrappedPlaylistsService = new Proxy(playlistsService, {
        get(target, prop, receiver) {
          if (prop === 'createImportedPlaylist') {
            return async (uid: string, params: any) => {
              const committed = await target.createImportedPlaylist(uid, params);
              // Simulate crash right after PostgreSQL commit & before Redis 'completed' snapshot
              throw new Error('SIMULATED_CRASH_AFTER_PG_COMMIT');
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const worker1 = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        wrappedPlaylistsService,
        undefined,
        extractor,
        matcher,
        undefined,
        cache,
      );

      // [4C-2a] Post-DB-commit / Pre-Redis-snapshot crash window reconciliation
      const crashRes = await worker1.startUrlImport(seedUser.id, {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'pg-crash-window-1',
        waitForCompletion: true,
      });
      assert.equal(crashRes.status, 'failed');
      assert.equal(crashRes.playlistId, null, 'Worker 1 died before receiving playlistId back to Redis');

      const committedPl = await plRepo.findOne({
        where: { importJobId: crashRes.jobId },
        relations: ['items'],
      });
      assert(committedPl, 'Playlist should already exist in real PostgreSQL after pre-snapshot crash');
      assert.equal(committedPl.items.length, 3);
      const committedSorted = [...committedPl.items].sort((a, b) => a.position - b.position);
      const crashUnmatchedItem = committedSorted[1];
      assert.equal(crashUnmatchedItem.trackId, null);

      retryMode = true;
      const worker2 = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        playlistsService,
        undefined,
        extractor,
        matcher,
        undefined,
        cache,
      );

      const retried = await worker2.retryImportJob(seedUser.id, crashRes.jobId);
      assert.equal(retried.stage, 'completed');
      assert.equal(retried.playlistId, committedPl.id, 'Retry MUST reconcile existing Postgres playlist, NOT create a second one');
      const totalWithJobId = await plRepo.count({ where: { importJobId: crashRes.jobId } });
      assert.equal(totalWithJobId, 1, 'Expected zero duplicate playlists in PostgreSQL after crash-window retry');
      const reconciledCrashItem = await piRepo.findOne({ where: { id: crashUnmatchedItem.id } });
      assert(reconciledCrashItem && reconciledCrashItem.trackId !== null);
      assert.equal(reconciledCrashItem.isAvailable, true);
      await worker1.onModuleDestroy();
      await worker2.onModuleDestroy();
      console.log('[4C-2a] Post-DB-commit/pre-Redis crash reconciliation PASSED.');

      // [4C-2b] Completed partial import -> user deletes item 0 and reorders item 1 -> pos 5 -> retry updates immutable PlaylistItem.id
      retryMode = false;
      const worker3 = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        playlistsService,
        undefined,
        extractor,
        matcher,
        undefined,
        cache,
      );
      const partialRes = await worker3.startUrlImport(seedUser.id, {
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
        idempotencyKey: 'pg-reorder-retry-1',
        waitForCompletion: true,
      });
      assert.equal(partialRes.stage, 'completed');
      assert.equal(partialRes.summary.unmatched, 1);
      assert(partialRes.playlistId);

      const partialPl = await plRepo.findOne({
        where: { id: partialRes.playlistId },
        relations: ['items'],
      });
      assert(partialPl && partialPl.items.length === 3);
      const sortedPartial = [...partialPl.items].sort((a, b) => a.position - b.position);
      const targetUnmatched = sortedPartial[1];
      assert.equal(targetUnmatched.trackId, null);
      await piRepo.delete({ id: sortedPartial[0].id });
      await piRepo.update({ id: targetUnmatched.id }, { position: 5 });

      retryMode = true;
      const worker4 = new PlaylistImportService(
        trackRepo,
        trackSourceRepo,
        playlistsService,
        undefined,
        extractor,
        matcher,
        undefined,
        cache,
      );
      const retriedReorder = await worker4.retryImportJob(seedUser.id, partialRes.jobId);
      assert.equal(retriedReorder.stage, 'completed');
      assert.equal(retriedReorder.playlistId, partialPl.id);

      const reloadedUnmatched = await piRepo.findOne({ where: { id: targetUnmatched.id } });
      assert(reloadedUnmatched);
      assert(reloadedUnmatched.trackId !== null, 'Expected shifted unmatched PlaylistItem to become playable by ID');
      assert.equal(reloadedUnmatched.isAvailable, true);
      assert.equal(reloadedUnmatched.position, 5, 'Expected position 5 preserved on immutable item');
      assert.equal(await piRepo.count({ where: { playlistId: partialPl.id } }), 2);

      await worker3.onModuleDestroy();
      await worker4.onModuleDestroy();
      console.log('[4C-2b] Immutable PlaylistItem.id reorder/delete retry PASSED.');
    }

    // ---- 4D: Rollback (down()) and Reapply (up()) ----
    console.log('[4D] Testing 0024 rollback down() and clean reapply up()...');
    {
      await migDs.undoLastMigration();
      const colAfterDown = await migDs.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'playlists' AND column_name = 'import_job_id'
      `);
      const idxAfterDown = await migDs.query(`
        SELECT indexname FROM pg_indexes
        WHERE tablename = 'playlists' AND indexname = 'UQ_playlists_import_job_id'
      `);
      assert.equal(colAfterDown.length, 0);
      assert.equal(idxAfterDown.length, 0);

      // Verify ordinary playlists & all user playlists still exist cleanly after down()
      const intactPlaylists = await migDs.query(`SELECT id, title FROM "playlists" ORDER BY title`);
      assert(intactPlaylists.length >= 4, 'All playlists must survive 0024 down() intact');

      // Reapply up() cleanly
      const reapplied = await migDs.runMigrations();
      assert.equal(reapplied.length, 1);
      assert.equal(reapplied[0].name, 'PlaylistImportIdempotency1700000000024');
      const colAfterReup = await migDs.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'playlists' AND column_name = 'import_job_id'
      `);
      assert.equal(colAfterReup.length, 1);
      console.log('[4D] PASSED.');
    }

    console.log('ALL SECTION 4 POSTGRESQL 16 MIGRATION 0024 & IDEMPOTENCY CHECKS PASSED.');
  } finally {
    await cache.onModuleDestroy();
    rawRedis.disconnect();
    await migDs.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
