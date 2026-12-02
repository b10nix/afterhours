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
import { CanonicalTrack } from './canonical-track.entity';
import { HotCacheEntry } from './hot-cache-entry.entity';
import { MediaAsset } from './media-asset.entity';

export enum TrackAssetSourceKind {
  CatalogMetadata = 'catalog_metadata',
  ExternalTrack = 'external_track',
  PlayableAsset = 'playable_asset',
  StoredMedia = 'stored_media',
  HotCacheObject = 'hot_cache_object',
  VaultObject = 'vault_object',
}

export enum TrackAssetAvailabilityState {
  Available = 'available',
  PreviewOnly = 'preview_only',
  Unavailable = 'unavailable',
  RegionBlocked = 'region_blocked',
  RequiresAuth = 'requires_auth',
}

export enum TrackAssetPlaybackCapability {
  Stream = 'stream',
  DirectUrl = 'direct_url',
  Preview = 'preview',
  MetadataOnly = 'metadata_only',
  None = 'none',
}

export enum TrackAssetVerificationState {
  Unverified = 'unverified',
  Verified = 'verified',
  Failed = 'failed',
}

@Entity('track_assets')
@Unique('UQ_track_assets_provider_track', ['provider', 'providerTrackId'])
@Index('IDX_track_assets_canonical_track_id', ['canonicalTrackId'])
@Index('IDX_track_assets_legacy_track_id', ['legacyTrackId'])
@Index('IDX_track_assets_media_asset_id', ['mediaAssetId'])
@Index('IDX_track_assets_hot_cache_entry_id', ['hotCacheEntryId'])
export class TrackAsset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'canonical_track_id' })
  canonicalTrackId!: string;

  @ManyToOne(() => CanonicalTrack, (track) => track.assets, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'canonical_track_id' })
  canonicalTrack!: CanonicalTrack;

  @Column({ type: 'uuid', nullable: true, name: 'legacy_track_id' })
  legacyTrackId!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: TrackAssetSourceKind.ExternalTrack,
    name: 'source_kind',
  })
  sourceKind!: TrackAssetSourceKind;

  @Column({ type: 'varchar', length: 64 })
  provider!: string;

  @Column({ type: 'varchar', length: 255, name: 'provider_track_id' })
  providerTrackId!: string;

  @Column({ type: 'text', nullable: true, name: 'provider_url' })
  providerUrl!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: 'external_stream',
    name: 'asset_type',
  })
  assetType!: string;

  @Column({
    type: 'varchar',
    length: 32,
    default: TrackAssetAvailabilityState.Available,
    name: 'availability_state',
  })
  availabilityState!: TrackAssetAvailabilityState;

  @Column({
    type: 'varchar',
    length: 32,
    default: TrackAssetPlaybackCapability.None,
    name: 'playback_capability',
  })
  playbackCapability!: TrackAssetPlaybackCapability;

  @Column({ type: 'int', nullable: true, name: 'duration_ms' })
  durationMs!: number | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  codec!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  format!: string | null;

  @Column({ type: 'int', nullable: true, name: 'bitrate_kbps' })
  bitrateKbps!: number | null;

  @Column({ type: 'bigint', nullable: true, name: 'file_size_bytes' })
  fileSizeBytes!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'storage_backend' })
  storageBackend!: string | null;

  @Column({ type: 'varchar', length: 512, nullable: true, name: 'storage_key' })
  storageKey!: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'media_asset_id' })
  mediaAssetId!: string | null;

  @ManyToOne(() => MediaAsset, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'media_asset_id' })
  mediaAsset!: MediaAsset | null;

  @Column({ type: 'uuid', nullable: true, name: 'hot_cache_entry_id' })
  hotCacheEntryId!: string | null;

  @ManyToOne(() => HotCacheEntry, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'hot_cache_entry_id' })
  hotCacheEntry!: HotCacheEntry | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: TrackAssetVerificationState.Unverified,
    name: 'verification_state',
  })
  verificationState!: TrackAssetVerificationState;

  @Column({ type: 'float', default: 1.0, name: 'match_confidence' })
  matchConfidence!: number;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'match_reason' })
  matchReason!: string | null;

  @Column({ type: 'jsonb', nullable: true, name: 'original_metadata' })
  originalMetadata!: Record<string, unknown> | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_verified_at' })
  lastVerifiedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_accessed_at' })
  lastAccessedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
