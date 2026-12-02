import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum DatabaseBackupStatus {
  Pending = 'pending',
  Dumping = 'dumping',
  Verifying = 'verifying',
  Uploading = 'uploading',
  Verified = 'verified',
  Failed = 'failed',
}

export enum BackupRetentionTier {
  Daily = 'daily',
  Weekly = 'weekly',
  Manual = 'manual',
}

@Entity('database_backups')
@Index('UQ_database_backups_backup_id', ['backupId'], { unique: true })
@Index('IDX_database_backups_status_created', ['status', 'createdAt'])
export class DatabaseBackup {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'backup_id', type: 'varchar', length: 96 })
  backupId!: string;

  @Column({ name: 'database_identifier', type: 'varchar', length: 128 })
  databaseIdentifier!: string;

  @Column({ type: 'varchar', length: 32, default: 'custom' })
  format!: string;

  @Column({ type: 'varchar', length: 32, default: DatabaseBackupStatus.Pending })
  status!: DatabaseBackupStatus;

  @Column({ name: 'file_size_bytes', type: 'bigint', default: '0' })
  fileSizeBytes!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  sha256!: string | null;

  @Column({ name: 'pg_restore_verified', type: 'boolean', default: false })
  pgRestoreVerified!: boolean;

  @Column({ name: 'pg_restore_entry_count', type: 'integer', nullable: true })
  pgRestoreEntryCount!: number | null;

  @Column({ name: 'r2_bucket', type: 'varchar', length: 128, nullable: true })
  r2Bucket!: string | null;

  @Column({ name: 'r2_object_key', type: 'varchar', length: 512, nullable: true })
  r2ObjectKey!: string | null;

  @Column({ name: 'retention_tier', type: 'varchar', length: 32, default: BackupRetentionTier.Manual })
  retentionTier!: BackupRetentionTier;

  @Column({ type: 'boolean', default: false })
  protected!: boolean;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage!: string | null;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
