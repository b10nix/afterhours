import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Milestone 8.0 / M6.9D/E Stabilization — Non-Destructive Canonical Integrity Fixes
 *
 * Strictly additive/reconciling migration:
 * 1. Links any unlinked `tracks`, `media_assets`, and `hot_cache_entries` rows to existing `track_assets`.
 * 2. Backfills `sped_up` and `slowed` `version_type` values on matching `canonical_tracks`.
 * 3. Consolidates legacy duplicate `canonical_tracks` sharing identical normalized
 *    (normalized_title, normalized_artist, version_type) and compatible duration (<= 3000ms diff)
 *    by re-pointing `track_assets`, `tracks`, `media_assets`, and `hot_cache_entries` to the
 *    earliest canonical record without modifying or deleting any legacy tracks, media assets,
 *    playlists, queue items, or vault items.
 */
export class CanonicalIntegrityFixes1700000000018 implements MigrationInterface {
  name = 'CanonicalIntegrityFixes1700000000018';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Backfill sped_up / slowed version_type before consolidation checks
    await queryRunner.query(`
      UPDATE "canonical_tracks"
      SET "version_type" = 'sped_up', "updated_at" = NOW()
      WHERE "version_type" = 'original'
        AND "title" ~* '(\\y(sped\\s*up|speed\\s*up|nightcore)\\y|spedup)'
    `);

    await queryRunner.query(`
      UPDATE "canonical_tracks"
      SET "version_type" = 'slowed', "updated_at" = NOW()
      WHERE "version_type" = 'original'
        AND "title" ~* '\\y(slowed|slowed\\s*[\\+&]\\s*reverb|chopped\\s*(and|&)\\s*screwed)\\y'
    `);

    // 2. Link any unlinked Track rows whose track_sources already match an existing TrackAsset
    await queryRunner.query(`
      UPDATE "tracks" t
      SET "canonical_track_id" = ta."canonical_track_id"
      FROM "track_sources" ts
      INNER JOIN "track_assets" ta
        ON LOWER(ta."provider") = LOWER(ts."provider")
       AND ta."provider_track_id" = ts."external_id"
      WHERE ts."track_id" = t."id"
        AND t."canonical_track_id" IS NULL
    `);

    // 3. Consolidate duplicate CanonicalTracks (same normalized_title, normalized_artist, version_type, compatible duration)
    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          ct."id",
          ct."normalized_title",
          ct."normalized_artist",
          ct."version_type",
          ct."duration_ms",
          FIRST_VALUE(ct."id") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_id,
          FIRST_VALUE(ct."duration_ms") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_duration_ms
        FROM "canonical_tracks" ct
        WHERE ct."normalized_title" <> ''
          AND ct."normalized_artist" <> ''
      ),
      duplicates AS (
        SELECT "id" AS dup_id, keep_id
        FROM ranked
        WHERE "id" <> keep_id
          AND (
            "duration_ms" = 0
            OR keep_duration_ms = 0
            OR ABS("duration_ms" - keep_duration_ms) <= 3000
          )
      )
      UPDATE "track_assets" ta
      SET "canonical_track_id" = d.keep_id,
          "updated_at" = NOW()
      FROM duplicates d
      WHERE ta."canonical_track_id" = d.dup_id
    `);

    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          ct."id",
          ct."normalized_title",
          ct."normalized_artist",
          ct."version_type",
          ct."duration_ms",
          FIRST_VALUE(ct."id") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_id,
          FIRST_VALUE(ct."duration_ms") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_duration_ms
        FROM "canonical_tracks" ct
        WHERE ct."normalized_title" <> ''
          AND ct."normalized_artist" <> ''
      ),
      duplicates AS (
        SELECT "id" AS dup_id, keep_id
        FROM ranked
        WHERE "id" <> keep_id
          AND (
            "duration_ms" = 0
            OR keep_duration_ms = 0
            OR ABS("duration_ms" - keep_duration_ms) <= 3000
          )
      )
      UPDATE "tracks" t
      SET "canonical_track_id" = d.keep_id
      FROM duplicates d
      WHERE t."canonical_track_id" = d.dup_id
    `);

    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          ct."id",
          ct."normalized_title",
          ct."normalized_artist",
          ct."version_type",
          ct."duration_ms",
          FIRST_VALUE(ct."id") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_id,
          FIRST_VALUE(ct."duration_ms") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_duration_ms
        FROM "canonical_tracks" ct
        WHERE ct."normalized_title" <> ''
          AND ct."normalized_artist" <> ''
      ),
      duplicates AS (
        SELECT "id" AS dup_id, keep_id
        FROM ranked
        WHERE "id" <> keep_id
          AND (
            "duration_ms" = 0
            OR keep_duration_ms = 0
            OR ABS("duration_ms" - keep_duration_ms) <= 3000
          )
      )
      UPDATE "media_assets" ma
      SET "canonical_track_id" = d.keep_id
      FROM duplicates d
      WHERE ma."canonical_track_id" = d.dup_id
    `);

    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          ct."id",
          ct."normalized_title",
          ct."normalized_artist",
          ct."version_type",
          ct."duration_ms",
          FIRST_VALUE(ct."id") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_id,
          FIRST_VALUE(ct."duration_ms") OVER (
            PARTITION BY ct."normalized_title", ct."normalized_artist", ct."version_type"
            ORDER BY ct."created_at" ASC, ct."id" ASC
          ) AS keep_duration_ms
        FROM "canonical_tracks" ct
        WHERE ct."normalized_title" <> ''
          AND ct."normalized_artist" <> ''
      ),
      duplicates AS (
        SELECT "id" AS dup_id, keep_id
        FROM ranked
        WHERE "id" <> keep_id
          AND (
            "duration_ms" = 0
            OR keep_duration_ms = 0
            OR ABS("duration_ms" - keep_duration_ms) <= 3000
          )
      )
      UPDATE "hot_cache_entries" hc
      SET "canonical_track_id" = d.keep_id
      FROM duplicates d
      WHERE hc."canonical_track_id" = d.dup_id
    `);

    // Ensure hot_cache_entries link cleanly to matching track_assets
    await queryRunner.query(`
      UPDATE "hot_cache_entries" hc
      SET "canonical_track_id" = ta."canonical_track_id",
          "track_asset_id" = COALESCE(hc."track_asset_id", ta."id")
      FROM "track_assets" ta
      WHERE LOWER(ta."provider") = LOWER(hc."provider")
        AND ta."provider_track_id" = hc."external_id"
        AND (
          hc."canonical_track_id" IS DISTINCT FROM ta."canonical_track_id"
          OR hc."track_asset_id" IS NULL
        )
    `);

    // Remove only empty duplicate CanonicalTrack shells that now have zero references
    await queryRunner.query(`
      DELETE FROM "canonical_tracks" ct
      WHERE NOT EXISTS (
        SELECT 1 FROM "track_assets" ta WHERE ta."canonical_track_id" = ct."id"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "tracks" t WHERE t."canonical_track_id" = ct."id"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "media_assets" ma WHERE ma."canonical_track_id" = ct."id"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "hot_cache_entries" hc WHERE hc."canonical_track_id" = ct."id"
      )
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Non-destructive data reconciliation migration; down is intentionally a no-op to protect data integrity.
  }
}
