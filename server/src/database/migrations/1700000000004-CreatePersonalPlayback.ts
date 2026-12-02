import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePersonalPlayback1700000000004 implements MigrationInterface {
  name = 'CreatePersonalPlayback1700000000004';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "personal_playbacks" (
        "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
        "track_id" uuid NULL REFERENCES "tracks"("id") ON DELETE SET NULL,
        "is_playing" boolean NOT NULL DEFAULT false,
        "base_position_ms" integer NOT NULL DEFAULT 0,
        "started_at" timestamptz NULL,
        "playback_rate" real NOT NULL DEFAULT 1.0,
        "stream_generation" integer NOT NULL DEFAULT 1,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS "IDX_personal_playbacks_track_id" ON "personal_playbacks"("track_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS "personal_playbacks";
    `);
  }
}
