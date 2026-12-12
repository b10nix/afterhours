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
import { Room } from './room.entity';
import { Track } from './track.entity';
import { User } from './user.entity';

export type ListeningHistorySourceMode = 'personal' | 'twin';

@Entity('listening_history')
@Unique('UQ_listening_history_user_session', ['userId', 'playbackSessionKey'])
@Index('IDX_listening_history_user_played_at', ['userId', 'playedAt'])
@Index('IDX_listening_history_user_track_key', ['userId', 'dedupeTrackKey', 'playedAt'])
export class ListeningHistory {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'uuid', nullable: true, name: 'canonical_track_id' })
  canonicalTrackId!: string | null;

  @ManyToOne(() => CanonicalTrack, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'canonical_track_id' })
  canonicalTrack!: CanonicalTrack | null;

  @Column({ type: 'uuid', nullable: true, name: 'track_id' })
  trackId!: string | null;

  @ManyToOne(() => Track, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'track_id' })
  track!: Track | null;

  @Column({ type: 'varchar', length: 128, name: 'dedupe_track_key' })
  dedupeTrackKey!: string;

  @Column({ type: 'varchar', length: 160, name: 'playback_session_key' })
  playbackSessionKey!: string;

  @Column({ type: 'varchar', length: 16, default: 'personal', name: 'source_mode' })
  sourceMode!: ListeningHistorySourceMode;

  @Column({ type: 'uuid', nullable: true, name: 'room_id' })
  roomId!: string | null;

  @ManyToOne(() => Room, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'room_id' })
  room!: Room | null;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'artist_name' })
  artistName!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'album_title' })
  albumTitle!: string | null;

  @Column({ type: 'text', nullable: true, name: 'cover_url' })
  coverUrl!: string | null;

  @Column({ type: 'int', default: 0, name: 'duration_ms' })
  durationMs!: number;

  @Column({ type: 'varchar', length: 64, nullable: true })
  provider!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'external_id' })
  externalId!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()', name: 'played_at' })
  playedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
