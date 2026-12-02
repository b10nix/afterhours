import { AuthController } from './auth.controller';
import { AuthService } from './services/auth.service';
import { WsTicketService } from './services/ws-ticket.service';
import { ConfigService } from '@nestjs/config';
import { GlobalRole, User, UserStatus } from '../database/entities';

describe('AuthController', () => {
  let controller: AuthController;
  let mockAuthService: Partial<AuthService>;
  let mockWsTicketService: Partial<WsTicketService>;
  let mockConfigService: Partial<ConfigService>;
  let mockReply: any;
  let setCookieSpy: jest.Mock;
  let clearCookieSpy: jest.Mock;

  beforeEach(() => {
    setCookieSpy = jest.fn();
    clearCookieSpy = jest.fn();

    mockReply = {
      setCookie: setCookieSpy,
      clearCookie: clearCookieSpy,
    };

    mockAuthService = {
      loginWithTelegram: jest.fn().mockResolvedValue({
        accessToken: 'tg_token_123',
        sessionId: 'session_123',
        expiresInSec: 604800,
        expiresAt: new Date(),
        user: {
          id: 'user_123',
          globalRole: GlobalRole.User,
          status: UserStatus.Active,
          profile: { username: 'telegram_user' },
        },
      }),
      loginWithDev: jest.fn().mockResolvedValue({
        accessToken: 'dev_token_456',
        sessionId: 'session_456',
        expiresInSec: 604800,
        expiresAt: new Date(),
        user: {
          id: 'dev_user_456',
          globalRole: GlobalRole.Admin,
          status: UserStatus.Active,
          profile: { username: 'dev_admin' },
        },
      }),
      getMe: jest.fn().mockResolvedValue({
        id: 'user_123',
        globalRole: GlobalRole.User,
        status: UserStatus.Active,
        profile: { username: 'telegram_user' },
      }),
      revokeSession: jest.fn().mockResolvedValue(undefined),
    };

    mockWsTicketService = {
      createTicket: jest.fn().mockResolvedValue({
        ticket: 'ws_ticket_abc123',
        expiresInSec: 60,
        expiresAt: new Date(),
      }),
    };

    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'isProduction') return false;
        return defaultValue;
      }),
    };

    controller = new AuthController(
      mockAuthService as AuthService,
      mockWsTicketService as WsTicketService,
      mockConfigService as ConfigService,
    );
  });

  it('should authenticate with Telegram initData and set HTTP-only cookie', async () => {
    const mockReq = { ip: '127.0.0.1', headers: { 'user-agent': 'TestAgent' } } as any;
    const result = await controller.loginWithTelegram({ initData: 'valid_data' }, mockReq, mockReply);

    expect(result.accessToken).toBe('tg_token_123');
    expect(result.user.profile.username).toBe('telegram_user');
    expect(mockAuthService.loginWithTelegram).toHaveBeenCalledWith('valid_data', '127.0.0.1', 'TestAgent');
    expect(setCookieSpy).toHaveBeenCalledWith(
      'sat',
      'tg_token_123',
      expect.objectContaining({ httpOnly: true, path: '/' }),
    );
  });

  it('should authenticate with dev bypass and set cookie', async () => {
    const mockReq = { ip: '127.0.0.1', headers: {} } as any;
    const result = await controller.loginWithDev({ username: 'dev_admin' }, mockReq, mockReply);

    expect(result.accessToken).toBe('dev_token_456');
    expect(result.user.globalRole).toBe(GlobalRole.Admin);
    expect(setCookieSpy).toHaveBeenCalled();
  });

  it('should return current user profile on getMe', async () => {
    const mockUser = { id: 'user_123' } as User;
    const result = await controller.getMe(mockUser);

    expect(result.id).toBe('user_123');
    expect(mockAuthService.getMe).toHaveBeenCalledWith('user_123');
  });

  it('should revoke session and clear cookie on logout', async () => {
    const result = await controller.logout('session_to_revoke', mockReply);

    expect(mockAuthService.revokeSession).toHaveBeenCalledWith('session_to_revoke');
    expect(clearCookieSpy).toHaveBeenCalledWith('sat', expect.objectContaining({ path: '/' }));
    expect(result.message).toBe('Logged out successfully');
  });

  it('should generate a single-use WebSocket ticket', async () => {
    const mockUser = { id: 'user_123' } as User;
    const result = await controller.createWsTicket(mockUser, 'session_123');

    expect(result.ticket).toBe('ws_ticket_abc123');
    expect(mockWsTicketService.createTicket).toHaveBeenCalledWith('user_123', 'session_123');
  });
});
