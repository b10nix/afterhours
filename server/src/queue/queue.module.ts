import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import {
  Artist,
  CanonicalTrack,
  Room,
  RoomMember,
  RoomQueueItem,
  Track,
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
    TypeOrmModule.forFeature([
      RoomQueueItem,
      RoomMember,
      Room,
      Track,
      TrackSource,
      CanonicalTrack,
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
