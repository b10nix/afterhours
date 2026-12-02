import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import * as crypto from 'crypto';
import { Repository } from 'typeorm';
import {
  AdminWebCredential,
  AdminWebSession,
  AuditLog,
  GlobalRole,
  User,
  UserStatus,
} from '../../database/entities';

export const ADMIN_SESSION_COOKIE_NAME = 'ah_admin_session';
export const ADMIN_CSRF_COOKIE_NAME = 'ah_admin_csrf';
export const ADMIN_CSRF_HEADER_NAME = 'x-admin-csrf';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface ValidatedAdminWebSession {
  session: AdminWebSession;
  user: User;
}

@Injectable()
export class AdminWebAuthService {
  private readonly logger = new Logger(AdminWebAuthService.name);

  constructor(
    @InjectRepository(AdminWebCredential)
    private readonly credRepo: Repository<AdminWebCredential>,
    @InjectRepository(AdminWebSession)
    private readonly sessionRepo: Repository<AdminWebSession>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @Optional()
    @InjectRepository(AuditLog)
    private readonly auditRepo?: Repository<AuditLog>,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  public async isPasswordConfigured(): Promise<boolean> {
    const count = await this.credRepo.count();
    return count > 0;
  }

  public validatePasswordStrength(password: string): void {
    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      throw new BadRequestException(
        'Admin password must be between 12 and 128 characters.',
      );
    }
    if (password.trim() !== password) {
      throw new BadRequestException(
        'Admin password must not start or end with whitespace.',
      );
    }
  }

  public async bootstrapPassword(params: {
    password: string;
    confirmPassword: string;
    actorUserId: string;
  }): Promise<{ configured: true; passwordVersion: number }> {
    if (params.password !== params.confirmPassword) {
      throw new BadRequestException('Password and confirmation do not match.');
    }
    this.validatePasswordStrength(params.password);

    const existing = await this.credRepo.findOne({ where: {} });
    if (existing) {
      throw new ConflictException(
        'Admin web password is already configured. Use change-password instead.',
      );
    }

    const passwordHash = await argon2.hash(params.password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });

    const cred = this.credRepo.create({
      passwordHash,
      passwordVersion: 1,
      failedAttempts: 0,
      lockedUntil: null,
      updatedByUserId: params.actorUserId,
    });
    const saved = await this.credRepo.save(cred);

    await this.recordAuthAudit(params.actorUserId, 'admin.auth.bootstrap', {
      authMethod: 'telegram',
      passwordVersion: saved.passwordVersion,
    });

