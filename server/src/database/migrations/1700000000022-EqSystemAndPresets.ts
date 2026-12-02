import { MigrationInterface, QueryRunner } from 'typeorm';

export class EqSystemAndPresets1700000000022 implements MigrationInterface {
  name = 'EqSystemAndPresets1700000000022';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eq_presets" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "slug" varchar(120) NOT NULL UNIQUE,
        "name" varchar(160) NOT NULL,
        "category" varchar(40) NOT NULL DEFAULT 'general',
        "mode" varchar(20) NOT NULL DEFAULT 'graphic10',
        "brand" varchar(120) NULL,
        "model" varchar(160) NULL,
        "target_curve" varchar(120) NULL,
        "source_name" varchar(160) NULL,
        "source_url" varchar(500) NULL,
        "license_name" varchar(120) NULL,
        "attribution" text NULL,
        "description" text NULL,
        "preamp_db" double precision NOT NULL DEFAULT 0,
        "bands_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "is_published" boolean NOT NULL DEFAULT false,
        "is_featured" boolean NOT NULL DEFAULT false,
        "is_retired" boolean NOT NULL DEFAULT false,
        "version" integer NOT NULL DEFAULT 1,
        "created_by_user_id" uuid NULL,
        "updated_by_user_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_eq_presets_pub_retired" ON "eq_presets" ("is_published", "is_retired")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_eq_presets_category" ON "eq_presets" ("category")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_eq_presets" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "name" varchar(160) NOT NULL,
        "mode" varchar(20) NOT NULL DEFAULT 'graphic10',
        "preamp_db" double precision NOT NULL DEFAULT 0,
        "bands_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "source_public_preset_id" uuid NULL,
        "source_snapshot_json" jsonb NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_eq_presets_user_id" ON "user_eq_presets" ("user_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_eq_favorites" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "preset_type" varchar(20) NOT NULL,
        "preset_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_user_eq_favorites_user_preset" UNIQUE ("user_id", "preset_type", "preset_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_eq_favorites_user_id" ON "user_eq_favorites" ("user_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_eq_preferences" (
        "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
        "eq_enabled" boolean NOT NULL DEFAULT true,
        "mode" varchar(20) NOT NULL DEFAULT 'graphic10',
        "active_preset_type" varchar(20) NULL,
        "active_preset_id" uuid NULL,
        "preamp_db" double precision NOT NULL DEFAULT 0,
        "auto_headroom" boolean NOT NULL DEFAULT true,
        "bands_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "active_snapshot_json" jsonb NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // Seed safe general 10-band graphic presets (31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000)
    const freqs = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const mkBands = (gains: number[]) =>
      JSON.stringify(
        freqs.map((frequency, idx) => ({
          frequency,
          gainDb: gains[idx] ?? 0,
          q: 1.41,
          type: idx === 0 ? 'lowshelf' : idx === freqs.length - 1 ? 'highshelf' : 'peaking',
          enabled: true,
        })),
      );

    const seeds = [
      {
        slug: 'flat',
        name: 'Flat',
        description: 'Uncolored reference curve with 0 dB across all 10 bands.',
        preamp: 0,
        gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        featured: true,
      },
      {
        slug: 'bass-boost',
        name: 'Bass Boost',
        description: 'Enhanced sub-bass and low-end punch with headroom protection.',
        preamp: -5.5,
        gains: [5.5, 4.5, 3.0, 1.0, 0, 0, 0, 0, 0.5, 0.5],
        featured: true,
      },
      {
        slug: 'warm',
        name: 'Warm',
        description: 'Rich low-mid warmth with gently relaxed upper treble.',
        preamp: -3.0,
        gains: [2.0, 3.0, 2.5, 1.5, 0.5, 0, -0.5, -1.0, -1.5, -1.5],
        featured: true,
      },
      {
        slug: 'vocal-focus',
        name: 'Vocal Focus',
        description: 'Clear midrange presence for vocals, podcasts, and acoustic tracks.',
        preamp: -3.5,
        gains: [-2.0, -1.5, -0.5, 1.0, 2.5, 3.5, 3.0, 2.0, 0.5, 0],
        featured: true,
      },
      {
        slug: 'bright',
        name: 'Bright',
        description: 'Crisp upper-mid and treble air for open detail.',
        preamp: -3.5,
        gains: [-1.0, -0.5, 0, 0, 0.5, 1.0, 2.0, 3.0, 3.5, 3.0],
        featured: false,
      },
      {
        slug: 'neutral',
        name: 'Neutral',
        description: 'Balanced gentle loudness contour for everyday listening.',
        preamp: -1.5,
        gains: [1.5, 1.0, 0.5, 0, 0, 0, 0.5, 1.0, 1.0, 0.5],
        featured: false,
      },
    ];

    for (const s of seeds) {
      await queryRunner.query(
        `
        INSERT INTO "eq_presets" (
          "slug", "name", "category", "mode", "source_name", "license_name",
          "attribution", "description", "preamp_db", "bands_json",
          "is_published", "is_featured", "is_retired", "version"
        ) VALUES ($1, $2, 'general', 'graphic10', 'Afterhours Curated', 'CC0-1.0',
          'Afterhours V2 built-in general preset', $3, $4, $5::jsonb,
          true, $6, false, 1)
        ON CONFLICT ("slug") DO NOTHING
        `,
        [s.slug, s.name, s.description, s.preamp, mkBands(s.gains), s.featured],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_eq_preferences"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "user_eq_favorites"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "user_eq_presets"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "eq_presets"`);
  }
}
