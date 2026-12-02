import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  HotCacheEntry,
  MediaAsset,
  StorageMigrationItem,
  StorageMigrationJob,
  SystemSetting,
  SystemSettingRevision,
  TrackAsset,
} from '../database/entities';
import { ActiveStreamRegistry } from './active-stream.registry';
import { HotCacheService } from './hot-cache.service';
import { LocalDiskProvider } from './local-disk.provider';
import { MusicSourceConfigService } from './music-source-config.service';
import { OperationalSwitchesService } from './operational-switches.service';
import { PlaybackPerformanceMetricsService } from './playback-performance-metrics.service';
import { StorageConfigService } from './storage-config.service';
import { StorageMigrationService } from './storage-migration.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SystemSetting,
      SystemSettingRevision,
      HotCacheEntry,
      MediaAsset,
      TrackAsset,
      StorageMigrationJob,
      StorageMigrationItem,
    ]),
  ],
  providers: [
    LocalDiskProvider,
    StorageConfigService,
    StorageService,
    ActiveStreamRegistry,
    PlaybackPerformanceMetricsService,
    HotCacheService,
    StorageMigrationService,
    OperationalSwitchesService,
    MusicSourceConfigService,
  ],
  exports: [
    LocalDiskProvider,
    StorageConfigService,
    StorageService,
    ActiveStreamRegistry,
    PlaybackPerformanceMetricsService,
    HotCacheService,
    StorageMigrationService,
    OperationalSwitchesService,
    MusicSourceConfigService,
  ],
})
export class StorageModule {}
