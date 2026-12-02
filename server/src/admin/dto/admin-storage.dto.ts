import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  HotCacheStatus,
  StorageMigrationCategory,
  StorageMigrationItemStatus,
  StorageMigrationJobStatus,
} from '../../database/entities';

export class UpdateStoragePolicyDto {
  @ApiPropertyOptional({ enum: ['local_disk', 'cloudflare_r2'] })
  @IsOptional()
  @IsEnum(['local_disk', 'cloudflare_r2'])
  vaultTarget?: 'local_disk' | 'cloudflare_r2';

  @ApiPropertyOptional({ enum: ['local_disk', 'cloudflare_r2'] })
  @IsOptional()
  @IsEnum(['local_disk', 'cloudflare_r2'])
  hotCacheTarget?: 'local_disk' | 'cloudflare_r2';

  @ApiPropertyOptional({ description: 'Optimistic concurrency version check' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class CreateStorageMigrationJobDto {
  @ApiProperty({ enum: StorageMigrationCategory })
  @IsEnum(StorageMigrationCategory)
  category!: StorageMigrationCategory;

  @ApiProperty({ enum: ['local_disk', 'cloudflare_r2'] })
  @IsEnum(['local_disk', 'cloudflare_r2'])
  sourceBackend!: 'local_disk' | 'cloudflare_r2';

  @ApiProperty({ enum: ['local_disk', 'cloudflare_r2'] })
  @IsEnum(['local_disk', 'cloudflare_r2'])
  targetBackend!: 'local_disk' | 'cloudflare_r2';

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  autoStart?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 4, default: 2 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  concurrency?: number;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class ListMigrationJobsQueryDto {
  @ApiPropertyOptional({ enum: StorageMigrationCategory })
  @IsOptional()
  @IsEnum(StorageMigrationCategory)
  category?: StorageMigrationCategory;

  @ApiPropertyOptional({ enum: StorageMigrationJobStatus })
  @IsOptional()
  @IsEnum(StorageMigrationJobStatus)
  status?: StorageMigrationJobStatus;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ListMigrationItemsQueryDto {
  @ApiPropertyOptional({ enum: StorageMigrationItemStatus })
  @IsOptional()
  @IsEnum(StorageMigrationItemStatus)
  status?: StorageMigrationItemStatus;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class RetryMigrationJobDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  autoStart?: boolean;
}

export class ListHotCacheQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: ['youtube', 'soundcloud'] })
  @IsOptional()
  @IsEnum(['youtube', 'soundcloud'])
  provider?: 'youtube' | 'soundcloud';

  @ApiPropertyOptional({ enum: HotCacheStatus })
  @IsOptional()
  @IsEnum(HotCacheStatus)
  status?: HotCacheStatus;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class ToggleHotCachePinDto {
  @ApiProperty()
  @IsBoolean()
  pinned!: boolean;
}

export class ListStorageInventoryQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'local_disk', 'cloudflare_r2'] })
  @IsOptional()
  @IsEnum(['all', 'local_disk', 'cloudflare_r2'])
  location?: 'all' | 'local_disk' | 'cloudflare_r2';

  @ApiPropertyOptional({ enum: ['all', 'vault', 'hot_cache'] })
  @IsOptional()
  @IsEnum(['all', 'vault', 'hot_cache'])
  category?: 'all' | 'vault' | 'hot_cache';

  @ApiPropertyOptional({ enum: ['all', 'vault', 'youtube', 'soundcloud'] })
  @IsOptional()
  @IsEnum(['all', 'vault', 'youtube', 'soundcloud'])
  provider?: 'all' | 'vault' | 'youtube' | 'soundcloud';

  @ApiPropertyOptional({ enum: ['all', 'active', 'retained_source', 'missing', 'orphan'] })
  @IsOptional()
  @IsEnum(['all', 'active', 'retained_source', 'missing', 'orphan'])
  state?: 'all' | 'active' | 'retained_source' | 'missing' | 'orphan';

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  refresh?: boolean;
}
