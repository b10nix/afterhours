import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FastifyRequest } from 'fastify';
import {
  ADMIN_CSRF_HEADER_NAME,
  ADMIN_SESSION_COOKIE_NAME,
  AdminWebAuthService,
} from '../services/admin-web-auth.service';
import { AuthService, JwtTokenPayload } from '../services/auth.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
    @Optional() private readonly adminWebAuthService?: AdminWebAuthService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<
      FastifyRequest & {
        user?: any;
        sessionId?: string;
        adminWebSessionId?: string;
        authMethod?: 'telegram' | 'web_admin';
      }
    >();
    const token = this.extractToken(request);

    if (!token) {
      const adminCookie = (request as any).cookies?.[ADMIN_SESSION_COOKIE_NAME];
      const reqUrl = (request.url || '').split('?')[0];
      const isAdminRoute = reqUrl.startsWith('/api/admin') || reqUrl.startsWith('/admin');
      if (adminCookie && isAdminRoute && this.adminWebAuthService) {
        const validated = await this.adminWebAuthService.validateSessionCookie(
          adminCookie,
          {
            method: request.method,
            csrfHeader: request.headers[ADMIN_CSRF_HEADER_NAME] as string | undefined,
            origin: request.headers.origin as string | undefined,
            referer: request.headers.referer as string | undefined,
          },
        );
        if (validated) {
          request.user = validated.user;
          request.adminWebSessionId = validated.session.id;
          request.authMethod = 'web_admin';
          return true;
        }
        throw new UnauthorizedException('Admin web session is invalid, expired, or revoked');
      }
      throw new UnauthorizedException('Authentication credentials were not provided');
    }

    let payload: JwtTokenPayload;
    try {
      payload = this.jwtService.verify<JwtTokenPayload>(token);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(`JWT verification failed: ${msg}`);
      throw new UnauthorizedException('Invalid or expired authentication token');
    }

    if (!payload.sub || !payload.jti) {
      throw new UnauthorizedException('Malformed token payload');
    }

    // Validate that the session is active and not revoked in database
    const session = await this.authService.validateSession(payload.jti);
    if (!session) {
      this.logger.warn(`Session ${payload.jti} is revoked, expired, or invalid`);
      throw new UnauthorizedException('Session has been revoked or expired');
    }

    // Attach user and sessionId to request
    request.user = session.user;
    request.sessionId = session.id;
    request.authMethod = 'telegram';

    return true;
  }

  private extractToken(request: FastifyRequest): string | null {
    // 1. Authorization: Bearer <token> header
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7).trim();
    }

    // 2. HTTP-only cookies ('sat' = session access token, or 'session_token')
    const cookies = (request as any).cookies;
    if (cookies) {
      if (cookies['sat']) {
        return cookies['sat'];
      }
      if (cookies['session_token']) {
        return cookies['session_token'];
      }
    }

    return null;
  }
}
