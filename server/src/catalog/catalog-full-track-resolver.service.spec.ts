import {
  CanonicalTrack,
  CanonicalVersionType,
  HotCacheStatus,
  TrackAssetAvailabilityState,
  TrackAssetPlaybackCapability,
} from '../database/entities';
import { NormalizedTrack } from '../providers/interfaces/music-provider.interface';
import { CatalogFullTrackResolverService } from './catalog-full-track-resolver.service';
import { TrackMatcherService } from './track-matcher.service';

describe('CatalogFullTrackResolverService (M8.2.1)', () => {
  const baseCanonical = (overrides: Partial<CanonicalTrack> = {}): CanonicalTrack =>
    ({
      id: 'ct-1',
      title: 'drivers license',
      normalizedTitle: 'drivers license',
      primaryArtist: 'Olivia Rodrigo',
      normalizedArtist: 'olivia rodrigo',
      artists: ['Olivia Rodrigo'],
      albumTitle: 'SOUR',
      durationMs: 242_000,
      isrc: 'USUG12004749',
      explicit: true,
      versionType: CanonicalVersionType.Original,
      versionMarkers: [],
      assets: [],
      ...overrides,
    }) as CanonicalTrack;

  const makeService = (overrides: {
    canonical?: CanonicalTrack | null;
    hotCacheHit?: any;
    hotCacheRepoEntry?: any;
    policy?: any;
    providers?: Record<string, any>;
    resolvePlayback?: jest.Mock;
    redisCache?: any;
  } = {}) => {
    const canonicalRepo: any = {
      findOne: jest.fn().mockResolvedValue(overrides.canonical ?? baseCanonical()),
    };
    const assetRepo: any = {
      save: jest.fn(async (a: any) => a),
    };
    const hotCacheRepo: any = {
      findOne: jest.fn().mockResolvedValue(overrides.hotCacheRepoEntry ?? null),
    };
    const canonicalCatalog: any = {
      getAssetsForCanonical: jest.fn().mockResolvedValue(overrides.canonical?.assets ?? []),
      upsertProviderTrackAsset: jest.fn().mockResolvedValue({ asset: { legacyTrackId: 'legacy-1' } }),
    };
    const trackMatcher = new TrackMatcherService();
    const policy = overrides.policy ?? {
      vaultEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'fallback',
      deezerEnabled: true,
    };
    const providerMap = overrides.providers ?? {};
    const providerManager: any = {
      getSourcePolicy: jest.fn().mockResolvedValue(policy),
      getProvider: jest.fn((name: string) => providerMap[name] ?? null),
      resolvePlayback:
        overrides.resolvePlayback ??
        jest.fn().mockResolvedValue({ uri: 'https://cdn.example/full.m4a', isPreviewOnly: false }),
    };
    const hotCacheService: any = {
      isEnabled: jest.fn().mockReturnValue(true),
      findReadyCanonicalEntry: jest.fn().mockResolvedValue(overrides.hotCacheHit ?? null),
    };

    const service = new CatalogFullTrackResolverService(
      canonicalRepo,
      assetRepo,
      hotCacheRepo,
      canonicalCatalog,
      trackMatcher,
      providerManager,
      hotCacheService,
      overrides.redisCache,
    );

    return { service, providerManager, canonicalCatalog };
  };

  it('1. resolves Telegram Vault asset with highest priority', async () => {
    const canonical = baseCanonical({
      assets: [
        {
          id: 'a-vault',
          provider: 'telegram_vault',
          providerTrackId: 'tg-1',
          legacyTrackId: 'track-vault-1',
          availabilityState: TrackAssetAvailabilityState.Available,
        } as any,
      ],
    });
    const { service } = makeService({ canonical });
    const res = await service.resolveCanonicalTrack('ct-1');
    expect(res.playable).toBe(true);
    expect(res.sourceKind).toBe('vault');
    expect(res.preferredProvider).toBe('telegram_vault');
    expect(res.preferredTrackId).toBe('track-vault-1');
  });

  it('2 & 3. resolves Local SSD and R2 Hot Cache entries cleanly', async () => {
    for (const backend of ['local_disk', 'cloudflare_r2']) {
      const { service } = makeService({
        hotCacheHit: {
          entry: {
            provider: 'youtube',
            externalId: 'yt-123',
            storageBackend: backend,
            status: HotCacheStatus.Ready,
          },
        },
      });
      const res = await service.resolveCanonicalTrack('ct-1');
      expect(res.playable).toBe(true);
      expect(res.sourceKind).toBe('hot_cache');
      expect(res.preferredProvider).toBe('youtube');
      expect(res.reason).toContain(backend);
    }
  });

  it('4 & 5. resolves SoundCloud first and falls back to YouTube when SoundCloud has no match', async () => {
    const scProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'sc-1',
          provider: 'soundcloud',
          externalId: 'sc-track-1',
          title: 'drivers license',
          artistName: 'Olivia Rodrigo',
          durationMs: 242_000,
          isPlayable: true,
        },
      ]),
    };
    const { service: scService } = makeService({
      providers: { soundcloud: scProvider },
    });
    const scRes = await scService.resolveCanonicalTrack('ct-1');
    expect(scRes.playable).toBe(true);
    expect(scRes.preferredProvider).toBe('soundcloud');

    const ytProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'yt-1',
          provider: 'youtube',
          externalId: 'ZmDBbnmKpqQ',
          title: 'Olivia Rodrigo - drivers license (Official Audio)',
          artistName: 'Olivia Rodrigo - Topic',
          durationMs: 242_000,
          isPlayable: true,
        },
      ]),
    };
    const { service: ytService } = makeService({
      providers: {
        soundcloud: { isEnabled: () => true, searchTracks: jest.fn().mockResolvedValue([]) },
        youtube: ytProvider,
      },
    });
    const ytRes = await ytService.resolveCanonicalTrack('ct-1');
    expect(ytRes.playable).toBe(true);
    expect(ytRes.preferredProvider).toBe('youtube');
    expect(ytRes.preferredExternalId).toBe('ZmDBbnmKpqQ');
  });

  it('6 & 7. keeps Deezer strictly metadata-only even if a Deezer asset or URL is mocked', async () => {
    const canonical = baseCanonical({
      assets: [
        {
          id: 'a-dz',
          provider: 'deezer',
          providerTrackId: '1200',
          availabilityState: TrackAssetAvailabilityState.PreviewOnly,
          playbackCapability: TrackAssetPlaybackCapability.Preview,
        } as any,
      ],
    });
    const deezerProvider = {
      isEnabled: () => true,
      getCapabilities: () => ({ canStream: true }),
    };

    const { service: dzOnlySvc } = makeService({
      canonical,
      providers: { deezer: deezerProvider },
      resolvePlayback: jest
        .fn()
        .mockResolvedValue({ uri: 'https://e-cdns-proxy-a.dzcdn.net/mobile/v1/full_track.flac', isPreviewOnly: false }),
    });
    const dzRes = await dzOnlySvc.resolveCanonicalTrack('ct-1');
    expect(dzRes.playable).toBe(false);
    expect(dzRes.preferredProvider).not.toBe('deezer');
    expect(dzRes.status).toBe('preview_only');
  });

  it('8. ranks existing playable candidates by verified bitrate/health and never retries failed candidate twice', async () => {
    const canonical = baseCanonical({
      assets: [
        {
          id: 'a-sc',
          provider: 'soundcloud',
          providerTrackId: 'sc-low',
          availabilityState: TrackAssetAvailabilityState.Available,
          playbackCapability: TrackAssetPlaybackCapability.Stream,
          bitrateKbps: 128,
        } as any,
        {
          id: 'a-yt',
          provider: 'youtube',
          providerTrackId: 'yt-hq',
          availabilityState: TrackAssetAvailabilityState.Available,
          playbackCapability: TrackAssetPlaybackCapability.Stream,
          bitrateKbps: 256,
        } as any,
      ],
    });
    const resolvePlayback = jest.fn().mockImplementation(async (prov: string, extId: string) => {
      if (prov === 'youtube' && extId === 'yt-hq') {
        throw new Error('timeout upstream');
      }
      return {
        sourceType: 'url',
        uri: 'https://cf-media.sndcdn.com/full.mp3',
        seekable: true,
        isPreviewOnly: false,
      };
    });

    const { service } = makeService({
      canonical,
      providers: {
        soundcloud: { isEnabled: () => true, searchTracks: jest.fn().mockResolvedValue([]) },
        youtube: { isEnabled: () => true, searchTracks: jest.fn().mockResolvedValue([]) },
      },
      resolvePlayback,
    });

    const res = await service.resolveCanonicalTrack('ct-1');
    expect(res.playable).toBe(true);
    // Tried 256kbps yt-hq first, failed once, fell back cleanly to sc-low without repeating yt-hq
    expect(res.preferredProvider).toBe('soundcloud');
    expect(res.preferredExternalId).toBe('sc-low');
    expect(resolvePlayback).toHaveBeenCalledTimes(2);
  });

  it('10, 11 & 12. distinguishes disabled, region-restricted, and timeout provider states', async () => {
    const { service: disabledSvc } = makeService({
      policy: {
        vaultEnabled: false,
        soundcloudEnabled: false,
        youtubeMode: 'off',
        deezerEnabled: false,
      },
    });
    const disabledRes = await disabledSvc.resolveCanonicalTrack('ct-1');
    expect(disabledRes.status).toBe('provider_disabled');

    const { service: restrictedSvc } = makeService({
      policy: { vaultEnabled: false, soundcloudEnabled: true, youtubeMode: 'off', deezerEnabled: false },
      providers: {
        soundcloud: {
          isEnabled: () => true,
          searchTracks: jest.fn().mockRejectedValue(new Error('Region restricted geo block')),
        },
      },
    });
    const restrictedRes = await restrictedSvc.resolveCanonicalTrack('ct-1');
    expect(restrictedRes.status).toBe('provider_restricted');

    const { service: timeoutSvc } = makeService({
      policy: { vaultEnabled: false, soundcloudEnabled: true, youtubeMode: 'off', deezerEnabled: false },
      providers: {
        soundcloud: {
          isEnabled: () => true,
          searchTracks: jest.fn().mockRejectedValue(new Error('Request timed out after 10000ms')),
        },
      },
    });
    const timeoutRes = await timeoutSvc.resolveCanonicalTrack('ct-1');
    expect(timeoutRes.status).toBe('temporarily_unavailable');
  });

  describe('Conservative Matching Safety', () => {
    const { service } = makeService();
    const canonical = baseCanonical();

    const mkCand = (overrides: Partial<NormalizedTrack>): NormalizedTrack => ({
      id: 'c-1',
      provider: 'youtube',
      externalId: 'ext-1',
      title: 'drivers license',
      artistName: 'Olivia Rodrigo',
      durationMs: 242_000,
      isPlayable: true,
      isAvailable: true,
      sourceAttribution: 'youtube',
      playbackCapabilities: { streamType: 'stream', seekable: true },
      ...overrides,
    });

    it('matches exact ISRC or title+artist+duration', () => {
      const exact = service.selectConservativeMatch(canonical, [
        mkCand({ externalId: 'ok-1' }),
      ]);
      expect(exact?.externalId).toBe('ok-1');
    });

    it('rejects remix, live, acoustic, cover, sped-up, slowed, wrong artist, and duration mismatch', () => {
      const badCandidates: NormalizedTrack[] = [
        mkCand({ externalId: 'remix', title: 'drivers license (Tiesto Remix)' }),
        mkCand({ externalId: 'live', title: 'drivers license (Live at Tiny Desk)' }),
        mkCand({ externalId: 'acoustic', title: 'drivers license (Acoustic)' }),
        mkCand({ externalId: 'cover', title: 'drivers license (Cover)' }),
        mkCand({ externalId: 'sped', title: 'drivers license (Sped Up)' }),
        mkCand({ externalId: 'slowed', title: 'drivers license (Slowed + Reverb)' }),
        mkCand({ externalId: 'wrong-artist', artistName: 'Random Cover Band' }),
        mkCand({ externalId: 'wrong-dur', durationMs: 95_000 }),
      ];

      expect(service.selectConservativeMatch(canonical, badCandidates)).toBeNull();
    });
  });

  describe('Source Reuse & YouTube Fallback Policy', () => {
    it('passes isFallback: true to ProviderManager.resolvePlayback when youtubeMode=fallback_only and forwards resolvedSource in-memory only', async () => {
      const canonical = baseCanonical({
        assets: [
          {
            id: 'a-sc-1',
            provider: 'soundcloud',
            providerTrackId: 'artist/track-1',
            availabilityState: TrackAssetAvailabilityState.Available,
          } as any,
        ],
      });
      const scResolved = {
        sourceType: 'url',
        uri: 'https://cf-media.sndcdn.com/full.m4a',
        ext: 'm4a',
        codec: 'mp4a.40.2',
        isHls: false,
        seekable: true,
        isPreviewOnly: false,
      };
      const redisSet = jest.fn().mockResolvedValue(undefined);
      const { service: scSvc, providerManager: scMgr } = makeService({
        canonical,
        policy: {
          vaultEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'fallback_only',
          deezerEnabled: false,
        },
        providers: { soundcloud: { isEnabled: () => true } },
        resolvePlayback: jest.fn().mockResolvedValueOnce(scResolved),
        redisCache: { get: jest.fn().mockResolvedValue(null), set: redisSet },
      });

      const res = await scSvc.resolveCanonicalTrack('ct-1');
      expect(scMgr.resolvePlayback).toHaveBeenCalledWith('soundcloud', 'artist/track-1', undefined);
      expect(res.playable).toBe(true);
      expect(res.resolvedSource).toEqual(scResolved);
      // Signed CDN URL is NOT written into Redis catalog resolution cache
      expect(redisSet.mock.calls[0][1].resolvedSource).toBeUndefined();

      // Now test youtubeMode = 'fallback_only' when SoundCloud fails
      const ytResolveSpy = jest.fn().mockResolvedValueOnce({
        sourceType: 'url',
        uri: 'https://rr1.googlevideo.com/videoplayback?yt=1',
        seekable: true,
        isPreviewOnly: false,
      });
      const ytOnlyCanonical = baseCanonical({
        assets: [
          {
            id: 'a-yt-1',
            provider: 'youtube',
            providerTrackId: 'yt-id-1',
            availabilityState: TrackAssetAvailabilityState.Available,
          } as any,
        ],
      });
      const { service: fbSvc } = makeService({
        canonical: ytOnlyCanonical,
        policy: {
          vaultEnabled: false,
          soundcloudEnabled: false,
          youtubeMode: 'fallback_only',
          deezerEnabled: false,
        },
        providers: { youtube: { isEnabled: () => true } },
        resolvePlayback: ytResolveSpy,
      });

      const fbRes = await fbSvc.resolveCanonicalTrack('ct-1');
      expect(fbRes.playable).toBe(true);
      expect(ytResolveSpy).toHaveBeenCalledWith('youtube', 'yt-id-1', { isFallback: true });

      // youtubeMode = 'off' blocks YouTube resolution completely
      const ytOffSpy = jest.fn();
      const { service: offSvc } = makeService({
        canonical: ytOnlyCanonical,
        policy: {
          vaultEnabled: false,
          soundcloudEnabled: false,
          youtubeMode: 'off',
          deezerEnabled: false,
        },
        providers: { youtube: { isEnabled: () => true } },
        resolvePlayback: ytOffSpy,
      });
      const offRes = await offSvc.resolveCanonicalTrack('ct-1');
      expect(offRes.playable).toBe(false);
      expect(ytOffSpy).not.toHaveBeenCalled();
    });
  });
});
