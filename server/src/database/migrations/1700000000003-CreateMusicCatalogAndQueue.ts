import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMusicCatalogAndQueue1700000000003 implements MigrationInterface {
  name = 'CreateMusicCatalogAndQueue1700000000003';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. artists
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "artists" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(255) NOT NULL,
        "name_normalized" varchar(255) NOT NULL,
        "artwork_url" text NULL,
        "bio" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_artists_name" ON "artists"("name");
      CREATE INDEX IF NOT EXISTS "IDX_artists_name_normalized" ON "artists"("name_normalized");
    `);

    // 2. albums
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "albums" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(255) NOT NULL,
        "title_normalized" varchar(255) NOT NULL,
        "artist_id" uuid NULL REFERENCES "artists"("id") ON DELETE SET NULL,
        "release_year" integer NULL,
        "cover_url" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_albums_title" ON "albums"("title");
      CREATE INDEX IF NOT EXISTS "IDX_albums_title_normalized" ON "albums"("title_normalized");
      CREATE INDEX IF NOT EXISTS "IDX_albums_artist_id" ON "albums"("artist_id");
    `);

    // 3. genres
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "genres" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(128) NOT NULL UNIQUE,
        "name_normalized" varchar(128) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_genres_name_normalized" ON "genres"("name_normalized");
    `);

    // 4. tracks extensions
    await queryRunner.query(`
      ALTER TABLE "tracks"
        ADD COLUMN IF NOT EXISTS "artist_id" uuid NULL REFERENCES "artists"("id") ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS "artist_name" varchar(255) NULL,
        ADD COLUMN IF NOT EXISTS "album_id" uuid NULL REFERENCES "albums"("id") ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS "album_title" varchar(255) NULL,
        ADD COLUMN IF NOT EXISTS "track_number" integer NULL,
        ADD COLUMN IF NOT EXISTS "disc_number" integer NULL,
        ADD COLUMN IF NOT EXISTS "audio_format" varchar(32) NULL,
        ADD COLUMN IF NOT EXISTS "bitrate_kbps" integer NULL,
        ADD COLUMN IF NOT EXISTS "metadata_status" varchar(32) NOT NULL DEFAULT 'verified';

      CREATE INDEX IF NOT EXISTS "IDX_tracks_artist_id" ON "tracks"("artist_id");
      CREATE INDEX IF NOT EXISTS "IDX_tracks_album_id" ON "tracks"("album_id");
      CREATE INDEX IF NOT EXISTS "IDX_tracks_artist_name" ON "tracks"("artist_name");
    `);

    // 5. room_queue_items
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "room_queue_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "room_id" uuid NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
        "track_id" uuid NOT NULL REFERENCES "tracks"("id") ON DELETE CASCADE,
        "position" integer NOT NULL,
        "added_by_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_room_queue_items_room_position" ON "room_queue_items"("room_id", "position");
    `);

    // 6. track_lyrics
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "track_lyrics" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "track_id" uuid NOT NULL UNIQUE REFERENCES "tracks"("id") ON DELETE CASCADE,
        "plain_lyrics" text NULL,
        "synced_lyrics" text NULL,
        "is_synced" boolean NOT NULL DEFAULT false,
        "provider" varchar(32) NOT NULL DEFAULT 'lrclib',
        "provider_track_id" varchar(255) NULL,
        "cached_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_track_lyrics_track_id" ON "track_lyrics"("track_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "track_lyrics";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "room_queue_items";`);
    await queryRunner.query(`
      ALTER TABLE "tracks"
        DROP COLUMN IF EXISTS "artist_id",
        DROP COLUMN IF EXISTS "artist_name",
        DROP COLUMN IF EXISTS "album_id",
        DROP COLUMN IF EXISTS "album_title",
        DROP COLUMN IF EXISTS "track_number",
        DROP COLUMN IF EXISTS "disc_number",
        DROP COLUMN IF EXISTS "audio_format",
        DROP COLUMN IF EXISTS "bitrate_kbps",
        DROP COLUMN IF EXISTS "metadata_status";
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "genres";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "albums";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "artists";`);
  }
}
