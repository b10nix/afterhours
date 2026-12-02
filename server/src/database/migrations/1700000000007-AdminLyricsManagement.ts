import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdminLyricsManagement1700000000007 implements MigrationInterface {
  name = 'AdminLyricsManagement1700000000007';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "track_lyrics"
        ADD COLUMN IF NOT EXISTS "is_admin_override" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "updated_by_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    `);

    await queryRunner.query(`
      UPDATE "track_lyrics"
      SET "updated_at" = COALESCE("cached_at", CURRENT_TIMESTAMP)
      WHERE "updated_at" IS NULL;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_track_lyrics_admin_override"
        ON "track_lyrics"("is_admin_override");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_track_lyrics_admin_override";`);
    await queryRunner.query(`
      ALTER TABLE "track_lyrics"
        DROP COLUMN IF EXISTS "updated_at",
        DROP COLUMN IF EXISTS "updated_by_user_id",
        DROP COLUMN IF EXISTS "is_admin_override";
    `);
  }
}
