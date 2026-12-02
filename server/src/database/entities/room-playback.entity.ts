import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { Room } from './room.entity';
import { Track } from './track.entity';

export type JamPlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'stopped'
  | 'ended'
  | 'error';

@Entity('room_playbacks')
export class RoomPlayback {
  @PrimaryColumn({ type: 'uuid', name: 'room_id' })
  roomId!: string;

  @OneToOne(() => Room, (room) => room.playback, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'room_id' })
  room!: Room;

  @Column({ type: 'uuid', nullable: true, name: 'track_id' })
  trackId!: string | null;

  @ManyToOne(() => Track, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'track_id' })
  track!: Track | null;

  @Column({ type: 'boolean', default: false, name: 'is_playing' })
  isPlaying!: boolean;

  @Column({ type: 'varchar', length: 32, default: 'idle', name: 'status' })
  status!: JamPlaybackStatus;

  @Column({ type: 'int', default: 0, name: 'base_position_ms' })
  basePositionMs!: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'started_at' })
  startedAt!: Date | null;

  @Column({ type: 'real', default: 1.0, name: 'playback_rate' })
  playbackRate!: number;

  @Column({ type: 'int', default: 1, name: 'stream_generation' })
  streamGeneration!: number;

  @Column({ type: 'int', default: 1, name: 'revision' })
  revision!: number;

  @Column({ type: 'jsonb', default: () => "'[]'", name: 'previous_track_ids' })
  previousTrackIds!: string[];

  @Column({ type: 'uuid', nullable: true, name: 'updated_by_user_id' })
  updatedByUserId!: string | null;

  @VersionColumn({ default: 1 })
  version!: number;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
