import { MigrationInterface, QueryRunner } from 'typeorm';

export class SmartQueueAndQueueManagement1700000000009 implements MigrationInterface {
  name = 'SmartQueueAndQueueManagement1700000000009';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "room_queue_items"
      ADD COLUMN IF NOT EXISTS "origin" varchar(16) NOT NULL DEFAULT 'manual',
      ADD COLUMN IF NOT EXISTS "smart_reason" varchar(64) NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "rooms"
      ADD COLUMN IF NOT EXISTS "smart_queue_enabled" boolean NOT NULL DEFAULT true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "rooms"
      DROP COLUMN IF EXISTS "smart_queue_enabled"
    `);

    await queryRunner.query(`
      ALTER TABLE "room_queue_items"
      DROP COLUMN IF EXISTS "smart_reason",
      DROP COLUMN IF EXISTS "origin"
    `);
  }
}
