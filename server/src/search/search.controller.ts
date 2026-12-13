import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ExternalSearchProviderFilter } from '../providers/interfaces/music-provider.interface';
import { SearchResults, SearchService } from './search.service';

@ApiTags('Search')
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Search tracks, artists, albums, rooms, playlists, and users' })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Search query' })
  @ApiQuery({
    name: 'category',
    required: false,
    enum: ['all', 'tracks', 'songs', 'artists', 'albums', 'rooms', 'playlists', 'people'],
    description: 'Category filter',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'continuation', required: false, type: String })
  @ApiQuery({ name: 'mode', required: false, enum: ['fast', 'full'] })
  @ApiQuery({
    name: 'provider',
    required: false,
    enum: ['all', 'local', 'deezer', 'soundcloud', 'youtube'],
  })
  @ApiResponse({ status: 200, description: 'Search results' })
  public async search(
    @Query('q') query?: string,
    @Query('category') category?: string,
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Query('continuation') continuation?: string,
    @Query('mode') mode?: string,
    @Query('provider') provider?: string,
  ): Promise<SearchResults> {
    const searchMode = mode === 'fast' ? 'fast' : 'full';
    const providerFilter: ExternalSearchProviderFilter =
      provider === 'local' ||
      provider === 'deezer' ||
      provider === 'soundcloud' ||
      provider === 'youtube'
        ? provider
        : 'all';
    return this.searchService.search(
      query || '',
      category || 'all',
      limit ? Number(limit) : 20,
      continuation,
      page ? Number(page) : 1,
      searchMode,
      providerFilter,
    );
  }

  @Get('related')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Discover related tracks via YouTube Music InnerTube' })
  @ApiQuery({ name: 'videoId', required: true, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Related tracks' })
  public async getRelated(
    @Query('videoId') videoId?: string,
    @Query('limit') limit?: number,
  ) {
    const tracks = await this.searchService.getRelatedTracks(
      videoId || '',
      limit ? Number(limit) : 12,
    );
    return { tracks };
  }

  @Get('enrichment')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retrieve background-enriched canonical metadata snapshots' })
  @ApiQuery({
    name: 'ids',
    required: true,
    type: String,
    description: 'Comma-separated canonicalTrackId list',
  })
  @ApiResponse({ status: 200, description: 'Enriched canonical metadata snapshots' })
  public async getEnrichment(@Query('ids') ids?: string) {
    const parsedIds = String(ids || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
    if (parsedIds.length === 0) {
      return { tracks: [] };
    }
    const tracks = await this.searchService.getEnrichmentSnapshots(parsedIds);
    return { tracks };
  }
}
