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
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { User } from '../database/entities';
import { CurrentSessionId, CurrentUser } from './decorators/current-user.decorator';
import { AuthResponseDto, SafeUserDto } from './dto/auth-response.dto';
import { DevLoginDto } from './dto/dev-login.dto';
import { TelegramLoginDto } from './dto/telegram-login.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { AuthService } from './services/auth.service';
import { validateTelegramBotUsername } from '../rooms/services/telegram-invite-link.service';
import { WsTicketService } from './services/ws-ticket.service';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly wsTicketService: WsTicketService,
    private readonly configService: ConfigService,
  ) {}

  @Post('telegram')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate Telegram user via Mini App initData' })
  @ApiResponse({ status: 200, description: 'Authentication successful', type: AuthResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid or duplicate initData parameters' })
  @ApiResponse({ status: 401, description: 'Invalid HMAC signature or expired initData' })
  public async loginWithTelegram(
    @Body() dto: TelegramLoginDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthResponseDto> {
    const ip = req.ip;
    const userAgent = req.headers['user-agent'] as string | undefined;

    const result = await this.authService.loginWithTelegram(dto.initData, ip, userAgent);
    this.setAuthCookie(reply, result.accessToken, result.expiresInSec);

    return {
      accessToken: result.accessToken,
      expiresInSec: result.expiresInSec,
      user: result.user,
    };
  }

  @Get('telegram/public-config')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get public Telegram Mini App bot username for share deep links' })
  public getTelegramPublicConfig(): { botUsername: string | null } {
    const raw = this.configService.get<string>('auth.telegramBotUsername');
    const validated = validateTelegramBotUsername(raw);
    return {
      botUsername: validated.valid ? validated.username : null,
    };
  }

  @Post('dev')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Development-only authentication bypass (strictly disabled in production)' })
  @ApiResponse({ status: 200, description: 'Dev login successful', type: AuthResponseDto })
  @ApiResponse({ status: 403, description: 'Forbidden outside development environment' })
  public async loginWithDev(
    @Body() dto: DevLoginDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthResponseDto> {
    const ip = req.ip;
    const userAgent = req.headers['user-agent'] as string | undefined;

    const result = await this.authService.loginWithDev(dto, ip, userAgent);
    this.setAuthCookie(reply, result.accessToken, result.expiresInSec);

    return {
      accessToken: result.accessToken,
      expiresInSec: result.expiresInSec,
      user: result.user,
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiCookieAuth('sat')
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  @ApiResponse({ status: 200, description: 'Profile retrieved successfully', type: SafeUserDto })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  public async getMe(@CurrentUser() user: User): Promise<SafeUserDto> {
    return this.authService.getMe(user.id);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiCookieAuth('sat')
  @ApiOperation({ summary: 'Revoke session and logout' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  public async logout(
    @CurrentSessionId() sessionId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ message: string }> {
    if (sessionId) {
      await this.authService.revokeSession(sessionId);
    }

    this.clearAuthCookie(reply);
    return { message: 'Logged out successfully' };
  }

  @Post('ws-ticket')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiCookieAuth('sat')
  @ApiOperation({ summary: 'Generate single-use cryptographic ticket for binary WebSocket connection' })
  @ApiResponse({ status: 200, description: 'Ticket generated successfully' })
  public async createWsTicket(
    @CurrentUser() user: User,
    @CurrentSessionId() sessionId: string,
  ): Promise<{ ticket: string; expiresInSec: number; expiresAt: Date }> {
    return this.wsTicketService.createTicket(user.id, sessionId);
  }

  private setAuthCookie(reply: FastifyReply, token: string, maxAgeSec: number): void {
    const isProduction = this.configService.get<boolean>('isProduction', false);
    const domain = this.configService.get<string>('auth.cookieDomain');

    // Fastify setCookie
    if (typeof (reply as any).setCookie === 'function') {
      (reply as any).setCookie('sat', token, {
        path: '/',
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? 'none' : 'lax', // Telegram WebApp iframes in prod benefit from SameSite=None
        domain: domain || undefined,
        maxAge: maxAgeSec,
      });
    }
  }

  private clearAuthCookie(reply: FastifyReply): void {
    const domain = this.configService.get<string>('auth.cookieDomain');

    if (typeof (reply as any).clearCookie === 'function') {
      (reply as any).clearCookie('sat', {
        path: '/',
        domain: domain || undefined,
      });
    }
  }
}
