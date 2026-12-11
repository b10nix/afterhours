import { MigrationInterface, QueryRunner } from 'typeorm';

export class PlaylistImportIdempotency1700000000024 implements MigrationInterface {
  name = 'PlaylistImportIdempotency1700000000024';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "playlists"
        ADD COLUMN IF NOT EXISTS "import_job_id" varchar(64) NULL;
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_playlists_import_job_id"
        ON "playlists" ("import_job_id")
        WHERE "import_job_id" IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "UQ_playlists_import_job_id";
    `);

    await queryRunner.query(`
      ALTER TABLE "playlists"
        DROP COLUMN IF EXISTS "import_job_id";
    `);
  }
}
