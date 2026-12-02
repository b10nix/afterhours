import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { LyricsResponse, LyricsService } from './lyrics.service';
import { LyricsAvailabilitySummary } from './lyrics.types';

@ApiTags('Lyrics')
@Controller()
export class LyricsController {
  constructor(private readonly lyricsService: LyricsService) {}

  @Get('tracks/:id/lyrics')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get normalized lyrics (Enhanced LRC, Standard LRC, or Plain) for a track' })
  @ApiParam({ name: 'id', type: String, description: 'Track UUID or external ID' })
  @ApiQuery({ name: 'title', required: false, type: String })
  @ApiQuery({ name: 'artist', required: false, type: String })
  @ApiQuery({ name: 'album', required: false, type: String })
  @ApiQuery({ name: 'durationSec', required: false, type: Number })
  @ApiQuery({ name: 'isrc', required: false, type: String })
  @ApiQuery({ name: 'retry', required: false, type: Boolean })
  @ApiResponse({ status: 200, description: 'Normalized track lyrics' })
  public async getLyrics(
    @Param('id') id: string,
    @Query('title') title?: string,
    @Query('artist') artist?: string,
    @Query('album') album?: string,
    @Query('durationSec') durationSec?: string,
    @Query('isrc') isrc?: string,
    @Query('retry') retry?: string,
  ): Promise<LyricsResponse> {
    const parsedDuration = durationSec ? parseFloat(durationSec) : undefined;
    return this.lyricsService.getLyrics(id, {
      title,
      artist,
      album,
      durationSec: Number.isFinite(parsedDuration) ? parsedDuration : undefined,
      isrc,
      retry: retry === 'true' || retry === '1',
    });
  }

  @Get('lyrics/lookup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lookup normalized lyrics by track metadata (for external streams & Jam)' })
  @ApiResponse({ status: 200, description: 'Normalized track lyrics' })
  public async lookupLyrics(
    @Query('trackId') trackId?: string,
    @Query('title') title?: string,
    @Query('artist') artist?: string,
    @Query('album') album?: string,
    @Query('durationSec') durationSec?: string,
    @Query('isrc') isrc?: string,
    @Query('provider') provider?: string,
    @Query('externalId') externalId?: string,
    @Query('retry') retry?: string,
  ): Promise<LyricsResponse> {
    const parsedDuration = durationSec ? parseFloat(durationSec) : undefined;
    return this.lyricsService.lookupLyrics({
      trackId,
      title,
      artist,
      album,
      durationSec: Number.isFinite(parsedDuration) ? parsedDuration : undefined,
      isrc,
      provider,
      externalId,
      retry: retry === 'true' || retry === '1',
    });
  }

  @Post('lyrics/availability')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Batch inspect cached lyrics availability without external provider calls' })
  @ApiResponse({ status: 200, description: 'Cached availability summary per track ID' })
  public async getAvailability(
    @Body() body: { trackIds?: string[] },
  ): Promise<LyricsAvailabilitySummary[]> {
    return this.lyricsService.getCachedAvailability(body?.trackIds || []);
  }
}
