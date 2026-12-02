import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  validateSync,
} from 'class-validator';

export enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

export enum LogLevel {
  Debug = 'debug',
  Info = 'info',
  Warn = 'warn',
  Error = 'error',
}

export class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  @IsNumber()
  @Min(1)
  @Max(65535)
  @IsOptional()
  PORT: number = 3000;

  @IsString()
  @IsOptional()
  HOST: string = '0.0.0.0';

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsString()
  @IsOptional()
  DATA_DIR: string = './data';

  @IsString()
  @IsOptional()
  CACHE_DIR: string = './data/hot-cache';

  @IsString()
  @IsOptional()
  FLAC_DIR: string = './data/flac';

  @IsString()
  @IsOptional()
  TEMP_DIR: string = './data/temp';

  @IsString()
  @IsOptional()
  VAULT_DIR?: string;

  @IsEnum(LogLevel)
  @IsOptional()
  LOG_LEVEL: LogLevel = LogLevel.Info;

  @IsBoolean()
  @IsOptional()
  ENABLE_SWAGGER: boolean = true;

  @IsString()
  @IsOptional()
  CORS_ORIGINS: string = '*';

  // Telegram Authentication (Mini App Bot Token)
  @IsString()
  @IsOptional()
  TELEGRAM_BOT_TOKEN?: string;

  @IsString()
  @IsOptional()
  TELEGRAM_BOT_USERNAME?: string;

  // Telegram Vault MTProto Integration (M6.9A — Dedicated User Session)
  @IsInt()
  @Min(1)
  @IsOptional()
  TELEGRAM_API_ID?: number;

  @IsString()
  @IsOptional()
  TELEGRAM_API_HASH?: string;

  @IsString()
  @Matches(/^-?\d+$/, {
    message: 'TELEGRAM_VAULT_CHAT_ID must be a numeric Telegram chat/channel ID (e.g. -1004414876471)',
  })
  @IsOptional()
  TELEGRAM_VAULT_CHAT_ID?: string;

  @IsString()
  @IsOptional()
  TELEGRAM_VAULT_STRING_SESSION?: string;

  @IsString()
  @IsOptional()
  ADMIN_TELEGRAM_USER_IDS?: string;

  @IsNumber()
  @Min(60)
  @IsOptional()
  AUTH_DATE_MAX_AGE_SEC: number = 86400; // 24 hours per Telegram specification

  @IsNumber()
  @Min(0)
  @IsOptional()
  AUTH_CLOCK_SKEW_SEC: number = 60; // 60s future clock skew tolerance

  // JWT & Session Security
  @IsString()
  @IsOptional()
  JWT_SECRET: string = 'dev_jwt_secret_change_in_production_32chars_min';

  @IsString()
  @IsOptional()
  JWT_EXPIRES_IN: string = '7d';

  @IsNumber()
  @Min(5)
  @Max(3600)
  @IsOptional()
  WS_TICKET_EXPIRES_IN_SEC: number = 60; // 60s single-use WS ticket

  @IsString()
  @IsOptional()
  COOKIE_DOMAIN?: string;

  @IsBoolean()
  @IsOptional()
  COOKIE_SECURE?: boolean;

  // Redis Configuration (M6.3)
  @IsBoolean()
  @IsOptional()
  REDIS_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  REDIS_URL: string = 'redis://localhost:6379';

  // YouTube Provider & PO Token (M6.3)
  @IsBoolean()
  @IsOptional()
  YTDLP_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  YTDLP_PATH: string = 'yt-dlp';

  @IsBoolean()
  @IsOptional()
  YTDLP_PO_TOKEN_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  YTDLP_POT_PROVIDER_URL: string = 'http://localhost:4416';

  // YouTube Burner Cookies
  @IsString()
  @IsOptional()
  YOUTUBE_COOKIES_FILE?: string;

  @IsString()
  @IsOptional()
  YOUTUBE_COOKIES_HOST_DIR?: string;

  // Multiple Cookie Files (M6.3)
  @IsBoolean()
  @IsOptional()
  YTDLP_COOKIES_ENABLED: boolean = false;

  @IsString()
  @IsOptional()
  YTDLP_COOKIE_FILES: string = '';

  @IsBoolean()
  @IsOptional()
  YTDLP_COOKIE_FAILOVER_ENABLED: boolean = true;

  @IsNumber()
  @Min(1)
  @Max(10)
  @IsOptional()
  YTDLP_COOKIE_MAX_ATTEMPTS: number = 2;

  // Optional Proxy (M6.3)
  @IsString()
  @IsOptional()
  YTDLP_PROXY: string = '';

  // Redis Cache TTLs in Seconds (M6.3)
  @IsNumber()
  @Min(10)
  @IsOptional()
  YTDLP_SEARCH_CACHE_TTL_SEC: number = 300;

  @IsNumber()
  @Min(10)
  @IsOptional()
  YTDLP_METADATA_CACHE_TTL_SEC: number = 900;

  @IsNumber()
  @Min(10)
  @Max(3600)
  @IsOptional()
  YTDLP_RESOLVED_URL_TTL_MAX_SEC: number = 120;

  // Popular Track Prefetch (M6.3)
  @IsBoolean()
  @IsOptional()
  YTDLP_PREFETCH_ENABLED: boolean = false;

  @IsNumber()
  @Min(1)
  @Max(10)
  @IsOptional()
  YTDLP_PREFETCH_MAX_CONCURRENT: number = 1;

  // Cloudflare R2 Storage (M6.9B-2 - Optional when storage targets are local_disk)
  @IsString()
  @IsOptional()
  R2_ACCOUNT_ID?: string;

  @IsString()
  @IsOptional()
  R2_ACCESS_KEY_ID?: string;

  @IsString()
  @IsOptional()
  R2_SECRET_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  R2_ENDPOINT?: string;

  @IsString()
  @IsOptional()
  R2_REGION: string = 'auto';

  @IsString()
  @IsOptional()
  R2_VAULT_BUCKET: string = 'afterhours-vault';

  @IsString()
  @IsOptional()
  R2_HOT_CACHE_BUCKET: string = 'afterhours-hot-cache';

  @IsNumber()
  @Min(60)
  @Max(86400)
  @IsOptional()
  R2_SIGNED_URL_TTL_SEC: number = 900;

  @IsNumber()
  @Min(1000)
  @Max(60000)
  @IsOptional()
  R2_REQUEST_TIMEOUT_MS: number = 5000;

  // SoundCloud Provider (M6.9B-4)
  @IsBoolean()
  @IsOptional()
  SOUNDCLOUD_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  SOUNDCLOUD_COOKIES_FILE: string = '/run/secrets/sc_cookies.txt';

  @IsNumber()
  @Min(2000)
  @Max(60000)
  @IsOptional()
  SOUNDCLOUD_SEARCH_TIMEOUT_MS: number = 12000;

  @IsNumber()
  @Min(2000)
  @Max(60000)
  @IsOptional()
  SOUNDCLOUD_RESOLVE_TIMEOUT_MS: number = 15000;

  @IsNumber()
  @Min(1)
  @Max(10)
  @IsOptional()
  SOUNDCLOUD_MAX_CONCURRENT: number = 2;

  @IsNumber()
  @Min(30)
  @Max(3600)
  @IsOptional()
  SOUNDCLOUD_SEARCH_CACHE_TTL_SEC: number = 300;
}

