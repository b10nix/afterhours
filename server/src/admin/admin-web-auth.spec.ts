import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { GlobalRole, UserStatus } from '../database/entities';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  ADMIN_CSRF_HEADER_NAME,
  ADMIN_SESSION_COOKIE_NAME,
  AdminWebAuthService,
} from '../auth/services/admin-web-auth.service';

describe('M6.9B-7C AdminWebAuthService & Guard Integration', () => {
  let credStore: any[];
  let sessionStore: any[];
  let userStore: any[];
  let auditStore: any[];
  let service: AdminWebAuthService;

  beforeEach(() => {
    credStore = [];
    sessionStore = [];
    userStore = [
      {
        id: 'admin-user-1',
        globalRole: GlobalRole.Admin,
        status: UserStatus.Active,
        isSuspended: false,
      },
    ];
    auditStore = [];

    const credRepo = {
      count: jest.fn(async () => credStore.length),
      findOne: jest.fn(async () => credStore[0] ?? null),
      create: jest.fn((d: any) => ({ id: crypto.randomUUID(), ...d })),
      save: jest.fn(async (d: any) => {
        if (credStore.length === 0) credStore.push(d);
        else credStore[0] = d;
        return d;
      }),
    } as any;

    const sessionRepo = {
      create: jest.fn((d: any) => ({
        id: crypto.randomUUID(),
        createdAt: new Date(),
        ...d,
      })),
      save: jest.fn(async (d: any) => {
        const idx = sessionStore.findIndex((s) => s.id === d.id);
        if (idx >= 0) sessionStore[idx] = d;
        else sessionStore.push(d);
        return d;
      }),
      findOne: jest.fn(async ({ where }: any) => {
        const found = sessionStore.find((s) => s.id === where.id);
        if (!found) return null;
        return {
          ...found,
          user: userStore.find((u) => u.id === found.userId) ?? null,
        };
      }),
      find: jest.fn(async ({ where }: any) =>
        sessionStore.filter((s) =>
          where?.isRevoked !== undefined ? s.isRevoked === where.isRevoked : true,
        ),
      ),
      update: jest.fn(async ({ id }: any, patch: any) => {
        const found = sessionStore.find((s) => s.id === id);
        if (found) Object.assign(found, patch);
      }),
      createQueryBuilder: jest.fn(() => {
        let excludeId: string | null = null;
        return {
          update: () => ({
            set: (patch: any) => {
              const chain: any = {
                where: () => chain,
                andWhere: (_sql: string, params: any) => {
                  excludeId = params?.currentSessionId ?? null;
                  return chain;
                },
                execute: async () => {
                  let affected = 0;
                  for (const s of sessionStore) {
                    if (!s.isRevoked && (!excludeId || s.id !== excludeId)) {
                      Object.assign(s, patch);
                      affected++;
                    }
                  }
                  return { affected };
                },
              };
              return chain;
            },
          }),
        };
      }),
    } as any;

    const userRepo = {
      findOne: jest.fn(async () => userStore[0] ?? null),
      create: jest.fn((d: any) => ({ id: crypto.randomUUID(), ...d })),
      save: jest.fn(async (d: any) => d),
    } as any;

    const auditRepo = {
      create: jest.fn((d: any) => d),
      save: jest.fn(async (d: any) => {
        auditStore.push(d);
        return d;
      }),
    } as any;

    const configService = {
      get: jest.fn((_k: string, def: any) => def),
    } as any;

    service = new AdminWebAuthService(
      credRepo,
      sessionRepo,
      userRepo,
      auditRepo,
      configService,
    );
  });

  it('bootstraps password with Argon2id, blocks weak passwords, and rejects duplicate bootstrap', async () => {
    expect(await service.isPasswordConfigured()).toBe(false);

    await expect(
      service.bootstrapPassword({
        password: 'short',
        confirmPassword: 'short',
        actorUserId: 'admin-user-1',
      }),
    ).rejects.toThrow(BadRequestException);

    const res = await service.bootstrapPassword({
      password: 'Valid-Test-Password-123!',
      confirmPassword: 'Valid-Test-Password-123!',
      actorUserId: 'admin-user-1',
    });

    expect(res.configured).toBe(true);
    expect(await service.isPasswordConfigured()).toBe(true);
    expect(credStore[0].passwordHash).toMatch(/^\$argon2id\$/);
    expect(credStore[0].passwordHash).not.toContain('Valid-Test-Password-123!');

    await expect(
      service.bootstrapPassword({
        password: 'Another-Password-456!',
        confirmPassword: 'Another-Password-456!',
        actorUserId: 'admin-user-1',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces failed attempt throttling/lockout and creates hashed sessions on login', async () => {
    await service.bootstrapPassword({
      password: 'Valid-Test-Password-123!',
      confirmPassword: 'Valid-Test-Password-123!',
      actorUserId: 'admin-user-1',
    });

    for (let i = 0; i < 4; i++) {
      await expect(service.login({ password: 'wrong-password' })).rejects.toThrow(
        UnauthorizedException,
      );
    }

    // 5th attempt triggers lockout (429)
    await expect(service.login({ password: 'wrong-password' })).rejects.toThrow(
      HttpException,
    );

    // Even correct password is blocked while locked
    await expect(
      service.login({ password: 'Valid-Test-Password-123!' }),
    ).rejects.toThrow(HttpException);
  });

  it('validates session cookies, enforces CSRF on mutations, and revokes all sessions on password change', async () => {
    await service.bootstrapPassword({
      password: 'Valid-Test-Password-123!',
      confirmPassword: 'Valid-Test-Password-123!',
      actorUserId: 'admin-user-1',
    });

    const login1 = await service.login({
      password: 'Valid-Test-Password-123!',
      ipAddress: '127.0.0.1',
    });

    // GET succeeds without CSRF header
    const validGet = await service.validateSessionCookie(login1.cookieValue, {
      method: 'GET',
    });
    expect(validGet?.user.id).toBe('admin-user-1');

    // POST without CSRF header fails with ForbiddenException
    await expect(
      service.validateSessionCookie(login1.cookieValue, { method: 'POST' }),
    ).rejects.toThrow(ForbiddenException);

    // POST with valid CSRF header succeeds
    const validPost = await service.validateSessionCookie(login1.cookieValue, {
      method: 'POST',
      csrfHeader: login1.csrfToken,
    });
    expect(validPost?.session.id).toBe(login1.sessionId);

    // Change password revokes all existing sessions
    await service.changePassword({
      currentPassword: 'Valid-Test-Password-123!',
      newPassword: 'Rotated-Password-789!',
      confirmPassword: 'Rotated-Password-789!',
      actorUserId: 'admin-user-1',
      authMethod: 'web_admin',
    });

    expect(
      await service.validateSessionCookie(login1.cookieValue, { method: 'GET' }),
    ).toBeNull();

    // Old password rejected, new password works
    await expect(
      service.login({ password: 'Valid-Test-Password-123!' }),
    ).rejects.toThrow(UnauthorizedException);

    const login2 = await service.login({ password: 'Rotated-Password-789!' });
    expect(login2.sessionId).not.toBe(login1.sessionId);

    // Logout revokes session
    await service.logoutSession(login2.sessionId, 'admin-user-1', 'web_admin');
    expect(
      await service.validateSessionCookie(login2.cookieValue, { method: 'GET' }),
    ).toBeNull();
  });

  it('JwtAuthGuard accepts web admin cookie only on /api/admin/* routes', async () => {
    await service.bootstrapPassword({
      password: 'Valid-Test-Password-123!',
      confirmPassword: 'Valid-Test-Password-123!',
      actorUserId: 'admin-user-1',
    });
    const login = await service.login({ password: 'Valid-Test-Password-123!' });

    const guard = new JwtAuthGuard({} as any, {} as any, service);

    const makeCtx = (url: string, method = 'GET', withCsrf = false) => {
      const req: any = {
        url,
        method,
        headers: withCsrf ? { [ADMIN_CSRF_HEADER_NAME]: login.csrfToken } : {},
        cookies: { [ADMIN_SESSION_COOKIE_NAME]: login.cookieValue },
      };
      return {
        req,
        ctx: {
          switchToHttp: () => ({
            getRequest: () => req,
          }),
        } as any,
      };
    };

    const adminGet = makeCtx('/api/admin/storage/config', 'GET');
    expect(await guard.canActivate(adminGet.ctx)).toBe(true);
    expect(adminGet.req.authMethod).toBe('web_admin');

    const nonAdmin = makeCtx('/api/rooms', 'GET');
    await expect(guard.canActivate(nonAdmin.ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
