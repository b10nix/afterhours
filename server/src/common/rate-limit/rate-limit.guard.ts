import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { RateLimitCategory, RateLimitService } from './rate-limit.service';

export const RATE_LIMIT_CATEGORY_KEY = 'ah_rate_limit_category';
export const RateLimitPolicy = (category: RateLimitCategory) =>
  SetMetadata(RATE_LIMIT_CATEGORY_KEY, category);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly rateLimitService: RateLimitService,
    private readonly reflector: Reflector,
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const req = context.switchToHttp().getRequest<any>();
    const reply = context.switchToHttp().getResponse<any>();
    const method = req?.method || 'GET';
    const urlPath = req?.url || req?.raw?.url || '/';

    // Deduplicate: explicit decorator overrides route classification; never run twice
    if (req.__ahRateLimitChecked) {
      return true;
    }
    req.__ahRateLimitChecked = true;

    const decoratorCategory = this.reflector.getAllAndOverride<RateLimitCategory | undefined>(
      RATE_LIMIT_CATEGORY_KEY,
      [context.getHandler(), context.getClass()],
    );

    const category = decoratorCategory ?? this.rateLimitService.classifyRoute(method, urlPath);
    if (!category) {
      return true;
    }

    const userId = req?.user?.id || this.extractVerifiedUserId(req);
    const ip = req?.ip || req?.raw?.socket?.remoteAddress || 'unknown';

    let result: Awaited<ReturnType<RateLimitService['consume']>>;
    if (category === 'room_join') {
      const ipResult = await this.rateLimitService.consume(category, `ip:${ip}`);
      if (!ipResult.allowed || !userId) {
        result = ipResult;
      } else {
        const userResult = await this.rateLimitService.consume(category, `user:${userId}`);
        result = userResult.allowed
          ? {
              ...userResult,
              remaining: Math.min(ipResult.remaining, userResult.remaining),
              resetInSec: Math.max(ipResult.resetInSec, userResult.resetInSec),
            }
          : userResult;
      }
    } else {
      const subjectKey =
        category === 'auth' || category === 'admin_auth' || !userId
          ? `ip:${ip}`
          : `user:${userId}`;
      result = await this.rateLimitService.consume(category, subjectKey);
    }

    if (typeof reply?.header === 'function') {
      reply.header('X-RateLimit-Limit', String(result.limit));
      reply.header('X-RateLimit-Remaining', String(result.remaining));
    }

    if (!result.allowed) {
      if (typeof reply?.header === 'function') {
        reply.header('Retry-After', String(result.resetInSec));
      }
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please slow down and try again shortly.',
          retryAfterSec: result.resetInSec,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }

  private extractVerifiedUserId(req: any): string | undefined {
    if (!this.jwtService) {
      return undefined;
    }

    let token: string | undefined;
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    } else if (req?.cookies) {
      token = req.cookies.sat || req.cookies.session_token;
    }

    if (!token) {
      return undefined;
    }

    try {
      const payload = this.jwtService.verify<{ sub?: string }>(token);
      return typeof payload?.sub === 'string' && payload.sub.length > 0
        ? payload.sub
        : undefined;
    } catch {
      return undefined;
    }
  }
}
