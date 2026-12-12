import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { User } from '../../database/entities';
import {
  ConfirmPlaybackHistoryResult,
  ListeningHistoryResponseDto,
  ListeningHistoryService,
} from '../services/listening-history.service';

export class ConfirmPlaybackHistoryDto {
  @IsIn(['personal', 'twin'])
  mode!: 'personal' | 'twin';

  @IsInt()
  @Min(1)
  streamGeneration!: number;

  @IsOptional()
  @IsString()
  trackId?: string;

  @IsOptional()
  @IsString()
  roomId?: string;
}

@ApiTags('Listening History')
@ApiBearerAuth()
@Controller('me/history')
@UseGuards(JwtAuthGuard)
export class ListeningHistoryController {
  constructor(private readonly listeningHistoryService: ListeningHistoryService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get authenticated user recently played tracks' })
  @ApiResponse({ status: 200, description: 'Recently played tracks ordered newest first' })
  public async getRecentlyPlayed(
    @CurrentUser() user: User,
    @Query('limit') rawLimit?: string,
  ): Promise<ListeningHistoryResponseDto> {
    const parsedLimit = rawLimit !== undefined ? Number(rawLimit) : 30;
    return this.listeningHistoryService.getUserRecentlyPlayed(
      user.id,
      Number.isFinite(parsedLimit) ? parsedLimit : 30,
    );
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Idempotently confirm playback start to record listening history' })
  @ApiResponse({ status: 200, description: 'Playback confirmation processed' })
  public async confirmPlaybackStart(
    @CurrentUser() user: User,
    @Body() dto: ConfirmPlaybackHistoryDto,
  ): Promise<ConfirmPlaybackHistoryResult> {
    return this.listeningHistoryService.confirmPlaybackStart(user.id, dto);
  }
}
