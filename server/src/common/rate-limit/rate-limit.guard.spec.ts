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

  it('enforces both IP and verified user limits for room_join', async () => {
    const rateLimitService = {
      classifyRoute: jest.fn().mockReturnValue('room_join'),
      consume: jest
        .fn()
        .mockResolvedValue({ allowed: true, limit: 30, remaining: 29, resetInSec: 60 }),
    } as any;
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const jwtService = {
      verify: jest.fn().mockReturnValue({ sub: 'user-uuid-456' }),
    } as any;

    const guard = new RateLimitGuard(rateLimitService, reflector, jwtService);
    const req = {
      method: 'POST',
      url: '/api/rooms/join',
      ip: '203.0.113.42',
      headers: { authorization: 'Bearer valid.jwt.token' },
    };

    const allowed = await guard.canActivate(makeContext(req));
    expect(allowed).toBe(true);
    expect(rateLimitService.consume).toHaveBeenNthCalledWith(1, 'room_join', 'ip:203.0.113.42');
    expect(rateLimitService.consume).toHaveBeenNthCalledWith(2, 'room_join', 'user:user-uuid-456');
  });
});
