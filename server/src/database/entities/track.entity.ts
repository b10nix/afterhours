import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Album } from './album.entity';
import { Artist } from './artist.entity';
import { CanonicalTrack } from './canonical-track.entity';
import { TrackLyrics } from './track-lyrics.entity';
import { TrackSource } from './track-source.entity';

export enum RecordingType {
  Original = 'original',
  Live = 'live',
  Remix = 'remix',
  Cover = 'cover',
  Remastered = 'remastered',
}

@Entity('tracks')
export class Track {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'uuid', nullable: true, name: 'artist_id' })
  artistId!: string | null;

  @ManyToOne(() => Artist, (artist) => artist.tracks, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'artist_id' })
  artist!: Artist | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'artist_name' })
  artistName!: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'album_id' })
  albumId!: string | null;

  @ManyToOne(() => Album, (album) => album.tracks, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'album_id' })
  album!: Album | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'album_title' })
  albumTitle!: string | null;

  @Column({ type: 'int', name: 'duration_ms' })
  durationMs!: number;

  @Index({ unique: false })
  @Column({ type: 'varchar', length: 32, nullable: true })
  isrc!: string | null;

  @Column({ type: 'text', nullable: true, name: 'cover_url' })
  coverUrl!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: RecordingType.Original,
    name: 'recording_type',
  })
  recordingType!: RecordingType;

  @Column({ type: 'int', nullable: true, name: 'track_number' })
  trackNumber!: number | null;

  @Column({ type: 'int', nullable: true, name: 'disc_number' })
  discNumber!: number | null;

  @Column({ type: 'varchar', length: 32, nullable: true, name: 'audio_format' })
  audioFormat!: string | null;

  @Column({ type: 'int', nullable: true, name: 'bitrate_kbps' })
  bitrateKbps!: number | null;

  @Column({
    type: 'varchar',
    length: 32,
    default: 'verified',
    name: 'metadata_status',
  })
  metadataStatus!: string;

  @Index()
  @Column({ type: 'uuid', nullable: true, name: 'canonical_track_id' })
  canonicalTrackId!: string | null;

  @ManyToOne(() => CanonicalTrack, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'canonical_track_id' })
  canonicalTrack!: CanonicalTrack | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => TrackSource, (source) => source.track)
  sources!: TrackSource[];

  @OneToOne(() => TrackLyrics, (lyrics) => lyrics.track)
  lyrics!: TrackLyrics | null;
}
