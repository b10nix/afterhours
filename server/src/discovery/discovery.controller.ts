import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import * as fs from 'fs';
import type { FastifyReply } from 'fastify';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DiscoveryService } from './discovery.service';

export class ResolveDiscoveryTrackDto {
  @IsString()
  @IsOptional()
  trackId?: string;

  @IsString()
  artistName!: string;

  @IsString()
  trackName!: string;
}

@ApiTags('Discovery')
@Controller('discovery')
export class DiscoveryController {
  constructor(private readonly discoveryService: DiscoveryService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get published Discovery Trending Songs and Trending Albums' })
  public async getPublicDiscovery() {
    return this.discoveryService.getPublicDiscovery();
  }

  @Get('artwork/:filename')
  @ApiOperation({ summary: 'Serve Admin-uploaded authorized Discovery artwork' })
  public async getArtwork(
    @Param('filename') filename: string,
    @Res() reply: FastifyReply,
  ) {
    const { filePath, contentType } = this.discoveryService.getArtworkFilePath(filename);
    reply.header('Content-Type', contentType);
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(filePath));
  }

  @Post('resolve-track')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a Discovery track to a canonical playable Track' })
  public async resolveTrack(@Body() dto: ResolveDiscoveryTrackDto) {
    return this.discoveryService.resolveDiscoveryTrack(dto);
  }

  @Get('album-tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get playable tracklist for a Discovery album' })
  public async getAlbumTracklist(
    @Query('customAlbumId') customAlbumId?: string,
    @Query('albumTitle') albumTitle?: string,
    @Query('artistName') artistName?: string,
  ) {
    return this.discoveryService.getAlbumTracklist({
      customAlbumId,
      albumTitle,
      artistName,
    });
  }
}
