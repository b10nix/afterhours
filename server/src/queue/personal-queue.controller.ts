import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../database/entities';
import { SmartQueueService } from './smart-queue.service';

export class PersonalSmartQueueDto {
  @IsString()
  @IsOptional()
  currentTrackId?: string;

  @IsString()
  @MaxLength(200)
  @IsOptional()
  seedArtist?: string;

  @IsString()
  @MaxLength(200)
  @IsOptional()
  seedTitle?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  excludeTrackIds?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  recentlyPlayedTrackIds?: string[];

  @IsInt()
  @Min(1)
  @Max(15)
  @IsOptional()
  limit?: number;
}

@ApiTags('Personal Queue')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me/queue')
export class PersonalQueueController {
  private readonly inFlightRequests = new Map<string, Promise<{ candidates: Array<{ track: any; reason: string }> }>>();

  constructor(private readonly smartQueueService: SmartQueueService) {}

  @Post('smart')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate Smart Queue suggestions for Personal Listening Mode' })
  public async getSmartSuggestions(
    @Body() dto: PersonalSmartQueueDto,
    @CurrentUser() user: User,
  ) {
    const limit = dto.limit ?? 8;
    const seedKey =
      dto.currentTrackId ||
      `${(dto.seedArtist || '').toLowerCase()}|${(dto.seedTitle || '').toLowerCase()}`;
    const flightKey = `${user.id}:${seedKey}:${limit}`;

    const existing = this.inFlightRequests.get(flightKey);
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      const candidates = await this.smartQueueService.generateCandidates({
        seedTrackId: dto.currentTrackId ?? null,
        seedArtist: dto.seedArtist,
        seedTitle: dto.seedTitle,
        excludeTrackIds: dto.excludeTrackIds ?? [],
        recentlyPlayedTrackIds: dto.recentlyPlayedTrackIds ?? [],
        userIds: [user.id],
        limit,
      });

      return {
        candidates: candidates.map((c) => ({
          track: c.track,
          reason: c.reason,
        })),
      };
    })().finally(() => {
      if (this.inFlightRequests.get(flightKey) === promise) {
        this.inFlightRequests.delete(flightKey);
      }
    });

    this.inFlightRequests.set(flightKey, promise);
    return promise;
  }
}
