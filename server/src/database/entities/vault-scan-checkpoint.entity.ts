import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type VaultScanDirection = 'forward' | 'backward';
export type VaultCheckpointScanStatus =
  | 'idle'
  | 'scanning'
  | 'paused'
  | 'completed'
  | 'failed';

@Entity('vault_scan_checkpoints')
export class VaultScanCheckpoint {
  @PrimaryColumn({ type: 'bigint', name: 'chat_id' })
  chatId!: string;

  @Column({ type: 'int', default: 0, name: 'last_scanned_message_id' })
  lastScannedMessageId!: number;

  @Column({ type: 'int', default: 0, name: 'highest_seen_message_id' })
  highestSeenMessageId!: number;

  @Column({ type: 'int', default: 0, name: 'total_messages_scanned' })
  totalMessagesScanned!: number;

  @Column({ type: 'int', default: 0, name: 'total_audio_found' })
  totalAudioFound!: number;

  @Column({ type: 'varchar', length: 16, default: 'forward', name: 'scan_direction' })
  scanDirection!: VaultScanDirection;

  @Column({ type: 'varchar', length: 32, default: 'idle', name: 'last_scan_status' })
  lastScanStatus!: VaultCheckpointScanStatus;

  @Column({ type: 'text', nullable: true, name: 'last_scan_error' })
  lastScanError!: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_scan_started_at' })
  lastScanStartedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_scan_completed_at' })
  lastScanCompletedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
