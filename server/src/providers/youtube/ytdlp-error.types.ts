/**
 * yt-dlp Error Taxonomy & Classification
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Provides strict categorization of extraction failures to support:
 * - Controlled credential failover (only permitted on session expiration or invalid files)
 * - Strict prohibition of rotation on age gates, region restrictions, bot challenges, or rate limits
 * - Sanitized consumer-facing messages without technical detail leakage
 */

export enum YtdlpErrorCategory {
  NETWORK_TIMEOUT = 'NETWORK_TIMEOUT',
  NETWORK_CONNECTION_FAILED = 'NETWORK_CONNECTION_FAILED',
  YTDLP_UNAVAILABLE = 'YTDLP_UNAVAILABLE',
  PO_TOKEN_PROVIDER_UNAVAILABLE = 'PO_TOKEN_PROVIDER_UNAVAILABLE',
  PO_TOKEN_GENERATION_FAILED = 'PO_TOKEN_GENERATION_FAILED',
  COOKIE_FILE_MISSING = 'COOKIE_FILE_MISSING',
  COOKIE_FILE_INVALID = 'COOKIE_FILE_INVALID',
  COOKIE_SESSION_EXPIRED = 'COOKIE_SESSION_EXPIRED',
  AUTHENTICATION_REQUIRED = 'AUTHENTICATION_REQUIRED',
  CONSENT_REQUIRED = 'CONSENT_REQUIRED',
  CONTENT_UNAVAILABLE = 'CONTENT_UNAVAILABLE',
  AGE_RESTRICTED = 'AGE_RESTRICTED',
  REGION_RESTRICTED = 'REGION_RESTRICTED',
  BOT_VERIFICATION_REQUIRED = 'BOT_VERIFICATION_REQUIRED',
  RATE_LIMITED = 'RATE_LIMITED',
  SOURCE_URL_EXPIRED = 'SOURCE_URL_EXPIRED',
  FORMAT_UNAVAILABLE = 'FORMAT_UNAVAILABLE',
  PROXY_UNAVAILABLE = 'PROXY_UNAVAILABLE',
  UNKNOWN_EXTRACTION_ERROR = 'UNKNOWN_EXTRACTION_ERROR',
}

export class YtdlpClassifiedError extends Error {
  constructor(
    public readonly category: YtdlpErrorCategory,
    public readonly consumerMessage: string,
    public readonly internalDetails?: string,
    public readonly retryable: boolean = false,
  ) {
    super(consumerMessage);
    this.name = 'YtdlpClassifiedError';
  }
}

/**
 * Determines whether cookie failover is allowed for a given error category.
 *
 * STRICT ACCESS RULES:
 * Cookie failover MUST NOT be used to bypass YouTube age restrictions, regional
 * restrictions, bot checks, 403/429 responses, IP restrictions, or other platform enforcement.
 */
export function isCookieFailoverPermitted(category: YtdlpErrorCategory): boolean {
  switch (category) {
    case YtdlpErrorCategory.COOKIE_SESSION_EXPIRED:
    case YtdlpErrorCategory.COOKIE_FILE_INVALID:
    case YtdlpErrorCategory.COOKIE_FILE_MISSING:
      return true;

    case YtdlpErrorCategory.AGE_RESTRICTED:
    case YtdlpErrorCategory.REGION_RESTRICTED:
    case YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED:
    case YtdlpErrorCategory.RATE_LIMITED:
    case YtdlpErrorCategory.CONTENT_UNAVAILABLE:
    case YtdlpErrorCategory.NETWORK_TIMEOUT:
    case YtdlpErrorCategory.NETWORK_CONNECTION_FAILED:
    case YtdlpErrorCategory.PROXY_UNAVAILABLE:
    case YtdlpErrorCategory.PO_TOKEN_PROVIDER_UNAVAILABLE:
    case YtdlpErrorCategory.PO_TOKEN_GENERATION_FAILED:
    case YtdlpErrorCategory.YTDLP_UNAVAILABLE:
    case YtdlpErrorCategory.FORMAT_UNAVAILABLE:
    case YtdlpErrorCategory.SOURCE_URL_EXPIRED:
    case YtdlpErrorCategory.AUTHENTICATION_REQUIRED:
    case YtdlpErrorCategory.CONSENT_REQUIRED:
    case YtdlpErrorCategory.UNKNOWN_EXTRACTION_ERROR:
    default:
      return false;
  }
}

/**
 * Determines whether a single controlled cookie-assisted fallback attempt is permitted
 * after primary PO Token extraction fails.
 *
 * Only clearly identified authentication, consent, or player challenges are eligible.
 * Network errors, rate limits, age/region restrictions, and unavailable content are NOT retried.
 */
export function isCookieFallbackEligible(category: YtdlpErrorCategory): boolean {
  switch (category) {
    case YtdlpErrorCategory.AUTHENTICATION_REQUIRED:
    case YtdlpErrorCategory.CONSENT_REQUIRED:
    case YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED:
      return true;
    default:
      return false;
  }
}

