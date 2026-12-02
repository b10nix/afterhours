import { MigrationInterface, QueryRunner } from 'typeorm';

export class StorageMigrationEngine1700000000014 implements MigrationInterface {
  name = 'StorageMigrationEngine1700000000014';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "storage_migration_jobs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "category" varchar(32) NOT NULL,
        "source_backend" varchar(64) NOT NULL,
        "destination_backend" varchar(64) NOT NULL,
        "status" varchar(32) NOT NULL DEFAULT 'queued',
        "total_items" int NOT NULL DEFAULT 0,
        "completed_items" int NOT NULL DEFAULT 0,
        "failed_items" int NOT NULL DEFAULT 0,
        "skipped_items" int NOT NULL DEFAULT 0,
        "bytes_transferred" bigint NOT NULL DEFAULT '0',
        "current_operation" varchar(255) NULL,
        "concurrency" int NOT NULL DEFAULT 2,
        "last_error" text NULL,
        "initiated_by" uuid NULL,
        "started_at" timestamptz NULL,
        "completed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_storage_migration_jobs" PRIMARY KEY ("id"),
        CONSTRAINT "FK_storage_migration_jobs_initiated_by" FOREIGN KEY ("initiated_by") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_storage_migration_jobs_category_status"
      ON "storage_migration_jobs" ("category", "status")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_storage_migration_jobs_created_at"
      ON "storage_migration_jobs" ("created_at")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "storage_migration_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "job_id" uuid NOT NULL,
        "category" varchar(32) NOT NULL,
        "asset_id" uuid NOT NULL,
        "provider" varchar(32) NULL,
        "source_backend" varchar(64) NOT NULL,
        "source_key" varchar(512) NOT NULL,
        "destination_backend" varchar(64) NOT NULL,
        "destination_key" varchar(512) NOT NULL,
        "expected_size_bytes" bigint NOT NULL DEFAULT '0',
        "expected_sha256" varchar(64) NULL,
        "verified_size_bytes" bigint NULL,
        "verified_sha256" varchar(64) NULL,
        "source_preserved" boolean NOT NULL DEFAULT true,
        "status" varchar(32) NOT NULL DEFAULT 'pending',
        "attempts" int NOT NULL DEFAULT 0,
        "error_message" text NULL,
        "skip_reason" varchar(255) NULL,
        "started_at" timestamptz NULL,
        "completed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_storage_migration_items" PRIMARY KEY ("id"),
        CONSTRAINT "FK_storage_migration_items_job_id" FOREIGN KEY ("job_id") REFERENCES "storage_migration_jobs"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_storage_migration_items_job_asset"
      ON "storage_migration_items" ("job_id", "asset_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_storage_migration_items_job_status"
      ON "storage_migration_items" ("job_id", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_storage_migration_items_job_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_storage_migration_items_job_asset"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "storage_migration_items"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_storage_migration_jobs_created_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_storage_migration_jobs_category_status"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "storage_migration_jobs"`);
  }
}
