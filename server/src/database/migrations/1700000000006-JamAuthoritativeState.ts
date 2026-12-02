import { MigrationInterface, QueryRunner } from 'typeorm';

export class JamAuthoritativeState1700000000006 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "room_playbacks"
      ADD COLUMN IF NOT EXISTS "status" varchar(32) NOT NULL DEFAULT 'idle',
      ADD COLUMN IF NOT EXISTS "revision" integer NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS "previous_track_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS "updated_by_user_id" uuid NULL
    `);

    await queryRunner.query(`
      UPDATE "room_playbacks"
      SET "status" = CASE
        WHEN "is_playing" = true THEN 'playing'
        WHEN "track_id" IS NOT NULL THEN 'paused'
        ELSE 'idle'
      END
      WHERE "status" = 'idle'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "room_playbacks"
      DROP COLUMN IF EXISTS "updated_by_user_id",
      DROP COLUMN IF EXISTS "previous_track_ids",
      DROP COLUMN IF EXISTS "revision",
      DROP COLUMN IF EXISTS "status"
    `);
  }
}
