import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { StructuredLogger } from '../logging/logger.service';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new StructuredLogger();

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = context.switchToHttp();
    const req = ctx.getRequest<FastifyRequest>();
    const res = ctx.getResponse<FastifyReply>();

    const requestId =
      (req.headers['x-request-id'] as string) ||
      (req.id as string) ||
      `req_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    // Set request ID header on response
    res.header('X-Request-ID', requestId);

    const startTime = Date.now();
    const method = req.method;
    const url = StructuredLogger.redact(req.url);

    return next.handle().pipe(
      tap({
        next: () => {
          const duration = Date.now() - startTime;
          const statusCode = res.statusCode;
          this.logger.log(
            `[${requestId}] ${method} ${url} -> ${statusCode} (${duration}ms)`,
            'HTTP',
          );
        },
        error: () => {
          const duration = Date.now() - startTime;
          this.logger.warn(
            `[${requestId}] ${method} ${url} -> Exception (${duration}ms)`,
            'HTTP',
          );
        },
      }),
    );
  }
}
