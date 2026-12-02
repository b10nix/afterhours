import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { AlbumArtist } from './album-artist.entity';
import type { AlbumTrack } from './album-track.entity';
import { Artist } from './artist.entity';
import { Track } from './track.entity';

export enum AlbumType {
  Album = 'album',
  Single = 'single',
  Ep = 'ep',
  Compilation = 'compilation',
  Unknown = 'unknown',
}

@Entity('albums')
@Unique('UQ_albums_provider_album', ['provider', 'providerAlbumId'])
export class Album {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar', length: 64, nullable: true })
  provider!: string | null;

  @Index()
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'provider_album_id' })
  providerAlbumId!: string | null;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Index()
  @Column({ type: 'varchar', length: 255, name: 'title_normalized' })
  titleNormalized!: string;

  @Column({ type: 'uuid', nullable: true, name: 'artist_id' })
  artistId!: string | null;

  @ManyToOne(() => Artist, (artist) => artist.albums, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'artist_id' })
  artist!: Artist | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: AlbumType.Album,
    name: 'album_type',
  })
  albumType!: AlbumType;

  @Column({ type: 'int', nullable: true, name: 'release_year' })
  releaseYear!: number | null;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'release_date' })
  releaseDate!: string | null;

  @Column({ type: 'int', nullable: true, name: 'track_count' })
  trackCount!: number | null;

  @Column({ type: 'boolean', nullable: true })
  explicit!: boolean | null;

  @Column({ type: 'text', nullable: true, name: 'cover_url' })
  coverUrl!: string | null;

  @Column({ type: 'text', nullable: true, name: 'external_url' })
  externalUrl!: string | null;

  @Column({ type: 'varchar', length: 32, default: 'available', name: 'availability_state' })
  availabilityState!: string;

  @Column({ type: 'jsonb', nullable: true, name: 'provider_metadata' })
  providerMetadata!: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => Track, (track) => track.album)
  tracks!: Track[];

  @OneToMany('AlbumTrack', 'album')
  albumTracks!: AlbumTrack[];

  @OneToMany('AlbumArtist', 'album')
  artistCredits!: AlbumArtist[];
}
