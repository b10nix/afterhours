import { CanonicalTrack, TrackAsset } from '../database/entities';
import { CanonicalCatalogService } from './canonical-catalog.service';
import { DeezerEnrichmentService } from './deezer-enrichment.service';
import { TrackMatcherService } from './track-matcher.service';

describe('DeezerEnrichmentService (Batch 2 Stage 3)', () => {
  let matcher: TrackMatcherService;

  beforeEach(() => {
    matcher = new TrackMatcherService();
  });

  function makeCanonical(overrides: Partial<CanonicalTrack> = {}): CanonicalTrack {
    return {
      id: 'canon-1',
      title: 'Midnight City',
      normalizedTitle: 'midnight city',
      primaryArtist: 'M83',
      normalizedArtist: 'm83',
      artists: ['M83'],
      albumTitle: null,
      durationMs: 243_000,
      isrc: null,
      explicit: null,
      releaseDate: null,
      artworkUrl: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
      versionType: 'original' as any,
      versionMarkers: [],
      metadataSource: 'youtube',
      metadataConfidence: 0.7,
      assets: [],
      albumTracks: [],
      artistCredits: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    };
  }

  function makeRepoMocks(initialTrack: CanonicalTrack) {
    const store = new Map<string, CanonicalTrack>([[initialTrack.id, initialTrack]]);
    const assetStore: TrackAsset[] = [];

    const canonicalRepo = {
      findOne: jest.fn(async ({ where }: any) => store.get(where?.id) ?? null),
      save: jest.fn(async (entity: CanonicalTrack) => {
        store.set(entity.id, entity);
        return entity;
      }),
      create: jest.fn((data: any) => data),
      find: jest.fn(async () => Array.from(store.values())),
    } as any;

    const assetRepo = {
      findOne: jest.fn(async ({ where }: any) =>
        assetStore.find(
          (a) => a.provider === where?.provider && a.providerTrackId === where?.providerTrackId,
        ) ?? null,
      ),
      find: jest.fn(async () => assetStore),
      create: jest.fn((data: any) => ({ id: `asset-${assetStore.length + 1}`, ...data })),
      save: jest.fn(async (entity: TrackAsset) => {
        assetStore.push(entity);
        return entity;
      }),
    } as any;

    return { store, assetStore, canonicalRepo, assetRepo };
  }

  it('enriches provisional YouTube CanonicalTrack via high-confidence Deezer match and upgrades artwork without making it playable', async () => {
    const canonical = makeCanonical();
    const { store, assetStore, canonicalRepo, assetRepo } = makeRepoMocks(canonical);
    const catalogSvc = new CanonicalCatalogService(canonicalRepo, assetRepo, matcher);

    const cacheMap = new Map<string, any>();
    const cache = {
      get: jest.fn(async (k: string) => cacheMap.get(k) ?? null),
      set: jest.fn(async (k: string, v: any) => {
        cacheMap.set(k, v);
      }),
    } as any;

    const deezerProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'deezer:999',
          provider: 'deezer',
          externalId: '999',
          title: 'Midnight City',
          artistName: 'M83',
          artists: ['M83'],
          albumTitle: "Hurry Up, We're Dreaming",
          durationMs: 243_000,
          artworkUrl: 'https://e-cdns-images.dzcdn.net/images/cover/abc/500x500.jpg',
          sourceAttribution: 'Deezer',
          isPlayable: false,
          isPreviewOnly: true,
          isAvailable: true,
        },
      ]),
      getTrackDetails: jest.fn().mockResolvedValue({
        id: 'deezer:999',
        provider: 'deezer',
        externalId: '999',
        title: 'Midnight City',
        artistName: 'M83',
        artists: ['M83'],
        albumTitle: "Hurry Up, We're Dreaming",
        durationMs: 243_000,
        isrc: 'FR9W11103294',
        releaseDate: '2011-08-16',
        explicit: false,
        artworkUrl: 'https://e-cdns-images.dzcdn.net/images/cover/abc/500x500.jpg',
        sourceAttribution: 'Deezer',
        isPlayable: false,
        isPreviewOnly: true,
        isAvailable: true,
      }),
    } as any;

    const svc = new DeezerEnrichmentService(catalogSvc, matcher, deezerProvider, undefined, cache);
    const ok = await svc.enrichCanonicalNow(canonical);

    expect(ok).toBe(true);
    const updated = store.get('canon-1')!;
    expect(updated.artworkUrl).toBe('https://e-cdns-images.dzcdn.net/images/cover/abc/500x500.jpg');
    expect(updated.albumTitle).toBe("Hurry Up, We're Dreaming");
    expect(updated.isrc).toBe('FR9W11103294');
    expect(updated.metadataSource).toBe('deezer');
    expect(updated.metadataConfidence).toBeGreaterThanOrEqual(0.85);
    expect(assetStore.some((a) => a.provider === 'deezer' && a.playbackCapability === 'metadata_only')).toBe(
      true,
    );
    expect(cache.set).toHaveBeenCalled();

    svc.onModuleDestroy();
  });

  it('rejects low-confidence / version-mismatched / duration-mismatched Deezer candidates and caches negative miss', async () => {
    const canonical = makeCanonical();
    const { store, canonicalRepo, assetRepo } = makeRepoMocks(canonical);
    const catalogSvc = new CanonicalCatalogService(canonicalRepo, assetRepo, matcher);

    const cacheSetSpy = jest.fn(async () => {});
    const cache = {
      get: jest.fn(async () => null),
      set: cacheSetSpy,
    } as any;

    const deezerProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'deezer:bad1',
          provider: 'deezer',
          externalId: 'bad1',
          title: 'Midnight City (Slowed)',
          artistName: 'M83',
          durationMs: 243_000,
          artworkUrl: 'https://e-cdns-images.dzcdn.net/wrong.jpg',
          isPlayable: false,
          isPreviewOnly: true,
          isAvailable: true,
        },
        {
          id: 'deezer:bad2',
          provider: 'deezer',
          externalId: 'bad2',
          title: 'Midnight City',
          artistName: 'Different Artist',
          durationMs: 243_000,
          isPlayable: false,
          isPreviewOnly: true,
          isAvailable: true,
        },
      ]),
    } as any;

    const svc = new DeezerEnrichmentService(catalogSvc, matcher, deezerProvider, undefined, cache);
    const ok = await svc.enrichCanonicalNow(canonical);

    expect(ok).toBe(false);
    expect(store.get('canon-1')!.metadataSource).toBe('youtube');
    expect(cacheSetSpy).toHaveBeenCalledWith(
      expect.stringContaining('deezer:enrich:v1:'),
      { miss: true },
      900,
    );

    svc.onModuleDestroy();
  });

  it('never overwrites vault/manual canonical tracks and deduplicates concurrent in-flight enrichment', async () => {
    const vaultTrack = makeCanonical({
      id: 'canon-vault',
      metadataSource: 'vault',
      artworkUrl: '/api/tracks/t1/cover',
    });
    const ytTrack = makeCanonical({ id: 'canon-yt' });
    const { canonicalRepo, assetRepo } = makeRepoMocks(ytTrack);
    const catalogSvc = new CanonicalCatalogService(canonicalRepo, assetRepo, matcher);

    let searchCount = 0;
    const deezerProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn(async () => {
        searchCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return [
          {
            id: 'deezer:999',
            provider: 'deezer',
            externalId: '999',
            title: 'Midnight City',
            artistName: 'M83',
            durationMs: 243_000,
            artworkUrl: 'https://e-cdns-images.dzcdn.net/images/cover/abc/500x500.jpg',
            isPlayable: false,
            isPreviewOnly: true,
            isAvailable: true,
          },
        ];
      }),
    } as any;

    const svc = new DeezerEnrichmentService(catalogSvc, matcher, deezerProvider);
    expect(svc.needsEnrichment(vaultTrack)).toBe(false);

    const [a, b] = await Promise.all([
      svc.enrichCanonicalNow(ytTrack),
      svc.enrichCanonicalNow(ytTrack),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(searchCount).toBe(1);

    svc.onModuleDestroy();
  });
});
