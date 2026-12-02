import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AdminLyricsListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ enum: ['all', 'enhanced', 'standard', 'plain', 'unavailable'] })
  @IsOptional()
  @IsIn(['all', 'enhanced', 'standard', 'plain', 'unavailable'])
  format?: 'all' | 'enhanced' | 'standard' | 'plain' | 'unavailable';

  @ApiPropertyOptional({ enum: ['all', 'available', 'missing', 'admin_override'] })
  @IsOptional()
  @IsIn(['all', 'available', 'missing', 'admin_override'])
  availability?: 'all' | 'available' | 'missing' | 'admin_override';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;
}

export class ValidateAdminLyricsDto {
  @ApiProperty({ description: 'Raw pasted or uploaded lyrics text (.lrc, .elrc, .txt)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300_000)
  content!: string;

  @ApiPropertyOptional({ enum: ['auto', 'enhanced', 'standard', 'plain'], default: 'auto' })
  @IsOptional()
  @IsIn(['auto', 'enhanced', 'standard', 'plain'])
  expectedMode?: 'auto' | 'enhanced' | 'standard' | 'plain' = 'auto';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  trackId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  durationMs?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filename?: string;
}

export class SaveAdminLyricsDto {
  @ApiProperty({ description: 'Raw pasted or uploaded lyrics text (.lrc, .elrc, .txt)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300_000)
  content!: string;

  @ApiPropertyOptional({ enum: ['auto', 'enhanced', 'standard', 'plain'], default: 'auto' })
  @IsOptional()
  @IsIn(['auto', 'enhanced', 'standard', 'plain'])
  expectedMode?: 'auto' | 'enhanced' | 'standard' | 'plain' = 'auto';

  @ApiPropertyOptional({ description: 'Optional original filename for extension validation (.lrc, .elrc, .txt)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filename?: string;
}

export class AdminAuditQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  trackId?: string;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}
