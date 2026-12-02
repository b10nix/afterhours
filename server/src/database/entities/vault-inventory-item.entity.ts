import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Track } from './track.entity';
import { User } from './user.entity';

export enum VaultInventoryScanStatus {
  Discovered = 'discovered',
  Downloading = 'downloading',
  Downloaded = 'downloaded',
  Verified = 'verified',
  Imported = 'imported',
  Failed = 'failed',
  Skipped = 'skipped',
}

export enum VaultInventoryImportStatus {
  NotImported = 'not_imported',
  Queued = 'queued',
  Downloading = 'downloading',
  Verifying = 'verifying',
  Ready = 'ready',
  Pending = 'pending',
  Importing = 'importing',
  Imported = 'imported',
  Failed = 'failed',
}

@Entity('vault_inventory_items')
@Unique('UQ_vault_inventory_chat_message', ['chatId', 'messageId'])
@Index('IDX_vault_inventory_scan_status', ['scanStatus'])
@Index('IDX_vault_inventory_file_unique_id', ['fileUniqueId'])
@Index('IDX_vault_inventory_sha256', ['sha256'])
@Index('IDX_vault_inventory_track_id', ['trackId'])
export class VaultInventoryItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'bigint', name: 'chat_id' })
  chatId!: string;

  @Column({ type: 'int', name: 'message_id' })
  messageId!: number;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'file_id' })
  fileId!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'file_unique_id' })
  fileUniqueId!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'telegram_document_id' })
  telegramDocumentId!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'access_hash' })
  accessHash!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true, name: 'mime_type' })
  mimeType!: string | null;

  @Column({ type: 'bigint', nullable: true, name: 'file_size_bytes' })
  fileSizeBytes!: string | null;

  @Column({ type: 'int', nullable: true, name: 'duration_sec' })
  durationSec!: number | null;

  @Column({ type: 'varchar', length: 512, nullable: true })
  filename!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  title!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'artist_name' })
  artistName!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'album_name' })
  albumName!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  codec!: string | null;

  @Column({ type: 'int', nullable: true, name: 'bitrate_kbps' })
  bitrateKbps!: number | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  sha256!: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'message_date' })
  messageDate!: Date | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: VaultInventoryScanStatus.Discovered,
    name: 'scan_status',
  })
  scanStatus!: VaultInventoryScanStatus;

  @Column({
    type: 'varchar',
    length: 32,
    nullable: true,
    name: 'import_status',
  })
  importStatus!: VaultInventoryImportStatus | null;

  @Column({ type: 'uuid', nullable: true, name: 'track_id' })
  trackId!: string | null;

  @ManyToOne(() => Track, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'track_id' })
  track!: Track | null;

  @Column({ type: 'timestamptz', name: 'scanned_at', default: () => 'CURRENT_TIMESTAMP' })
  scannedAt!: Date;

  @Column({ type: 'timestamptz', nullable: true, name: 'downloaded_at' })
  downloadedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'imported_at' })
  importedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'imported_by_user_id' })
  importedByUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'imported_by_user_id' })
  importedBy!: User | null;

  @Column({ type: 'text', nullable: true, name: 'error_message' })
  errorMessage!: string | null;

  @Column({ type: 'int', default: 0, name: 'retry_count' })
  retryCount!: number;

  @Column({ type: 'uuid', nullable: true, name: 'media_asset_id' })
  mediaAssetId!: string | null;

  @Column({ type: 'int', nullable: true, name: 'sample_rate_hz' })
  sampleRateHz!: number | null;

  @Column({ type: 'int', nullable: true })
  channels!: number | null;

  @Column({ type: 'int', default: 0, name: 'import_progress_pct' })
  importProgressPct!: number;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'artwork_status' })
  artworkStatus!: string | null;

  @Column({ type: 'text', nullable: true, name: 'artwork_storage_key' })
  artworkStorageKey!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'artwork_mime_type' })
  artworkMimeType!: string | null;

  @Column({ type: 'int', nullable: true, name: 'artwork_size_bytes' })
  artworkSizeBytes!: number | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'artwork_sha256' })
  artworkSha256!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
