import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import {
  AuditLog,
  AuthIdentity,
  DatabaseBackup,
  HotCacheEntry,
  MediaAsset,
  Playlist,
  Room,
  StorageMigrationItem,
  StorageMigrationJob,
  SystemSetting,
  Track,
  TrackLyrics,
  TrackSource,
  User,
  UserSession,
} from '../database/entities';
import { HealthModule } from '../health/health.module';
import { LyricsModule } from '../lyrics/lyrics.module';
import { ProvidersModule } from '../providers/providers.module';
import { RoomsModule } from '../rooms/rooms.module';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminAuthController } from './controllers/admin-auth.controller';
import { AdminMusicSourcesController } from './controllers/admin-music-sources.controller';
import { AdminOperationsController } from './controllers/admin-operations.controller';
import { AdminStorageController } from './controllers/admin-storage.controller';
import { AdminUsersController } from './controllers/admin-users.controller';
import { AdminAuditService } from './services/admin-audit.service';
import { AdminUsersService } from './services/admin-users.service';
import { CookieOperationsService } from './services/cookie-operations.service';
import { OperationalMonitoringService } from './services/operational-monitoring.service';
import { OperationsTelemetryService } from './services/operations-telemetry.service';
import { PostgresBackupService } from './services/postgres-backup.service';
import { StorageInventoryService } from './services/storage-inventory.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      AuthIdentity,
      UserSession,
      Playlist,
      Track,
      TrackLyrics,
      Room,
      AuditLog,
      DatabaseBackup,
      SystemSetting,
      StorageMigrationJob,
      StorageMigrationItem,
      HotCacheEntry,
      MediaAsset,
      TrackSource,
    ]),
    AuthModule,
    HealthModule,
    LyricsModule,
    AudioModule,
    ProvidersModule,
    forwardRef(() => RoomsModule),
  ],
  controllers: [
    AdminController,
    AdminAuthController,
    AdminMusicSourcesController,
    AdminStorageController,
    AdminOperationsController,
    AdminUsersController,
  ],
  providers: [
    AdminService,
    AdminAuditService,
    AdminUsersService,
    CookieOperationsService,
    OperationsTelemetryService,
    OperationalMonitoringService,
    PostgresBackupService,
    RateLimitService,
    StorageInventoryService,
  ],
  exports: [
    AdminService,
    AdminAuditService,
    AdminUsersService,
    CookieOperationsService,
    OperationsTelemetryService,
    OperationalMonitoringService,
    PostgresBackupService,
    StorageInventoryService,
  ],
})
export class AdminModule {}
