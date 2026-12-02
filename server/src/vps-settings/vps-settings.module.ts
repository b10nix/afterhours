import { Module } from '@nestjs/common';
import { VpsSettingsService } from './vps-settings.service';

@Module({
  providers: [VpsSettingsService],
  exports: [VpsSettingsService],
})
export class VpsSettingsModule {}