export function classifyYtdlpError(error: unknown, stderr: string = ''): YtdlpClassifiedError {
  if (error instanceof YtdlpClassifiedError) {
    return error;
  }

  const rawMessage = (error instanceof Error ? error.message : String(error)) + ' ' + (stderr || '');
  const lower = rawMessage.toLowerCase();

  // 1. Binary or spawn unavailability
  if (lower.includes('enoent') || lower.includes('yt-dlp: not found') || lower.includes('cannot find') || lower.includes('spawn yt-dlp enoent')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.YTDLP_UNAVAILABLE,
      'Media extraction engine is currently unavailable.',
      'yt-dlp binary was not found or failed to spawn.',
      false,
    );
  }

  // 2. Bot verification / CAPTCHA
  if (
    lower.includes('confirm you’re not a bot') ||
    lower.includes('confirm you\'re not a bot') ||
    lower.includes('sign in to confirm you are not a bot') ||
    lower.includes('captcha') ||
    lower.includes('robot')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED,
      'Content verification challenge required by platform.',
      'Platform requested bot verification / CAPTCHA.',
      false,
    );
  }

  // 3. Age restriction
  if (
    lower.includes('sign in to confirm your age') ||
    lower.includes('age-restricted') ||
    lower.includes('age restricted') ||
    lower.includes('inappropriate for some users')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.AGE_RESTRICTED,
      'This track is age-restricted and cannot be streamed.',
      'Platform reported age restriction on content.',
      false,
    );
  }

  // 4. Region restriction
  if (
    lower.includes('not available in your country') ||
    lower.includes('blocked it in your country') ||
    lower.includes('georestricted') ||
    lower.includes('geo-restricted')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.REGION_RESTRICTED,
      'This track is geographically restricted in the server region.',
      'Platform reported geographical restriction.',
      false,
    );
  }

  // 5. Content unavailable / deleted / private
  if (
    lower.includes('video unavailable') ||
    lower.includes('has been removed') ||
    lower.includes('private video') ||
    lower.includes('deleted video') ||
    lower.includes('this video does not exist')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.CONTENT_UNAVAILABLE,
      'The requested track is private, deleted, or unavailable.',
      'Platform reported video does not exist or has been removed.',
      false,
    );
  }

  // 6. Rate limited
  if (lower.includes('http error 429') || lower.includes('too many requests')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.RATE_LIMITED,
      'Service rate limit reached. Please try again shortly.',
      'HTTP 429 Too Many Requests received from platform.',
      true,
    );
  }

  // 7. Cookie session expired
  if (
    lower.includes('session expired') ||
    lower.includes('cookie expired') ||
    lower.includes('your session has expired') ||
    lower.includes('sign in with your google account')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.COOKIE_SESSION_EXPIRED,
      'Provider authentication session has expired.',
      'Platform indicated session credentials expired.',
      true,
    );
  }

  // 8. Authentication required / Consent challenge
  if (
    lower.includes('before you continue to youtube') ||
    lower.includes('consent.youtube.com') ||
    lower.includes('consent required')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.CONSENT_REQUIRED,
      'This track requires platform consent verification.',
      'Platform returned consent challenge.',
      false,
    );
  }

  if (
    lower.includes('sign in to view this video') ||
    lower.includes('requires login') ||
    lower.includes('login_required')
  ) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.AUTHENTICATION_REQUIRED,
      'This track requires authorization to access.',
      'Platform reported authentication required.',
      false,
    );
  }

  // 9. PO Token errors
  if (lower.includes('bgutil') && (lower.includes('econnrefused') || lower.includes('failed to connect') || lower.includes('connect error'))) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.PO_TOKEN_PROVIDER_UNAVAILABLE,
      'Proof-of-Origin token provider is temporarily unreachable.',
      'Connection to bgutil PO token provider refused or failed.',
      true,
    );
  }
  if (lower.includes('failed to generate po token') || lower.includes('pot generation failed')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.PO_TOKEN_GENERATION_FAILED,
      'Proof-of-Origin token generation failed.',
      'bgutil provider returned error during token generation.',
      true,
    );
  }

  // 10. Proxy unavailable
  if (lower.includes('proxy error') || lower.includes('socks error') || lower.includes('tunnel connection failed')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.PROXY_UNAVAILABLE,
      'Network proxy gateway is unreachable.',
      'Connection to configured proxy failed.',
      true,
    );
  }

  // 11. Network timeout
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('etimedout')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.NETWORK_TIMEOUT,
      'Network request timed out while resolving track.',
      'Subprocess or HTTP request exceeded execution deadline.',
      true,
    );
  }

  // 12. Network connection failure
  if (lower.includes('econnrefused') || lower.includes('econnreset') || lower.includes('enotfound') || lower.includes('connection refused')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.NETWORK_CONNECTION_FAILED,
      'Network connection failed while contacting provider.',
      'Underlying socket error or DNS resolution failure.',
      true,
    );
  }

  // 13. Format unavailable
  if (lower.includes('requested format is not available') || lower.includes('no audio formats found')) {
    return new YtdlpClassifiedError(
      YtdlpErrorCategory.FORMAT_UNAVAILABLE,
      'No compatible audio stream format is available for this track.',
      'yt-dlp could not find requested audio formats.',
      false,
    );
  }

  // Default fallback
  return new YtdlpClassifiedError(
    YtdlpErrorCategory.UNKNOWN_EXTRACTION_ERROR,
    'Failed to resolve media from provider.',
    rawMessage.slice(0, 300),
    false,
  );
}
