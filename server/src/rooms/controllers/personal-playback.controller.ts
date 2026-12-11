import {
  Body,
  Controller,
  Get,
  Head,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PersonalPlayback, User } from '../../database/entities';
import { parseHttpByteRange } from '../../storage/http-range.util';
import { PersonalPlaybackService } from '../services/personal-playback.service';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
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

export class PausePersonalPlaybackDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  positionMs?: number;
}

@ApiTags('Personal Playback')
@ApiBearerAuth()
@Controller('me/playback')
@UseGuards(JwtAuthGuard)
export class PersonalPlaybackController {
  private readonly logger = new Logger(PersonalPlaybackController.name);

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
    @Body() dto?: PausePersonalPlaybackDto,
  ): Promise<PersonalPlayback> {
    return this.personalPlaybackService.pausePlayback(user.id, dto?.positionMs);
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

  @Head('stream')
  @ApiOperation({ summary: 'Inspect authenticated Personal Direct Play HTTP Range stream headers' })
  public async headDirectStream(
    @CurrentUser() user: User,
    @Res() reply: FastifyReply,
    @Headers('range') rangeHeader?: string,
    @Query('trackId') trackId?: string,
  ): Promise<void> {
    await this.handleDirectStream(user.id, reply, rangeHeader, trackId, true);
  }

  @Get('stream')
  @ApiOperation({ summary: 'Stream authenticated Personal Direct Play audio via HTTP Range (200/206/416)' })
  public async getDirectStream(
    @CurrentUser() user: User,
    @Res() reply: FastifyReply,
    @Headers('range') rangeHeader?: string,
    @Query('trackId') trackId?: string,
  ): Promise<void> {
    await this.handleDirectStream(user.id, reply, rangeHeader, trackId, false);
  }

  private async handleDirectStream(
    userId: string,
    reply: FastifyReply,
    rangeHeader: string | undefined,
    trackId: string | undefined,
    isHead: boolean,
  ): Promise<void> {
    const reqStartedAtMs = Date.now();
    const opened = await this.personalPlaybackService.openPersonalDirectStream(userId, trackId);
    const { asset, storageProvider, sizeBytes, releaseRef } = opened;

    try {
      const parsed = parseHttpByteRange(rangeHeader, sizeBytes);

      reply.header('Accept-Ranges', 'bytes');
      reply.header('Content-Type', asset.mimeType);
      reply.header('Cache-Control', 'private, no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('ETag', asset.etag);

      if (parsed.kind === 'unsatisfiable') {
        releaseRef();
        reply.code(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        reply.header('Content-Range', parsed.contentRange);
        if (isHead) {
          reply.send('');
        } else {
          reply.header('Content-Type', 'application/json; charset=utf-8');
          reply.send(
            JSON.stringify({
              success: false,
              error: {
                code: 'INVALID_RANGE_REQUEST',
                message: 'Requested audio range is not valid for this track.',
                retryable: false,
                ...(trackId ? { trackId } : {}),
              },
            }),
          );
        }
        return;
      }

      if (parsed.kind === 'partial') {
        reply.code(HttpStatus.PARTIAL_CONTENT);
        reply.header('Content-Range', parsed.contentRange);
        reply.header('Content-Length', String(parsed.contentLength));
      } else {
        reply.code(HttpStatus.OK);
        reply.header('Content-Length', String(parsed.contentLength));
      }

      if (isHead || sizeBytes === 0) {
        releaseRef();
        reply.send('');
        return;
      }

      const abortController = new AbortController();
      const stream = await storageProvider.readStream(asset.storageKey, {
        ...(parsed.kind === 'partial'
          ? { start: parsed.start, end: parsed.end }
          : {}),
        abortSignal: abortController.signal,
      });

      const rawResponse = (
        reply as unknown as {
          raw?: { once?: (ev: string, fn: () => void) => void; off?: (ev: string, fn: () => void) => void; writableEnded?: boolean };
        }
      ).raw;

      const onFirstData = () => {
        this.logger.debug(
          `[DirectStreamTiming] backend=${asset.storageBackend} purpose=${asset.storagePurpose} status=${parsed.status} rangeKind=${parsed.kind} contentLength=${parsed.contentLength} firstByteMs=${Date.now() - reqStartedAtMs}`,
        );
      };
      stream.once('data', onFirstData);

      const cleanup = () => {
        stream.off?.('data', onFirstData);
        if (!abortController.signal.aborted) {
          abortController.abort();
        }
        const destroyable = stream as unknown as { destroyed?: boolean; destroy?: () => void };
        if (!destroyable.destroyed && typeof destroyable.destroy === 'function') {
          destroyable.destroy();
        }
        rawResponse?.off?.('close', cleanup);
        releaseRef();
      };

      rawResponse?.once?.('close', cleanup);
      stream.once('end', cleanup);
      stream.once('close', cleanup);
      stream.once('error', () => {
        cleanup();
        if (!rawResponse?.writableEnded) {
          try {
            reply.code(HttpStatus.INTERNAL_SERVER_ERROR);
            reply.send('');
          } catch {
            // Response may already be closed
          }
        }
      });

      reply.send(stream);
    } catch (err) {
      releaseRef();
      throw err;
    }
  }
}
