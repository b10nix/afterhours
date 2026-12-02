import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { AlbumTrack } from './album-track.entity';
import type { CanonicalTrackArtist } from './canonical-track-artist.entity';
import type { TrackAsset } from './track-asset.entity';

export enum CanonicalVersionType {
  Original = 'original',
  Live = 'live',
  Acoustic = 'acoustic',
  Remix = 'remix',
  Instrumental = 'instrumental',
  Karaoke = 'karaoke',
  Remastered = 'remastered',
  RadioEdit = 'radio_edit',
  Extended = 'extended',
  Demo = 'demo',
  Cover = 'cover',
  Clean = 'clean',
  Explicit = 'explicit',
  SpedUp = 'sped_up',
  Slowed = 'slowed',
}

@Entity('canonical_tracks')
@Index('IDX_canonical_tracks_norm_title_artist', ['normalizedTitle', 'normalizedArtist'])
export class CanonicalTrack {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Index()
  @Column({ type: 'varchar', length: 255, name: 'normalized_title' })
  normalizedTitle!: string;

  @Column({ type: 'varchar', length: 255, name: 'primary_artist' })
  primaryArtist!: string;

  @Index()
  @Column({ type: 'varchar', length: 255, name: 'normalized_artist' })
  normalizedArtist!: string;

  @Column({ type: 'jsonb', nullable: true })
  artists!: string[] | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'album_title' })
  albumTitle!: string | null;

  @Column({ type: 'int', default: 0, name: 'duration_ms' })
  durationMs!: number;

  @Index({ unique: false })
  @Column({ type: 'varchar', length: 32, nullable: true })
  isrc!: string | null;

  @Column({ type: 'boolean', nullable: true })
  explicit!: boolean | null;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'release_date' })
  releaseDate!: string | null;

  @Column({ type: 'text', nullable: true, name: 'artwork_url' })
  artworkUrl!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: CanonicalVersionType.Original,
    name: 'version_type',
  })
  versionType!: CanonicalVersionType;

  @Column({ type: 'jsonb', nullable: true, name: 'version_markers' })
  versionMarkers!: string[] | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'metadata_source' })
  metadataSource!: string | null;

  @Column({ type: 'float', default: 1.0, name: 'metadata_confidence' })
  metadataConfidence!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany('TrackAsset', 'canonicalTrack')
  assets!: TrackAsset[];

  @OneToMany('AlbumTrack', 'canonicalTrack')
  albumTracks!: AlbumTrack[];

  @OneToMany('CanonicalTrackArtist', 'canonicalTrack')
  artistCredits!: CanonicalTrackArtist[];
}
