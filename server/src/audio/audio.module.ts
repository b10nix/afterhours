import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { VpsSettingsModule } from '../vps-settings/vps-settings.module';
import { AudioService } from './audio.service';

@Module({
  imports: [ConfigModule, VpsSettingsModule],
  providers: [AudioService],
  exports: [AudioService],
})
export class AudioModule {}
