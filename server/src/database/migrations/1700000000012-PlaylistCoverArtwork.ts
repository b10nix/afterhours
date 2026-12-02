import { MigrationInterface, QueryRunner } from 'typeorm';

export class PlaylistCoverArtwork1700000000012 implements MigrationInterface {
  name = 'PlaylistCoverArtwork1700000000012';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "playlists"
      ADD COLUMN IF NOT EXISTS "cover_url" text NULL,
      ADD COLUMN IF NOT EXISTS "cover_storage_key" text NULL,
      ADD COLUMN IF NOT EXISTS "cover_mime_type" varchar(64) NULL,
      ADD COLUMN IF NOT EXISTS "cover_size_bytes" integer NULL,
      ADD COLUMN IF NOT EXISTS "cover_sha256" varchar(64) NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "playlists"
      DROP COLUMN IF EXISTS "cover_sha256",
      DROP COLUMN IF EXISTS "cover_size_bytes",
      DROP COLUMN IF EXISTS "cover_mime_type",
      DROP COLUMN IF EXISTS "cover_storage_key",
      DROP COLUMN IF EXISTS "cover_url"
    `);
  }
}
