import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Room } from './room.entity';
import { Track } from './track.entity';
import { User } from './user.entity';

@Entity('room_queue_items')
@Index(['roomId', 'position'])
export class RoomQueueItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'room_id' })
  roomId!: string;

  @ManyToOne(() => Room, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'room_id' })
  room!: Room;

  @Column({ type: 'uuid', name: 'track_id' })
  trackId!: string;

  @ManyToOne(() => Track, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'track_id' })
  track!: Track;

  @Column({ type: 'int' })
  position!: number;

  @Column({ type: 'varchar', length: 16, default: 'manual' })
  origin!: 'manual' | 'smart';

  @Column({ type: 'varchar', length: 64, nullable: true, name: 'smart_reason' })
  smartReason!: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'added_by_id' })
  addedById!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'added_by_id' })
  addedBy!: User | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
