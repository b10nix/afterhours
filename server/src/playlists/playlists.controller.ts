import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RateLimitPolicy } from '../common/rate-limit/rate-limit.guard';
import { Playlist, PlaylistItem, User } from '../database/entities';
import {
  ConfirmM3uImportEntryInput,
  PlaylistImportService,
} from './playlist-import.service';
import {
  CreatePlaylistDto,
  PlaylistsService,
  UpdatePlaylistDto,
} from './playlists.service';

export class CreatePlaylistBodyDto implements CreatePlaylistDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsBoolean()
  @IsOptional()
  isPublic?: boolean;

  @IsUUID('4')
  @IsOptional()
  initialTrackId?: string;

  @IsArray()
  @IsUUID('4', { each: true })
  @IsOptional()
  trackIds?: string[];
}

export class UploadPlaylistCoverDto {
  @IsString()
  @IsNotEmpty()
  dataBase64!: string;

  @IsOptional()
  @IsString()
  mimeType?: string;

  @IsOptional()
  @IsString()
  filename?: string;
}

export class PreviewM3uImportDto {
  @IsString()
  @IsNotEmpty()
  content!: string;

  @IsOptional()
  @IsString()
  filename?: string;
}

export class ConfirmM3uImportEntryDto implements ConfirmM3uImportEntryInput {
  @IsInt()
  @Min(0)
  position!: number;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @IsUUID('4')
  trackId?: string | null;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @IsString()
  @MaxLength(50)
  provider?: string | null;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @IsString()
  @MaxLength(128)
  externalId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @IsString()
  @MaxLength(255)
  artistName?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  durationMs?: number;

  @IsOptional()
  @Transform(({ value }) => (value === '' ? null : value))
  @IsString()
  @MaxLength(2000)
  coverUrl?: string | null;

  @IsOptional()
  @IsBoolean()
  exclude?: boolean;
}

export class ConfirmM3uImportDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  @IsOptional()
  @IsString()
  coverBase64?: string;

  @IsOptional()
  @IsString()
  coverMimeType?: string;

  @IsOptional()
  @IsString()
  coverFilename?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmM3uImportEntryDto)
  entries!: ConfirmM3uImportEntryDto[];
}

export class UpdatePlaylistBodyDto implements UpdatePlaylistDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsBoolean()
  @IsOptional()
  isPublic?: boolean;
}

export class AddTrackToPlaylistDto {
  @IsUUID('4')
  @IsNotEmpty()
  trackId!: string;
}

export class ReorderPlaylistTracksDto {
  @IsUUID('4')
  @IsNotEmpty()
  itemId!: string;

  @IsInt()
  @Min(0)
  targetPosition!: number;
}

export class ImportPlaylistUrlDto {
  @IsString()
  @IsNotEmpty()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}

@ApiTags('Playlists')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('playlists')
export class PlaylistsController {
  constructor(
    private readonly playlistsService: PlaylistsService,
    private readonly playlistImportService?: PlaylistImportService,
  ) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current user playlists' })
  @ApiResponse({ status: 200, description: 'List of playlists' })
  public async getUserPlaylists(@CurrentUser() user: User): Promise<Playlist[]> {
    return this.playlistsService.getUserPlaylists(user.id);
  }

