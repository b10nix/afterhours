import { MigrationInterface, QueryRunner } from 'typeorm';

export class MultiSourceHotCache1700000000013 implements MigrationInterface {
  name = 'MultiSourceHotCache1700000000013';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "hot_cache_entries" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "provider" varchar(32) NOT NULL,
        "external_id" varchar(255) NOT NULL,
        "storage_backend" varchar(64) NOT NULL DEFAULT 'local_disk',
        "storage_key" varchar(512) NOT NULL,
        "status" varchar(32) NOT NULL DEFAULT 'downloading',
        "title" varchar(255) NULL,
        "artist_name" varchar(255) NULL,
        "codec" varchar(32) NULL,
        "container" varchar(16) NULL,
        "bitrate_kbps" int NULL,
        "duration_ms" int NOT NULL DEFAULT 0,
        "file_size_bytes" bigint NOT NULL DEFAULT '0',
        "sha256" varchar(64) NULL,
        "pinned" boolean NOT NULL DEFAULT false,
        "hit_count" int NOT NULL DEFAULT 0,
        "last_error" text NULL,
        "last_accessed_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_hot_cache_entries" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_hot_cache_provider_external_id"
      ON "hot_cache_entries" ("provider", "external_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_hot_cache_status_last_accessed"
      ON "hot_cache_entries" ("status", "last_accessed_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_hot_cache_status_last_accessed"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_hot_cache_provider_external_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "hot_cache_entries"`);
  }
}
