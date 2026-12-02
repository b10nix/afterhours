import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type EqMode = 'graphic10' | 'parametric';
export type EqPresetCategory = 'general' | 'headphone' | 'iem' | 'speaker' | 'custom';
export type EqFilterType =
  | 'peaking'
  | 'lowshelf'
  | 'highshelf'
  | 'lowpass'
  | 'highpass'
  | 'notch';

export interface EqBandConfig {
  frequency: number;
  gainDb: number;
  q: number;
  type: EqFilterType;
  enabled?: boolean;
}

@Entity('eq_presets')
@Index(['isPublished', 'isRetired'])
@Index(['category'])
export class EqPreset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 120, unique: true })
  slug!: string;

  @Column({ type: 'varchar', length: 160 })
  name!: string;

  @Column({ type: 'varchar', length: 40, default: 'general' })
  category!: EqPresetCategory;

  @Column({ type: 'varchar', length: 20, default: 'graphic10' })
  mode!: EqMode;

  @Column({ type: 'varchar', length: 120, nullable: true })
  brand!: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  model!: string | null;

  @Column({ type: 'varchar', length: 120, name: 'target_curve', nullable: true })
  targetCurve!: string | null;

  @Column({ type: 'varchar', length: 160, name: 'source_name', nullable: true })
  sourceName!: string | null;

  @Column({ type: 'varchar', length: 500, name: 'source_url', nullable: true })
  sourceUrl!: string | null;

  @Column({ type: 'varchar', length: 120, name: 'license_name', nullable: true })
  licenseName!: string | null;

  @Column({ type: 'text', nullable: true })
  attribution!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'double precision', name: 'preamp_db', default: 0 })
  preampDb!: number;

  @Column({ type: 'jsonb', name: 'bands_json', default: () => "'[]'::jsonb" })
  bandsJson!: EqBandConfig[];

  @Column({ type: 'boolean', name: 'is_published', default: false })
  isPublished!: boolean;

  @Column({ type: 'boolean', name: 'is_featured', default: false })
  isFeatured!: boolean;

  @Column({ type: 'boolean', name: 'is_retired', default: false })
  isRetired!: boolean;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @Column({ type: 'uuid', name: 'created_by_user_id', nullable: true })
  createdByUserId!: string | null;

  @Column({ type: 'uuid', name: 'updated_by_user_id', nullable: true })
  updatedByUserId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
