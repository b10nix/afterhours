import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogModule } from '../catalog/catalog.module';
import {
  Album,
  Artist,
  Playlist,
  Profile,
  Room,
  Track,
} from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Track,
      Artist,
      Album,
      Room,
      Playlist,
      Profile,
    ]),
    ProvidersModule,
    CatalogModule,
  ],
  controllers: [SearchController],
  providers: [SearchService],
  exports: [SearchService],
})
export class SearchModule {}
