import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { EqBandConfig, EqMode } from './eq-preset.entity';
import { User } from './user.entity';

export interface EqPresetSnapshot {
  id: string;
  name: string;
  mode: EqMode;
  preampDb: number;
  bands: EqBandConfig[];
  version?: number;
  sourceName?: string | null;
}

@Entity('user_eq_presets')
@Index(['userId'])
export class UserEqPreset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'varchar', length: 160 })
  name!: string;

  @Column({ type: 'varchar', length: 20, default: 'graphic10' })
  mode!: EqMode;

  @Column({ type: 'double precision', name: 'preamp_db', default: 0 })
  preampDb!: number;

  @Column({ type: 'jsonb', name: 'bands_json', default: () => "'[]'::jsonb" })
  bandsJson!: EqBandConfig[];

  @Column({ type: 'uuid', name: 'source_public_preset_id', nullable: true })
  sourcePublicPresetId!: string | null;

  @Column({ type: 'jsonb', name: 'source_snapshot_json', nullable: true })
  sourceSnapshotJson!: EqPresetSnapshot | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