export function validateEnvironment(config: Record<string, unknown>): EnvironmentVariables {
  // Transform string booleans and numbers
  const transformedConfig: Record<string, unknown> = { ...config };

  if (typeof transformedConfig.PORT === 'string') {
    transformedConfig.PORT = parseInt(transformedConfig.PORT, 10);
  }

  if (typeof transformedConfig.ENABLE_SWAGGER === 'string') {
    transformedConfig.ENABLE_SWAGGER = transformedConfig.ENABLE_SWAGGER === 'true';
  } else if (transformedConfig.ENABLE_SWAGGER === undefined) {
    transformedConfig.ENABLE_SWAGGER = transformedConfig.NODE_ENV !== Environment.Production;
  }

  if (typeof transformedConfig.AUTH_DATE_MAX_AGE_SEC === 'string') {
    transformedConfig.AUTH_DATE_MAX_AGE_SEC = parseInt(transformedConfig.AUTH_DATE_MAX_AGE_SEC, 10);
  }

  if (typeof transformedConfig.AUTH_CLOCK_SKEW_SEC === 'string') {
    transformedConfig.AUTH_CLOCK_SKEW_SEC = parseInt(transformedConfig.AUTH_CLOCK_SKEW_SEC, 10);
  }

  if (typeof transformedConfig.WS_TICKET_EXPIRES_IN_SEC === 'string') {
    transformedConfig.WS_TICKET_EXPIRES_IN_SEC = parseInt(transformedConfig.WS_TICKET_EXPIRES_IN_SEC, 10);
  }

  if (typeof transformedConfig.COOKIE_SECURE === 'string') {
    transformedConfig.COOKIE_SECURE = transformedConfig.COOKIE_SECURE === 'true';
  }

  // M6.3 transformations
  if (typeof transformedConfig.REDIS_ENABLED === 'string') {
    transformedConfig.REDIS_ENABLED = transformedConfig.REDIS_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_ENABLED === 'string') {
    transformedConfig.YTDLP_ENABLED = transformedConfig.YTDLP_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_PO_TOKEN_ENABLED === 'string') {
    transformedConfig.YTDLP_PO_TOKEN_ENABLED = transformedConfig.YTDLP_PO_TOKEN_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_COOKIES_ENABLED === 'string') {
    transformedConfig.YTDLP_COOKIES_ENABLED = transformedConfig.YTDLP_COOKIES_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_COOKIE_FAILOVER_ENABLED === 'string') {
    transformedConfig.YTDLP_COOKIE_FAILOVER_ENABLED = transformedConfig.YTDLP_COOKIE_FAILOVER_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_COOKIE_MAX_ATTEMPTS === 'string') {
    transformedConfig.YTDLP_COOKIE_MAX_ATTEMPTS = parseInt(transformedConfig.YTDLP_COOKIE_MAX_ATTEMPTS, 10);
  }
  if (typeof transformedConfig.YTDLP_SEARCH_CACHE_TTL_SEC === 'string') {
    transformedConfig.YTDLP_SEARCH_CACHE_TTL_SEC = parseInt(transformedConfig.YTDLP_SEARCH_CACHE_TTL_SEC, 10);
  }
  if (typeof transformedConfig.YTDLP_METADATA_CACHE_TTL_SEC === 'string') {
    transformedConfig.YTDLP_METADATA_CACHE_TTL_SEC = parseInt(transformedConfig.YTDLP_METADATA_CACHE_TTL_SEC, 10);
  }
  if (typeof transformedConfig.YTDLP_RESOLVED_URL_TTL_MAX_SEC === 'string') {
    transformedConfig.YTDLP_RESOLVED_URL_TTL_MAX_SEC = parseInt(transformedConfig.YTDLP_RESOLVED_URL_TTL_MAX_SEC, 10);
  }
  if (typeof transformedConfig.YTDLP_PREFETCH_ENABLED === 'string') {
    transformedConfig.YTDLP_PREFETCH_ENABLED = transformedConfig.YTDLP_PREFETCH_ENABLED === 'true';
  }
  if (typeof transformedConfig.YTDLP_PREFETCH_MAX_CONCURRENT === 'string') {
    transformedConfig.YTDLP_PREFETCH_MAX_CONCURRENT = parseInt(transformedConfig.YTDLP_PREFETCH_MAX_CONCURRENT, 10);
  }

  // Telegram Vault MTProto env normalization (empty strings treated as unset)
  if (typeof transformedConfig.TELEGRAM_API_ID === 'string') {
    const trimmedApiId = transformedConfig.TELEGRAM_API_ID.trim();
    if (!trimmedApiId) {
      delete transformedConfig.TELEGRAM_API_ID;
    } else {
      const parsedApiId = Number(trimmedApiId);
      transformedConfig.TELEGRAM_API_ID = Number.isInteger(parsedApiId) ? parsedApiId : NaN;
    }
  } else if (transformedConfig.TELEGRAM_API_ID === undefined || transformedConfig.TELEGRAM_API_ID === null) {
    delete transformedConfig.TELEGRAM_API_ID;
  }

  for (const key of [
    'TELEGRAM_API_HASH',
    'TELEGRAM_VAULT_CHAT_ID',
    'TELEGRAM_VAULT_STRING_SESSION',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_ENDPOINT',
    'R2_REGION',
    'R2_VAULT_BUCKET',
    'R2_HOT_CACHE_BUCKET',
  ] as const) {
    const raw = transformedConfig[key];
    if (typeof raw === 'string') {
      const cleaned = raw.trim().replace(/^['"]+|['"]+$/g, '');
      if (!cleaned) {
        delete transformedConfig[key];
      } else {
        transformedConfig[key] = cleaned;
      }
    } else if (raw === undefined || raw === null) {
      delete transformedConfig[key];
    }
  }

  for (const numKey of ['R2_SIGNED_URL_TTL_SEC', 'R2_REQUEST_TIMEOUT_MS'] as const) {
    const rawNum = transformedConfig[numKey];
    if (typeof rawNum === 'string') {
      const trimmed = rawNum.trim();
      if (!trimmed) {
        delete transformedConfig[numKey];
      } else {
        transformedConfig[numKey] = parseInt(trimmed, 10);
      }
    }
  }

  const validatedConfig = plainToInstance(EnvironmentVariables, transformedConfig, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
    whitelist: true,
  });

  if (errors.length > 0) {
    const errorMessages = errors.map((err) => {
      const constraints = err.constraints ? Object.values(err.constraints).join(', ') : 'unknown validation error';
      return `${err.property}: ${constraints}`;
    });
    throw new Error(`Environment configuration validation failed:\n  ${errorMessages.join('\n  ')}`);
  }

  return validatedConfig;
}
