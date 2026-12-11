import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { Playlist, PlaylistItem, Track, TrackSource, User } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { PlaylistCoverController } from './playlist-cover.controller';
import { PlaylistImportService } from './playlist-import.service';
import { PlaylistTrackMatcherService } from './playlist-track-matcher.service';
import { PlaylistUrlExtractorService } from './playlist-url-extractor.service';
import { PlaylistsController } from './playlists.controller';
import { PlaylistsService } from './playlists.service';

@Module({
  imports: [
    AuthModule,
    ProvidersModule,
    CatalogModule,
    TypeOrmModule.forFeature([Playlist, PlaylistItem, Track, TrackSource, User]),
  ],
  controllers: [PlaylistsController, PlaylistCoverController],
  providers: [
    PlaylistsService,
    PlaylistImportService,
    PlaylistUrlExtractorService,
    PlaylistTrackMatcherService,
  ],
  exports: [PlaylistsService, PlaylistImportService],
})
export class PlaylistsModule {}
