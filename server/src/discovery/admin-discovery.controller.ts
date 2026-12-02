import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GlobalRole, User } from '../database/entities';
import { DiscoveryService } from './discovery.service';
import type { DiscoveryConfig } from './discovery.types';

export class UploadArtworkDto {
  @IsString()
  dataUrl!: string;
}

export class SaveDiscoveryDraftDto {
  @IsOptional()
  trendingSongs?: DiscoveryConfig['trendingSongs'];

  @IsOptional()
  trendingAlbums?: DiscoveryConfig['trendingAlbums'];

  @IsOptional()
  lastfm?: DiscoveryConfig['lastfm'];
}

@ApiTags('Admin Discovery')
@ApiBearerAuth()
@Controller('admin/discovery')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
export class AdminDiscoveryController {
  constructor(private readonly discoveryService: DiscoveryService) {}

  @Get('config')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get Discovery draft/published config and Last.fm status' })
  public async getConfig() {
    return this.discoveryService.getAdminConfig();
  }

  @Put('draft')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save Discovery draft configuration without publishing' })
  public async saveDraft(
    @Body() dto: SaveDiscoveryDraftDto,
    @CurrentUser() user: User,
  ) {
    return this.discoveryService.saveDraft(dto, user.id);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Preview unsaved Discovery draft configuration' })
  public async previewDraft(@Body() dto: SaveDiscoveryDraftDto) {
    return this.discoveryService.previewDraft(dto, { bypassCache: false });
  }

  @Post('refresh-cache')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh Last.fm Discovery cache using draft configuration' })
  public async refreshCache(@Body() dto: SaveDiscoveryDraftDto) {
    return this.discoveryService.previewDraft(dto, { bypassCache: true });
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish Discovery configuration after compliance gate check' })
  public async publish(
    @Body() dto: SaveDiscoveryDraftDto,
    @CurrentUser() user: User,
  ) {
    const hasPayload = Boolean(dto?.trendingSongs || dto?.trendingAlbums || dto?.lastfm);
    return this.discoveryService.publishDraft(hasPayload ? dto : undefined, user.id);
  }

  @Post('unpublish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unpublish public Discovery content while preserving draft' })
  public async unpublish(@CurrentUser() user: User) {
    return this.discoveryService.unpublish(user.id);
  }

  @Post('restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore draft from last published Discovery configuration' })
  public async restore(@CurrentUser() user: User) {
    return this.discoveryService.restorePublishedToDraft(user.id);
  }

  @Get('catalog-tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Search existing playable catalog tracks for Custom Discovery' })
  public async searchCatalogTracks(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    return this.discoveryService.searchPlayableCatalogTracks(
      q || '',
      limit ? Number(limit) : 20,
    );
  }

  @Post('artwork')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Upload authorized Discovery artwork image' })
  public async uploadArtwork(
    @Body() dto: UploadArtworkDto,
    @CurrentUser() user: User,
  ) {
    return this.discoveryService.saveAuthorizedArtwork({
      dataUrl: dto.dataUrl,
      adminUserId: user.id,
    });
  }
}
