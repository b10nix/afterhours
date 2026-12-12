import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateListeningHistory1700000000025 implements MigrationInterface {
  name = 'CreateListeningHistory1700000000025';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "listening_history" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "canonical_track_id" uuid NULL,
        "track_id" uuid NULL,
        "dedupe_track_key" varchar(128) NOT NULL,
        "playback_session_key" varchar(160) NOT NULL,
        "source_mode" varchar(16) NOT NULL DEFAULT 'personal',
        "room_id" uuid NULL,
        "title" varchar(255) NOT NULL,
        "artist_name" varchar(255) NULL,
        "album_title" varchar(255) NULL,
        "cover_url" text NULL,
        "duration_ms" int NOT NULL DEFAULT 0,
        "provider" varchar(64) NULL,
        "external_id" varchar(255) NULL,
        "played_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_listening_history_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_listening_history_user_id"
          FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_listening_history_canonical_track_id"
          FOREIGN KEY ("canonical_track_id") REFERENCES "canonical_tracks"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_listening_history_track_id"
          FOREIGN KEY ("track_id") REFERENCES "tracks"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_listening_history_room_id"
          FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE SET NULL
      );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_listening_history_user_session"
        ON "listening_history" ("user_id", "playback_session_key");
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_listening_history_user_played_at"
        ON "listening_history" ("user_id", "played_at" DESC);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_listening_history_user_track_key"
        ON "listening_history" ("user_id", "dedupe_track_key", "played_at" DESC);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_listening_history_user_track_key";
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_listening_history_user_played_at";
    `);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "UQ_listening_history_user_session";
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "listening_history";
    `);
  }
}
