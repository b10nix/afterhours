import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import {
  Album,
  Artist,
  AuditLog,
  Genre,
  MediaAsset,
  Track,
  TrackSource,
  VaultInventoryItem,
  VaultScanCheckpoint,
} from '../database/entities';
import { ArtworkController } from './artwork.controller';
import { PopularTrackPrefetchService } from './popular-track-prefetch.service';
import { TelegramVaultAdapter } from './telegram-vault.adapter';
import { VaultController } from './vault.controller';
import { VaultImportService } from './vault-import.service';
import { VaultInventoryScannerService } from './vault-inventory-scanner.service';
import { VaultService } from './vault.service';

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      Artist,
      Album,
      Genre,
      Track,
      TrackSource,
      MediaAsset,
      VaultInventoryItem,
      VaultScanCheckpoint,
      AuditLog,
    ]),
  ],
  controllers: [VaultController, ArtworkController],
  providers: [
    VaultService,
    PopularTrackPrefetchService,
    TelegramVaultAdapter,
    VaultInventoryScannerService,
    VaultImportService,
  ],
  exports: [
    VaultService,
    PopularTrackPrefetchService,
    TelegramVaultAdapter,
    VaultInventoryScannerService,
    VaultImportService,
  ],
})
export class VaultModule {}
