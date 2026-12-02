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
import { Album } from './album.entity';
import { CanonicalTrack } from './canonical-track.entity';

@Entity('album_tracks')
@Unique('UQ_album_tracks_album_disc_pos', ['albumId', 'discNumber', 'trackPosition'])
@Index('IDX_album_tracks_album_order', ['albumId', 'discNumber', 'trackPosition'])
@Index('IDX_album_tracks_canonical_track_id', ['canonicalTrackId'])
export class AlbumTrack {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'album_id' })
  albumId!: string;

  @ManyToOne(() => Album, (album) => album.albumTracks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'album_id' })
  album!: Album;

  @Column({ type: 'uuid', name: 'canonical_track_id' })
  canonicalTrackId!: string;

  @ManyToOne(() => CanonicalTrack, (ct) => ct.albumTracks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'canonical_track_id' })
  canonicalTrack!: CanonicalTrack;

  @Column({ type: 'int', name: 'track_position' })
  trackPosition!: number;

  @Column({ type: 'int', default: 1, name: 'disc_number' })
  discNumber!: number;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'provider_track_id' })
  providerTrackId!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'track_title_snapshot' })
  trackTitleSnapshot!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
