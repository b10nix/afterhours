import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialFoundationSchema1700000000000 implements MigrationInterface {
  name = 'InitialFoundationSchema1700000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. users
    await queryRunner.query(`
      CREATE TABLE "users" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "global_role" varchar(32) NOT NULL DEFAULT 'user',
        "status" varchar(32) NOT NULL DEFAULT 'active',
        "is_suspended" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 2. auth_identities
    await queryRunner.query(`
      CREATE TABLE "auth_identities" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "provider" varchar(64) NOT NULL,
        "provider_user_id" varchar(255) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "UQ_auth_identities_provider_user" UNIQUE ("provider", "provider_user_id")
      );
      CREATE INDEX "IDX_auth_identities_user_id" ON "auth_identities"("user_id");
    `);

    // 3. profiles
    await queryRunner.query(`
      CREATE TABLE "profiles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
        "username" varchar(64) NULL,
        "display_name" varchar(128) NULL,
        "avatar_url" text NULL,
        "bio" text NULL,
        "gender" varchar(32) NULL,
        "favorite_genres" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "is_public" boolean NOT NULL DEFAULT true,
        "currently_listening_visibility" varchar(32) NOT NULL DEFAULT 'public',
        "favorites_visibility" varchar(32) NOT NULL DEFAULT 'public',
        "playlists_visibility" varchar(32) NOT NULL DEFAULT 'public',
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "CHK_profiles_favorite_genres_max_5" CHECK (jsonb_typeof("favorite_genres") = 'array' AND jsonb_array_length("favorite_genres") <= 5)
      );
      CREATE UNIQUE INDEX "IDX_profiles_username_lower" ON "profiles"(LOWER("username")) WHERE "username" IS NOT NULL;
    `);

    // 4. tracks
    await queryRunner.query(`
      CREATE TABLE "tracks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(255) NOT NULL,
        "duration_ms" integer NOT NULL,
        "isrc" varchar(32) NULL,
        "cover_url" text NULL,
        "recording_type" varchar(32) NOT NULL DEFAULT 'original',
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_tracks_title" ON "tracks"("title");
      CREATE INDEX "IDX_tracks_isrc" ON "tracks"("isrc") WHERE "isrc" IS NOT NULL;
    `);

    // 5. media_assets
    await queryRunner.query(`
      CREATE TABLE "media_assets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "asset_type" varchar(32) NOT NULL,
        "storage_backend" varchar(64) NOT NULL DEFAULT 'local_disk',
        "storage_key" varchar(512) NOT NULL,
        "codec" varchar(32) NOT NULL,
        "duration_ms" integer NOT NULL,
        "file_size_bytes" bigint NOT NULL,
        "sha256" varchar(64) NOT NULL,
        "verification_status" varchar(32) NOT NULL DEFAULT 'pending',
        "verified_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_media_assets_sha256" ON "media_assets"("sha256");
      CREATE INDEX "IDX_media_assets_storage_key" ON "media_assets"("storage_key");
    `);

    // 6. track_sources
    await queryRunner.query(`
      CREATE TABLE "track_sources" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "track_id" uuid NOT NULL REFERENCES "tracks"("id") ON DELETE CASCADE,
        "source_type" varchar(32) NOT NULL,
        "provider" varchar(64) NOT NULL,
        "external_id" varchar(255) NULL,
        "media_asset_id" uuid NULL REFERENCES "media_assets"("id") ON DELETE SET NULL,
        "priority" integer NOT NULL DEFAULT 1,
        "status" varchar(32) NOT NULL DEFAULT 'active',
        "last_verified_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_track_sources_track_priority" ON "track_sources"("track_id", "priority");
      CREATE INDEX "IDX_track_sources_provider_external_id" ON "track_sources"("provider", "external_id");
    `);

    // 7. rooms
    await queryRunner.query(`
      CREATE TABLE "rooms" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
        "host_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "title" varchar(128) NOT NULL,
        "invite_code" varchar(32) NOT NULL UNIQUE,
        "is_private" boolean NOT NULL DEFAULT false,
        "max_members" integer NOT NULL DEFAULT 30,
        "status" varchar(32) NOT NULL DEFAULT 'active',
        "empty_timeout_sec" integer NOT NULL DEFAULT 300,
        "host_grace_sec" integer NOT NULL DEFAULT 90,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_rooms_owner_id" ON "rooms"("owner_id");
      CREATE INDEX "IDX_rooms_host_id" ON "rooms"("host_id");
      CREATE INDEX "IDX_rooms_status" ON "rooms"("status");
    `);

    // 8. room_members
    await queryRunner.query(`
      CREATE TABLE "room_members" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "room_id" uuid NOT NULL REFERENCES "rooms"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "role" varchar(32) NOT NULL DEFAULT 'listener',
        "opt_in_handover" boolean NOT NULL DEFAULT false,
        "joined_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "last_seen_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "UQ_room_members_room_user" UNIQUE ("room_id", "user_id")
      );
      CREATE INDEX "IDX_room_members_room_id" ON "room_members"("room_id");
      CREATE INDEX "IDX_room_members_user_id" ON "room_members"("user_id");
    `);

    // 9. room_playbacks
    await queryRunner.query(`
      CREATE TABLE "room_playbacks" (
        "room_id" uuid PRIMARY KEY REFERENCES "rooms"("id") ON DELETE CASCADE,
        "track_id" uuid NULL REFERENCES "tracks"("id") ON DELETE SET NULL,
        "is_playing" boolean NOT NULL DEFAULT false,
        "base_position_ms" integer NOT NULL DEFAULT 0,
        "started_at" timestamptz NULL,
        "playback_rate" real NOT NULL DEFAULT 1.0,
        "stream_generation" integer NOT NULL DEFAULT 1,
        "version" integer NOT NULL DEFAULT 1,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 10. playlists
    await queryRunner.query(`
      CREATE TABLE "playlists" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "title" varchar(255) NOT NULL,
        "description" text NULL,
        "is_public" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_playlists_user_id" ON "playlists"("user_id");
    `);

    // 11. playlist_items (allows duplicate tracks!)
    await queryRunner.query(`
      CREATE TABLE "playlist_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "playlist_id" uuid NOT NULL REFERENCES "playlists"("id") ON DELETE CASCADE,
        "track_id" uuid NULL REFERENCES "tracks"("id") ON DELETE SET NULL,
        "position" integer NOT NULL,
        "title_override" varchar(255) NULL,
        "artist_override" varchar(255) NULL,
        "is_available" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_playlist_items_playlist_position" ON "playlist_items"("playlist_id", "position");
    `);

    // 12. system_settings
    await queryRunner.query(`
      CREATE TABLE "system_settings" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "key" varchar(128) NOT NULL UNIQUE,
        "value" jsonb NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "updated_by" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 13. system_setting_revisions
    await queryRunner.query(`
      CREATE TABLE "system_setting_revisions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "setting_key" varchar(128) NOT NULL,
        "version" integer NOT NULL,
        "previous_value" jsonb NULL,
        "new_value" jsonb NOT NULL,
        "changed_by" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_setting_revisions_key_version" ON "system_setting_revisions"("setting_key", "version");
    `);

    // 14. background_jobs
    await queryRunner.query(`
      CREATE TABLE "background_jobs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "type" varchar(128) NOT NULL,
        "status" varchar(32) NOT NULL DEFAULT 'pending',
        "payload" jsonb NOT NULL,
        "progress" jsonb NULL,
        "attempts" integer NOT NULL DEFAULT 0,
        "max_attempts" integer NOT NULL DEFAULT 3,
        "available_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "locked_at" timestamptz NULL,
        "locked_by" varchar(128) NULL,
        "last_error" text NULL,
        "idempotency_key" varchar(255) NULL UNIQUE,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_background_jobs_status_available" ON "background_jobs"("status", "available_at");
      CREATE INDEX "IDX_background_jobs_type_status" ON "background_jobs"("type", "status");
    `);

    // 15. audit_logs
    await queryRunner.query(`
      CREATE TABLE "audit_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "actor_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "action" varchar(128) NOT NULL,
        "target_type" varchar(128) NOT NULL,
        "target_id" varchar(255) NULL,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "IDX_audit_logs_target" ON "audit_logs"("target_type", "target_id");
      CREATE INDEX "IDX_audit_logs_created_at" ON "audit_logs"("created_at");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_logs" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "background_jobs" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "system_setting_revisions" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "system_settings" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "playlist_items" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "playlists" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "room_playbacks" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "room_members" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "rooms" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "track_sources" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "media_assets" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tracks" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "profiles" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "auth_identities" CASCADE;`);
    await queryRunner.query(`DROP TABLE IF EXISTS "users" CASCADE;`);
  }
}
