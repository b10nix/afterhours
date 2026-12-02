import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GlobalRole, Track, User } from '../database/entities';
import { StartVaultScanDto, VaultInventoryQueryDto } from './dto/vault-inventory.dto';
import { VaultImportService } from './vault-import.service';
import {
  VaultInventoryPageDto,
  VaultInventoryScannerService,
  VaultInventorySummaryDto,
  VaultScanProgressDto,
} from './vault-inventory-scanner.service';
import { VaultFileItem, VaultService, VaultStatusDto } from './vault.service';

export class ImportVaultTracksDto {
  @IsArray()
  @IsString({ each: true })
  files!: string[];
}

export class QueueTelegramVaultImportDto {
  @IsArray()
  @IsString({ each: true })
  inventoryIds!: string[];
}

export class UploadVaultArtworkDto {
  @IsString()
  dataBase64!: string;

  @IsOptional()
  @IsString()
  mimeType?: string;

  @IsOptional()
  @IsString()
  filename?: string;
}

@ApiTags('Admin / Vault')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(GlobalRole.Admin)
@Controller('admin/vault')
export class VaultController {
  constructor(
    private readonly vaultService: VaultService,
    @Optional()
    private readonly vaultScanner?: VaultInventoryScannerService,
    @Optional()
    private readonly vaultImport?: VaultImportService,
  ) {}

  @Get('status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get sanitized Telegram Vault MTProto adapter, checkpoint, and inventory status' })
  @ApiResponse({ status: 200, description: 'Vault adapter status, checkpoint, and inventory counts' })
  public async getVaultStatus(): Promise<VaultStatusDto> {
    return this.vaultService.getVaultStatus();
  }

  @Get('inventory/summary')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get historical Telegram Vault inventory summary and format breakdown' })
  @ApiResponse({ status: 200, description: 'Inventory summary counts, sizes, and checkpoint state' })
  public async getInventorySummary(): Promise<VaultInventorySummaryDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    return this.vaultScanner.getInventorySummary();
  }

  @Get('inventory')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List paginated Telegram Vault inventory items with search and filters' })
  @ApiResponse({ status: 200, description: 'Paginated Vault inventory records' })
  public async listInventory(
    @Query() query: VaultInventoryQueryDto,
  ): Promise<VaultInventoryPageDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    const page = await this.vaultScanner.listInventory(query);
    if (this.vaultImport) {
      const metricsMap = this.vaultImport.getAllLiveImportMetrics();
      page.items = page.items.map((item) => ({
        ...item,
        liveMetrics: metricsMap.get(item.id) ?? null,
      }));
    }
    return page;
  }

  @Get('scan/progress')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get current historical Vault scan progress, checkpoint, and error state' })
  @ApiResponse({ status: 200, description: 'Live scan progress and persisted checkpoint state' })
  public async getScanProgress(): Promise<VaultScanProgressDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    return this.vaultScanner.getScanProgress();
  }

  @Post('scan/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start historical Telegram Vault channel scan from last checkpoint' })
  @ApiResponse({ status: 200, description: 'Historical scan started' })
  @ApiResponse({ status: 409, description: 'Scan already in progress' })
  public async startScan(
    @Body() dto: StartVaultScanDto,
    @CurrentUser() user: User,
  ): Promise<VaultScanProgressDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    return this.vaultScanner.startScan(dto, user.id);
  }

  @Post('scan/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Safely pause active historical Telegram Vault scan at batch boundary' })
  @ApiResponse({ status: 200, description: 'Scan pause requested and checkpoint preserved' })
  @ApiResponse({ status: 409, description: 'No active scan running' })
  public async pauseScan(@CurrentUser() user: User): Promise<VaultScanProgressDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    return this.vaultScanner.pauseScan(user.id);
  }

  @Post('scan/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume paused, failed, or interrupted historical Telegram Vault scan' })
  @ApiResponse({ status: 200, description: 'Historical scan resumed from last checkpoint' })
  @ApiResponse({ status: 409, description: 'Scan already in progress' })
  public async resumeScan(
    @Body() dto: StartVaultScanDto,
    @CurrentUser() user: User,
  ): Promise<VaultScanProgressDto> {
    if (!this.vaultScanner) {
      throw new Error('VaultInventoryScannerService is unavailable');
    }
    return this.vaultScanner.resumeScan(dto, user.id);
  }

  @Get('tracks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List available audio files in the Telegram Vault directory' })
  @ApiResponse({ status: 200, description: 'List of vault files and import status' })
  public async listVaultTracks(): Promise<VaultFileItem[]> {
    return this.vaultService.listVaultFiles();
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Import selected audio tracks from the local Vault into catalog' })
  @ApiResponse({ status: 200, description: 'List of imported tracks' })
  public async importTracks(@Body() dto: ImportVaultTracksDto): Promise<Track[]> {
    const files = Array.isArray(dto.files) ? dto.files : [];
    return this.vaultService.importFiles(files);
  }

  @Post('inventory/import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Queue selected Telegram Vault inventory items for manual import' })
  public async queueInventoryImports(
    @Body() dto: QueueTelegramVaultImportDto,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.queueImports(dto.inventoryIds, user.id);
  }

  @Get('inventory/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get Telegram Vault inventory item & verified MediaAsset import details' })
  public async getInventoryImportDetails(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.getImportDetails(id);
  }

  @Post('inventory/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry a failed Telegram Vault manual import' })
  public async retryInventoryImport(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.retryImport(id, user.id);
  }

  @Post('inventory/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a queued or downloading Telegram Vault import' })
  public async cancelInventoryImport(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.cancelImport(id, user.id);
  }

  @Post('inventory/:id/artwork')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Upload or replace cover artwork for a Telegram Vault inventory item' })
  public async uploadInventoryArtwork(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UploadVaultArtworkDto,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.uploadManualArtwork(id, user.id, dto);
  }

  @Post('inventory/:id/artwork/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry artwork extraction without re-downloading verified audio' })
  public async retryInventoryArtwork(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.retryArtworkExtraction(id, user.id);
  }

  @Delete('inventory/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Explicitly delete an imported local Telegram Vault file while preserving metadata' })
  public async deleteImportedFile(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: User,
  ) {
    if (!this.vaultImport) {
      throw new Error('VaultImportService is unavailable');
    }
    return this.vaultImport.deleteImportedFile(id, user.id);
  }
}
