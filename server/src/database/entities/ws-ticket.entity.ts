import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';
import { UserSession } from './user-session.entity';

@Entity('ws_tickets')
@Index(['ticketHash'])
@Index(['ticketHash', 'isConsumed', 'expiresAt'])
export class WsTicket {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 64, unique: true, name: 'ticket_hash' })
  ticketHash!: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'uuid', nullable: true, name: 'session_id' })
  sessionId!: string | null;

  @ManyToOne(() => UserSession, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'session_id' })
  session!: UserSession | null;

  @Column({ type: 'boolean', default: false, name: 'is_consumed' })
  isConsumed!: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'consumed_at' })
  consumedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'expires_at' })
  expiresAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
