import { Injectable, LoggerService, LogLevel } from '@nestjs/common';

export interface LogEntry {
  level: string;
  message: string;
  context?: string;
  timestamp: string;
  request_id?: string;
  error?: {
    name?: string;
    message?: string;
    stack?: string;
  };
  metadata?: Record<string, unknown>;
}

@Injectable()
export class StructuredLogger implements LoggerService {
  private static readonly SENSITIVE_PATTERNS: RegExp[] = [
    // Bot tokens (e.g. 123456789:ABCdefGHIjklMNOpqrsTUVwxyz)
    /\b\d{8,10}:[a-zA-Z0-9_-]{35,}\b/g,
    // JWT tokens (Bearer eyJ...)
    /Bearer\s+[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+/gi,
    /eyJ[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+/g,
    // Passwords & secrets in URLs (postgres://user:password@...)
    /(postgres|postgresql):\/\/([^:]+):([^@]+)@/gi,
    // Headers & cookies
    /(authorization|cookie|set-cookie|password|secret|token|api_key|hash|initData)=([^&;\s]+)/gi,
    // JSON keys containing sensitive terms
    /"(password|secret|token|initData|bot_token|hash|auth_secret)":\s*"[^"]*"/gi,
  ];

  private readonly isProduction = process.env.NODE_ENV === 'production';

  log(message: unknown, context?: string): void {
    this.print('info', message, context);
  }

  error(message: unknown, trace?: string, context?: string): void {
    this.print('error', message, context, trace);
  }

  warn(message: unknown, context?: string): void {
    this.print('warn', message, context);
  }

  debug(message: unknown, context?: string): void {
    if (!this.isProduction) {
      this.print('debug', message, context);
    }
  }

  verbose(message: unknown, context?: string): void {
    if (!this.isProduction) {
      this.print('verbose', message, context);
    }
  }

  public static redact(input: string): string {
    if (!input || typeof input !== 'string') return input;
    let sanitized = input;

    // Redact postgres URLs
    sanitized = sanitized.replace(/(postgres|postgresql):\/\/([^:]+):([^@]+)@/gi, '$1://$2:[REDACTED]@');

    // Redact Bot tokens
    sanitized = sanitized.replace(/\b\d{8,10}:[a-zA-Z0-9_-]{35,}\b/g, '[BOT_TOKEN_REDACTED]');

    // Redact JWTs
    sanitized = sanitized.replace(/Bearer\s+[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+/gi, 'Bearer [JWT_REDACTED]');
    sanitized = sanitized.replace(/eyJ[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+/g, '[JWT_REDACTED]');

    // Redact sensitive query / form params
    sanitized = sanitized.replace(/(authorization|cookie|set-cookie|password|secret|token|api_key|hash|initData)=([^&;\s]+)/gi, '$1=[REDACTED]');

    // Redact sensitive JSON keys
    sanitized = sanitized.replace(/"(password|secret|token|initData|bot_token|hash|auth_secret)":\s*"[^"]*"/gi, '"$1":"[REDACTED]"');

    return sanitized;
  }

  private print(level: string, message: unknown, context?: string, trace?: string): void {
    const rawMessage = typeof message === 'string' ? message : JSON.stringify(message);
    const sanitizedMessage = StructuredLogger.redact(rawMessage);

    const entry: LogEntry = {
      level,
      message: sanitizedMessage,
      context: context || 'Application',
      timestamp: new Date().toISOString(),
    };

    if (trace && !this.isProduction) {
      entry.error = { stack: StructuredLogger.redact(trace) };
    }

    const output = JSON.stringify(entry);
    if (level === 'error') {
      process.stderr.write(output + '\n');
    } else {
      process.stdout.write(output + '\n');
    }
  }
}
