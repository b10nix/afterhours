import { MigrationInterface, QueryRunner } from 'typeorm';

export class JamFoundation1700000000005 implements MigrationInterface {
  name = 'JamFoundation1700000000005';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "rooms"
        ADD COLUMN IF NOT EXISTS "invite_expires_at" timestamptz NULL;
      ALTER TABLE "rooms"
        ALTER COLUMN "is_private" SET DEFAULT true;
      ALTER TABLE "rooms"
        ALTER COLUMN "max_members" SET DEFAULT 2;
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_room_members_room_user"
        ON "room_members" ("room_id", "user_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "UQ_room_members_room_user";
      ALTER TABLE "rooms"
        ALTER COLUMN "max_members" SET DEFAULT 30;
      ALTER TABLE "rooms"
        ALTER COLUMN "is_private" SET DEFAULT false;
      ALTER TABLE "rooms"
        DROP COLUMN IF EXISTS "invite_expires_at";
    `);
  }
}
