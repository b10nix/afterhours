import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum AssetType {
  Flac = 'flac',
  StandardAudio = 'standard_audio',
  PreparedSegment = 'prepared_segment',
}

export enum MediaStorageBackend {
  LocalDisk = 'local_disk',
  Telegram = 'telegram',
}

export enum VerificationStatus {
  Pending = 'pending',
  Verified = 'verified',
  Failed = 'failed',
}

@Entity('media_assets')
export class MediaAsset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({
    type: 'varchar',
    length: 32,
    name: 'asset_type',
  })
  assetType!: AssetType;

  @Column({
    type: 'varchar',
    length: 64,
    name: 'storage_backend',
    default: 'local_disk',
  })
  storageBackend!: string;

  @Column({
    type: 'varchar',
    length: 512,
    name: 'storage_key',
  })
  storageKey!: string;

  @Column({
    type: 'varchar',
    length: 32,
  })
  codec!: string;

  @Column({
    type: 'int',
    name: 'duration_ms',
  })
  durationMs!: number;

  @Column({
    type: 'bigint',
    name: 'file_size_bytes',
  })
  fileSizeBytes!: string;

  @Index()
  @Column({
    type: 'varchar',
    length: 64,
  })
  sha256!: string;

  @Column({
    type: 'varchar',
    length: 32,
    name: 'verification_status',
    default: VerificationStatus.Pending,
  })
  verificationStatus!: VerificationStatus;

  @Column({
    type: 'timestamptz',
    nullable: true,
    name: 'verified_at',
  })
  verifiedAt!: Date | null;

  @Index()
  @Column({ type: 'uuid', nullable: true, name: 'canonical_track_id' })
  canonicalTrackId!: string | null;

  @Index()
  @Column({ type: 'uuid', nullable: true, name: 'track_asset_id' })
  trackAssetId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
