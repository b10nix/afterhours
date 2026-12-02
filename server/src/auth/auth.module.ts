import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AdminWebCredential,
  AdminWebSession,
  AuditLog,
  AuthIdentity,
  Profile,
  User,
  UserSession,
  WsTicket,
} from '../database/entities';
import { AuthController } from './auth.controller';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { AdminWebAuthService } from './services/admin-web-auth.service';
import { AuthService } from './services/auth.service';
import { WsTicketService } from './services/ws-ticket.service';
import { TelegramValidatorService } from './telegram/telegram-validator.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      AuthIdentity,
      Profile,
      UserSession,
      WsTicket,
      AdminWebCredential,
      AdminWebSession,
      AuditLog,
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('auth.jwtSecret', 'dev_jwt_secret_change_in_production_32chars_min'),
        signOptions: {
          expiresIn: (config.get<string>('auth.jwtExpiresIn') || '7d') as any,
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    TelegramValidatorService,
    AuthService,
    AdminWebAuthService,
    WsTicketService,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [
    AuthService,
    AdminWebAuthService,
    WsTicketService,
    TelegramValidatorService,
    JwtAuthGuard,
    RolesGuard,
    JwtModule,
  ],
})
export class AuthModule {}