  @Get('public')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get public playlists' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'List of public playlists' })
  public async getPublicPlaylists(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<{ data: Playlist[]; total: number }> {
    return this.playlistsService.getPublicPlaylists(
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new cloud playlist' })
  @ApiResponse({ status: 201, description: 'Playlist created' })
  public async createPlaylist(
    @Body() dto: CreatePlaylistBodyDto,
    @CurrentUser() user: User,
  ): Promise<Playlist> {
    return this.playlistsService.createPlaylist(user.id, dto);
  }

  @Post('import/url')
  @RateLimitPolicy('playlist_import')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Start YouTube-first URL playlist import (Spotify, Apple Music, YouTube)' })
  public async startUrlImport(
    @Body() dto: ImportPlaylistUrlDto,
    @CurrentUser() user: User,
  ) {
    if (!this.playlistImportService) {
      throw new Error('PlaylistImportService is unavailable');
    }
    return this.playlistImportService.startUrlImport(user.id, dto);
  }

  @Get('import/jobs/:jobId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get live status and per-track progress for a URL playlist import job' })
  public async getImportJob(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @CurrentUser() user: User,
  ) {
    if (!this.playlistImportService) {
      throw new Error('PlaylistImportService is unavailable');
    }
    return this.playlistImportService.getImportJob(user.id, jobId);
  }

  @Post('import/jobs/:jobId/retry')
  @RateLimitPolicy('playlist_import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry unmatched or failed tracks in an imported playlist job' })
  public async retryImportJob(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @CurrentUser() user: User,
  ) {
    if (!this.playlistImportService) {
      throw new Error('PlaylistImportService is unavailable');
    }
    return this.playlistImportService.retryImportJob(user.id, jobId);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get playlist details and tracks by ID' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiResponse({ status: 200, description: 'Playlist details' })
  public async getPlaylistById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<Playlist> {
    return this.playlistsService.getPlaylistById(id, user.id);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update playlist metadata' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiResponse({ status: 200, description: 'Playlist updated' })
  public async updatePlaylist(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdatePlaylistBodyDto,
    @CurrentUser() user: User,
  ): Promise<Playlist> {
    return this.playlistsService.updatePlaylist(id, user.id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a playlist' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiResponse({ status: 200, description: 'Playlist deleted' })
  public async deletePlaylist(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<{ success: boolean }> {
    await this.playlistsService.deletePlaylist(id, user.id);
    return { success: true };
  }

  @Post(':id/tracks')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a track to playlist' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiResponse({ status: 201, description: 'Track added to playlist' })
  public async addTrack(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: AddTrackToPlaylistDto,
    @CurrentUser() user: User,
  ): Promise<PlaylistItem> {
    return this.playlistsService.addTrackToPlaylist(id, user.id, dto.trackId);
  }

  @Delete(':id/tracks/:itemId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a track from playlist' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiParam({ name: 'itemId', type: String, description: 'Playlist item UUID' })
  @ApiResponse({ status: 200, description: 'Track removed from playlist' })
  public async removeTrack(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('itemId', new ParseUUIDPipe({ version: '4' })) itemId: string,
    @CurrentUser() user: User,
  ): Promise<{ success: boolean }> {
    await this.playlistsService.removeTrackFromPlaylist(id, user.id, itemId);
    return { success: true };
  }

  @Post(':id/reorder')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reorder tracks in playlist' })
  @ApiParam({ name: 'id', type: String, description: 'Playlist UUID' })
  @ApiResponse({ status: 200, description: 'Updated track positions' })
  public async reorderTracks(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ReorderPlaylistTracksDto,
    @CurrentUser() user: User,
  ): Promise<PlaylistItem[]> {
    return this.playlistsService.reorderPlaylistTracks(
      id,
      user.id,
      dto.itemId,
      Number(dto.targetPosition),
    );
  }

  @Post(':id/cover')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Upload or replace custom playlist cover artwork' })
  public async uploadCover(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UploadPlaylistCoverDto,
    @CurrentUser() user: User,
  ): Promise<Playlist> {
    return this.playlistsService.uploadPlaylistCover(id, user.id, dto);
  }

  @Delete(':id/cover')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove custom playlist cover artwork' })
  public async removeCover(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ): Promise<Playlist> {
    return this.playlistsService.removePlaylistCover(id, user.id);
  }

  @Post('import/m3u/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Parse and match an M3U/M3U8 playlist file for review' })
  public async previewM3uImport(@Body() dto: PreviewM3uImportDto) {
    if (!this.playlistImportService) {
      throw new Error('PlaylistImportService is unavailable');
    }
    return this.playlistImportService.previewM3uImport(dto);
  }

  @Post('import/m3u/confirm')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a playlist from reviewed M3U/M3U8 import entries' })
  public async confirmM3uImport(
    @Body() dto: ConfirmM3uImportDto,
    @CurrentUser() user: User,
  ) {
    if (!this.playlistImportService) {
      throw new Error('PlaylistImportService is unavailable');
    }
    return this.playlistImportService.confirmM3uImport(user.id, dto);
  }
}
