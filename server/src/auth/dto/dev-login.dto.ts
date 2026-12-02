import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { GlobalRole } from '../../database/entities';

export class DevLoginDto {
  @ApiPropertyOptional({
    description: 'Deterministic username for development session (default: dev_admin)',
    example: 'dev_admin',
  })
  @IsString()
  @IsOptional()
  username?: string = 'dev_admin';

  @ApiPropertyOptional({
    description: 'Global role for dev user (user or admin)',
    enum: GlobalRole,
    default: GlobalRole.Admin,
  })
  @IsEnum(GlobalRole)
  @IsOptional()
  role?: GlobalRole = GlobalRole.Admin;
}
