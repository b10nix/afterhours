import { ApiProperty } from '@nestjs/swagger';
import { GlobalRole, UserStatus, VisibilityLevel } from '../../database/entities';

export class SafeProfileDto {
  @ApiProperty({ example: 'alexv' })
  username!: string | null;

  @ApiProperty({ example: 'Alex Vance' })
  displayName!: string | null;

  @ApiProperty({ example: 'https://t.me/i/userpic/320/alex.jpg', nullable: true })
  avatarUrl!: string | null;

  @ApiProperty({ example: 'Music lover & playlist curator', nullable: true })
  bio!: string | null;

  @ApiProperty({ example: ['synthwave', 'techno'] })
  favoriteGenres!: string[];

  @ApiProperty({ example: true })
  isPublic!: boolean;

  @ApiProperty({ enum: VisibilityLevel, example: VisibilityLevel.Public })
  currentlyListeningVisibility!: VisibilityLevel;
}

export class SafeUserDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id!: string;

  @ApiProperty({ enum: GlobalRole, example: GlobalRole.User })
  globalRole!: GlobalRole;

  @ApiProperty({ enum: UserStatus, example: UserStatus.Active })
  status!: UserStatus;

  @ApiProperty({ type: SafeProfileDto })
  profile!: SafeProfileDto;

  @ApiProperty({ example: '2026-11-21T12:00:00.000Z' })
  createdAt!: Date;
}

export class AuthResponseDto {
  @ApiProperty({ example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' })
  accessToken!: string;

  @ApiProperty({ example: 604800 })
  expiresInSec!: number;

  @ApiProperty({ type: SafeUserDto })
  user!: SafeUserDto;
}
