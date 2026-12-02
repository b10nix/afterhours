import { MigrationInterface, QueryRunner } from 'typeorm';

export class UserSuspensionMetadata1700000000021 implements MigrationInterface {
  name = 'UserSuspensionMetadata1700000000021';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "suspension_reason" text NULL,
      ADD COLUMN IF NOT EXISTS "suspended_at" timestamptz NULL,
      ADD COLUMN IF NOT EXISTS "suspended_by_user_id" uuid NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      DROP COLUMN IF EXISTS "suspended_by_user_id",
      DROP COLUMN IF EXISTS "suspended_at",
      DROP COLUMN IF EXISTS "suspension_reason"
    `);
  }
}
