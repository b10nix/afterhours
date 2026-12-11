export type PlaybackErrorCode =
  | 'TRACK_NOT_FOUND'
  | 'NO_PLAYABLE_SOURCE'
  | 'SOURCE_UNAVAILABLE'
  | 'UNSUPPORTED_AUDIO_FORMAT'
  | 'INVALID_RANGE_REQUEST'
  | 'PLAYBACK_SESSION_INVALID'
  | 'PROVIDER_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'PLAYBACK_REQUEST_INVALID'
  | 'PLAYBACK_REQUEST_SUPERSEDED'
  | 'UNKNOWN_PLAYBACK_ERROR';

export interface NormalizedPlaybackError {
  code: PlaybackErrorCode | string;
  message: string;
  retryable: boolean;
  shouldDisplay: boolean;
  trackId?: string;
  provider?: string;
  requestId?: string;
}

export interface FormatPlaybackErrorContext {
  trackTitle?: string;
  action?: 'play' | 'seek' | 'pause' | 'resume' | 'stream' | 'queue';
}

const RAW_TECHNICAL_PATTERN =
  /^(?:HTTP\s*\d+|Request failed with status code\s*\d+|AxiosError|Bad Request|Internal Server Error|Service Unavailable|Bad Gateway|TypeError:|Error:)/i;

