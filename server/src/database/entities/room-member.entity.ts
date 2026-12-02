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
import { Room } from './room.entity';
import { User } from './user.entity';

export enum RoomRole {
  Owner = 'owner',
  Host = 'host',
  Moderator = 'moderator',
  Dj = 'dj',
  Listener = 'listener',
}

@Entity('room_members')
@Unique(['roomId', 'userId'])
@Index(['roomId'])
@Index(['userId'])
export class RoomMember {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'room_id' })
  roomId!: string;

  @ManyToOne(() => Room, (room) => room.members, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'room_id' })
  room!: Room;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({
    type: 'varchar',
    length: 32,
    default: RoomRole.Listener,
  })
  role!: RoomRole;

  @Column({ type: 'boolean', default: false, name: 'opt_in_handover' })
  optInHandover!: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'joined_at' })
  joinedAt!: Date;

  @Column({ type: 'timestamptz', name: 'last_seen_at', default: () => 'CURRENT_TIMESTAMP' })
  lastSeenAt!: Date;
}
