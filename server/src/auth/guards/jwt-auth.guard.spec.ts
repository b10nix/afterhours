import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../services/auth.service';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { GlobalRole, User, UserSession, UserStatus } from '../../database/entities';

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let mockJwtService: Partial<JwtService>;
  let mockAuthService: Partial<AuthService>;

  beforeEach(() => {
    mockJwtService = {
      verify: jest.fn(),
    };

    mockAuthService = {
      validateSession: jest.fn(),
    };

    guard = new JwtAuthGuard(
      mockJwtService as JwtService,
      mockAuthService as AuthService,
    );
  });

  function createMockContext(headers: Record<string, string> = {}, cookies: Record<string, string> = {}): {
    context: ExecutionContext;
    request: any;
  } {
    const request: any = {
      headers,
      cookies,
    };

    const context: ExecutionContext = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({}),
        getNext: () => ({}),
      }),
    } as any;

    return { context, request };
  }

  it('should authenticate via Bearer token in Authorization header', async () => {
    const { context, request } = createMockContext({
      authorization: 'Bearer valid_jwt_token',
    });

    const mockPayload = { sub: 'user-uuid-1', role: GlobalRole.User, jti: 'session-uuid-1' };
    (mockJwtService.verify as jest.Mock).mockReturnValue(mockPayload);

    const mockSession = {
      id: 'session-uuid-1',
      userId: 'user-uuid-1',
      user: {
        id: 'user-uuid-1',
        globalRole: GlobalRole.User,
        status: UserStatus.Active,
        isSuspended: false,
      } as User,
    } as UserSession;

    (mockAuthService.validateSession as jest.Mock).mockResolvedValue(mockSession);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(request.user).toBe(mockSession.user);
    expect(request.sessionId).toBe('session-uuid-1');
  });

  it('should authenticate via HTTP-only cookie sat', async () => {
    const { context, request } = createMockContext({}, { sat: 'cookie_jwt_token' });

    const mockPayload = { sub: 'user-uuid-2', role: GlobalRole.Admin, jti: 'session-uuid-2' };
    (mockJwtService.verify as jest.Mock).mockReturnValue(mockPayload);

    const mockSession = {
      id: 'session-uuid-2',
      userId: 'user-uuid-2',
      user: { id: 'user-uuid-2', globalRole: GlobalRole.Admin } as User,
    } as UserSession;

    (mockAuthService.validateSession as jest.Mock).mockResolvedValue(mockSession);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(request.user).toBe(mockSession.user);
    expect(request.sessionId).toBe('session-uuid-2');
  });

  it('should reject request when no credentials are provided in headers or cookies', async () => {
    const { context } = createMockContext();

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context)).rejects.toThrow(/Authentication credentials were not provided/);
  });

  it('should reject invalid or expired JWT signature', async () => {
    const { context } = createMockContext({
      authorization: 'Bearer bad_signature_token',
    });

    (mockJwtService.verify as jest.Mock).mockImplementation(() => {
      throw new Error('invalid signature');
    });

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context)).rejects.toThrow(/Invalid or expired authentication token/);
  });

  it('should reject malformed payload missing sub or jti', async () => {
    const { context } = createMockContext({
      authorization: 'Bearer incomplete_token',
    });

    (mockJwtService.verify as jest.Mock).mockReturnValue({ role: 'user' }); // Missing sub and jti

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context)).rejects.toThrow(/Malformed token payload/);
  });

  it('should reject when session is revoked or expired in database', async () => {
    const { context } = createMockContext({
      authorization: 'Bearer revoked_session_token',
    });

    (mockJwtService.verify as jest.Mock).mockReturnValue({
      sub: 'user-uuid-3',
      role: GlobalRole.User,
      jti: 'revoked-session-uuid',
    });

    (mockAuthService.validateSession as jest.Mock).mockResolvedValue(null); // Revoked!

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context)).rejects.toThrow(/Session has been revoked or expired/);
  });
});
