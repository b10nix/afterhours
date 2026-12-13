import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import {
  Artist,
  CanonicalTrack,
  ListeningHistory,
  Room,
  RoomMember,
  RoomQueueItem,
  Track,
  TrackAsset,
  TrackSource,
  User,
} from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { RoomsModule } from '../rooms/rooms.module';
import { PersonalQueueController } from './personal-queue.controller';
import { QueueController } from './queue.controller';
import { QueueService } from './queue.service';
import { SmartQueueService } from './smart-queue.service';

@Module({
  imports: [
    AuthModule,
    ProvidersModule,
    CatalogModule,
    TypeOrmModule.forFeature([
      RoomQueueItem,
      RoomMember,
      Room,
      Track,
      TrackSource,
      CanonicalTrack,
      TrackAsset,
      ListeningHistory,
      Artist,
      User,
    ]),
    forwardRef(() => RoomsModule),
  ],
  controllers: [QueueController, PersonalQueueController],
  providers: [QueueService, SmartQueueService],
  exports: [QueueService, SmartQueueService],
})
export class QueueModule {}
