import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import {
  ADMIN_CSRF_COOKIE_NAME,
  ADMIN_SESSION_COOKIE_NAME,
  AdminWebAuthService,
} from '../../auth/services/admin-web-auth.service';
import { GlobalRole, User } from '../../database/entities';
import {
  AdminBootstrapPasswordDto,
  AdminChangePasswordDto,
  AdminLoginDto,
} from '../dto/admin-auth.dto';

@ApiTags('Admin Authentication')
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly adminWebAuth: AdminWebAuthService,
    private readonly configService: ConfigService,
  ) {}

  @Get('status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check whether web Admin password is configured (public, no secrets)' })
  public async getStatus() {
    const passwordConfigured = await this.adminWebAuth.isPasswordConfigured();
    return { passwordConfigured };
  }

  @Get('me')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'Inspect current authenticated Admin session (Telegram or Web Admin)' })
  public async getMe(@Req() req: FastifyRequest & { authMethod?: 'telegram' | 'web_admin'; adminWebSessionId?: string }) {
    const passwordConfigured = await this.adminWebAuth.isPasswordConfigured();
    return {
      authenticated: true,
      authMethod: req.authMethod || 'telegram',
      passwordConfigured,
      sessionId: req.adminWebSessionId ?? null,
    };
  }

  @Post('bootstrap')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'One-time initial web Admin password setup by an authenticated Admin' })
  public async bootstrapPassword(
    @Body() dto: AdminBootstrapPasswordDto,
    @CurrentUser() user: User,
  ) {
    return this.adminWebAuth.bootstrapPassword({
      password: dto.password,
      confirmPassword: dto.confirmPassword,
      actorUserId: user.id,
    });
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Authenticate browser Admin session with separate Admin password' })
  public async login(
    @Body() dto: AdminLoginDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.adminWebAuth.login({
      password: dto.password,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] || null,
    });

    const isProduction = this.configService.get<boolean>('isProduction', false);
    const cookieOpts = {
      path: '/api',
      sameSite: 'lax' as const,
      secure: isProduction,
      expires: result.expiresAt,
    };

    (reply as any).setCookie(ADMIN_SESSION_COOKIE_NAME, result.cookieValue, {
      ...cookieOpts,
      httpOnly: true,
    });
    (reply as any).setCookie(ADMIN_CSRF_COOKIE_NAME, result.csrfToken, {
      ...cookieOpts,
      path: '/',
      httpOnly: false,
    });

    return {
      authenticated: true,
      authMethod: 'web_admin',
      csrfToken: result.csrfToken,
      expiresAt: result.expiresAt.toISOString(),
    };
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'Change web Admin password and revoke all active web sessions' })
  public async changePassword(
    @Body() dto: AdminChangePasswordDto,
    @CurrentUser() user: User,
    @Req() req: FastifyRequest & { authMethod?: 'telegram' | 'web_admin' },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.adminWebAuth.changePassword({
      currentPassword: dto.currentPassword,
      newPassword: dto.newPassword,
      confirmPassword: dto.confirmPassword,
      actorUserId: user.id,
      authMethod: req.authMethod || 'telegram',
    });

    this.clearAdminCookies(reply);
    return {
      ...result,
      reloginRequired: true,
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'Logout and revoke current Admin web session' })
  public async logout(
    @CurrentUser() user: User,
    @Req() req: FastifyRequest & { authMethod?: 'telegram' | 'web_admin'; adminWebSessionId?: string },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.adminWebAuth.logoutSession(
      req.adminWebSessionId,
      user.id,
      req.authMethod || 'telegram',
    );
    this.clearAdminCookies(reply);
    return { loggedOut: true };
  }

  @Get('sessions')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'List active Admin web sessions (redacted, no token hashes)' })
  public async listSessions(
    @Req() req: FastifyRequest & { adminWebSessionId?: string },
  ) {
    const sessions = await this.adminWebAuth.listSessions(req.adminWebSessionId);
    return { sessions };
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(GlobalRole.Admin)
  @ApiOperation({ summary: 'Revoke all other active Admin web sessions' })
  public async revokeOtherSessions(
    @CurrentUser() user: User,
    @Req() req: FastifyRequest & { authMethod?: 'telegram' | 'web_admin'; adminWebSessionId?: string },
  ) {
    return this.adminWebAuth.revokeOtherSessions(
      req.adminWebSessionId,
      user.id,
      req.authMethod || 'telegram',
    );
  }

  private clearAdminCookies(reply: FastifyReply): void {
    (reply as any).clearCookie(ADMIN_SESSION_COOKIE_NAME, { path: '/api' });
    (reply as any).clearCookie(ADMIN_CSRF_COOKIE_NAME, { path: '/' });
  }
}
