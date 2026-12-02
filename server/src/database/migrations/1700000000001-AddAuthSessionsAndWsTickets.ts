import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAuthSessionsAndWsTickets1700000000001 implements MigrationInterface {
  name = 'AddAuthSessionsAndWsTickets1700000000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "user_sessions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "token_hash" varchar(64) NULL,
        "is_revoked" boolean NOT NULL DEFAULT false,
        "revoked_at" timestamptz NULL,
        "expires_at" timestamptz NOT NULL,
        "ip_address" varchar(64) NULL,
        "user_agent" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_user_sessions_user_id" ON "user_sessions"("user_id");
      CREATE INDEX "IDX_user_sessions_id_revoked" ON "user_sessions"("id", "is_revoked");
    `);

    await queryRunner.query(`
      CREATE TABLE "ws_tickets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "ticket_hash" varchar(64) NOT NULL UNIQUE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "session_id" uuid NULL REFERENCES "user_sessions"("id") ON DELETE CASCADE,
        "is_consumed" boolean NOT NULL DEFAULT false,
        "consumed_at" timestamptz NULL,
        "expires_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_ws_tickets_ticket_hash" ON "ws_tickets"("ticket_hash");
      CREATE INDEX "IDX_ws_tickets_consumption" ON "ws_tickets"("ticket_hash", "is_consumed", "expires_at");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ws_tickets" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "user_sessions" CASCADE;`);
  }
}
