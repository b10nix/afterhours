import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  YtdlpClassifiedError,
  YtdlpErrorCategory,
} from '../providers/youtube/ytdlp-error.types';
import {
  SoundCloudDownloadError,
  SoundCloudPreviewOnlyError,
  SoundCloudRateLimitError,
} from '../providers/adapters/soundcloud.provider';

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

export interface PlaybackErrorPayload {
  code: PlaybackErrorCode;
  message: string;
  retryable: boolean;
  trackId?: string;
  provider?: string;
}

export function createPlaybackHttpException(
  status: HttpStatus,
  payload: PlaybackErrorPayload,
): HttpException {
  const body: PlaybackErrorPayload = {
    code: payload.code,
    message: payload.message,
    retryable: payload.retryable,
    ...(payload.trackId ? { trackId: payload.trackId } : {}),
    ...(payload.provider ? { provider: payload.provider } : {}),
  };

  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return new BadRequestException(body);
    case HttpStatus.FORBIDDEN:
      return new ForbiddenException(body);
    case HttpStatus.NOT_FOUND:
      return new NotFoundException(body);
    case HttpStatus.CONFLICT:
      return new ConflictException(body);
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return new UnprocessableEntityException(body);
    case HttpStatus.BAD_GATEWAY:
      return new BadGatewayException(body);
    case HttpStatus.SERVICE_UNAVAILABLE:
      return new ServiceUnavailableException(body);
    default:
      return new HttpException(body, status);
  }
}

/**
 * Classifies upstream extraction, provider, download, or network errors into a
 * semantically accurate HTTP status + structured PlaybackErrorPayload.
 */
export function classifyUpstreamPlaybackError(
  err: unknown,
  context?: { trackId?: string; provider?: string; fallbackMessage?: string },
): HttpException {
  if (err instanceof HttpException) {
    return err;
  }

  const trackId = context?.trackId;
  const provider = context?.provider;

  if (err instanceof SoundCloudPreviewOnlyError) {
    return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
      code: 'NO_PLAYABLE_SOURCE',
      message: 'This track only offers a preview snippet and has no full-length playable source.',
      retryable: false,
      trackId,
      provider: provider ?? 'soundcloud',
    });
  }

  if (err instanceof SoundCloudRateLimitError) {
    return createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Music source is temporarily rate-limited. Please try again shortly.',
      retryable: true,
      trackId,
      provider: provider ?? 'soundcloud',
    });
  }

  if (err instanceof SoundCloudDownloadError) {
    switch (err.code) {
      case 'invalid_container':
        return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message: 'This track is in an unsupported audio format for direct playback.',
          retryable: false,
          trackId,
          provider: provider ?? 'soundcloud',
        });
      case 'size_exceeded':
        return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'NO_PLAYABLE_SOURCE',
          message: 'Audio file exceeds maximum supported playback size.',
          retryable: false,
          trackId,
          provider: provider ?? 'soundcloud',
        });
      case 'expired_url':
      case 'http_error':
      case 'hls_remux_failed':
        return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'SOURCE_UNAVAILABLE',
          message: 'Audio source could not be downloaded from provider. Please try again.',
          retryable: true,
          trackId,
          provider: provider ?? 'soundcloud',
        });
      case 'timeout':
        return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'NETWORK_ERROR',
          message: 'Timed out while loading audio from provider. Please try again.',
          retryable: true,
          trackId,
          provider: provider ?? 'soundcloud',
        });
      case 'invalid_url':
      default:
        return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'NO_PLAYABLE_SOURCE',
          message: 'No valid full-length stream URL is available for this track.',
          retryable: false,
          trackId,
          provider: provider ?? 'soundcloud',
        });
    }
  }

  if (err instanceof YtdlpClassifiedError) {
    switch (err.category) {
      case YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED:
      case YtdlpErrorCategory.RATE_LIMITED:
      case YtdlpErrorCategory.YTDLP_UNAVAILABLE:
      case YtdlpErrorCategory.PO_TOKEN_PROVIDER_UNAVAILABLE:
      case YtdlpErrorCategory.PO_TOKEN_GENERATION_FAILED:
      case YtdlpErrorCategory.COOKIE_FILE_MISSING:
      case YtdlpErrorCategory.COOKIE_FILE_INVALID:
      case YtdlpErrorCategory.COOKIE_SESSION_EXPIRED:
      case YtdlpErrorCategory.AUTHENTICATION_REQUIRED:
      case YtdlpErrorCategory.CONSENT_REQUIRED:
      case YtdlpErrorCategory.PROXY_UNAVAILABLE:
        return createPlaybackHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
          code: 'PROVIDER_UNAVAILABLE',
          message:
            err.consumerMessage ||
            'Audio provider is temporarily unavailable. Please try again shortly.',
          retryable: true,
          trackId,
          provider,
        });

      case YtdlpErrorCategory.NETWORK_TIMEOUT:
      case YtdlpErrorCategory.NETWORK_CONNECTION_FAILED:
        return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'NETWORK_ERROR',
          message:
            err.consumerMessage ||
            'Connection to audio provider timed out. Please try again.',
          retryable: true,
          trackId,
          provider,
        });

      case YtdlpErrorCategory.CONTENT_UNAVAILABLE:
      case YtdlpErrorCategory.AGE_RESTRICTED:
      case YtdlpErrorCategory.REGION_RESTRICTED:
        return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'SOURCE_UNAVAILABLE',
          message:
            err.consumerMessage ||
            'This track is unavailable or restricted on the provider.',
          retryable: false,
          trackId,
          provider,
        });

      case YtdlpErrorCategory.FORMAT_UNAVAILABLE:
        return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          message:
            err.consumerMessage ||
            'No compatible audio format is available for this track.',
          retryable: false,
          trackId,
          provider,
        });

      case YtdlpErrorCategory.SOURCE_URL_EXPIRED:
      case YtdlpErrorCategory.UNKNOWN_EXTRACTION_ERROR:
      default:
        return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
          code: 'SOURCE_UNAVAILABLE',
          message:
            err.consumerMessage ||
            'Unable to retrieve audio from provider. Please try again.',
          retryable: true,
          trackId,
          provider,
        });
    }
  }

  const rawMsg = err instanceof Error ? err.message : String(err || '');
  if (/preview[- ]?only/i.test(rawMsg)) {
    return createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
      code: 'NO_PLAYABLE_SOURCE',
      message: 'This track is preview-only and has no full-length playable source.',
      retryable: false,
      trackId,
      provider,
    });
  }
  if (/(timeout|timed\s*out|econnreset|econnrefused|enotfound|network|abort)/i.test(rawMsg)) {
    return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
      code: 'NETWORK_ERROR',
      message: 'Network interruption while loading track audio. Please try again.',
      retryable: true,
      trackId,
      provider,
    });
  }

  return createPlaybackHttpException(HttpStatus.BAD_GATEWAY, {
    code: 'SOURCE_UNAVAILABLE',
    message:
      context?.fallbackMessage ||
      'Unable to prepare this track for playback right now. Please try again.',
    retryable: true,
    trackId,
    provider,
  });
}
