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
  VersionColumn,
} from 'typeorm';
import { RoomMember } from './room-member.entity';
import { RoomPlayback } from './room-playback.entity';
import { User } from './user.entity';

export enum RoomStatus {
  Active = 'active',
  Idle = 'idle',
  Closed = 'closed',
}

@Entity('rooms')
export class Room {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'owner_id' })
  ownerId!: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'owner_id' })
  owner!: User;

  @Column({ type: 'uuid', nullable: true, name: 'host_id' })
  hostId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'host_id' })
  host!: User | null;

  @Column({ type: 'varchar', length: 128 })
  title!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64, name: 'invite_code' })
  inviteCode!: string;

  @Column({ type: 'boolean', default: false, name: 'is_custom_invite' })
  isCustomInvite!: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'invite_expires_at' })
  inviteExpiresAt!: Date | null;

  @Column({ type: 'boolean', default: true, name: 'is_private' })
  isPrivate!: boolean;

  @Column({ type: 'boolean', default: true, name: 'smart_queue_enabled' })
  smartQueueEnabled!: boolean;

  @Column({ type: 'int', default: 2, name: 'max_members' })
  maxMembers!: number;

  @Column({
    type: 'varchar',
    length: 32,
    default: RoomStatus.Active,
  })
  status!: RoomStatus;

  @Column({ type: 'int', default: 300, name: 'empty_timeout_sec' })
  emptyTimeoutSec!: number;

  @Column({ type: 'int', default: 90, name: 'host_grace_sec' })
  hostGraceSec!: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'host_disconnected_at' })
  hostDisconnectedAt!: Date | null;

  @VersionColumn({ default: 1 })
  version!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => RoomMember, (member) => member.room)
  members!: RoomMember[];

  @OneToOne(() => RoomPlayback, (playback) => playback.room)
  playback!: RoomPlayback;
}
