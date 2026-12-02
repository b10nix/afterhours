import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';

export enum VisibilityLevel {
  Public = 'public',
  Followers = 'followers',
  Private = 'private',
}

@Entity('profiles')
export class Profile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'user_id', unique: true })
  userId!: string;

  @OneToOne(() => User, (user) => user.profile, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true })
  username!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true, name: 'display_name' })
  displayName!: string | null;

  @Column({ type: 'text', nullable: true, name: 'avatar_url' })
  avatarUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  bio!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  gender!: string | null;

  @Column({
    type: 'jsonb',
    name: 'favorite_genres',
    default: () => "'[]'",
  })
  favoriteGenres!: string[];

  @Column({ type: 'boolean', default: true, name: 'is_public' })
  isPublic!: boolean;

  @Column({
    type: 'varchar',
    length: 32,
    default: VisibilityLevel.Public,
    name: 'currently_listening_visibility',
  })
  currentlyListeningVisibility!: VisibilityLevel;

  @Column({
    type: 'varchar',
    length: 32,
    default: VisibilityLevel.Public,
    name: 'favorites_visibility',
  })
  favoritesVisibility!: VisibilityLevel;

  @Column({
    type: 'varchar',
    length: 32,
    default: VisibilityLevel.Public,
    name: 'playlists_visibility',
  })
  playlistsVisibility!: VisibilityLevel;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
