import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { EqBandConfig, EqMode } from './eq-preset.entity';
import { EqPresetSnapshot } from './user-eq-preset.entity';
import { User } from './user.entity';

@Entity('user_eq_preferences')
export class UserEqPreference {
  @PrimaryColumn({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'boolean', name: 'eq_enabled', default: true })
  eqEnabled!: boolean;

  @Column({ type: 'varchar', length: 20, default: 'graphic10' })
  mode!: EqMode;

  @Column({ type: 'varchar', length: 20, name: 'active_preset_type', nullable: true })
  activePresetType!: 'public' | 'user' | 'custom' | null;

  @Column({ type: 'uuid', name: 'active_preset_id', nullable: true })
  activePresetId!: string | null;

  @Column({ type: 'double precision', name: 'preamp_db', default: 0 })
  preampDb!: number;

  @Column({ type: 'boolean', name: 'auto_headroom', default: true })
  autoHeadroom!: boolean;

  @Column({ type: 'jsonb', name: 'bands_json', default: () => "'[]'::jsonb" })
  bandsJson!: EqBandConfig[];

  @Column({ type: 'jsonb', name: 'active_snapshot_json', nullable: true })
  activeSnapshotJson!: EqPresetSnapshot | null;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
