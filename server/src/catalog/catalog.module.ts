import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Album,
  AlbumArtist,
  AlbumTrack,
  Artist,
  CanonicalTrack,
  CanonicalTrackArtist,
  Genre,
  HotCacheEntry,
  MediaAsset,
  Track,
  TrackAsset,
  TrackSource,
} from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { CatalogController } from './catalog.controller';
import { CatalogDiscoveryService } from './catalog-discovery.service';
import { CatalogFullTrackResolverService } from './catalog-full-track-resolver.service';
import { CatalogService } from './catalog.service';
import { DeezerEnrichmentService } from './deezer-enrichment.service';
import { TrackMatcherService } from './track-matcher.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Track,
      TrackSource,
      Artist,
      Album,
      AlbumTrack,
      AlbumArtist,
      CanonicalTrackArtist,
      Genre,
      CanonicalTrack,
      TrackAsset,
      MediaAsset,
      HotCacheEntry,
    ]),
    ProvidersModule,
  ],
  controllers: [CatalogController],
  providers: [
    CatalogService,
    TrackMatcherService,
    CanonicalCatalogService,
    CatalogDiscoveryService,
    CatalogFullTrackResolverService,
    DeezerEnrichmentService,
  ],
  exports: [
    CatalogService,
    TrackMatcherService,
    CanonicalCatalogService,
    CatalogDiscoveryService,
    CatalogFullTrackResolverService,
    DeezerEnrichmentService,
  ],
})
export class CatalogModule {}
