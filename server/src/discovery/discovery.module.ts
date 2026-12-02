import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AuditLog, SystemSetting, Track, TrackSource } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { AdminDiscoveryController } from './admin-discovery.controller';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryService } from './discovery.service';

@Module({
  imports: [
    AuthModule,
    ProvidersModule,
    TypeOrmModule.forFeature([SystemSetting, Track, TrackSource, AuditLog]),
  ],
  controllers: [DiscoveryController, AdminDiscoveryController],
  providers: [DiscoveryService],
  exports: [DiscoveryService],
})
export class DiscoveryModule {}
