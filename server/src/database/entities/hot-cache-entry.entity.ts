import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum HotCacheStatus {
  Downloading = 'downloading',
  Ready = 'ready',
  Failed = 'failed',
  Evicting = 'evicting',
}

@Entity('hot_cache_entries')
@Index(['provider', 'externalId'], { unique: true })
@Index(['status', 'lastAccessedAt'])
export class HotCacheEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 32 })
  provider!: string;

  @Column({ type: 'varchar', length: 255, name: 'external_id' })
  externalId!: string;

  @Column({
    type: 'varchar',
    length: 64,
    default: 'local_disk',
    name: 'storage_backend',
  })
  storageBackend!: string;

  @Column({ type: 'varchar', length: 512, name: 'storage_key' })
  storageKey!: string;

  @Column({
    type: 'varchar',
    length: 32,
    default: HotCacheStatus.Downloading,
  })
  status!: HotCacheStatus;

  @Column({ type: 'varchar', length: 255, nullable: true })
  title!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'artist_name' })
  artistName!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  codec!: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  container!: string | null;

  @Column({ type: 'int', nullable: true, name: 'bitrate_kbps' })
  bitrateKbps!: number | null;

  @Column({ type: 'int', default: 0, name: 'duration_ms' })
  durationMs!: number;

  @Column({ type: 'bigint', default: '0', name: 'file_size_bytes' })
  fileSizeBytes!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  sha256!: string | null;

  @Column({ type: 'boolean', default: false })
  pinned!: boolean;

  @Column({ type: 'int', default: 0, name: 'hit_count' })
  hitCount!: number;

  @Index()
  @Column({ type: 'uuid', nullable: true, name: 'canonical_track_id' })
  canonicalTrackId!: string | null;

  @Index()
  @Column({ type: 'uuid', nullable: true, name: 'track_asset_id' })
  trackAssetId!: string | null;

  @Column({ type: 'text', nullable: true, name: 'last_error' })
  lastError!: string | null;

  @Column({
    type: 'timestamptz',
    name: 'last_accessed_at',
    default: () => 'CURRENT_TIMESTAMP',
  })
  lastAccessedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
