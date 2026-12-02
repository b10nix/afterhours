import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PersonalPlayback, User } from '../../database/entities';
import { PersonalPlaybackService } from '../services/personal-playback.service';
import { IsNumber, IsOptional, IsString } from 'class-validator';
import { SeekPlaybackDto } from '../dto/playback-play.dto';

export class StartPersonalPlaybackDto {
  @IsOptional()
  @IsString()
  trackId?: string;

  @IsOptional()
  @IsString()
  provider?: string;

  @IsOptional()
  @IsString()
  externalId?: string;

  @IsOptional()
  @IsNumber()
  seekPositionMs?: number;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  artistName?: string;

  @IsOptional()
  @IsString()
  albumTitle?: string;

  @IsOptional()
  @IsString()
  coverUrl?: string;

  @IsOptional()
  @IsNumber()
  durationMs?: number;
}

@ApiTags('Personal Playback')
@ApiBearerAuth()
@Controller('me/playback')
@UseGuards(JwtAuthGuard)
export class PersonalPlaybackController {
  constructor(private readonly personalPlaybackService: PersonalPlaybackService) {}

  @Post('play')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start personal music playback for authenticated user' })
  @ApiResponse({ status: 200, description: 'Personal playback started successfully' })
  public async startPlayback(
    @CurrentUser() user: User,
    @Body() dto: StartPersonalPlaybackDto,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.startPlayback(
      user.id,
      dto.trackId,
      dto.provider,
      dto.externalId,
      dto.seekPositionMs,
      dto.title,
      dto.artistName,
      dto.albumTitle,
      dto.coverUrl,
      dto.durationMs,
    );
  }

  @Post('pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause personal music playback' })
  @ApiResponse({ status: 200, description: 'Personal playback paused successfully' })
  public async pausePlayback(
    @CurrentUser() user: User,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.pausePlayback(user.id);
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume personal music playback' })
  @ApiResponse({ status: 200, description: 'Personal playback resumed successfully' })
  public async resumePlayback(
    @CurrentUser() user: User,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.resumePlayback(user.id);
  }

  @Post('seek')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Seek personal music playback' })
  @ApiResponse({ status: 200, description: 'Personal playback seeked successfully' })
  public async seekPlayback(
    @CurrentUser() user: User,
    @Body() dto: SeekPlaybackDto,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.seekPlayback(user.id, dto.positionMs);
  }

  @Post('stop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop personal music playback' })
  @ApiResponse({ status: 200, description: 'Personal playback stopped successfully' })
  public async stopPlayback(
    @CurrentUser() user: User,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.stopPlayback(user.id);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current personal music playback state' })
  @ApiResponse({ status: 200, description: 'Current personal playback state' })
  public async getPlayback(
    @CurrentUser() user: User,
  ): Promise<PersonalPlayback | null> {
    return this.personalPlaybackService.getPlayback(user.id);
  }
}
