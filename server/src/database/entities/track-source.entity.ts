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
import { MediaAsset } from './media-asset.entity';
import { Track } from './track.entity';

export enum TrackSourceType {
  External = 'external',
  LocalFlac = 'local_flac',
}

export enum TrackSourceStatus {
  Active = 'active',
  Inactive = 'inactive',
  Broken = 'broken',
}

@Entity('track_sources')
@Index(['trackId', 'priority'])
export class TrackSource {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'track_id' })
  trackId!: string;

  @ManyToOne(() => Track, (track) => track.sources, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'track_id' })
  track!: Track;

  @Column({
    type: 'varchar',
    length: 32,
    name: 'source_type',
  })
  sourceType!: TrackSourceType;

  @Column({ type: 'varchar', length: 64 })
  provider!: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'external_id' })
  externalId!: string | null;

  @Column({ type: 'bigint', nullable: true, name: 'telegram_chat_id' })
  telegramChatId!: string | null;

  @Column({ type: 'int', nullable: true, name: 'telegram_message_id' })
  telegramMessageId!: number | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'telegram_file_unique_id' })
  telegramFileUniqueId!: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'media_asset_id' })
  mediaAssetId!: string | null;

  @ManyToOne(() => MediaAsset, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'media_asset_id' })
  mediaAsset!: MediaAsset | null;

  @Column({ type: 'int', default: 1 })
  priority!: number;

  @Column({
    type: 'varchar',
    length: 32,
    default: TrackSourceStatus.Active,
  })
  status!: TrackSourceStatus;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_verified_at' })
  lastVerifiedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
