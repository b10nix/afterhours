import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { PlaylistItem } from './playlist-item.entity';
import { User } from './user.entity';

@Entity('playlists')
@Index(['userId'])
@Index('UQ_playlists_import_job_id', ['importJobId'], {
  unique: true,
  where: '"import_job_id" IS NOT NULL',
})
export class Playlist {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'import_job_id' })
  importJobId!: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_public' })
  isPublic!: boolean;

  @Column({ type: 'text', nullable: true, name: 'cover_url' })
  coverUrl!: string | null;

  @Column({ type: 'text', nullable: true, name: 'cover_storage_key' })
  coverStorageKey!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'cover_mime_type' })
  coverMimeType!: string | null;

  @Column({ type: 'int', nullable: true, name: 'cover_size_bytes' })
  coverSizeBytes!: number | null;

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'cover_sha256' })
  coverSha256!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => PlaylistItem, (item) => item.playlist)
  items!: PlaylistItem[];
}
