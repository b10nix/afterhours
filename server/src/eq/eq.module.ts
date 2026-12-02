import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminModule } from '../admin/admin.module';
import { AuthModule } from '../auth/auth.module';
import {
  EqPreset,
  UserEqFavorite,
  UserEqPreference,
  UserEqPreset,
} from '../database/entities';
import { AdminEqController } from './admin-eq.controller';
import { AdminEqService } from './admin-eq.service';
import { EqController } from './eq.controller';
import { EqService } from './eq.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      EqPreset,
      UserEqPreset,
      UserEqFavorite,
      UserEqPreference,
    ]),
    AuthModule,
    AdminModule,
  ],
  controllers: [EqController, AdminEqController],
  providers: [EqService, AdminEqService],
  exports: [EqService, AdminEqService],
})
export class EqModule {}
