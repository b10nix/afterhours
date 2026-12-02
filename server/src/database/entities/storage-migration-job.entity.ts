import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';
import { StorageMigrationItem } from './storage-migration-item.entity';

export enum StorageMigrationCategory {
  Vault = 'vault',
  HotCache = 'hot_cache',
}

export enum StorageMigrationJobStatus {
  Queued = 'queued',
  Running = 'running',
  Completed = 'completed',
  CompletedWithErrors = 'completed_with_errors',
  Failed = 'failed',
  Cancelled = 'cancelled',
}

@Entity('storage_migration_jobs')
@Index(['category', 'status'])
@Index(['createdAt'])
export class StorageMigrationJob {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 32 })
  category!: StorageMigrationCategory;

  @Column({ type: 'varchar', length: 64, name: 'source_backend' })
  sourceBackend!: string;

  @Column({ type: 'varchar', length: 64, name: 'destination_backend' })
  destinationBackend!: string;

  @Column({
    type: 'varchar',
    length: 32,
    default: StorageMigrationJobStatus.Queued,
  })
  status!: StorageMigrationJobStatus;

  @Column({ type: 'int', default: 0, name: 'total_items' })
  totalItems!: number;

  @Column({ type: 'int', default: 0, name: 'completed_items' })
  completedItems!: number;

  @Column({ type: 'int', default: 0, name: 'failed_items' })
  failedItems!: number;

  @Column({ type: 'int', default: 0, name: 'skipped_items' })
  skippedItems!: number;

  @Column({ type: 'bigint', default: '0', name: 'bytes_transferred' })
  bytesTransferred!: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'current_operation' })
  currentOperation!: string | null;

  @Column({ type: 'int', default: 2 })
  concurrency!: number;

  @Column({ type: 'text', nullable: true, name: 'last_error' })
  lastError!: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'initiated_by' })
  initiatedBy!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'initiated_by' })
  initiator!: User | null;

  @OneToMany(() => StorageMigrationItem, (item) => item.job)
  items?: StorageMigrationItem[];

  @Column({ type: 'timestamptz', nullable: true, name: 'started_at' })
  startedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'completed_at' })
  completedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
