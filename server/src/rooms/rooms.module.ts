import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AudioModule } from '../audio/audio.module';
import { CatalogModule } from '../catalog/catalog.module';
import { Room, RoomJoinRequest, RoomMember, RoomPlayback, PersonalPlayback, Track, TrackSource, User, ListeningHistory } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { QueueModule } from '../queue/queue.module';
import { VpsSettingsModule } from '../vps-settings/vps-settings.module';
import { RoomsController } from './controllers/rooms.controller';
import { PersonalPlaybackController } from './controllers/personal-playback.controller';
import { ListeningHistoryController } from './controllers/listening-history.controller';
import {
  HostWatchdogService,
  InMemoryRoomPresenceProvider,
  ROOM_PRESENCE_PROVIDER,
} from './services/host-watchdog.service';
import { RoomMemberService } from './services/room-member.service';
import { JamStateCoordinatorService } from './services/jam-state-coordinator.service';
import { RoomsPlaybackService } from './services/rooms-playback.service';
import { PersonalPlaybackService } from './services/personal-playback.service';
import { ListeningHistoryService } from './services/listening-history.service';
import { RoomsService } from './services/rooms.service';
import { TelegramInviteLinkService } from './services/telegram-invite-link.service';
import { TwinCodeGenerator } from './services/twin-code.generator';
import { RoomPresenceService } from './gateway/room-presence.service';
import { WsBroadcasterService } from './gateway/ws-broadcaster.service';
import { WsMessageRouterService } from './gateway/ws-message-router.service';
import { RoomsGateway } from './gateway/rooms.gateway';

@Module({
  imports: [
    TypeOrmModule.forFeature([Room, RoomJoinRequest, RoomMember, RoomPlayback, PersonalPlayback, Track, TrackSource, User, ListeningHistory]),
    forwardRef(() => AuthModule),
    forwardRef(() => AudioModule),
    forwardRef(() => QueueModule),
    ProvidersModule,
    CatalogModule,
    VpsSettingsModule,
  ],
  controllers: [RoomsController, PersonalPlaybackController, ListeningHistoryController],
  providers: [
    TwinCodeGenerator,
    RoomsService,
    TelegramInviteLinkService,
    JamStateCoordinatorService,
    RoomsPlaybackService,
    PersonalPlaybackService,
    ListeningHistoryService,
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
    ListeningHistoryService,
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
