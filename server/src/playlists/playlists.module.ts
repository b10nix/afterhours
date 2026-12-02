import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { Playlist, PlaylistItem, Track, TrackSource, User } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { PlaylistCoverController } from './playlist-cover.controller';
import { PlaylistImportService } from './playlist-import.service';
import { PlaylistsController } from './playlists.controller';
import { PlaylistsService } from './playlists.service';

@Module({
  imports: [
    AuthModule,
    ProvidersModule,
    TypeOrmModule.forFeature([Playlist, PlaylistItem, Track, TrackSource, User]),
  ],
  controllers: [PlaylistsController, PlaylistCoverController],
  providers: [PlaylistsService, PlaylistImportService],
  exports: [PlaylistsService, PlaylistImportService],
})
export class PlaylistsModule {}
