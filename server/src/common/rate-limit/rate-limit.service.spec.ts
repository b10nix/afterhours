import { Reflector } from '@nestjs/core';
import { RateLimitGuard } from './rate-limit.guard';
import { RateLimitService } from './rate-limit.service';

describe('RateLimitService & RateLimitGuard (M7.6)', () => {
  it('allows requests within limit, returns 429 when exceeded, resets after window, and fails open on Redis error', async () => {
    const svc = new RateLimitService(undefined, undefined);
    svc.updatePolicy({
      rules: {
        auth: { limit: 2, windowSec: 1 },
      },
    });

    const r1 = await svc.consume('auth', 'ip:1.2.3.4');
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);

    const r2 = await svc.consume('auth', 'ip:1.2.3.4');
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);

    const r3 = await svc.consume('auth', 'ip:1.2.3.4');
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);

    // Wait for 1s window reset
    await new Promise((r) => setTimeout(r, 1050));
    const r4 = await svc.consume('auth', 'ip:1.2.3.4');
    expect(r4.allowed).toBe(true);

    // Redis outage / exception fails open safely
    const brokenRedis: any = {
      incrementWindow: jest.fn(async () => {
        throw new Error('Redis connection refused');
      }),
    };
    const resilientSvc = new RateLimitService(brokenRedis, undefined);
    const failOpenRes = await resilientSvc.consume('search', 'user:u1');
    expect(failOpenRes.allowed).toBe(true);
  });

  it('bypasses health/ws routes, prevents double checking, and rejects exceeded HTTP requests via Guard', async () => {
    const svc = new RateLimitService(undefined, undefined);
    svc.updatePolicy({ rules: { admin_auth: { limit: 1, windowSec: 60 } } });
    const guard = new RateLimitGuard(svc, new Reflector());

    expect(svc.classifyRoute('GET', '/api/health/ready')).toBeNull();
    expect(svc.classifyRoute('GET', '/ws/audio')).toBeNull();
    expect(svc.classifyRoute('POST', '/api/admin/auth/login')).toBe('admin_auth');
    expect(svc.classifyRoute('POST', '/api/me/playback/play')).toBe('playback_init');
    expect(svc.classifyRoute('POST', '/api/admin/storage/migrations')).toBe('storage_migration');

    const headers: Record<string, string> = {};
    const req: any = { method: 'POST', url: '/api/admin/auth/login', ip: '10.0.0.1' };
    const ctx: any = {
      getType: () => 'http',
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ header: (k: string, v: string) => (headers[k] = v) }),
      }),
    };

    expect(await guard.canActivate(ctx)).toBe(true);
    // Double invocation on same request is skipped
    expect(await guard.canActivate(ctx)).toBe(true);

    // Second distinct request hits 429
    const req2: any = { method: 'POST', url: '/api/admin/auth/login', ip: '10.0.0.1' };
    const ctx2: any = {
      ...ctx,
      switchToHttp: () => ({
        getRequest: () => req2,
        getResponse: () => ({ header: (k: string, v: string) => (headers[k] = v) }),
      }),
    };
    await expect(guard.canActivate(ctx2)).rejects.toMatchObject({ status: 429 });
    expect(headers['Retry-After']).toBeTruthy();
  });
});
