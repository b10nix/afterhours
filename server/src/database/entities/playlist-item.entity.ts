import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Playlist } from './playlist.entity';
import { Track } from './track.entity';

@Entity('playlist_items')
@Index(['playlistId', 'position'])
export class PlaylistItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'playlist_id' })
  playlistId!: string;

  @ManyToOne(() => Playlist, (playlist) => playlist.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'playlist_id' })
  playlist!: Playlist;

  @Column({ type: 'uuid', nullable: true, name: 'track_id' })
  trackId!: string | null;

  @ManyToOne(() => Track, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'track_id' })
  track!: Track | null;

  @Column({ type: 'int' })
  position!: number;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'title_override' })
  titleOverride!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'artist_override' })
  artistOverride!: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_available' })
  isAvailable!: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
