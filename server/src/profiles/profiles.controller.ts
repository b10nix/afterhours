import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Profile, User, VisibilityLevel } from '../database/entities';
import { ProfilesService, UpdateProfileDto } from './profiles.service';

export class UpdateProfileBodyDto implements UpdateProfileDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  displayName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  @ValidateIf((_, value) => value !== undefined && value !== null)
  bio?: string | null;

  @IsString()
  @IsOptional()
  avatarUrl?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  favoriteGenres?: string[];

  @IsBoolean()
  @IsOptional()
  isPublic?: boolean;

  @IsEnum(VisibilityLevel)
  @IsOptional()
  currentlyListeningVisibility?: VisibilityLevel;

  @IsEnum(VisibilityLevel)
  @IsOptional()
  favoritesVisibility?: VisibilityLevel;

  @IsEnum(VisibilityLevel)
  @IsOptional()
  playlistsVisibility?: VisibilityLevel;
}

@ApiTags('Profiles')
@Controller('profiles')
export class ProfilesController {
  constructor(private readonly profilesService: ProfilesService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current user profile with preferences' })
  @ApiResponse({ status: 200, description: 'User profile' })
  public async getMyProfile(@CurrentUser() user: User): Promise<Profile> {
    return this.profilesService.getMyProfile(user.id);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update profile and privacy preferences (max 5 favorite genres)' })
  @ApiResponse({ status: 200, description: 'Updated profile' })
  public async updateProfile(
    @Body() dto: UpdateProfileBodyDto,
    @CurrentUser() user: User,
  ): Promise<Profile> {
    return this.profilesService.updateProfile(user.id, dto);
  }

  @Get(':username')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get public profile by username' })
  @ApiParam({ name: 'username', type: String })
  @ApiResponse({ status: 200, description: 'Public profile' })
  @ApiResponse({ status: 404, description: 'Profile not found' })
  public async getPublicProfile(
    @Param('username') username: string,
  ): Promise<Partial<Profile>> {
    return this.profilesService.getPublicProfile(username);
  }
}
