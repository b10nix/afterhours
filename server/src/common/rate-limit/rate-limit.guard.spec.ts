import { Reflector } from '@nestjs/core';
import { RateLimitGuard } from './rate-limit.guard';

describe('RateLimitGuard', () => {
  const makeContext = (req: any) =>
    ({
      getType: () => 'http',
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ header: jest.fn() }),
      }),
    }) as any;

  it('keys authenticated non-auth requests by user:<sub > from verified Bearer JWT before JwtAuthGuard runs', async () => {
    const rateLimitService = {
      classifyRoute: jest.fn().mockReturnValue('search'),
      consume: jest.fn().mockResolvedValue({ allowed: true, limit: 60, remaining: 59, resetInSec: 60 }),
    } as any;
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const jwtService = {
      verify: jest.fn().mockReturnValue({ sub: 'user-uuid-123' }),
    } as any;

    const guard = new RateLimitGuard(rateLimitService, reflector, jwtService);
    const req = {
      method: 'GET',
      url: '/api/catalog/search?q=test',
      ip: '10.0.0.5',
      headers: { authorization: 'Bearer valid.jwt.token' },
    };

    const allowed = await guard.canActivate(makeContext(req));

    expect(allowed).toBe(true);
    expect(jwtService.verify).toHaveBeenCalledWith('valid.jwt.token');
    expect(rateLimitService.consume).toHaveBeenCalledWith('search', 'user:user-uuid-123');
  });

  it('keys auth routes by ip even if a JWT is present', async () => {
    const rateLimitService = {
      classifyRoute: jest.fn().mockReturnValue('auth'),
      consume: jest.fn().mockResolvedValue({ allowed: true, limit: 20, remaining: 19, resetInSec: 60 }),
    } as any;
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const jwtService = {
      verify: jest.fn().mockReturnValue({ sub: 'user-uuid-123' }),
    } as any;

    const guard = new RateLimitGuard(rateLimitService, reflector, jwtService);
    const req = {
      method: 'POST',
      url: '/api/auth/telegram',
      ip: '192.168.1.50',
      headers: { authorization: 'Bearer valid.jwt.token' },
    };

    await guard.canActivate(makeContext(req));
    expect(rateLimitService.consume).toHaveBeenCalledWith('auth', 'ip:192.168.1.50');
  });
});
