import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdminWebAuthAndSessions1700000000016 implements MigrationInterface {
  name = 'AdminWebAuthAndSessions1700000000016';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "admin_web_credentials" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "password_hash" text NOT NULL,
        "password_version" integer NOT NULL DEFAULT 1,
        "failed_attempts" integer NOT NULL DEFAULT 0,
        "locked_until" timestamptz NULL,
        "last_login_at" timestamptz NULL,
        "updated_by_user_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_admin_web_credentials" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "admin_web_sessions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "token_hash" varchar(64) NOT NULL,
        "csrf_token_hash" varchar(64) NOT NULL,
        "is_revoked" boolean NOT NULL DEFAULT false,
        "revoked_at" timestamptz NULL,
        "expires_at" timestamptz NOT NULL,
        "last_seen_at" timestamptz NULL,
        "ip_address" varchar(64) NULL,
        "user_agent" varchar(255) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_admin_web_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_admin_web_sessions_user_id" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_admin_web_sessions_id_revoked"
      ON "admin_web_sessions" ("id", "is_revoked")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_admin_web_sessions_expires"
      ON "admin_web_sessions" ("expires_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_admin_web_sessions_expires"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_admin_web_sessions_id_revoked"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "admin_web_sessions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "admin_web_credentials"`);
  }
}
