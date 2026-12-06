import { newDb, DataType } from 'pg-mem';
import * as crypto from 'crypto';
import { TwinSecurityInviteLengthAndApprovals1700000000023 } from './1700000000023-TwinSecurityInviteLengthAndApprovals';

describe('TwinSecurityInviteLengthAndApprovals1700000000023 Migration', () => {
  it('safely widens rooms.invite_code to varchar(64), preserves legacy invites & global UNIQUE, and creates room_join_requests with up/down', async () => {
    const db = newDb();
    db.public.registerFunction({
      name: 'current_database',
      returns: DataType.text,
      implementation: () => 'afterhours_test',
    });
    db.public.registerFunction({
      name: 'version',
      returns: DataType.text,
      implementation: () => 'PostgreSQL 16.0',
    });
    db.public.registerFunction({
      name: 'obj_description',
      args: [DataType.integer, DataType.text],
      returns: DataType.text,
      implementation: () => null,
    });
    db.public.registerFunction({
      name: 'uuid_generate_v4',
      returns: DataType.uuid,
      implementation: () => crypto.randomUUID(),
      impure: true,
    });
    db.public.registerFunction({
      name: 'left',
      args: [DataType.text, DataType.integer],
      returns: DataType.text,
      implementation: (s: string, n: number) => String(s || '').slice(0, n),
    });

    const ds = await db.adapters.createTypeormDataSource({
      type: 'postgres',
      entities: [],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();

    try {
      // Seed pre-migration baseline tables matching existing schema
      await qr.query(`
        CREATE TABLE "users" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "status" varchar(24) NOT NULL DEFAULT 'active'
        );
      `);
      await qr.query(`
        CREATE TABLE "rooms" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "owner_id" uuid NOT NULL REFERENCES "users"("id"),
          "title" varchar(128) NOT NULL,
          "invite_code" varchar(32) NOT NULL UNIQUE,
          "status" varchar(32) NOT NULL DEFAULT 'active'
        );
      `);

      const ownerId = crypto.randomUUID();
      const guestId = crypto.randomUUID();
      await qr.query(`INSERT INTO "users" ("id") VALUES ('${ownerId}'), ('${guestId}');`);

      // Existing legacy active + closed rooms prior to migration
      await qr.query(`
        INSERT INTO "rooms" ("owner_id", "title", "invite_code", "status")
        VALUES ('${ownerId}', 'Legacy Jam', 'aI24hcsh6loh', 'active'),
               ('${ownerId}', 'Old Closed Jam', 'OLDCLOSEDJAM1', 'closed');
      `);

      const migration = new TwinSecurityInviteLengthAndApprovals1700000000023();
      expect(migration.name).toBe('TwinSecurityInviteLengthAndApprovals1700000000023');

      await migration.up(qr);

      // 1. Existing invite codes preserved verbatim and default is_custom_invite = false
      const existingRows = await qr.query(`SELECT "invite_code", "is_custom_invite", "status" FROM "rooms" ORDER BY "title";`);
      expect(existingRows).toEqual([
        { invite_code: 'aI24hcsh6loh', is_custom_invite: false, status: 'active' },
        { invite_code: 'OLDCLOSEDJAM1', is_custom_invite: false, status: 'closed' },
      ]);

      // 2. Long 58-char 6-word Twin phrase fits cleanly
      const fiftyEightCharCode = 'QUIET-HEARTS-ALWAYS-ILLUMINATE-GENTLE-MELODIES-A-PLACE-NOW'.slice(0, 58);
      const room58Id = crypto.randomUUID();
      await qr.query(`
        INSERT INTO "rooms" ("id", "owner_id", "title", "invite_code", "is_custom_invite")
        VALUES ('${room58Id}', '${ownerId}', 'New Twin', '${fiftyEightCharCode}', false);
      `);
      const inserted = await qr.query(`SELECT "invite_code" FROM "rooms" WHERE "id" = '${room58Id}';`);
      expect(inserted[0].invite_code).toBe(fiftyEightCharCode);

      // 3. Global UNIQUE prevents reusing a closed-room code in a new room
      await expect(
        qr.query(`
          INSERT INTO "rooms" ("owner_id", "title", "invite_code")
          VALUES ('${guestId}', 'Reuse Closed', 'OLDCLOSEDJAM1');
        `),
      ).rejects.toThrow();

      // 4. room_join_requests supports pending request and preserves schema columns
      const reqId = crypto.randomUUID();
      await qr.query(`
        INSERT INTO "room_join_requests" ("id", "room_id", "requester_user_id", "status", "expires_at")
        VALUES ('${reqId}', '${room58Id}', '${guestId}', 'pending', NOW() + interval '10 minutes');
      `);
      const reqRows = await qr.query(`SELECT "status" FROM "room_join_requests" WHERE "id" = '${reqId}';`);
      expect(reqRows[0].status).toBe('pending');

      // 5. Rollback down() restores cleanly while preserving legacy rows
      await qr.query(`DELETE FROM "rooms" WHERE "id" = '${room58Id}';`);
      await migration.down(qr);
      const afterDown = await qr.query(`SELECT "invite_code" FROM "rooms" WHERE "invite_code" = 'aI24hcsh6loh';`);
      expect(afterDown).toHaveLength(1);
    } finally {
      await qr.release();
      await ds.destroy();
    }
  }, 20000);
});
