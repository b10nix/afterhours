import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdateMusicSourcesPolicyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  vaultEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  deezerEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  soundcloudEnabled?: boolean;

  @ApiPropertyOptional({ enum: ['off', 'fallback_only', 'on'] })
  @IsOptional()
  @IsEnum(['off', 'fallback_only', 'on'])
  youtubeMode?: 'off' | 'fallback_only' | 'on';

  @ApiPropertyOptional({ description: 'Optimistic concurrency version check' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class UpdateDeezerArlDto {
  @ApiProperty({
    description: 'Deezer ARL cookie value (encrypted at rest, never logged or returned)',
  })
  @IsString()
  @MinLength(24)
  @MaxLength(512)
  arl!: string;
}
