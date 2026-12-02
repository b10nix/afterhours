import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum JobStatus {
  Pending = 'pending',
  Processing = 'processing',
  Completed = 'completed',
  Failed = 'failed',
  Cancelled = 'cancelled',
}

@Entity('background_jobs')
@Index(['status', 'availableAt'])
@Index(['type', 'status'])
export class BackgroundJob {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 128 })
  type!: string;

  @Column({
    type: 'varchar',
    length: 32,
    default: JobStatus.Pending,
  })
  status!: JobStatus;

  @Column({ type: 'jsonb' })
  payload!: Record<string, unknown>;

  @Column({ type: 'jsonb', nullable: true })
  progress!: Record<string, unknown> | null;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'int', default: 3, name: 'max_attempts' })
  maxAttempts!: number;

  @Column({
    type: 'timestamptz',
    name: 'available_at',
    default: () => 'CURRENT_TIMESTAMP',
  })
  availableAt!: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'locked_at' })
  lockedAt!: Date | null;

  @Column({ type: 'varchar', length: 128, nullable: true, name: 'locked_by' })
  lockedBy!: string | null;

  @Column({ type: 'text', nullable: true, name: 'last_error' })
  lastError!: string | null;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'idempotency_key' })
  idempotencyKey!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
