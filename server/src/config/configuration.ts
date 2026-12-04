import * as path from 'path';

export interface AppConfig {
  env: string;
  isProduction: boolean;
  isDevelopment: boolean;
  isTest: boolean;
  server: {
    port: number;
    host: string;
    corsOrigins: string[];
    enableSwagger: boolean;
  };
  database: {
    url: string;
  };
  storage: {
    dataDir: string;
    cacheDir: string;
    flacDir: string;
    tempDir: string;
    vaultDir: string;
  };
  logging: {
    level: string;
  };
  auth: {
    telegramBotToken?: string;
    telegramBotUsername?: string;
    adminTelegramUserIds: string[];
    authDateMaxAgeSec: number;
    authClockSkewSec: number;
    jwtSecret: string;
    jwtExpiresIn: string;
    wsTicketExpiresInSec: number;
    cookieDomain?: string;
    cookieSecure: boolean;
  };
  telegramVault: {
    apiId?: number;
    apiHash?: string;
    chatId?: string;
    stringSession?: string;
    isConfigured: boolean;
  };
  redis: {
    enabled: boolean;
    url: string;
  };
  ytdlp: {
    path: string;
  };
  youtube: {
    enabled: boolean;
    ytdlpPath: string;
    poTokenEnabled: boolean;
    potProviderUrl: string;
    cookiesEnabled: boolean;
    cookieFiles: string[];
    cookieFailoverEnabled: boolean;
    cookieMaxAttempts: number;
    proxy: string;
    searchCacheTtlSec: number;
    metadataCacheTtlSec: number;
    resolvedUrlTtlMaxSec: number;
    prefetchEnabled: boolean;
    prefetchMaxConcurrent: number;
  };
  lastfm: {
    apiKey?: string;
    userAgent: string;
    isConfigured: boolean;
    publicUseApproved: boolean;
  };
  r2: {
    accountId?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    endpoint?: string;
    region: string;
    vaultBucket: string;
    hotCacheBucket: string;
    signedUrlTtlSec: number;
    requestTimeoutMs: number;
    isConfigured: boolean;
    isVaultConfigured: boolean;
    isHotCacheConfigured: boolean;
  };
  soundcloud: {
    enabled: boolean;
    cookiesFile: string;
    searchTimeoutMs: number;
    resolveTimeoutMs: number;
    maxConcurrent: number;
    searchCacheTtlSec: number;
  };
}

