import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CanonicalCatalogService,
  SanitizedCanonicalTrackDto,
  SanitizedTrackAssetDto,
} from './canonical-catalog.service';
import {
  CatalogAlbumDetailDto,
  CatalogAlbumSummaryDto,
  CatalogArtistDetailDto,
  CatalogArtistSummaryDto,
  CatalogDiscoveryService,
  CatalogTrackItemDto,
  PagedCatalogApiResponse,
} from './catalog-discovery.service';
import {
  CatalogFullTrackResolverService,
  FullTrackResolutionResult,
} from './catalog-full-track-resolver.service';
import { CatalogService } from './catalog.service';
import {
  ArtistAlbumsQueryDto,
  CatalogPaginationQueryDto,
  CatalogSearchQueryDto,
} from './dto/catalog-query.dto';
import { Album, Artist, Genre, Track } from '../database/entities';

@ApiTags('Catalog')
@Controller()
export class CatalogController {
  constructor(
    private readonly catalogService: CatalogService,
    @Optional() private readonly canonicalCatalogService?: CanonicalCatalogService,
    @Optional() private readonly catalogDiscoveryService?: CatalogDiscoveryService,
    @Optional() private readonly fullTrackResolver?: CatalogFullTrackResolverService,
  ) {}

  @Get('tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get catalog tracks (paginated)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Paginated tracks' })
  public async getTracks(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<{ data: Track[]; total: number; page: number; limit: number }> {
    return this.catalogService.getTracks(page ? Number(page) : 1, limit ? Number(limit) : 50);
  }

  @Get('tracks/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get track details by ID' })
  @ApiParam({ name: 'id', type: String, description: 'Track UUID' })
  @ApiResponse({ status: 200, description: 'Track details' })
  @ApiResponse({ status: 404, description: 'Track not found' })
  public async getTrackById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Track> {
    return this.catalogService.getTrackById(id);
  }

  @Get('artists')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get artists (paginated)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Paginated artists' })
  public async getArtists(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<{ data: Artist[]; total: number; page: number; limit: number }> {
    return this.catalogService.getArtists(page ? Number(page) : 1, limit ? Number(limit) : 50);
  }

  @Get('artists/search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Search artists across local and external catalog providers' })
  @ApiResponse({ status: 200, description: 'Paginated artist search results' })
  public async searchArtists(
    @Query() query: CatalogSearchQueryDto,
  ): Promise<PagedCatalogApiResponse<CatalogArtistSummaryDto>> {
    if (!this.catalogDiscoveryService) {
      const local = await this.catalogService.getArtists(query.page ?? 1, query.limit ?? 20);
      return {
        items: local.data as unknown as CatalogArtistSummaryDto[],
        total: local.total,
        page: local.page,
        limit: local.limit,
        hasMore: local.page * local.limit < local.total,
        providerStatus: 'disabled',
      };
    }
    return this.catalogDiscoveryService.searchArtists(
      query.q || '',
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @Get('artists/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get artist details, top tracks, and discography by UUID or provider key' })
  @ApiParam({ name: 'id', type: String, description: 'Artist UUID or provider:externalId (e.g. deezer:27)' })
  @ApiResponse({ status: 200, description: 'Artist details' })
  @ApiResponse({ status: 404, description: 'Artist not found' })
  public async getArtistById(
    @Param('id') id: string,
  ): Promise<CatalogArtistDetailDto | Artist> {
    if (this.catalogDiscoveryService) {
      return this.catalogDiscoveryService.getArtistDetail(id);
    }
    return this.catalogService.getArtistById(id);
  }

  @Get('artists/:id/top-tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get artist top tracks (paginated)' })
  @ApiParam({ name: 'id', type: String, description: 'Artist UUID or provider:externalId' })
  public async getArtistTopTracks(
    @Param('id') id: string,
    @Query() query: CatalogPaginationQueryDto,
  ): Promise<PagedCatalogApiResponse<CatalogTrackItemDto>> {
    return this.catalogDiscoveryService!.getArtistTopTracks(
      id,
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @Get('artists/:id/albums')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get artist discography releases (paginated & filterable)' })
  @ApiParam({ name: 'id', type: String, description: 'Artist UUID or provider:externalId' })
  public async getArtistAlbums(
    @Param('id') id: string,
    @Query() query: ArtistAlbumsQueryDto,
  ): Promise<PagedCatalogApiResponse<CatalogAlbumSummaryDto>> {
    return this.catalogDiscoveryService!.getArtistAlbums(
      id,
      query.page ?? 1,
      query.limit ?? 20,
      query.type,
    );
  }

  @Get('albums')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get albums (paginated)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Paginated albums' })
  public async getAlbums(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<{ data: Album[]; total: number; page: number; limit: number }> {
    return this.catalogService.getAlbums(page ? Number(page) : 1, limit ? Number(limit) : 50);
  }

  @Get('albums/search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Search albums across local and external catalog providers' })
  @ApiResponse({ status: 200, description: 'Paginated album search results' })
  public async searchAlbums(
    @Query() query: CatalogSearchQueryDto,
  ): Promise<PagedCatalogApiResponse<CatalogAlbumSummaryDto>> {
    if (!this.catalogDiscoveryService) {
      const local = await this.catalogService.getAlbums(query.page ?? 1, query.limit ?? 20);
      return {
        items: local.data as unknown as CatalogAlbumSummaryDto[],
        total: local.total,
        page: local.page,
        limit: local.limit,
        hasMore: local.page * local.limit < local.total,
        providerStatus: 'disabled',
      };
    }
    return this.catalogDiscoveryService.searchAlbums(
      query.q || '',
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @Get('albums/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get album details and ordered tracklist by UUID or provider key' })
  @ApiParam({ name: 'id', type: String, description: 'Album UUID or provider:externalId (e.g. deezer:302127)' })
  @ApiResponse({ status: 200, description: 'Album details' })
  @ApiResponse({ status: 404, description: 'Album not found' })
  public async getAlbumById(
    @Param('id') id: string,
  ): Promise<CatalogAlbumDetailDto | Album> {
    if (this.catalogDiscoveryService) {
      return this.catalogDiscoveryService.getAlbumDetail(id);
    }
    return this.catalogService.getAlbumById(id);
  }

  @Get('albums/:id/tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get ordered album tracklist (paginated)' })
  @ApiParam({ name: 'id', type: String, description: 'Album UUID or provider:externalId' })
  public async getAlbumTracks(
    @Param('id') id: string,
    @Query() query: CatalogPaginationQueryDto,
  ): Promise<PagedCatalogApiResponse<CatalogTrackItemDto>> {
    return this.catalogDiscoveryService!.getAlbumTracks(
      id,
      query.page ?? 1,
      query.limit ?? 50,
    );
  }

  @Get('genres')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get available music genres' })
  @ApiResponse({ status: 200, description: 'List of genres' })
  public async getGenres(): Promise<Genre[]> {
    return this.catalogService.getGenres();
  }

  @Get('catalog/canonical')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get canonical tracks with mapped provider assets (paginated)' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  public async getCanonicalTracks(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ): Promise<{ data: SanitizedCanonicalTrackDto[]; total: number; page: number; limit: number }> {
    return this.canonicalCatalogService!.getCanonicalTracks(
      page ? Number(page) : 1,
      limit ? Number(limit) : 50,
    );
  }

  @Get('catalog/canonical/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get canonical track details and provider assets by UUID' })
  @ApiParam({ name: 'id', type: String, description: 'CanonicalTrack UUID' })
  public async getCanonicalTrackById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<SanitizedCanonicalTrackDto> {
    return this.canonicalCatalogService!.getCanonicalTrackDtoById(id);
  }

  @Get('catalog/assets/:provider/:externalId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lookup provider asset and canonical identity' })
  public async getCanonicalAssetByProvider(
    @Param('provider') provider: string,
    @Param('externalId') externalId: string,
  ): Promise<{ canonicalTrack: SanitizedCanonicalTrackDto; asset: SanitizedTrackAssetDto }> {
    return this.canonicalCatalogService!.getSanitizedAssetByProvider(provider, externalId);
  }

  @Post('catalog/canonical/:id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a CanonicalTrack to a verified full-length playable asset' })
  @ApiParam({ name: 'id', type: String, description: 'CanonicalTrack UUID' })
  public async resolveCanonicalTrack(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body?: { bypassCache?: boolean },
  ): Promise<FullTrackResolutionResult> {
    return this.fullTrackResolver!.resolveCanonicalTrack(id, {
      bypassCache: Boolean(body?.bypassCache),
    });
  }

  @Post('catalog/resolve-batch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a batch of CanonicalTracks with bounded concurrency' })
  public async resolveCanonicalBatch(
    @Body() body: { canonicalTrackIds: string[] },
  ): Promise<{ results: FullTrackResolutionResult[] }> {
    const ids = Array.isArray(body?.canonicalTrackIds) ? body.canonicalTrackIds : [];
    if (ids.length === 0 || ids.length > 50) {
      throw new BadRequestException('canonicalTrackIds must contain between 1 and 50 IDs.');
    }
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const id of ids) {
      if (typeof id !== 'string' || !uuidRe.test(id)) {
        throw new BadRequestException(`Invalid CanonicalTrack UUID: ${String(id)}`);
      }
    }
    const results = await this.fullTrackResolver!.resolveBatch(ids, 3);
    return { results };
  }
}
