import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';

@Entity('system_setting_revisions')
@Index(['settingKey', 'version'])
export class SystemSettingRevision {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 128, name: 'setting_key' })
  settingKey!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'jsonb', nullable: true, name: 'previous_value' })
  previousValue!: Record<string, unknown> | null;

  @Column({ type: 'jsonb', name: 'new_value' })
  newValue!: Record<string, unknown>;

  @Column({ type: 'uuid', nullable: true, name: 'changed_by' })
  changedBy!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'changed_by' })
  author!: User | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
