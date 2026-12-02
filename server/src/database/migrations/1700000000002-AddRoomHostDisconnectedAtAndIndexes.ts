import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRoomHostDisconnectedAtAndIndexes1700000000002 implements MigrationInterface {
  name = 'AddRoomHostDisconnectedAtAndIndexes1700000000002';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "rooms" ADD "host_disconnected_at" timestamptz NULL;
      CREATE INDEX "IDX_rooms_host_disconnected_at" ON "rooms" ("host_disconnected_at");
      CREATE INDEX "IDX_room_members_handover_lookup" ON "room_members" ("room_id", "role", "opt_in_handover", "joined_at");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_room_members_handover_lookup";
      DROP INDEX IF EXISTS "IDX_rooms_host_disconnected_at";
      ALTER TABLE "rooms" DROP COLUMN IF EXISTS "host_disconnected_at";
    `);
  }
}