export default (): AppConfig => {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const dataRoot = path.resolve(process.env.DATA_DIR || './data');

  const corsOriginsRaw = process.env.CORS_ORIGINS || '*';
  const corsOrigins = corsOriginsRaw === '*' ? ['*'] : corsOriginsRaw.split(',').map((o) => o.trim());

  return {
    env: nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    isTest: nodeEnv === 'test',
    server: {
      port: parseInt(process.env.PORT || '3000', 10),
      host: process.env.HOST || '0.0.0.0',
      corsOrigins,
      enableSwagger: process.env.ENABLE_SWAGGER === 'true' || (process.env.ENABLE_SWAGGER === undefined && nodeEnv !== 'production'),
    },
    database: {
      url: process.env.DATABASE_URL || 'postgresql://afterhours:change_me@localhost:5432/afterhours_v2',
    },
    storage: {
      dataDir: dataRoot,
      cacheDir: path.resolve(process.env.CACHE_DIR || path.join(dataRoot, 'hot-cache')),
      flacDir: path.resolve(process.env.FLAC_DIR || path.join(dataRoot, 'flac')),
      tempDir: path.resolve(process.env.TEMP_DIR || path.join(dataRoot, 'temp')),
      vaultDir: path.resolve(process.env.VAULT_DIR || path.join(dataRoot, 'vault')),
    },
    logging: {
      level: process.env.LOG_LEVEL || 'info',
    },
    auth: {
      telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
      telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME?.trim() || undefined,
      adminTelegramUserIds: Array.from(
        new Set(
          (process.env.ADMIN_TELEGRAM_USER_IDS || '')
            .split(',')
            .map((id) => id.trim())
            .filter((id) => /^\d+$/.test(id)),
        ),
      ),
      authDateMaxAgeSec: parseInt(process.env.AUTH_DATE_MAX_AGE_SEC || '86400', 10),
      authClockSkewSec: parseInt(process.env.AUTH_CLOCK_SKEW_SEC || '60', 10),
      jwtSecret: process.env.JWT_SECRET || 'dev_jwt_secret_change_in_production_32chars_min',
      jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
      wsTicketExpiresInSec: parseInt(process.env.WS_TICKET_EXPIRES_IN_SEC || '60', 10),
      cookieDomain: process.env.COOKIE_DOMAIN,
      cookieSecure: process.env.COOKIE_SECURE === 'true' || (process.env.COOKIE_SECURE === undefined && nodeEnv === 'production'),
    },
    telegramVault: (() => {
      const apiIdRaw = process.env.TELEGRAM_API_ID?.trim();
      const parsedApiId = apiIdRaw ? parseInt(apiIdRaw, 10) : NaN;
      const apiId = Number.isInteger(parsedApiId) && parsedApiId > 0 ? parsedApiId : undefined;

      const apiHashRaw = process.env.TELEGRAM_API_HASH?.trim().replace(/^['"]+|['"]+$/g, '');
      const apiHash = apiHashRaw && !apiHashRaw.startsWith('placeholder') ? apiHashRaw : undefined;

      const chatIdRaw = process.env.TELEGRAM_VAULT_CHAT_ID?.trim().replace(/^['"]+|['"]+$/g, '');
      const chatId = chatIdRaw && /^-?\d+$/.test(chatIdRaw) ? chatIdRaw : undefined;

      // Dedicated V2 User MTProto session only — never fall back to V1's TELEGRAM_STRING_SESSION
      const sessionRaw = process.env.TELEGRAM_VAULT_STRING_SESSION?.trim().replace(/^['"]+|['"]+$/g, '');
      const stringSession = sessionRaw && !sessionRaw.startsWith('placeholder') ? sessionRaw : undefined;

      return {
        apiId,
        apiHash,
        chatId,
        stringSession,
        isConfigured: Boolean(apiId && apiHash && chatId && stringSession),
      };
    })(),
    redis: {
      enabled: process.env.REDIS_ENABLED === 'true' || process.env.REDIS_ENABLED === undefined,
      url: process.env.REDIS_URL || 'redis://localhost:6379',
    },
    ytdlp: {
      path: process.env.YTDLP_PATH || 'yt-dlp',
    },
    youtube: {
      enabled: process.env.YTDLP_ENABLED === 'true' || process.env.YTDLP_ENABLED === undefined,
      ytdlpPath: process.env.YTDLP_PATH || 'yt-dlp',
      poTokenEnabled: process.env.YTDLP_PO_TOKEN_ENABLED === 'true' || process.env.YTDLP_PO_TOKEN_ENABLED === undefined,
      potProviderUrl: process.env.YTDLP_POT_PROVIDER_URL || 'http://localhost:4416',
      cookiesEnabled:
        process.env.YTDLP_COOKIES_ENABLED === 'true' ||
        (process.env.YTDLP_COOKIES_ENABLED !== 'false' && Boolean(process.env.YOUTUBE_COOKIES_FILE?.trim())),
      cookieFiles: (() => {
        const singleFile = process.env.YOUTUBE_COOKIES_FILE?.trim();
        const legacyFiles = (process.env.YTDLP_COOKIE_FILES || '')
          .split(',')
          .map((f) => f.trim())
          .filter(Boolean);
        if (singleFile) {
          return [singleFile, ...legacyFiles.filter((f) => f !== singleFile)];
        }
        return legacyFiles;
      })(),
      cookieFailoverEnabled: process.env.YTDLP_COOKIE_FAILOVER_ENABLED === 'true' || process.env.YTDLP_COOKIE_FAILOVER_ENABLED === undefined,
      cookieMaxAttempts: parseInt(process.env.YTDLP_COOKIE_MAX_ATTEMPTS || '2', 10),
      proxy: process.env.YTDLP_PROXY || '',
      searchCacheTtlSec: parseInt(process.env.YTDLP_SEARCH_CACHE_TTL_SEC || '300', 10),
      metadataCacheTtlSec: parseInt(process.env.YTDLP_METADATA_CACHE_TTL_SEC || '900', 10),
      resolvedUrlTtlMaxSec: parseInt(process.env.YTDLP_RESOLVED_URL_TTL_MAX_SEC || '120', 10),
      prefetchEnabled: process.env.YTDLP_PREFETCH_ENABLED === 'true',
      prefetchMaxConcurrent: parseInt(process.env.YTDLP_PREFETCH_MAX_CONCURRENT || '1', 10),
    },
    lastfm: (() => {
      const rawKey = process.env.LASTFM_API_KEY?.trim().replace(/^['"]+|['"]+$/g, '');
      const apiKey = rawKey && !rawKey.startsWith('placeholder') ? rawKey : undefined;
      return {
        apiKey,
        userAgent: process.env.LASTFM_USER_AGENT?.trim() || 'Afterhours/2.0 (server-discovery)',
        isConfigured: Boolean(apiKey),
        publicUseApproved: process.env.LASTFM_PUBLIC_USE_APPROVED === 'true',
      };
    })(),
    r2: (() => {
      const clean = (val?: string) => {
        const trimmed = val?.trim().replace(/^['"]+|['"]+$/g, '');
        return trimmed && !trimmed.startsWith('placeholder') ? trimmed : undefined;
      };
      const accountId = clean(process.env.R2_ACCOUNT_ID);
      const accessKeyId = clean(process.env.R2_ACCESS_KEY_ID);
      const secretAccessKey = clean(process.env.R2_SECRET_ACCESS_KEY);
      const explicitEndpoint = clean(process.env.R2_ENDPOINT);
      const endpoint =
        explicitEndpoint ||
        (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined);
      const region = clean(process.env.R2_REGION) || 'auto';
      const vaultBucket = clean(process.env.R2_VAULT_BUCKET) || 'afterhours-vault';
      const hotCacheBucket = clean(process.env.R2_HOT_CACHE_BUCKET) || 'afterhours-hot-cache';
      const signedUrlTtlSec = Math.max(
        60,
        parseInt(process.env.R2_SIGNED_URL_TTL_SEC || '900', 10) || 900,
      );
      const requestTimeoutMs = Math.max(
        1000,
        parseInt(process.env.R2_REQUEST_TIMEOUT_MS || '5000', 10) || 5000,
      );
      const isConfigured = Boolean(accessKeyId && secretAccessKey && endpoint);

      return {
        accountId,
        accessKeyId,
        secretAccessKey,
        endpoint,
        region,
        vaultBucket,
        hotCacheBucket,
        signedUrlTtlSec,
        requestTimeoutMs,
        isConfigured,
        isVaultConfigured: Boolean(isConfigured && vaultBucket),
        isHotCacheConfigured: Boolean(isConfigured && hotCacheBucket),
      };
    })(),
    soundcloud: {
      enabled:
        process.env.SOUNDCLOUD_ENABLED === 'true' ||
        process.env.SOUNDCLOUD_ENABLED === undefined,
      cookiesFile:
        process.env.SOUNDCLOUD_COOKIES_FILE?.trim() || '/run/secrets/sc_cookies.txt',
      searchTimeoutMs: Math.max(
        2000,
        parseInt(process.env.SOUNDCLOUD_SEARCH_TIMEOUT_MS || '12000', 10) || 12000,
      ),
      resolveTimeoutMs: Math.max(
        2000,
        parseInt(process.env.SOUNDCLOUD_RESOLVE_TIMEOUT_MS || '15000', 10) || 15000,
      ),
      maxConcurrent: Math.max(
        1,
        parseInt(process.env.SOUNDCLOUD_MAX_CONCURRENT || '2', 10) || 2,
      ),
      searchCacheTtlSec: Math.max(
        30,
        parseInt(process.env.SOUNDCLOUD_SEARCH_CACHE_TTL_SEC || '300', 10) || 300,
      ),
    },
  };
};
