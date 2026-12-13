/**
 * Providers Module
 * Milestone 6.2 & Milestone 6.3
 * External Music Discovery, YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 */

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AudiusProvider } from './adapters/audius.provider';
import { DeezerProvider } from './adapters/deezer.provider';
import { JamendoProvider } from './adapters/jamendo.provider';
import { MusicBrainzProvider } from './adapters/musicbrainz.provider';
import { SoundCloudProvider } from './adapters/soundcloud.provider';
import { YouTubeProvider } from './adapters/youtube.provider';
import { RedisCacheService } from './cache/redis-cache.service';
import { ProviderHealthService } from './provider-health.service';
import { ProviderManagerService } from './provider-manager.service';
import { CookieManagerService } from './youtube/cookie-manager.service';
import { PotProviderHealthService } from './youtube/pot-provider-health.service';
import { YouTubeInnertubeService } from './youtube/youtube-innertube.service';
import { YtdlpRunnerService } from './youtube/ytdlp-runner.service';

@Module({
  imports: [ConfigModule],
  providers: [
    RedisCacheService,
    ProviderHealthService,
    CookieManagerService,
    PotProviderHealthService,
    YouTubeInnertubeService,
    YtdlpRunnerService,
    AudiusProvider,
    DeezerProvider,
    MusicBrainzProvider,
    JamendoProvider,
    YouTubeProvider,
    SoundCloudProvider,
    ProviderManagerService,
  ],
  exports: [
    ProviderManagerService,
    ProviderHealthService,
    AudiusProvider,
    DeezerProvider,
    MusicBrainzProvider,
    JamendoProvider,
    YouTubeProvider,
    SoundCloudProvider,
    YouTubeInnertubeService,
    RedisCacheService,
    CookieManagerService,
    PotProviderHealthService,
    YtdlpRunnerService,
  ],
})
export class ProvidersModule {}
