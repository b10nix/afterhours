import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AudioModule } from '../audio/audio.module';
import { CatalogModule } from '../catalog/catalog.module';
import { Room, RoomJoinRequest, RoomMember, RoomPlayback, PersonalPlayback, Track, TrackSource, User } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { QueueModule } from '../queue/queue.module';
import { RoomsController } from './controllers/rooms.controller';
import { PersonalPlaybackController } from './controllers/personal-playback.controller';
import {
  HostWatchdogService,
  InMemoryRoomPresenceProvider,
  ROOM_PRESENCE_PROVIDER,
} from './services/host-watchdog.service';
import { RoomMemberService } from './services/room-member.service';
import { JamStateCoordinatorService } from './services/jam-state-coordinator.service';
import { RoomsPlaybackService } from './services/rooms-playback.service';
import { PersonalPlaybackService } from './services/personal-playback.service';
import { RoomsService } from './services/rooms.service';
import { TelegramInviteLinkService } from './services/telegram-invite-link.service';
import { TwinCodeGenerator } from './services/twin-code.generator';
import { RoomPresenceService } from './gateway/room-presence.service';
import { WsBroadcasterService } from './gateway/ws-broadcaster.service';
import { WsMessageRouterService } from './gateway/ws-message-router.service';
import { RoomsGateway } from './gateway/rooms.gateway';

@Module({
  imports: [
    TypeOrmModule.forFeature([Room, RoomJoinRequest, RoomMember, RoomPlayback, PersonalPlayback, User, Track, TrackSource]),
    forwardRef(() => AuthModule),
    forwardRef(() => AudioModule),
    forwardRef(() => QueueModule),
    ProvidersModule,
    CatalogModule,
  ],
  controllers: [RoomsController, PersonalPlaybackController],
  providers: [
    TwinCodeGenerator,
    RoomsService,
    TelegramInviteLinkService,
    JamStateCoordinatorService,
    RoomsPlaybackService,
    PersonalPlaybackService,
    RoomMemberService,
    HostWatchdogService,
    RoomPresenceService,
    {
      provide: ROOM_PRESENCE_PROVIDER,
      useExisting: RoomPresenceService,
    },
    WsBroadcasterService,
    WsMessageRouterService,
    RoomsGateway,
  ],
  exports: [
    TwinCodeGenerator,
    RoomsService,
    TelegramInviteLinkService,
    JamStateCoordinatorService,
    RoomsPlaybackService,
    PersonalPlaybackService,
    RoomMemberService,
    HostWatchdogService,
    ROOM_PRESENCE_PROVIDER,
    RoomPresenceService,
    WsBroadcasterService,
    WsMessageRouterService,
    RoomsGateway,
  ],
})
export class RoomsModule {}
