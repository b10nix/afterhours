import { MigrationInterface, QueryRunner } from 'typeorm';

export class TwinSecurityInviteLengthAndApprovals1700000000023 implements MigrationInterface {
  name = 'TwinSecurityInviteLengthAndApprovals1700000000023';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "rooms"
        ALTER COLUMN "invite_code" TYPE varchar(64);
    `);

    await queryRunner.query(`
      ALTER TABLE "rooms"
        ADD COLUMN IF NOT EXISTS "is_custom_invite" boolean NOT NULL DEFAULT false;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "room_join_requests" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "room_id" uuid NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
        "requester_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar(24) NOT NULL DEFAULT 'pending',
        "expires_at" timestamptz NOT NULL,
        "decided_by_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "decided_at" timestamptz NULL,
        "cooldown_until" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_room_join_requests_room_status"
        ON "room_join_requests" ("room_id", "status");
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_room_join_requests_requester"
        ON "room_join_requests" ("requester_user_id", "room_id");
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_room_join_requests_pending"
        ON "room_join_requests" ("room_id", "requester_user_id")
        WHERE "status" = 'pending';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "UQ_room_join_requests_pending";
    `);
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_room_join_requests_requester";
    `);
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_room_join_requests_room_status";
    `);
    await queryRunner.query(`
      DROP TABLE IF EXISTS "room_join_requests";
    `);
    await queryRunner.query(`
      ALTER TABLE "rooms"
        DROP COLUMN IF EXISTS "is_custom_invite";
    `);
    await queryRunner.query(`
      ALTER TABLE "rooms"
        ALTER COLUMN "invite_code" TYPE varchar(32);
    `);
  }
}
