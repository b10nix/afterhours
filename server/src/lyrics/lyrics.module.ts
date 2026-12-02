import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Track, TrackLyrics } from '../database/entities';
import { ProvidersModule } from '../providers/providers.module';
import { LrclibLyricsProvider } from './lrclib.provider';
import { LyricsController } from './lyrics.controller';
import { LyricsService } from './lyrics.service';

@Module({
  imports: [TypeOrmModule.forFeature([TrackLyrics, Track]), ProvidersModule],
  controllers: [LyricsController],
  providers: [LrclibLyricsProvider, LyricsService],
  exports: [LyricsService, LrclibLyricsProvider],
})
export class LyricsModule {}
