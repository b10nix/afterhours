import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Milestone 8.1 — Additive Album & Artist Catalog Schema + Relationships
 *
 * Strictly preserves all existing Track, Album, Artist, CanonicalTrack, TrackAsset,
 * Playlist, Room, MediaAsset, HotCacheEntry, and VaultInventoryItem records.
 */
export class AlbumArtistCatalogSystem1700000000019 implements MigrationInterface {
  name = 'AlbumArtistCatalogSystem1700000000019';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Additive provider & catalog columns on artists
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "provider" varchar(64) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "provider_artist_id" varchar(255) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "external_url" text NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "verified" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "fan_count" integer NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "album_count" integer NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "availability_state" varchar(32) NOT NULL DEFAULT 'available'
    `);
    await queryRunner.query(`
      ALTER TABLE "artists" ADD COLUMN IF NOT EXISTS "provider_metadata" jsonb NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_artists_provider" ON "artists" ("provider")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_artists_provider_artist_id" ON "artists" ("provider_artist_id")
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'UQ_artists_provider_artist'
        ) THEN
          ALTER TABLE "artists"
            ADD CONSTRAINT "UQ_artists_provider_artist" UNIQUE ("provider", "provider_artist_id");
        END IF;
      END $$;
    `);

    // 2. Additive provider & catalog columns on albums
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "provider" varchar(64) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "provider_album_id" varchar(255) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "album_type" varchar(32) NOT NULL DEFAULT 'album'
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "release_date" varchar(32) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "track_count" integer NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "explicit" boolean NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "external_url" text NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "availability_state" varchar(32) NOT NULL DEFAULT 'available'
    `);
    await queryRunner.query(`
      ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "provider_metadata" jsonb NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_albums_provider" ON "albums" ("provider")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_albums_provider_album_id" ON "albums" ("provider_album_id")
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'UQ_albums_provider_album'
        ) THEN
          ALTER TABLE "albums"
            ADD CONSTRAINT "UQ_albums_provider_album" UNIQUE ("provider", "provider_album_id");
        END IF;
      END $$;
    `);

    // 3. Ordered Album <-> CanonicalTrack relationship table
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "album_tracks" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "album_id" uuid NOT NULL,
        "canonical_track_id" uuid NOT NULL,
        "track_position" integer NOT NULL,
        "disc_number" integer NOT NULL DEFAULT 1,
        "provider_track_id" varchar(255) NULL,
        "track_title_snapshot" varchar(255) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_album_tracks" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_album_tracks_album_disc_pos" UNIQUE ("album_id", "disc_number", "track_position"),
        CONSTRAINT "FK_album_tracks_album" FOREIGN KEY ("album_id") REFERENCES "albums"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_album_tracks_canonical_track" FOREIGN KEY ("canonical_track_id") REFERENCES "canonical_tracks"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_album_tracks_album_order" ON "album_tracks" ("album_id", "disc_number", "track_position")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_album_tracks_canonical_track_id" ON "album_tracks" ("canonical_track_id")
    `);

    // 4. Normalized artist credit relationship tables (AlbumArtist & CanonicalTrackArtist)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "album_artists" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "album_id" uuid NOT NULL,
        "artist_id" uuid NOT NULL,
        "role" varchar(32) NOT NULL DEFAULT 'primary',
        "position" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_album_artists" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_album_artists_album_artist_role" UNIQUE ("album_id", "artist_id", "role"),
        CONSTRAINT "FK_album_artists_album" FOREIGN KEY ("album_id") REFERENCES "albums"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_album_artists_artist" FOREIGN KEY ("artist_id") REFERENCES "artists"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_album_artists_album_id" ON "album_artists" ("album_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_album_artists_artist_id" ON "album_artists" ("artist_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "canonical_track_artists" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "canonical_track_id" uuid NOT NULL,
        "artist_id" uuid NOT NULL,
        "role" varchar(32) NOT NULL DEFAULT 'primary',
        "position" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_canonical_track_artists" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_canonical_track_artists_track_artist_role" UNIQUE ("canonical_track_id", "artist_id", "role"),
        CONSTRAINT "FK_canonical_track_artists_track" FOREIGN KEY ("canonical_track_id") REFERENCES "canonical_tracks"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_canonical_track_artists_artist" FOREIGN KEY ("artist_id") REFERENCES "artists"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_track_artists_track_id" ON "canonical_track_artists" ("canonical_track_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_track_artists_artist_id" ON "canonical_track_artists" ("artist_id")
    `);

    // 5. Non-destructive backfill for existing local/Vault albums & artist credits
    await queryRunner.query(`
      INSERT INTO "album_tracks" ("album_id", "canonical_track_id", "track_position", "disc_number", "track_title_snapshot")
      SELECT
        t."album_id",
        t."canonical_track_id",
        COALESCE(
          NULLIF(t."track_number", 0),
          (1000 + ROW_NUMBER() OVER (
            PARTITION BY t."album_id", COALESCE(NULLIF(t."disc_number", 0), 1)
            ORDER BY t."created_at" ASC, t."id" ASC
          ))::int
        ),
        COALESCE(NULLIF(t."disc_number", 0), 1),
        t."title"
      FROM "tracks" t
      WHERE t."album_id" IS NOT NULL
        AND t."canonical_track_id" IS NOT NULL
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "album_artists" ("album_id", "artist_id", "role", "position")
      SELECT a."id", a."artist_id", 'album_artist', 0
      FROM "albums" a
      WHERE a."artist_id" IS NOT NULL
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "canonical_track_artists" ("canonical_track_id", "artist_id", "role", "position")
      SELECT t."canonical_track_id", t."artist_id", 'primary', 0
      FROM "tracks" t
      WHERE t."canonical_track_id" IS NOT NULL
        AND t."artist_id" IS NOT NULL
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "canonical_track_artists"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "album_artists"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "album_tracks"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP CONSTRAINT IF EXISTS "UQ_albums_provider_album"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_albums_provider_album_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_albums_provider"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "provider_metadata"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "availability_state"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "external_url"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "explicit"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "track_count"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "release_date"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "album_type"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "provider_album_id"`);
    await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN IF EXISTS "provider"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP CONSTRAINT IF EXISTS "UQ_artists_provider_artist"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_artists_provider_artist_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_artists_provider"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "provider_metadata"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "availability_state"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "album_count"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "fan_count"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "verified"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "external_url"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "provider_artist_id"`);
    await queryRunner.query(`ALTER TABLE "artists" DROP COLUMN IF EXISTS "provider"`);
  }
}
