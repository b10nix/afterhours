import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';

@ApiTags('Playlists')
@Controller('playlists/covers')
export class PlaylistCoverController {
  constructor(private readonly configService?: ConfigService) {}

  @Get(':filename')
  @ApiOperation({ summary: 'Serve playlist custom cover artwork' })
  @ApiParam({ name: 'filename', type: String })
  public async getPlaylistCover(
    @Param('filename') filename: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
      throw new BadRequestException('Invalid cover filename');
    }

    const dataDir =
      this.configService?.get<string>('storage.dataDir') ||
      process.env.DATA_DIR ||
      path.resolve(process.cwd(), 'data');
    const coversDir = path.resolve(dataDir, 'playlists', 'covers');
    const filePath = path.join(coversDir, filename);

    if (!filePath.startsWith(coversDir + path.sep) || !fs.existsSync(filePath)) {
      throw new NotFoundException('Playlist cover not found');
    }

    const ext = path.extname(filename).toLowerCase();
    let contentType = 'image/jpeg';
    if (ext === '.png') contentType = 'image/png';
    else if (ext === '.webp') contentType = 'image/webp';

    reply.header('Content-Type', contentType);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.send(fs.createReadStream(filePath));
  }
}
