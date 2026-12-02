import { MigrationInterface, QueryRunner } from 'typeorm';

export class VaultManualImportDetails1700000000010 implements MigrationInterface {
  name = 'VaultManualImportDetails1700000000010';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vault_inventory_items"
      ADD COLUMN IF NOT EXISTS "media_asset_id" uuid NULL,
      ADD COLUMN IF NOT EXISTS "sample_rate_hz" integer NULL,
      ADD COLUMN IF NOT EXISTS "channels" integer NULL,
      ADD COLUMN IF NOT EXISTS "import_progress_pct" integer NOT NULL DEFAULT 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vault_inventory_items"
      DROP COLUMN IF EXISTS "import_progress_pct",
      DROP COLUMN IF EXISTS "channels",
      DROP COLUMN IF EXISTS "sample_rate_hz",
      DROP COLUMN IF EXISTS "media_asset_id"
    `);
  }
}
