import { MigrationInterface, QueryRunner } from 'typeorm';

export class MigrationItemVerificationFields1700000000015 implements MigrationInterface {
  name = 'MigrationItemVerificationFields1700000000015';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "storage_migration_items"
      ADD COLUMN IF NOT EXISTS "verification_status" varchar(32) NOT NULL DEFAULT 'not_available',
      ADD COLUMN IF NOT EXISTS "verified_at" timestamptz NULL,
      ADD COLUMN IF NOT EXISTS "verification_error" text NULL
    `);

    await queryRunner.query(`
      UPDATE "storage_migration_items"
      SET
        "verification_status" = 'verified',
        "verified_at" = COALESCE("completed_at", "updated_at")
      WHERE "verified_sha256" IS NOT NULL
        AND "verified_sha256" <> ''
        AND "verification_status" = 'not_available'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "storage_migration_items"
      DROP COLUMN IF EXISTS "verification_error",
      DROP COLUMN IF EXISTS "verified_at",
      DROP COLUMN IF EXISTS "verification_status"
    `);
  }
}
