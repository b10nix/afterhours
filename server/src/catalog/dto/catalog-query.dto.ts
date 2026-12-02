import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CatalogPaginationQueryDto {
  @ApiPropertyOptional({ description: '1-based page number', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;
}

export class CatalogSearchQueryDto extends CatalogPaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search query string' })
  @IsOptional()
  @IsString()
  q?: string;
}

export class ArtistAlbumsQueryDto extends CatalogPaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by release type',
    enum: ['album', 'single', 'ep', 'compilation'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['album', 'single', 'ep', 'compilation'])
  type?: 'album' | 'single' | 'ep' | 'compilation';
}
