import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Track } from './track.entity';
import { User } from './user.entity';

@Entity('track_lyrics')
export class TrackLyrics {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'uuid', name: 'track_id' })
  trackId!: string;

  @OneToOne(() => Track, (track) => track.lyrics, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'track_id' })
  track!: Track;

  @Column({ type: 'text', nullable: true, name: 'plain_lyrics' })
  plainLyrics!: string | null;

  @Column({ type: 'text', nullable: true, name: 'synced_lyrics' })
  syncedLyrics!: string | null;

  @Column({ type: 'boolean', default: false, name: 'is_synced' })
  isSynced!: boolean;

  @Column({ type: 'varchar', length: 32, default: 'lrclib' })
  provider!: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'provider_track_id' })
  providerTrackId!: string | null;

  @Column({ type: 'boolean', default: false, name: 'is_admin_override' })
  isAdminOverride!: boolean;

  @Column({ type: 'uuid', nullable: true, name: 'updated_by_user_id' })
  updatedByUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'updated_by_user_id' })
  updatedBy?: User | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'cached_at' })
  cachedAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
