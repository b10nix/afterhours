import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminModule } from './admin/admin.module';
import { AudioModule } from './audio/audio.module';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { CommonModule } from './common/common.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { EqModule } from './eq/eq.module';
import { HealthModule } from './health/health.module';
import { LyricsModule } from './lyrics/lyrics.module';
import { PlaylistsModule } from './playlists/playlists.module';
import { ProfilesModule } from './profiles/profiles.module';
import { ProvidersModule } from './providers/providers.module';
import { QueueModule } from './queue/queue.module';
import { RoomsModule } from './rooms/rooms.module';
import { SearchModule } from './search/search.module';
import { StorageModule } from './storage/storage.module';
import { VaultModule } from './vault/vault.module';
import { VpsSettingsModule } from './vps-settings/vps-settings.module';
import { RateLimitGuard } from './common/rate-limit/rate-limit.guard';
import { RateLimitService } from './common/rate-limit/rate-limit.service';

@Module({
  imports: [
    ConfigModule,
    CommonModule,
    DatabaseModule,
    StorageModule,
    HealthModule,
    VpsSettingsModule,
    AuthModule,
    AudioModule,
    RoomsModule,
    ProvidersModule,
    CatalogModule,
    VaultModule,
    SearchModule,
    QueueModule,
    PlaylistsModule,
    LyricsModule,
    ProfilesModule,
    AdminModule,
    DiscoveryModule,
    EqModule,
  ],
  providers: [
    RateLimitService,
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
  ],
})
export class AppModule {}
