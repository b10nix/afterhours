import { MigrationInterface, QueryRunner } from 'typeorm';

export class VaultArtworkAndMetrics1700000000011 implements MigrationInterface {
  name = 'VaultArtworkAndMetrics1700000000011';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vault_inventory_items"
      ADD COLUMN IF NOT EXISTS "artwork_status" varchar(32) NULL,
      ADD COLUMN IF NOT EXISTS "artwork_storage_key" text NULL,
      ADD COLUMN IF NOT EXISTS "artwork_mime_type" varchar(64) NULL,
      ADD COLUMN IF NOT EXISTS "artwork_size_bytes" integer NULL,
      ADD COLUMN IF NOT EXISTS "artwork_sha256" varchar(64) NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vault_inventory_items"
      DROP COLUMN IF EXISTS "artwork_sha256",
      DROP COLUMN IF EXISTS "artwork_size_bytes",
      DROP COLUMN IF EXISTS "artwork_mime_type",
      DROP COLUMN IF EXISTS "artwork_storage_key",
      DROP COLUMN IF EXISTS "artwork_status"
    `);
  }
}
