import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { formatPlaybackError } from './playback-errors';

const FORBIDDEN_RAW_STRINGS = [
  /HTTP\s*400/i,
  /Bad Request/i,
  /Request failed with status code/i,
  /AxiosError/i,
  /BadRequestException/i,
  /yt-dlp/i,
];

function expectHumanReadable(message: string) {
  expect(message.length).toBeGreaterThan(8);
  for (const re of FORBIDDEN_RAW_STRINGS) {
    expect(message).not.toMatch(re);
  }
}

describe('formatPlaybackError — Human-Readable Playback Errors', () => {
  it('hides superseded track selection errors (shouldDisplay: false)', () => {
    const err = new ApiError(409, 'Playback request superseded', undefined, {
      code: 'PLAYBACK_REQUEST_SUPERSEDED',
      retryable: false,
    });
    const out = formatPlaybackError(err, { trackTitle: 'Midnight City' });
    expect(out.shouldDisplay).toBe(false);
    expect(out.retryable).toBe(false);
  });

  it('maps NO_PLAYABLE_SOURCE, UNSUPPORTED_AUDIO_FORMAT, TRACK_NOT_FOUND, PROVIDER_UNAVAILABLE, NETWORK_ERROR clearly', () => {
    const cases: Array<[ApiError, boolean]> = [
      [
        new ApiError(422, 'Preview only', undefined, {
          code: 'NO_PLAYABLE_SOURCE',
          retryable: false,
          provider: 'deezer',
        }),
        false,
      ],
      [
        new ApiError(422, 'Codec unsupported', undefined, {
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          retryable: false,
        }),
        false,
      ],
      [
        new ApiError(404, 'Not found', undefined, {
          code: 'TRACK_NOT_FOUND',
          retryable: false,
        }),
        false,
      ],
      [
        new ApiError(503, 'Rate limited', undefined, {
          code: 'PROVIDER_UNAVAILABLE',
          retryable: true,
        }),
        true,
      ],
      [
        new ApiError(502, 'Timeout', undefined, {
          code: 'NETWORK_ERROR',
          retryable: true,
        }),
        true,
      ],
    ];

    for (const [err, expectedRetryable] of cases) {
      const formatted = formatPlaybackError(err, { trackTitle: 'Resonance' });
      expect(formatted.shouldDisplay).toBe(true);
      expect(formatted.retryable).toBe(expectedRetryable);
      expect(formatted.message).toContain('Resonance');
      expectHumanReadable(formatted.message);
    }
  });

  it('never leaks raw HTTP 400 / Bad Request / AxiosError / stack strings to users', () => {
    const rawInputs: unknown[] = [
      new ApiError(400, 'HTTP 400 Bad Request'),
      new Error('Request failed with status code 400'),
      new Error('AxiosError: Network Error'),
      { status: 400, message: 'BadRequestException: yt-dlp exited with code 1 at ChildProcess' },
      new TypeError('Failed to fetch'),
    ];

    for (const raw of rawInputs) {
      const formatted = formatPlaybackError(raw, { trackTitle: 'Afterhours' });
      expect(formatted.shouldDisplay).toBe(true);
      expectHumanReadable(formatted.message);
    }
  });

  it('distinguishes HTTP 401 session expiration from HTTP 403 permission denial and handles import capacity/rate-limit codes', () => {
    const unauth = formatPlaybackError(new ApiError(401, 'Unauthorized'));
    expect(unauth.shouldDisplay).toBe(true);
    expect(unauth.retryable).toBe(false);
    expect(unauth.message.toLowerCase()).toContain('sign in');
    expectHumanReadable(unauth.message);

    const forbidden = formatPlaybackError(new ApiError(403, 'Forbidden'));
    expect(forbidden.shouldDisplay).toBe(true);
    expect(forbidden.retryable).toBe(false);
    expect(forbidden.message.toLowerCase()).toContain('permission');
    expect(forbidden.message).not.toEqual(unauth.message);
    expectHumanReadable(forbidden.message);

    const capacity = formatPlaybackError(
      new ApiError(429, 'Too busy', undefined, {
        code: 'IMPORT_CAPACITY_EXCEEDED',
        retryable: true,
      }),
    );
    expect(capacity.shouldDisplay).toBe(true);
    expect(capacity.retryable).toBe(true);
    expectHumanReadable(capacity.message);

    const inProgress = formatPlaybackError(
      new ApiError(409, 'Already running', undefined, {
        code: 'IMPORT_JOB_IN_PROGRESS',
        retryable: false,
      }),
    );
    expect(inProgress.shouldDisplay).toBe(true);
    expect(inProgress.retryable).toBe(false);
    expectHumanReadable(inProgress.message);

    const rateLimited = formatPlaybackError(
      new ApiError(429, 'Rate limited', undefined, {
        code: 'RATE_LIMITED',
        retryable: true,
      }),
    );
    expect(rateLimited.shouldDisplay).toBe(true);
    expect(rateLimited.retryable).toBe(true);
    expectHumanReadable(rateLimited.message);

    const redisUnavailable = formatPlaybackError(
      new ApiError(503, 'Service unavailable', undefined, {
        code: 'REDIS_COORDINATION_UNAVAILABLE',
        retryable: true,
      }),
    );
    expect(redisUnavailable.shouldDisplay).toBe(true);
    expect(redisUnavailable.retryable).toBe(true);
    expectHumanReadable(redisUnavailable.message);

    const ownershipLost = formatPlaybackError(
      new ApiError(409, 'Conflict', undefined, {
        code: 'IMPORT_OWNERSHIP_LOST',
        retryable: true,
      }),
    );
    expect(ownershipLost.shouldDisplay).toBe(true);
    expect(ownershipLost.retryable).toBe(true);
    expectHumanReadable(ownershipLost.message);
  });
});
