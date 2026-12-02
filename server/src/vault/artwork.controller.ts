import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Param,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../storage/storage.service';
import { VaultService } from './vault.service';

@ApiTags('Artwork')
@Controller('static/artwork')
export class ArtworkController {
  constructor(
    private readonly vaultService: VaultService,
    private readonly configService?: ConfigService,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  @Get(':filename')
  @ApiOperation({ summary: 'Get album or artist artwork image' })
  @ApiParam({ name: 'filename', type: String })
  @ApiResponse({ status: 200, description: 'Image binary stream' })
  @ApiResponse({ status: 404, description: 'Artwork not found' })
  public async getArtwork(
    @Param('filename') filename: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (
      filename.includes('..') ||
      filename.includes('/') ||
      filename.includes('\\') ||
      /(%2e%2e|%2f|%5c)/i.test(filename)
    ) {
      throw new BadRequestException('Invalid artwork filename');
    }

    const ext = path.extname(filename).toLowerCase();
    let contentType = 'image/jpeg';
    if (ext === '.webp') contentType = 'image/webp';
    else if (ext === '.png') contentType = 'image/png';
    else if (ext === '.svg') contentType = 'image/svg+xml';

    const storageKey = `vault/artwork/${filename}`;
    if (this.storageService) {
      const localProvider = this.storageService.getLocalDiskProvider();
      if (await localProvider.exists(storageKey)) {
        const stream = await localProvider.readStream(storageKey);
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        return reply.send(stream);
      }
      const vaultProvider = await this.storageService.getVaultProvider();
      if (await vaultProvider.exists(storageKey).catch(() => false)) {
        const stream = await vaultProvider.readStream(storageKey);
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        return reply.send(stream);
      }
    }

    const dataDir =
      this.configService?.get<string>('storage.dataDir') ||
      process.env.DATA_DIR ||
      path.resolve(process.cwd(), 'data');
    const vaultArtworkPath = path.join(path.resolve(dataDir, 'vault', 'artwork'), filename);
    const legacyArtworkPath = path.join(this.vaultService.getArtworkDir(), filename);
    const filePath = fs.existsSync(vaultArtworkPath) ? vaultArtworkPath : legacyArtworkPath;

    if (!fs.existsSync(filePath)) {
      throw new NotFoundException('Artwork file not found');
    }

    const stream = fs.createReadStream(filePath);
    reply.header('Content-Type', contentType);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.send(stream);
  }
}
