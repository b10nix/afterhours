import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { AlbumArtist } from './album-artist.entity';
import type { CanonicalTrackArtist } from './canonical-track-artist.entity';
import { Album } from './album.entity';
import { Track } from './track.entity';

@Entity('artists')
@Unique('UQ_artists_provider_artist', ['provider', 'providerArtistId'])
export class Artist {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar', length: 64, nullable: true })
  provider!: string | null;

  @Index()
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'provider_artist_id' })
  providerArtistId!: string | null;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @Index()
  @Column({ type: 'varchar', length: 255, name: 'name_normalized' })
  nameNormalized!: string;

  @Column({ type: 'text', nullable: true, name: 'artwork_url' })
  artworkUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  bio!: string | null;

  @Column({ type: 'text', nullable: true, name: 'external_url' })
  externalUrl!: string | null;

  @Column({ type: 'boolean', default: false })
  verified!: boolean;

  @Column({ type: 'int', nullable: true, name: 'fan_count' })
  fanCount!: number | null;

  @Column({ type: 'int', nullable: true, name: 'album_count' })
  albumCount!: number | null;

  @Column({ type: 'varchar', length: 32, default: 'available', name: 'availability_state' })
  availabilityState!: string;

  @Column({ type: 'jsonb', nullable: true, name: 'provider_metadata' })
  providerMetadata!: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => Track, (track) => track.artist)
  tracks!: Track[];

  @OneToMany(() => Album, (album) => album.artist)
  albums!: Album[];

  @OneToMany('AlbumArtist', 'artist')
  albumCredits!: AlbumArtist[];

  @OneToMany('CanonicalTrackArtist', 'artist')
  canonicalTrackCredits!: CanonicalTrackArtist[];
}