const LEAKY_DETAIL_PATTERN =
  /(?:yt-dlp|Ytdlp|SoundCloudDownloadError|BadRequestException|ServiceUnavailableException|NotFoundException|at\s+\w+\s*\(|SELECT\s+.*FROM|ECONNREFUSED|ENOTFOUND)/i;

function extractRawFields(err: unknown): {
  status?: number;
  code?: string;
  message?: string;
  retryable?: boolean;
  trackId?: string;
  provider?: string;
  requestId?: string;
} {
  if (typeof err === 'string') {
    return { message: err };
  }
  if (!err || typeof err !== 'object') {
    return {};
  }

  const anyErr = err as Record<string, any>;
  const nested =
    anyErr.response?.data?.error ||
    anyErr.data?.error ||
    anyErr.error;

  const status =
    typeof anyErr.statusCode === 'number'
      ? anyErr.statusCode
      : typeof anyErr.status === 'number'
        ? anyErr.status
        : typeof anyErr.response?.status === 'number'
          ? anyErr.response.status
          : undefined;

  const rawMsg =
    (typeof nested?.message === 'string' && nested.message) ||
    (typeof anyErr.response?.data?.message === 'string' && anyErr.response.data.message) ||
    (typeof anyErr.data?.message === 'string' && anyErr.data.message) ||
    (typeof anyErr.message === 'string' && anyErr.message) ||
    undefined;

  const code =
    (typeof nested?.code === 'string' && nested.code) ||
    (typeof anyErr.code === 'string' && anyErr.code) ||
    undefined;

  const retryable =
    typeof nested?.retryable === 'boolean'
      ? nested.retryable
      : typeof anyErr.retryable === 'boolean'
        ? anyErr.retryable
        : undefined;

  const trackId =
    (typeof nested?.trackId === 'string' && nested.trackId) ||
    (typeof anyErr.trackId === 'string' && anyErr.trackId) ||
    undefined;

  const provider =
    (typeof nested?.provider === 'string' && nested.provider) ||
    (typeof anyErr.provider === 'string' && anyErr.provider) ||
    undefined;

  const requestId =
    (typeof nested?.requestId === 'string' && nested.requestId) ||
    (typeof anyErr.requestId === 'string' && anyErr.requestId) ||
    undefined;

  return { status, code, message: rawMsg, retryable, trackId, provider, requestId };
}

function isCleanUserSafeText(msg: string | undefined): boolean {
  if (!msg) return false;
  const trimmed = msg.trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (RAW_TECHNICAL_PATTERN.test(trimmed)) return false;
  if (LEAKY_DETAIL_PATTERN.test(trimmed)) return false;
  if (/https?:\/\/\S+(?:token|sig|cookie|signature|Expires=)/i.test(trimmed)) return false;
  return true;
}

function prefixWithTrack(trackTitle: string | undefined, sentence: string): string {
  const cleanTitle = trackTitle?.trim();
  if (!cleanTitle) return sentence;
  const shortTitle = cleanTitle.length > 48 ? `${cleanTitle.slice(0, 45)}...` : cleanTitle;
  return `Couldn't play "${shortTitle}" — ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
}

/**
 * Converts any backend, HTTP, or runtime playback failure into a concise,
 * human-readable error description. Never exposes raw HTTP status strings,
 * Axios errors, exception names, stack traces, or credentials.
 */
export function formatPlaybackError(
  err: unknown,
  context?: FormatPlaybackErrorContext,
): NormalizedPlaybackError {
  const fields = extractRawFields(err);
  const rawMsg = fields.message?.trim() || '';
  const rawCode = fields.code?.trim() || '';
  const trackTitle = context?.trackTitle;
  const action = context?.action;

  // Normal race when user rapidly switches tracks: never alarm or show an error
  if (
    rawCode === 'PLAYBACK_REQUEST_SUPERSEDED' ||
    /superseded by a newer track/i.test(rawMsg)
  ) {
    return {
      code: 'PLAYBACK_REQUEST_SUPERSEDED',
      message: '',
      retryable: false,
      shouldDisplay: false,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  // Network / offline failures
  if (
    rawCode === 'NETWORK_ERROR' ||
    /failed to fetch|network\s*error|load failed|err_network|network request failed/i.test(rawMsg)
  ) {
    return {
      code: 'NETWORK_ERROR',
      message: prefixWithTrack(trackTitle, 'Connection issue while loading audio. Please try again.'),
      retryable: fields.retryable ?? true,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  // Timeout / Abort
  if (/timeout|timed\s*out|aborted/i.test(rawMsg)) {
    return {
      code: 'NETWORK_ERROR',
      message: prefixWithTrack(trackTitle, 'Loading took too long. Please try again.'),
      retryable: fields.retryable ?? true,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  switch (rawCode) {
    case 'TRACK_NOT_FOUND':
      return {
        code: 'TRACK_NOT_FOUND',
        message: prefixWithTrack(trackTitle, 'This track could not be found.'),
        retryable: false,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'NO_PLAYABLE_SOURCE':
      return {
        code: 'NO_PLAYABLE_SOURCE',
        message: prefixWithTrack(trackTitle, 'No playable full-length audio source is available.'),
        retryable: fields.retryable ?? false,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'UNSUPPORTED_AUDIO_FORMAT':
      return {
        code: 'UNSUPPORTED_AUDIO_FORMAT',
        message: prefixWithTrack(trackTitle, 'This audio format cannot be played in your browser.'),
        retryable: false,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'INVALID_RANGE_REQUEST':
      return {
        code: 'INVALID_RANGE_REQUEST',
        message: 'Could not seek to that position cleanly. Please try again.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'PLAYBACK_SESSION_INVALID':
      return {
        code: 'PLAYBACK_SESSION_INVALID',
        message: 'Your playback session refreshed. Tap Retry to resume listening.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'PROVIDER_UNAVAILABLE':
      return {
        code: 'PROVIDER_UNAVAILABLE',
        message: prefixWithTrack(
          trackTitle,
          'This music source is temporarily unavailable. Please try again shortly.',
        ),
        retryable: fields.retryable ?? true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'SOURCE_UNAVAILABLE':
      return {
        code: 'SOURCE_UNAVAILABLE',
        message: prefixWithTrack(
          trackTitle,
          fields.retryable === false
            ? 'This track is unavailable from the source.'
            : 'Audio source could not be loaded right now. Please try again.',
        ),
        retryable: fields.retryable ?? true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'IMPORT_CAPACITY_EXCEEDED':
      return {
        code: 'IMPORT_CAPACITY_EXCEEDED',
        message:
          rawMsg.trim().length >= 16 && isCleanUserSafeText(rawMsg)
            ? rawMsg
            : 'Too many playlist imports are running right now. Please wait a moment and try again.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'IMPORT_JOB_IN_PROGRESS':
      return {
        code: 'IMPORT_JOB_IN_PROGRESS',
        message: 'This playlist import is already running.',
        retryable: false,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'IMPORT_OWNERSHIP_LOST':
      return {
        code: 'IMPORT_OWNERSHIP_LOST',
        message: 'Your playlist import session was interrupted. Click Retry to resume cleanly.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'REDIS_COORDINATION_UNAVAILABLE':
      return {
        code: 'REDIS_COORDINATION_UNAVAILABLE',
        message: 'Playlist import service is temporarily unavailable. Please try again shortly.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'RATE_LIMITED':
      return {
        code: 'RATE_LIMITED',
        message: 'You are making requests too quickly. Please wait a moment and try again.',
        retryable: true,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
    case 'PLAYBACK_REQUEST_INVALID':
      return {
        code: 'PLAYBACK_REQUEST_INVALID',
        message:
          action === 'seek'
            ? 'Unable to seek to the requested position.'
            : prefixWithTrack(trackTitle, 'Track playback details were incomplete.'),
        retryable: false,
        shouldDisplay: true,
        trackId: fields.trackId,
        provider: fields.provider,
        requestId: fields.requestId,
      };
  }

  // Fallback by HTTP status when code was generic (e.g., BAD_REQUEST / API_ERROR)
  if (fields.status === 401) {
    return {
      code: rawCode || 'UNAUTHORIZED',
      message: 'Please sign in again to continue listening.',
      retryable: false,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (fields.status === 403) {
    return {
      code: rawCode || 'FORBIDDEN',
      message:
        isCleanUserSafeText(rawMsg) && rawMsg.trim().toLowerCase() !== 'forbidden'
          ? rawMsg
          : "You don't have permission to access this resource.",
      retryable: false,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (fields.status === 404) {
    return {
      code: 'TRACK_NOT_FOUND',
      message: prefixWithTrack(trackTitle, 'This track could not be found.'),
      retryable: false,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (fields.status === 416) {
    return {
      code: 'INVALID_RANGE_REQUEST',
      message: 'Could not seek to that position cleanly. Please try again.',
      retryable: true,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (fields.status === 422) {
    return {
      code: 'NO_PLAYABLE_SOURCE',
      message: isCleanUserSafeText(rawMsg)
        ? rawMsg
        : prefixWithTrack(trackTitle, 'No playable audio source is available.'),
      retryable: fields.retryable ?? false,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (fields.status === 429 || fields.status === 502 || fields.status === 503 || fields.status === 504) {
    return {
      code: 'PROVIDER_UNAVAILABLE',
      message: prefixWithTrack(trackTitle, 'Playback service is temporarily busy. Please try again.'),
      retryable: fields.retryable ?? true,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  // Raw HTTP 400 fallback: never surface "HTTP 400" or "Bad Request"
  if (fields.status === 400) {
    const clean = isCleanUserSafeText(rawMsg) ? rawMsg : null;
    return {
      code: rawCode && rawCode !== 'BAD_REQUEST' ? rawCode : 'NO_PLAYABLE_SOURCE',
      message: clean || prefixWithTrack(trackTitle, 'Could not start playback for this track.'),
      retryable: fields.retryable ?? false,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  if (isCleanUserSafeText(rawMsg)) {
    return {
      code: rawCode || 'UNKNOWN_PLAYBACK_ERROR',
      message: rawMsg,
      retryable: fields.retryable ?? true,
      shouldDisplay: true,
      trackId: fields.trackId,
      provider: fields.provider,
      requestId: fields.requestId,
    };
  }

  return {
    code: rawCode || 'UNKNOWN_PLAYBACK_ERROR',
    message:
      action === 'seek'
        ? 'Could not seek right now. Please try again.'
        : prefixWithTrack(trackTitle, 'Unable to play this track right now.'),
    retryable: fields.retryable ?? true,
    shouldDisplay: true,
    trackId: fields.trackId,
    provider: fields.provider,
    requestId: fields.requestId,
  };
}
