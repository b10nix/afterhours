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
import {
  StorageMigrationCategory,
  StorageMigrationJob,
} from './storage-migration-job.entity';

export enum StorageMigrationItemStatus {
  Pending = 'pending',
  Copying = 'copying',
  Verifying = 'verifying',
  Completed = 'completed',
  Skipped = 'skipped',
  Failed = 'failed',
}

@Entity('storage_migration_items')
@Index(['jobId', 'assetId'], { unique: true })
@Index(['jobId', 'status'])
export class StorageMigrationItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'job_id' })
  jobId!: string;

  @ManyToOne(() => StorageMigrationJob, (job) => job.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'job_id' })
  job!: StorageMigrationJob;

  @Column({ type: 'varchar', length: 32 })
  category!: StorageMigrationCategory;

  @Column({ type: 'uuid', name: 'asset_id' })
  assetId!: string;

  @Column({ type: 'varchar', length: 32, nullable: true })
  provider!: string | null;

  @Column({ type: 'varchar', length: 64, name: 'source_backend' })
  sourceBackend!: string;

  @Column({ type: 'varchar', length: 512, name: 'source_key' })
  sourceKey!: string;

  @Column({ type: 'varchar', length: 64, name: 'destination_backend' })
  destinationBackend!: string;

  @Column({ type: 'varchar', length: 512, name: 'destination_key' })
  destinationKey!: string;

  @Column({ type: 'bigint', default: '0', name: 'expected_size_bytes' })
  expectedSizeBytes!: string;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'expected_sha256' })
  expectedSha256!: string | null;

  @Column({ type: 'bigint', nullable: true, name: 'verified_size_bytes' })
  verifiedSizeBytes!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'verified_sha256' })
  verifiedSha256!: string | null;

  @Column({ type: 'boolean', default: true, name: 'source_preserved' })
  sourcePreserved!: boolean;

  @Column({
    type: 'varchar',
    length: 32,
    default: 'not_available',
    name: 'verification_status',
  })
  verificationStatus!: 'pending' | 'verified' | 'failed' | 'not_available';

  @Column({ type: 'timestamptz', nullable: true, name: 'verified_at' })
  verifiedAt!: Date | null;

  @Column({ type: 'text', nullable: true, name: 'verification_error' })
  verificationError!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: StorageMigrationItemStatus.Pending,
  })
  status!: StorageMigrationItemStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'text', nullable: true, name: 'error_message' })
  errorMessage!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'skip_reason' })
  skipReason!: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'started_at' })
  startedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'completed_at' })
  completedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
