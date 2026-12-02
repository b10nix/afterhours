import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class ExpectedRevisionDto {
  @ApiPropertyOptional({
    description: 'Optional optimistic concurrency Jam state revision',
    example: 3,
  })
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedRevision?: number;
}

export class PlaybackPlayDto extends ExpectedRevisionDto {
  @ApiPropertyOptional({
    description: 'Server-controlled allowlisted audio source identifier',
    example: 'development-sine',
  })
  @IsString()
  @IsOptional()
  sourceId?: string;

  @ApiPropertyOptional({
    description: 'Catalog track UUID or external identifier for real music playback',
    example: '25f3286a-a0c5-40d8-ad61-f7367319bc0d',
  })
  @IsString()
  @IsOptional()
  trackId?: string;

  @ApiPropertyOptional({
    description: 'External provider identifier (e.g. audius, jamendo, youtube)',
    example: 'youtube',
  })
  @IsString()
  @IsOptional()
  provider?: string;

  @ApiPropertyOptional({
    description: 'External provider track ID',
    example: 'ZlwB7',
  })
  @IsString()
  @IsOptional()
  externalId?: string;

  @ApiPropertyOptional({
    description: 'Seek offset in milliseconds',
    example: 0,
  })
  @IsNumber()
  @IsOptional()
  seekPositionMs?: number;

  @ApiPropertyOptional({ description: 'Track title metadata' })
  @IsString()
  @IsOptional()
  title?: string;

  @ApiPropertyOptional({ description: 'Artist name metadata' })
  @IsString()
  @IsOptional()
  artistName?: string;

  @ApiPropertyOptional({ description: 'Album title metadata' })
  @IsString()
  @IsOptional()
  albumTitle?: string;

  @ApiPropertyOptional({ description: 'Artwork URL metadata' })
  @IsString()
  @IsOptional()
  coverUrl?: string;

  @ApiPropertyOptional({ description: 'Duration in milliseconds' })
  @IsNumber()
  @IsOptional()
  durationMs?: number;
}

export class SeekPlaybackDto extends ExpectedRevisionDto {
  @ApiProperty({
    description: 'Target position in milliseconds',
    example: 45000,
  })
  @IsNumber()
  positionMs: number;
}

