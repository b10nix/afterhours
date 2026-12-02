import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Milestone 8.0 — Additive CanonicalTrack + TrackAsset Schema & Legacy Backfill
 * Strictly preserves all existing Track, TrackSource, MediaAsset, HotCacheEntry,
 * PlaylistItem, RoomQueueItem, and VaultInventoryItem records.
 */
export class CanonicalTrackAndTrackAsset1700000000017 implements MigrationInterface {
  name = 'CanonicalTrackAndTrackAsset1700000000017';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "canonical_tracks" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "title" varchar(255) NOT NULL,
        "normalized_title" varchar(255) NOT NULL,
        "primary_artist" varchar(255) NOT NULL,
        "normalized_artist" varchar(255) NOT NULL,
        "artists" jsonb NULL,
        "album_title" varchar(255) NULL,
        "duration_ms" integer NOT NULL DEFAULT 0,
        "isrc" varchar(32) NULL,
        "explicit" boolean NULL,
        "release_date" varchar(32) NULL,
        "artwork_url" text NULL,
        "version_type" varchar(32) NOT NULL DEFAULT 'original',
        "version_markers" jsonb NULL,
        "metadata_source" varchar(64) NULL,
        "metadata_confidence" double precision NOT NULL DEFAULT 1.0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_canonical_tracks" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_tracks_title" ON "canonical_tracks" ("title")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_tracks_norm_title" ON "canonical_tracks" ("normalized_title")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_tracks_norm_artist" ON "canonical_tracks" ("normalized_artist")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_tracks_norm_title_artist" ON "canonical_tracks" ("normalized_title", "normalized_artist")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_canonical_tracks_isrc" ON "canonical_tracks" ("isrc")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "track_assets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "canonical_track_id" uuid NOT NULL,
        "legacy_track_id" uuid NULL,
        "source_kind" varchar(32) NOT NULL DEFAULT 'external_track',
        "provider" varchar(64) NOT NULL,
        "provider_track_id" varchar(255) NOT NULL,
        "provider_url" text NULL,
        "asset_type" varchar(32) NOT NULL DEFAULT 'external_stream',
        "availability_state" varchar(32) NOT NULL DEFAULT 'available',
        "playback_capability" varchar(32) NOT NULL DEFAULT 'none',
        "duration_ms" integer NULL,
        "codec" varchar(32) NULL,
        "format" varchar(32) NULL,
        "bitrate_kbps" integer NULL,
        "file_size_bytes" bigint NULL,
        "storage_backend" varchar(64) NULL,
        "storage_key" varchar(512) NULL,
        "media_asset_id" uuid NULL,
        "hot_cache_entry_id" uuid NULL,
        "verification_state" varchar(32) NOT NULL DEFAULT 'unverified',
        "match_confidence" double precision NOT NULL DEFAULT 1.0,
        "match_reason" varchar(255) NULL,
        "original_metadata" jsonb NULL,
        "last_verified_at" timestamptz NULL,
        "last_accessed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_track_assets" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_track_assets_provider_track" UNIQUE ("provider", "provider_track_id"),
        CONSTRAINT "FK_track_assets_canonical_track" FOREIGN KEY ("canonical_track_id") REFERENCES "canonical_tracks"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_track_assets_media_asset" FOREIGN KEY ("media_asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_track_assets_hot_cache_entry" FOREIGN KEY ("hot_cache_entry_id") REFERENCES "hot_cache_entries"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_assets_canonical_track_id" ON "track_assets" ("canonical_track_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_assets_legacy_track_id" ON "track_assets" ("legacy_track_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_assets_media_asset_id" ON "track_assets" ("media_asset_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_assets_hot_cache_entry_id" ON "track_assets" ("hot_cache_entry_id")
    `);

    // Additive nullable FKs on existing tables (zero destructive changes)
    await queryRunner.query(`
      ALTER TABLE "tracks" ADD COLUMN IF NOT EXISTS "canonical_track_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tracks_canonical_track_id" ON "tracks" ("canonical_track_id")
    `);
    await queryRunner.query(`
      ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "canonical_track_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "track_asset_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_media_assets_canonical_track_id" ON "media_assets" ("canonical_track_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_media_assets_track_asset_id" ON "media_assets" ("track_asset_id")
    `);
    await queryRunner.query(`
      ALTER TABLE "hot_cache_entries" ADD COLUMN IF NOT EXISTS "canonical_track_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "hot_cache_entries" ADD COLUMN IF NOT EXISTS "track_asset_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_hot_cache_entries_canonical_track_id" ON "hot_cache_entries" ("canonical_track_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_hot_cache_entries_track_asset_id" ON "hot_cache_entries" ("track_asset_id")
    `);

    // Deterministic, repeatable backfill for existing Track + TrackSource + MediaAsset + HotCacheEntry rows.
    // Reuses Track.id as initial CanonicalTrack.id where canonical_track_id IS NULL so legacy mappings are 1:1 and deterministic.
    await queryRunner.query(`
      INSERT INTO "canonical_tracks" (
        "id", "title", "normalized_title", "primary_artist", "normalized_artist",
        "album_title", "duration_ms", "isrc", "artwork_url", "version_type",
        "metadata_source", "metadata_confidence", "created_at", "updated_at"
      )
      SELECT
        t."id",
        t."title",
        LOWER(TRIM(REGEXP_REPLACE(COALESCE(t."title", ''), '\\s+', ' ', 'g'))),
        COALESCE(NULLIF(TRIM(t."artist_name"), ''), 'Unknown Artist'),
        LOWER(TRIM(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(t."artist_name"), ''), 'Unknown Artist'), '\\s+', ' ', 'g'))),
        t."album_title",
        COALESCE(t."duration_ms", 0),
        t."isrc",
        t."cover_url",
        COALESCE(t."recording_type", 'original'),
        'legacy_backfill',
        1.0,
        t."created_at",
        t."updated_at"
      FROM "tracks" t
      WHERE t."canonical_track_id" IS NULL
      ON CONFLICT ("id") DO NOTHING
    `);

    await queryRunner.query(`
      UPDATE "tracks" SET "canonical_track_id" = "id"
      WHERE "canonical_track_id" IS NULL
    `);

    // Backfill TrackAssets from existing track_sources joined with media_assets
    await queryRunner.query(`
      INSERT INTO "track_assets" (
        "canonical_track_id", "legacy_track_id", "source_kind", "provider", "provider_track_id",
        "asset_type", "availability_state", "playback_capability", "duration_ms",
        "codec", "format", "bitrate_kbps", "file_size_bytes", "storage_backend",
        "storage_key", "media_asset_id", "verification_state", "match_confidence",
        "match_reason", "last_verified_at", "created_at", "updated_at"
      )
      SELECT
        COALESCE(t."canonical_track_id", ts."track_id"),
        ts."track_id",
        CASE
          WHEN ts."provider" = 'telegram_vault' THEN 'vault_object'
          WHEN ts."media_asset_id" IS NOT NULL THEN 'stored_media'
          ELSE 'external_track'
        END,
        LOWER(ts."provider"),
        COALESCE(
          NULLIF(ts."external_id", ''),
          CASE
            WHEN ts."telegram_chat_id" IS NOT NULL AND ts."telegram_message_id" IS NOT NULL
              THEN ts."telegram_chat_id"::text || ':' || ts."telegram_message_id"::text
            ELSE ts."id"::text
          END
        ),
        CASE
          WHEN ts."provider" = 'telegram_vault' THEN 'vault'
          WHEN ma."asset_type" IS NOT NULL THEN ma."asset_type"
          ELSE 'external_stream'
        END,
        CASE WHEN ts."status" = 'broken' THEN 'unavailable' ELSE 'available' END,
        'stream',
        COALESCE(ma."duration_ms", t."duration_ms"),
        ma."codec",
        t."audio_format",
        t."bitrate_kbps",
        ma."file_size_bytes",
        ma."storage_backend",
        ma."storage_key",
        ts."media_asset_id",
        CASE
          WHEN ma."verification_status" = 'verified' THEN 'verified'
          WHEN ma."verification_status" = 'failed' THEN 'failed'
          ELSE 'unverified'
        END,
        1.0,
        'legacy_track_source_backfill',
        ts."last_verified_at",
        ts."created_at",
        ts."updated_at"
      FROM "track_sources" ts
      INNER JOIN "tracks" t ON t."id" = ts."track_id"
      LEFT JOIN "media_assets" ma ON ma."id" = ts."media_asset_id"
      ON CONFLICT ("provider", "provider_track_id") DO NOTHING
    `);

    // Link media_assets -> canonical_track_id & track_asset_id
    await queryRunner.query(`
      UPDATE "media_assets" ma
      SET
        "canonical_track_id" = COALESCE(ma."canonical_track_id", ta."canonical_track_id"),
        "track_asset_id" = COALESCE(ma."track_asset_id", ta."id")
      FROM "track_assets" ta
      WHERE ta."media_asset_id" = ma."id"
        AND (ma."canonical_track_id" IS NULL OR ma."track_asset_id" IS NULL)
    `);

    // Link existing hot_cache_entries to matching TrackAssets & CanonicalTracks
    await queryRunner.query(`
      UPDATE "hot_cache_entries" hc
      SET
        "canonical_track_id" = COALESCE(hc."canonical_track_id", ta."canonical_track_id"),
        "track_asset_id" = COALESCE(hc."track_asset_id", ta."id")
      FROM "track_assets" ta
      WHERE LOWER(hc."provider") = ta."provider"
        AND hc."external_id" = ta."provider_track_id"
        AND (hc."canonical_track_id" IS NULL OR hc."track_asset_id" IS NULL)
    `);

    await queryRunner.query(`
      UPDATE "track_assets" ta
      SET "hot_cache_entry_id" = hc."id"
      FROM "hot_cache_entries" hc
      WHERE LOWER(hc."provider") = ta."provider"
        AND hc."external_id" = ta."provider_track_id"
        AND ta."hot_cache_entry_id" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_hot_cache_entries_track_asset_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_hot_cache_entries_canonical_track_id"`);
    await queryRunner.query(`ALTER TABLE "hot_cache_entries" DROP COLUMN IF EXISTS "track_asset_id"`);
    await queryRunner.query(`ALTER TABLE "hot_cache_entries" DROP COLUMN IF EXISTS "canonical_track_id"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_media_assets_track_asset_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_media_assets_canonical_track_id"`);
    await queryRunner.query(`ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "track_asset_id"`);
    await queryRunner.query(`ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "canonical_track_id"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tracks_canonical_track_id"`);
    await queryRunner.query(`ALTER TABLE "tracks" DROP COLUMN IF EXISTS "canonical_track_id"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_assets_hot_cache_entry_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_assets_media_asset_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_assets_legacy_track_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_assets_canonical_track_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "track_assets"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_canonical_tracks_isrc"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_canonical_tracks_norm_title_artist"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_canonical_tracks_norm_artist"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_canonical_tracks_norm_title"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_canonical_tracks_title"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "canonical_tracks"`);
  }
}
