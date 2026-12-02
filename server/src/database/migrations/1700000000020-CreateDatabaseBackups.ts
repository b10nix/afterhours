import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDatabaseBackups1700000000020 implements MigrationInterface {
  public name = 'CreateDatabaseBackups1700000000020';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "database_backups" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "backup_id" character varying(96) NOT NULL,
        "database_identifier" character varying(128) NOT NULL,
        "format" character varying(32) NOT NULL DEFAULT 'custom',
        "status" character varying(32) NOT NULL DEFAULT 'pending',
        "file_size_bytes" bigint NOT NULL DEFAULT '0',
        "sha256" character varying(64),
        "pg_restore_verified" boolean NOT NULL DEFAULT false,
        "pg_restore_entry_count" integer,
        "r2_bucket" character varying(128),
        "r2_object_key" character varying(512),
        "retention_tier" character varying(32) NOT NULL DEFAULT 'manual',
        "protected" boolean NOT NULL DEFAULT false,
        "error_message" text,
        "verified_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_database_backups" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_database_backups_backup_id" UNIQUE ("backup_id")
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_database_backups_status_created"
      ON "database_backups" ("status", "created_at");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_database_backups_status_created";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "database_backups";`);
  }
}