    return { configured: true, passwordVersion: saved.passwordVersion };
  }

  public async login(params: {
    password: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }): Promise<{
    cookieValue: string;
    csrfToken: string;
    expiresAt: Date;
    sessionId: string;
  }> {
    const cred = await this.credRepo.findOne({ where: {} });
    if (!cred) {
      throw new UnauthorizedException('Invalid credentials or account temporarily locked.');
    }

    const now = new Date();
    if (cred.lockedUntil && cred.lockedUntil.getTime() > now.getTime()) {
      await this.recordAuthAudit(null, 'admin.auth.login.locked', {
        authMethod: 'web_admin',
        ipAddress: params.ipAddress ?? null,
      });
      throw new HttpException(
        'Invalid credentials or account temporarily locked.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const isValid =
      typeof params.password === 'string' &&
      params.password.length > 0 &&
      (await argon2.verify(cred.passwordHash, params.password).catch(() => false));

    if (!isValid) {
      cred.failedAttempts += 1;
      if (cred.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        cred.lockedUntil = new Date(Date.now() + LOCKOUT_DURATION_MS);
      }
      await this.credRepo.save(cred);

      await this.recordAuthAudit(null, 'admin.auth.login.failed', {
        authMethod: 'web_admin',
        failedAttempts: cred.failedAttempts,
        locked: Boolean(cred.lockedUntil),
        ipAddress: params.ipAddress ?? null,
      });

      if (cred.lockedUntil && cred.lockedUntil.getTime() > Date.now()) {
        throw new HttpException(
          'Invalid credentials or account temporarily locked.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new UnauthorizedException('Invalid credentials or account temporarily locked.');
    }

    // Reset failure counter and create rotated session
    cred.failedAttempts = 0;
    cred.lockedUntil = null;
    cred.lastLoginAt = now;
    await this.credRepo.save(cred);

    const adminUser = await this.resolveOrCreateWebAdminUser();
    const rawSecret = crypto.randomBytes(32).toString('hex');
    const rawCsrf = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    const session = this.sessionRepo.create({
      userId: adminUser.id,
      tokenHash: this.sha256(rawSecret),
      csrfTokenHash: this.sha256(rawCsrf),
      isRevoked: false,
      expiresAt,
      lastSeenAt: now,
      ipAddress: params.ipAddress ? params.ipAddress.slice(0, 64) : null,
      userAgent: params.userAgent ? params.userAgent.slice(0, 255) : null,
    });
    const savedSession = await this.sessionRepo.save(session);

    await this.recordAuthAudit(adminUser.id, 'admin.auth.login.success', {
      authMethod: 'web_admin',
      sessionId: savedSession.id,
      ipAddress: savedSession.ipAddress,
    });

    return {
      cookieValue: `${savedSession.id}.${rawSecret}`,
      csrfToken: rawCsrf,
      expiresAt,
      sessionId: savedSession.id,
    };
  }

  public async validateSessionCookie(
    rawCookieValue: string,
    opts?: {
      method?: string;
      csrfHeader?: string;
      origin?: string;
      referer?: string;
    },
  ): Promise<ValidatedAdminWebSession | null> {
    if (!rawCookieValue || typeof rawCookieValue !== 'string') {
      return null;
    }

    const dotIdx = rawCookieValue.indexOf('.');
    if (dotIdx <= 0) {
      return null;
    }

    const sessionId = rawCookieValue.slice(0, dotIdx);
    const rawSecret = rawCookieValue.slice(dotIdx + 1);
    if (!sessionId || !rawSecret || !/^[0-9a-f-]{36}$/i.test(sessionId)) {
      return null;
    }

    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
      relations: { user: true },
    });

    if (!session || session.isRevoked || session.expiresAt.getTime() <= Date.now()) {
      return null;
    }

    if (!session.user || session.user.isSuspended || session.user.globalRole !== GlobalRole.Admin) {
      return null;
    }

    const expectedHash = this.sha256(rawSecret);
    if (!this.timingSafeEqualHex(session.tokenHash, expectedHash)) {
      return null;
    }

    const method = (opts?.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      this.assertOriginAllowed(opts?.origin, opts?.referer);
      const csrfHeader = opts?.csrfHeader || '';
      if (
        !csrfHeader ||
        !this.timingSafeEqualHex(session.csrfTokenHash, this.sha256(csrfHeader))
      ) {
        throw new ForbiddenException('Invalid or missing Admin CSRF token.');
      }
    }

    // Update lastSeenAt opportunistically (at most once per minute)
    if (!session.lastSeenAt || Date.now() - session.lastSeenAt.getTime() > 60_000) {
      session.lastSeenAt = new Date();
      await this.sessionRepo.save(session).catch(() => {});
    }

    return { session, user: session.user };
  }

  public async changePassword(params: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
    actorUserId: string;
    authMethod: 'telegram' | 'web_admin';
  }): Promise<{ rotated: true; passwordVersion: number }> {
    const cred = await this.credRepo.findOne({ where: {} });
    if (!cred) {
      throw new BadRequestException('Admin web password is not configured yet.');
    }

    if (params.newPassword !== params.confirmPassword) {
      throw new BadRequestException('New password and confirmation do not match.');
    }
    this.validatePasswordStrength(params.newPassword);

    const currentValid =
      typeof params.currentPassword === 'string' &&
      (await argon2.verify(cred.passwordHash, params.currentPassword).catch(() => false));

    if (!currentValid) {
      await this.recordAuthAudit(params.actorUserId, 'admin.auth.password_change_failed', {
        authMethod: params.authMethod,
      });
      throw new UnauthorizedException('Current password is incorrect.');
    }

    cred.passwordHash = await argon2.hash(params.newPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });
    cred.passwordVersion += 1;
    cred.failedAttempts = 0;
    cred.lockedUntil = null;
    cred.updatedByUserId = params.actorUserId;
    const saved = await this.credRepo.save(cred);

    // Revoke ALL active Admin web sessions
    await this.sessionRepo
      .createQueryBuilder()
      .update(AdminWebSession)
      .set({ isRevoked: true, revokedAt: new Date() })
      .where('is_revoked = false')
      .execute();

    await this.recordAuthAudit(params.actorUserId, 'admin.auth.password_changed', {
      authMethod: params.authMethod,
      passwordVersion: saved.passwordVersion,
      sessionsRevoked: true,
    });

    return { rotated: true, passwordVersion: saved.passwordVersion };
  }

  public async logoutSession(
    sessionId: string | undefined,
    actorUserId: string,
    authMethod: 'telegram' | 'web_admin',
  ): Promise<void> {
    if (sessionId) {
      await this.sessionRepo.update(
        { id: sessionId },
        { isRevoked: true, revokedAt: new Date() },
      );
    }
    await this.recordAuthAudit(actorUserId, 'admin.auth.logout', {
      authMethod,
      sessionId: sessionId ?? null,
    });
  }

  public async listSessions(currentSessionId?: string) {
    const rows = await this.sessionRepo.find({
      where: { isRevoked: false },
      order: { createdAt: 'DESC' },
      take: 25,
    });

    const now = Date.now();
    return rows
      .filter((s) => s.expiresAt.getTime() > now)
      .map((s) => ({
        id: s.id,
        isCurrent: Boolean(currentSessionId && s.id === currentSessionId),
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        lastSeenAt: s.lastSeenAt?.toISOString?.() ?? null,
        expiresAt: s.expiresAt.toISOString(),
        createdAt: s.createdAt.toISOString(),
      }));
  }

  public async revokeOtherSessions(
    currentSessionId: string | undefined,
    actorUserId: string,
    authMethod: 'telegram' | 'web_admin',
  ): Promise<{ revokedCount: number }> {
    const qb = this.sessionRepo
      .createQueryBuilder()
      .update(AdminWebSession)
      .set({ isRevoked: true, revokedAt: new Date() })
      .where('is_revoked = false');

    if (currentSessionId) {
      qb.andWhere('id != :currentSessionId', { currentSessionId });
    }

    const res = await qb.execute();
    const revokedCount = res.affected ?? 0;

    await this.recordAuthAudit(actorUserId, 'admin.auth.sessions_revoked', {
      authMethod,
      revokedCount,
    });

    return { revokedCount };
  }

  private async resolveOrCreateWebAdminUser(): Promise<User> {
    const existingAdmin = await this.userRepo.findOne({
      where: {
        globalRole: GlobalRole.Admin,
        status: UserStatus.Active,
        isSuspended: false,
      },
      order: { createdAt: 'ASC' },
    });
    if (existingAdmin) {
      return existingAdmin;
    }

    const created = this.userRepo.create({
      globalRole: GlobalRole.Admin,
      status: UserStatus.Active,
      isSuspended: false,
    });
    return this.userRepo.save(created);
  }

  private assertOriginAllowed(origin?: string, referer?: string): void {
    const corsOrigins = this.configService?.get<string[]>('server.corsOrigins', ['*']) ?? ['*'];
    if (origin === 'null') {
      throw new ForbiddenException('Null origin is not permitted for Admin mutations.');
    }
    if (corsOrigins.includes('*')) {
      return;
    }

    const candidate = origin || (referer ? new URL(referer).origin : '');
    if (candidate && !corsOrigins.includes(candidate)) {
      throw new ForbiddenException('Origin not permitted for Admin mutations.');
    }
  }

  private sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private timingSafeEqualHex(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  }

  private async recordAuthAudit(
    actorUserId: string | null,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!this.auditRepo) return;
    try {
      const entry = this.auditRepo.create({
        actorUserId,
        action,
        targetType: 'admin_auth',
        targetId: null,
        metadata,
      });
      await this.auditRepo.save(entry);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to write admin auth audit log (${action}): ${msg}`);
    }
  }
}
