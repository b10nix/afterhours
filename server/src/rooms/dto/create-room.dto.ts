import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class RoomHandoffQueueItemDto {
  @IsString()
  @IsOptional()
  id?: string;

  @IsString()
  @IsOptional()
  trackId?: string;

  @IsString()
  @IsOptional()
  provider?: string;

  @IsString()
  @IsOptional()
  externalId?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  artistName?: string;

  @IsString()
  @IsOptional()
  albumTitle?: string;

  @IsString()
  @IsOptional()
  coverUrl?: string;

  @IsNumber()
  @IsOptional()
  durationMs?: number;
}

export class RoomHandoffDto {
  @IsBoolean()
  @IsOptional()
  transferPersonalPlayback?: boolean;

  @IsString()
  @IsOptional()
  trackId?: string;

  @IsString()
  @IsOptional()
  provider?: string;

  @IsString()
  @IsOptional()
  externalId?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  artistName?: string;

  @IsString()
  @IsOptional()
  albumTitle?: string;

  @IsString()
  @IsOptional()
  coverUrl?: string;

  @IsNumber()
  @IsOptional()
  durationMs?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  positionMs?: number;

  @IsBoolean()
  @IsOptional()
  isPlaying?: boolean;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RoomHandoffQueueItemDto)
  @IsOptional()
  queue?: RoomHandoffQueueItemDto[];
}

export class CreateRoomDto {
  @ApiPropertyOptional({
    description: 'Human-readable title for the Jam session',
    example: 'Late Night Jam',
    maxLength: 128,
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  title?: string;

  @ApiPropertyOptional({
    description: 'Private invite-only Jam flag (always enforced as true)',
    default: true,
    example: true,
  })
  @IsBoolean()
  @IsOptional()
  isPrivate?: boolean;

  @ApiPropertyOptional({
    description: 'Maximum concurrent participants allowed in the Jam (hard-capped at 2)',
    default: 2,
    example: 2,
    minimum: 2,
    maximum: 2,
  })
  @IsInt()
  @Min(1)
  @Max(1000)
  @IsOptional()
  maxMembers?: number;

  @ApiPropertyOptional({
    description: 'Invite expiration TTL in seconds (default 86400 / 24h)',
    default: 86400,
    minimum: 30,
    maximum: 604800,
  })
  @IsInt()
  @Min(30)
  @Max(604800)
  @IsOptional()
  inviteTtlSec?: number;

  @ApiPropertyOptional({
    description: 'Timeout in seconds before an empty Jam is closed',
    default: 300,
    example: 300,
    minimum: 10,
  })
  @IsInt()
  @Min(10)
  @IsOptional()
  emptyTimeoutSec?: number;

  @ApiPropertyOptional({
    description: 'Grace period in seconds after host disconnect',
    default: 90,
    example: 90,
    minimum: 10,
  })
  @IsInt()
  @Min(10)
  @IsOptional()
  hostGraceSec?: number;

  @ApiPropertyOptional({
    description: 'Optional Personal-to-Jam playback and queue handoff state',
  })
  @ValidateNested()
  @Type(() => RoomHandoffDto)
  @IsOptional()
  handoff?: RoomHandoffDto;
}

export class JoinByInviteDto {
  @ApiProperty({
    description: 'Non-guessable Jam invite code',
    example: 'k9X_2mPqR7tL',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  inviteCode!: string;
}

export class JoinRoomDto {
  @ApiPropertyOptional({
    description: 'Jam invite code required for new guests',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  inviteCode?: string;
}

export class RegenerateInviteDto {
  @ApiPropertyOptional({
    description: 'Invite expiration TTL in seconds (default 86400)',
    minimum: 30,
    maximum: 604800,
  })
  @IsInt()
  @Min(30)
  @Max(604800)
  @IsOptional()
  inviteTtlSec?: number;
}
