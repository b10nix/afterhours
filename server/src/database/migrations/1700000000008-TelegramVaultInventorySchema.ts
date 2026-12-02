import { MigrationInterface, QueryRunner } from 'typeorm';

export class TelegramVaultInventorySchema1700000000008 implements MigrationInterface {
  name = 'TelegramVaultInventorySchema1700000000008';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "vault_inventory_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "chat_id" bigint NOT NULL,
        "message_id" integer NOT NULL,
        "file_id" varchar(255) NULL,
        "file_unique_id" varchar(255) NULL,
        "telegram_document_id" varchar(64) NULL,
        "access_hash" varchar(64) NULL,
        "mime_type" varchar(128) NULL,
        "file_size_bytes" bigint NULL,
        "duration_sec" integer NULL,
        "filename" varchar(512) NULL,
        "title" varchar(255) NULL,
        "artist_name" varchar(255) NULL,
        "album_name" varchar(255) NULL,
        "codec" varchar(32) NULL,
        "bitrate_kbps" integer NULL,
        "sha256" varchar(64) NULL,
        "message_date" timestamptz NULL,
        "scan_status" varchar(32) NOT NULL DEFAULT 'discovered',
        "import_status" varchar(32) NULL,
        "track_id" uuid NULL REFERENCES "tracks"("id") ON DELETE SET NULL,
        "scanned_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "downloaded_at" timestamptz NULL,
        "imported_at" timestamptz NULL,
        "imported_by_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "error_message" text NULL,
        "retry_count" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "UQ_vault_inventory_chat_message" UNIQUE ("chat_id", "message_id")
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_vault_inventory_scan_status"
        ON "vault_inventory_items"("scan_status");
      CREATE INDEX IF NOT EXISTS "IDX_vault_inventory_file_unique_id"
        ON "vault_inventory_items"("file_unique_id")
        WHERE "file_unique_id" IS NOT NULL;
      CREATE INDEX IF NOT EXISTS "IDX_vault_inventory_sha256"
        ON "vault_inventory_items"("sha256")
        WHERE "sha256" IS NOT NULL;
      CREATE INDEX IF NOT EXISTS "IDX_vault_inventory_track_id"
        ON "vault_inventory_items"("track_id")
        WHERE "track_id" IS NOT NULL;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "vault_scan_checkpoints" (
        "chat_id" bigint PRIMARY KEY,
        "last_scanned_message_id" integer NOT NULL DEFAULT 0,
        "highest_seen_message_id" integer NOT NULL DEFAULT 0,
        "total_messages_scanned" integer NOT NULL DEFAULT 0,
        "total_audio_found" integer NOT NULL DEFAULT 0,
        "scan_direction" varchar(16) NOT NULL DEFAULT 'forward',
        "last_scan_status" varchar(32) NOT NULL DEFAULT 'idle',
        "last_scan_error" text NULL,
        "last_scan_started_at" timestamptz NULL,
        "last_scan_completed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await queryRunner.query(`
      ALTER TABLE "track_sources"
        ADD COLUMN IF NOT EXISTS "telegram_chat_id" bigint NULL,
        ADD COLUMN IF NOT EXISTS "telegram_message_id" integer NULL,
        ADD COLUMN IF NOT EXISTS "telegram_file_unique_id" varchar(255) NULL;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_sources_telegram_chat_message"
        ON "track_sources"("telegram_chat_id", "telegram_message_id")
        WHERE "telegram_chat_id" IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_sources_telegram_chat_message";`);
    await queryRunner.query(`
      ALTER TABLE "track_sources"
        DROP COLUMN IF EXISTS "telegram_file_unique_id",
        DROP COLUMN IF EXISTS "telegram_message_id",
        DROP COLUMN IF EXISTS "telegram_chat_id";
    `);

    await queryRunner.query(`DROP TABLE IF EXISTS "vault_scan_checkpoints";`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_vault_inventory_track_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_vault_inventory_sha256";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_vault_inventory_file_unique_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_vault_inventory_scan_status";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "vault_inventory_items";`);
  }
}
