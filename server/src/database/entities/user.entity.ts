import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { AuthIdentity } from './auth-identity.entity';
import { Profile } from './profile.entity';

export enum GlobalRole {
  User = 'user',
  Admin = 'admin',
}

export enum UserStatus {
  Active = 'active',
  Suspended = 'suspended',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({
    type: 'varchar',
    name: 'global_role',
    default: GlobalRole.User,
  })
  globalRole!: GlobalRole;

  @Column({
    type: 'varchar',
    default: UserStatus.Active,
  })
  status!: UserStatus;

  @Column({
    type: 'boolean',
    name: 'is_suspended',
    default: false,
  })
  isSuspended!: boolean;

  @Column({
    type: 'text',
    name: 'suspension_reason',
    nullable: true,
  })
  suspensionReason!: string | null;

  @Column({
    type: 'timestamptz',
    name: 'suspended_at',
    nullable: true,
  })
  suspendedAt!: Date | null;

  @Column({
    type: 'uuid',
    name: 'suspended_by_user_id',
    nullable: true,
  })
  suspendedByUserId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => AuthIdentity, (identity) => identity.user)
  authIdentities!: AuthIdentity[];

  @OneToOne(() => Profile, (profile) => profile.user)
  profile!: Profile;
}
