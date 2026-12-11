import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { StructuredLogger } from '../logging/logger.service';

@Catch()
@Injectable()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new StructuredLogger();
  private readonly isProduction = process.env.NODE_ENV === 'production';

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    // Extract request ID (from Fastify's native req.id or custom header)
    const requestId =
      (request.headers['x-request-id'] as string) ||
      (request.id as string) ||
      `req_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let errorMessage = 'An unexpected internal error occurred';
    let details: Array<{ field?: string; message: string }> | undefined;
    let retryable: boolean | undefined;
    let trackId: string | undefined;
    let provider: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();

      if (typeof res === 'string') {
        errorMessage = res;
        errorCode = this.mapStatusToErrorCode(status);
      } else if (typeof res === 'object' && res !== null) {
        const resObj = res as Record<string, unknown>;
        errorMessage = (resObj.message as string) || exception.message;
        errorCode =
          (typeof resObj.code === 'string' && resObj.code) ||
          (typeof resObj.error === 'string' && resObj.error) ||
          this.mapStatusToErrorCode(status);
        if (typeof resObj.retryable === 'boolean') {
          retryable = resObj.retryable;
        }
        if (typeof resObj.trackId === 'string' && resObj.trackId) {
          trackId = resObj.trackId;
        }
        if (typeof resObj.provider === 'string' && resObj.provider) {
          provider = resObj.provider;
        }

        // Check if message is an array from class-validator
        if (Array.isArray(resObj.message)) {
          errorCode = 'VALIDATION_ERROR';
          errorMessage = 'Request validation failed';
          details = resObj.message.map((msg: string) => {
            const parts = msg.split(' ');
            return {
              field: parts[0] || undefined,
              message: msg,
            };
          });
        }
      }
    } else if (exception instanceof Error) {
      if (!this.isProduction) {
        errorMessage = exception.message;
      }
    }

    // Structured logging with redaction
    const logContext = `${request.method} ${request.url}`;
    const sanitizedErrorMsg = StructuredLogger.redact(
      exception instanceof Error ? exception.message : String(exception),
    );

    if (status >= 500) {
      this.logger.error(
        `[${requestId}] ${sanitizedErrorMsg}`,
        exception instanceof Error ? exception.stack : undefined,
        logContext,
      );
    } else {
      this.logger.warn(`[${requestId}] Status ${status}: ${sanitizedErrorMsg}`, logContext);
    }

    const errorPayload = {
      success: false,
      error: {
        code: errorCode,
        message: StructuredLogger.redact(errorMessage),
        requestId,
        ...(retryable !== undefined && { retryable }),
        ...(trackId !== undefined && { trackId }),
        ...(provider !== undefined && { provider }),
        ...(details && { details }),
      },
      request_id: requestId,
      timestamp: new Date().toISOString(),
    };

    response.status(status).send(errorPayload);
  }

  private mapStatusToErrorCode(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.UNPROCESSABLE_ENTITY:
        return 'UNPROCESSABLE_ENTITY';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'TOO_MANY_REQUESTS';
      default:
        return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'API_ERROR';
    }
  }
}
