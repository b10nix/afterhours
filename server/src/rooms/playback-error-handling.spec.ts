import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { GlobalExceptionFilter } from '../common/filters/http-exception.filter';
import {
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
} from '../database/entities';
import {
  SoundCloudDownloadError,
  SoundCloudPreviewOnlyError,
  SoundCloudRateLimitError,
} from '../providers/adapters/soundcloud.provider';
import {
  YtdlpClassifiedError,
  YtdlpErrorCategory,
} from '../providers/youtube/ytdlp-error.types';
import {
  classifyUpstreamPlaybackError,
  createPlaybackHttpException,
} from './playback-error.util';
import { PersonalPlaybackService } from './services/personal-playback.service';
import { RoomsPlaybackService } from './services/rooms-playback.service';

describe('Playback HTTP 400 Remediation & Structured Error Handling', () => {
  describe('classifyUpstreamPlaybackError & GlobalExceptionFilter', () => {
    it('maps SoundCloudPreviewOnlyError to 422 NO_PLAYABLE_SOURCE (non-retryable)', () => {
      const exc = classifyUpstreamPlaybackError(new SoundCloudPreviewOnlyError(), {
        trackId: 'trk-1',
        provider: 'soundcloud',
      });
      expect(exc.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect(exc.getResponse()).toEqual(
        expect.objectContaining({
          code: 'NO_PLAYABLE_SOURCE',
          retryable: false,
          trackId: 'trk-1',
          provider: 'soundcloud',
        }),
      );
    });

    it('maps SoundCloudDownloadError variants to semantic 422/502 codes', () => {
      const containerErr = classifyUpstreamPlaybackError(
        new SoundCloudDownloadError('invalid_container', 'bad codec'),
        { trackId: 'trk-2' },
      );
      expect(containerErr.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      expect((containerErr.getResponse() as any).code).toBe('UNSUPPORTED_AUDIO_FORMAT');
      expect((containerErr.getResponse() as any).retryable).toBe(false);

      const expiredErr = classifyUpstreamPlaybackError(
        new SoundCloudDownloadError('expired_url', '403', 403),
        { trackId: 'trk-3' },
      );
      expect(expiredErr.getStatus()).toBe(HttpStatus.BAD_GATEWAY);
      expect((expiredErr.getResponse() as any).code).toBe('SOURCE_UNAVAILABLE');
      expect((expiredErr.getResponse() as any).retryable).toBe(true);
    });

    it('maps SoundCloudRateLimitError and Ytdlp BOT_VERIFICATION_REQUIRED to 503 PROVIDER_UNAVAILABLE', () => {
      const scRate = classifyUpstreamPlaybackError(new SoundCloudRateLimitError());
      expect(scRate.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect((scRate.getResponse() as any).code).toBe('PROVIDER_UNAVAILABLE');

      const botErr = classifyUpstreamPlaybackError(
        new YtdlpClassifiedError(
          YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED,
          'Verify session',
          'raw stderr',
          true,
        ),
        { provider: 'youtube' },
      );
      expect(botErr.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect((botErr.getResponse() as any).code).toBe('PROVIDER_UNAVAILABLE');
      expect((botErr.getResponse() as any).retryable).toBe(true);
    });

    it('maps Ytdlp NETWORK_TIMEOUT to 502 NETWORK_ERROR', () => {
      const netErr = classifyUpstreamPlaybackError(
        new YtdlpClassifiedError(YtdlpErrorCategory.NETWORK_TIMEOUT, 'Timed out', undefined, true),
      );
      expect(netErr.getStatus()).toBe(HttpStatus.BAD_GATEWAY);
      expect((netErr.getResponse() as any).code).toBe('NETWORK_ERROR');
      expect((netErr.getResponse() as any).retryable).toBe(true);
    });

    it('GlobalExceptionFilter emits structured code, retryable, trackId, provider, and requestId', () => {
      const filter = new GlobalExceptionFilter();
      const sendMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ send: sendMock });
      const mockHost: any = {
        switchToHttp: () => ({
          getResponse: () => ({ status: statusMock }),
          getRequest: () => ({
            method: 'POST',
            url: '/api/personal-playback/play',
            headers: { 'x-request-id': 'req-test-123' },
            id: 'req-test-123',
          }),
        }),
      };

      const exc = createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'NO_PLAYABLE_SOURCE',
        message: 'Track only offers a 30-second preview.',
        retryable: false,
        trackId: 'track-abc',
        provider: 'deezer',
      });

      filter.catch(exc, mockHost);
      expect(statusMock).toHaveBeenCalledWith(422);
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          request_id: 'req-test-123',
          error: expect.objectContaining({
            code: 'NO_PLAYABLE_SOURCE',
            message: 'Track only offers a 30-second preview.',
            retryable: false,
            trackId: 'track-abc',
            provider: 'deezer',
            requestId: 'req-test-123',
          }),
        }),
      );
    });
  });

  describe('Root Cause Fixes in RoomsPlaybackService & PersonalPlaybackService', () => {
    function buildRoomsPlaybackService(overrides?: {
      track?: any;
      canonicalResult?: any;
      hotCacheHit?: any;
      canonicalCatalog?: any;
      roomRecord?: any;
      storageReadable?: any;
    }) {
      const mockRoomRepo: any = {
        findOne: jest.fn().mockResolvedValue(overrides?.roomRecord ?? null),
      };
      const mockPlaybackRepo: any = {
        findOne: jest.fn().mockResolvedValue(null),
      };
      const mockTrackRepo: any = {
        findOne: jest.fn().mockResolvedValue(overrides?.track ?? null),
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => x),
      };
      const mockTrackSourceRepo: any = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => x),
      };
      const mockProviderManager: any = {
        getProvider: jest.fn((p: string) => ({
          id: p,
          name: p,
          isEnabled: () => true,
          getCapabilities: () => ({ canStream: p !== 'deezer' }),
        })),
        getSourcePolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        }),
      };
      const mockFullTrackResolver: any = {
        resolveCanonicalTrack: jest.fn().mockResolvedValue(
          overrides?.canonicalResult ?? {
            canonicalTrackId: 'canon-1',
            status: 'preview_only',
            playable: false,
            isPreviewOnly: true,
            preferredTrackId: null,
            preferredProvider: null,
            preferredExternalId: null,
            sourceKind: null,
            reason: 'Deezer preview-only without full-track alternative',
            cached: false,
            providerStatuses: {},
          },
        ),
      };
      const mockHotCache: any = {
        isEnabled: () => true,
        getReadyEntry: jest.fn().mockResolvedValue(overrides?.hotCacheHit ?? null),
        findReadyCanonicalEntry: jest.fn().mockResolvedValue(null),
      };
      const mockStorageService: any = {
        getProvider: jest.fn().mockReturnValue({
          headObject: jest.fn().mockResolvedValue({ sizeBytes: 12345 }),
          getReadableInput: jest.fn().mockResolvedValue(overrides?.storageReadable ?? null),
          readStream: jest.fn().mockResolvedValue(null),
        }),
      };

      const service = new RoomsPlaybackService(
        mockRoomRepo, // roomRepository
        mockPlaybackRepo, // playbackRepository
        mockTrackRepo, // trackRepository
        mockTrackSourceRepo, // trackSourceRepository
        {} as any, // audioService
        {} as any, // wsBroadcaster
        mockProviderManager, // providerManager
        undefined, // queueService
        undefined, // memberRepository
        undefined, // jamCoordinator
        undefined, // presenceService
        undefined, // configService
        mockStorageService, // storageService
        mockHotCache, // hotCacheService
        undefined, // soundcloudProvider
        undefined, // ytdlpRunner
        undefined, // operationalSwitches
        undefined, // musicSourceConfig
        undefined, // deezerProvider
        overrides?.canonicalCatalog, // canonicalCatalog
        undefined, // perfMetrics
        mockFullTrackResolver, // fullTrackResolver
      );

      return { service, mockHotCache, mockFullTrackResolver };
    }

    it('validatePlayDtoSync does NOT prematurely reject provider="deezer" with HTTP 400 in Twin mode', () => {
      const { service } = buildRoomsPlaybackService();
      expect(() =>
        (service as any).validatePlayDtoSync({
          provider: 'deezer',
          externalId: '999999',
        }),
      ).not.toThrow();

      expect(() =>
        (service as any).validatePlayDtoSync({}),
      ).toThrow(HttpException);
      try {
        (service as any).validatePlayDtoSync({});
      } catch (err: any) {
        expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
        expect(err.getResponse().code).toBe('PLAYBACK_REQUEST_INVALID');
      }
    });

    it('multi-source Track prefers active soundcloud/youtube over deezer and hits Hot Cache even when duration < 32s', async () => {
      const shortTrack = {
        id: '11111111-1111-4111-a111-111111111199',
        title: 'Short Interlude',
        artistName: 'Test Artist',
        durationMs: 18_000,
        sources: [
          {
            provider: 'deezer',
            externalId: 'dz-1',
            sourceType: 'external',
            status: 'active',
          },
          {
            provider: 'soundcloud',
            externalId: 'sc-interlude-1',
            sourceType: 'external',
            status: 'active',
          },
        ],
      };
      const hotHit = {
        entry: {
          id: 'hc-short-1',
          provider: 'soundcloud',
          externalId: 'sc-interlude-1',
          storageBackend: 'local_disk',
          storageKey: 'hot-cache/audio/soundcloud/sc-interlude-1.m4a',
          durationMs: 18_000,
          codec: 'aac',
          container: 'm4a',
        },
        readableInput: { type: 'path', target: '/tmp/sc-interlude-1.m4a' },
      };

      const { service, mockHotCache } = buildRoomsPlaybackService({
        track: shortTrack,
        hotCacheHit: hotHit,
      });

      const resolved = await service.resolveTrackForPersonalDirectPlay({
        trackId: shortTrack.id,
      });

      expect(mockHotCache.getReadyEntry).toHaveBeenCalledWith('soundcloud', 'sc-interlude-1');
      expect(resolved.timing?.cacheHit).toBe(true);
      expect(resolved.timing?.provider).toBe('soundcloud');
    });

    it('Deezer preview-only without sibling throws 422 NO_PLAYABLE_SOURCE (not HTTP 400)', async () => {
      const deezerTrack = {
        id: '11111111-1111-4111-a111-111111111188',
        title: 'Preview Only Song',
        artistName: 'Deezer Artist',
        canonicalTrackId: 'canon-1',
        durationMs: 210_000,
        sources: [
          {
            provider: 'deezer',
            externalId: 'dz-only-1',
            sourceType: 'external',
            status: 'active',
          },
        ],
      };

      const { service } = buildRoomsPlaybackService({ track: deezerTrack });

      await expect(
        service.resolveTrackForPersonalDirectPlay({ trackId: deezerTrack.id }),
      ).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: expect.objectContaining({
          code: 'NO_PLAYABLE_SOURCE',
          retryable: false,
        }),
      });
    });

    it('superseded PersonalPlayback startPlayback request returns 409 PLAYBACK_REQUEST_SUPERSEDED instead of HTTP 400', async () => {
      let resolveFirst!: (val: any) => void;
      const firstPromise = new Promise((r) => {
        resolveFirst = r;
      });
      const secondAsset = {
        track: {
          id: '22222222-2222-4222-a222-222222222222',
          title: 'Second Track',
          artistName: 'Artist',
          durationMs: 180_000,
        },
        storageBackend: 'local_disk',
        storagePurpose: 'hot_cache',
        storageKey: 'hot-cache/audio/k2.m4a',
        mimeType: 'audio/mp4',
        sizeBytes: 1024,
        etag: '"e2"',
      };

      const roomsPlaybackMock: any = {
        resolveTrackForPersonalDirectPlay: jest
          .fn()
          .mockImplementationOnce(() => firstPromise)
          .mockResolvedValueOnce(secondAsset),
      };
      const personalRepo: any = {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn((x) => x),
        save: jest.fn(async (x) => x),
        update: jest.fn().mockResolvedValue({}),
      };

      const svc = new PersonalPlaybackService(
        personalRepo,
        {} as any,
        { stopStream: jest.fn() } as any,
        { broadcastSystem: jest.fn() } as any,
        roomsPlaybackMock,
      );

      const req1 = svc.startPlayback('user-1', '11111111-1111-4111-a111-111111111111');
      const req2 = svc.startPlayback('user-1', '22222222-2222-4222-a222-222222222222');

      const res2 = await req2;
      expect(res2.trackId).toBe('22222222-2222-4222-a222-222222222222');

      resolveFirst({
        track: { id: '11111111-1111-4111-a111-111111111111', title: 'First Track' },
        storageBackend: 'local_disk',
        storagePurpose: 'hot_cache',
        storageKey: 'k1',
        mimeType: 'audio/mp4',
        sizeBytes: 100,
        etag: '"e1"',
      });

      await expect(req1).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        response: expect.objectContaining({
          code: 'PLAYBACK_REQUEST_SUPERSEDED',
          retryable: false,
        }),
      });
    });

    it('Twin resolveTrackAudioSource upserts unindexed Deezer catalog tracks and resolves canonical full-track siblings without HTTP 400', async () => {
      const siblingTrack = {
        id: '33333333-3333-4333-a333-333333333333',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243_000,
        sources: [
          {
            provider: 'soundcloud',
            externalId: 'sc-sibling-1',
            sourceType: 'external',
            status: 'active',
            streamUrl: 'https://cf-media.sndcdn.com/sibling.m4a',
          },
        ],
      };
      const canonicalCatalog = {
        findAssetByProvider: jest.fn().mockResolvedValue(null),
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'canon-unindexed-1' },
          asset: { id: 'asset-dz-1' },
        }),
      };
      const { service, mockFullTrackResolver } = buildRoomsPlaybackService({
        track: siblingTrack,
        canonicalCatalog,
        canonicalResult: {
          canonicalTrackId: 'canon-unindexed-1',
          status: 'playable',
          playable: true,
          isPreviewOnly: false,
          preferredTrackId: siblingTrack.id,
          preferredProvider: 'soundcloud',
          preferredExternalId: 'sc-sibling-1',
          sourceKind: 'external_full',
          reason: 'Resolved full-track SoundCloud sibling',
          cached: false,
          providerStatuses: {},
        },
      });
      // Prevent direct provider playback call inside soundcloud sibling resolution by providing resolveSource
      jest
        .spyOn(service as any, 'resolveTrackAudioSource')
        .mockImplementationOnce((RoomsPlaybackService.prototype as any).resolveTrackAudioSource.bind(service))
        .mockResolvedValueOnce({
          track: siblingTrack,
          source: { uri: 'https://cf-media.sndcdn.com/sibling.m4a', sourceType: 'direct_url' },
        });

      const resolved = await service.resolveTrackAudioSource({
        provider: 'deezer',
        externalId: 'dz-unindexed-99',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243_000,
      });

      expect(canonicalCatalog.findAssetByProvider).toHaveBeenCalledWith('deezer', 'dz-unindexed-99');
      expect(canonicalCatalog.upsertProviderTrackAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'deezer',
          providerTrackId: 'dz-unindexed-99',
          playbackCapability: TrackAssetPlaybackCapability.Preview,
          availabilityState: TrackAssetAvailabilityState.PreviewOnly,
        }),
      );
      expect(mockFullTrackResolver.resolveCanonicalTrack).toHaveBeenCalledWith('canon-unindexed-1');
      expect(resolved.track.id).toBe(siblingTrack.id);
    });

    it('Twin unindexed Deezer preview-only without playable sibling throws 422 NO_PLAYABLE_SOURCE (not HTTP 400)', async () => {
      const canonicalCatalog = {
        findAssetByProvider: jest.fn().mockResolvedValue(null),
        upsertProviderTrackAsset: jest.fn().mockResolvedValue({
          canonicalTrack: { id: 'canon-dz-only' },
          asset: { id: 'asset-dz-only' },
        }),
      };
      const { service } = buildRoomsPlaybackService({
        canonicalCatalog,
        canonicalResult: {
          canonicalTrackId: 'canon-dz-only',
          status: 'preview_only',
          playable: false,
          isPreviewOnly: true,
          preferredTrackId: null,
          preferredProvider: null,
          preferredExternalId: null,
          sourceKind: null,
          reason: 'Preview-only Deezer track with no full-length sibling',
          cached: false,
          providerStatuses: {},
        },
      });

      await expect(
        service.resolveTrackAudioSource({
          provider: 'deezer',
          externalId: 'dz-only-2',
          title: 'Preview Song',
          artistName: 'Deezer Artist',
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: expect.objectContaining({
          code: 'NO_PLAYABLE_SOURCE',
          retryable: false,
          provider: 'deezer',
        }),
      });
    });

    it('throws 422 UNSUPPORTED_AUDIO_FORMAT (not 400) for incompatible direct-play format and 409/503 for missing Jam session/queue service', async () => {
      const incompatTrack = {
        id: '44444444-4444-4444-a444-444444444444',
        title: 'Odd Container Track',
        artistName: 'Test Artist',
        durationMs: 200_000,
        sources: [
          {
            provider: 'soundcloud',
            externalId: 'sc-wma-1',
            sourceType: 'external',
            status: 'active',
          },
        ],
      };
      const { service } = buildRoomsPlaybackService({
        track: incompatTrack,
        hotCacheHit: {
          entry: {
            id: 'hc-wma-1',
            provider: 'soundcloud',
            externalId: 'sc-wma-1',
            storageBackend: 'cloudflare_r2',
            storageKey: 'hot-cache/audio/soundcloud/sc-wma-1.wma',
            durationMs: 200_000,
            codec: 'wmav2',
            container: 'wma',
          },
        },
        roomRecord: {
          id: 'room-1',
          hostId: 'host-1',
          status: 'active',
          playback: null,
        },
      });

      await expect(
        service.resolveTrackForPersonalDirectPlay({ trackId: incompatTrack.id }),
      ).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: expect.objectContaining({
          code: 'UNSUPPORTED_AUDIO_FORMAT',
          retryable: false,
        }),
      });

      await expect(service.resumePlayback('room-1', 'host-1')).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        response: expect.objectContaining({ code: 'PLAYBACK_SESSION_INVALID' }),
      });

      await expect(service.seekPlayback('room-1', 'host-1', 10_000)).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        response: expect.objectContaining({ code: 'PLAYBACK_SESSION_INVALID' }),
      });

      await expect(service.previousPlayback('room-1', 'host-1')).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        response: expect.objectContaining({ code: 'PLAYBACK_SESSION_INVALID' }),
      });

      await expect(
        service.playQueueItem('room-1', 'host-1', 'q-item-1'),
      ).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        response: expect.objectContaining({ code: 'PROVIDER_UNAVAILABLE', retryable: true }),
      });
    });
  });

  describe('HttpException JSON shape over Fastify HTTP stack', () => {
    let app: NestFastifyApplication;

    @Controller('test-playback-errors')
    class TestPlaybackErrorsController {
      @Get('unplayable')
      getUnplayable() {
        throw createPlaybackHttpException(HttpStatus.UNPROCESSABLE_ENTITY, {
          code: 'NO_PLAYABLE_SOURCE',
          message: 'No playable audio source is available.',
          retryable: false,
          trackId: 't-1',
        });
      }
    }

    it('returns non-400 status & structured error payload cleanly for unplayable tracks', async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [TestPlaybackErrorsController],
      }).compile();

      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      app.useGlobalFilters(new GlobalExceptionFilter());
      await app.init();
      await app.getHttpAdapter().getInstance().ready();

      const res = await app.inject({ method: 'GET', url: '/test-playback-errors/unplayable' });
      expect(res.statusCode).toBe(422);
      const body = JSON.parse(res.payload);
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('NO_PLAYABLE_SOURCE');
      expect(body.error.retryable).toBe(false);
      expect(body.error.trackId).toBe('t-1');
      await app.close();
    });
  });
});
