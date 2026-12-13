import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  AuditLog,
  SystemSetting,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
} from '../database/entities';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { DiscoveryService } from './discovery.service';
import { sanitizeApprovedArtworkUrl } from './discovery.types';

describe('DiscoveryService (Custom Curated Discovery)', () => {
  let service: DiscoveryService;
  let settingsStore: Map<string, any>;
  let trackRepo: any;

  beforeEach(async () => {
    settingsStore = new Map();

    const settingRepo = {
      findOne: jest.fn().mockImplementation(async ({ where: { key } }: any) => {
        return settingsStore.get(key) ?? null;
      }),
      create: jest.fn().mockImplementation((d: any) => d),
      save: jest.fn().mockImplementation(async (d: any) => {
        settingsStore.set(d.key, d);
        return d;
      }),
    };

    trackRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: '11111111-1111-4111-a111-111111111111',
          title: 'About You',
          artistName: 'The 1975',
          durationMs: 326000,
          coverUrl: '/api/discovery/artwork/approved.png',
          sources: [
            {
              status: TrackSourceStatus.Active,
              sourceType: TrackSourceType.External,
              provider: 'soundcloud',
              externalId: 'the-1975/about-you',
            },
          ],
        },
      ]),
      findOne: jest.fn(),
    };

    const trackSourceRepo = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
    const auditRepo = { create: jest.fn((d) => d), save: jest.fn(async (d) => d) };
    const configService = {
      get: jest.fn((key: string, fallback?: any) => {
        if (key === 'storage.dataDir') return './data';
        return fallback;
      }),
    } as unknown as ConfigService;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DiscoveryService,
        { provide: getRepositoryToken(SystemSetting), useValue: settingRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(AuditLog), useValue: auditRepo },
        { provide: ConfigService, useValue: configService },
        { provide: ProviderManagerService, useValue: { searchTracks: jest.fn() } },
      ],
    }).compile();

    service = module.get<DiscoveryService>(DiscoveryService);
  });

  it('supports independent Custom Songs + Custom Albums publishing, unpublish, legacy coercion, and artwork sanitization', async () => {
    expect(sanitizeApprovedArtworkUrl('/api/discovery/artwork/abc.png')).toBe(
      '/api/discovery/artwork/abc.png',
    );
    expect(sanitizeApprovedArtworkUrl('javascript:alert(1)')).toBeNull();

    const customConfig = {
      trendingSongs: {
        source: 'custom' as const,
        limit: 10,
        customItems: [
          {
            id: 'cs-1',
            trackId: '11111111-1111-4111-a111-111111111111',
            order: 0,
            enabled: true,
          },
        ],
      },
      trendingAlbums: {
        source: 'custom' as const,
        limit: 10,
        customItems: [
          {
            id: 'ca-1',
            title: 'Being Funny',
            artistName: 'The 1975',
            artworkUrl: '/api/discovery/artwork/approved.png',
            trackIds: ['11111111-1111-4111-a111-111111111111'],
            order: 0,
            enabled: true,
          },
        ],
      },
    };

    const pub = await service.publishDraft(customConfig, 'admin-1');
    expect(pub.view.trendingSongs[0].title).toBe('About You');
    expect(pub.view.trendingAlbums[0].isPlayable).toBe(true);

    const publicView = await service.getPublicDiscovery();
    expect(publicView.isPublished).toBe(true);
    expect(publicView.songsSource).toBe('custom');
    expect(publicView.albumsSource).toBe('custom');

    await service.unpublish('admin-1');
    const afterUnpublish = await service.getPublicDiscovery();
    expect(afterUnpublish.isPublished).toBe(false);
    expect(afterUnpublish.trendingSongs).toEqual([]);
  });

  it('excludes Deezer preview-only/external sources in searchPlayableCatalogTracks query', async () => {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    trackRepo.createQueryBuilder = jest.fn().mockReturnValue(qb);

    await service.searchPlayableCatalogTracks('midnight', 15);

    expect(trackRepo.createQueryBuilder).toHaveBeenCalledWith('track');
    expect(qb.innerJoin).toHaveBeenCalledWith(
      'track.sources',
      'source',
      expect.stringContaining("LOWER(COALESCE(source.provider, '')) != :excludedProvider"),
      expect.objectContaining({
        activeStatus: TrackSourceStatus.Active,
        externalType: TrackSourceType.External,
        excludedProvider: 'deezer',
        localFlacType: TrackSourceType.LocalFlac,
      }),
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(track.title ILIKE :pattern OR track.artist_name ILIKE :pattern OR track.album_title ILIKE :pattern)',
      { pattern: '%midnight%' },
    );
    expect(qb.take).toHaveBeenCalledWith(15);
  });

  it('preserves custom album order, exact trackIds order, and reference-only artwork clearing across draft and publish', async () => {
    const t1 = '11111111-1111-4111-a111-111111111111';
    const t2 = '22222222-2222-4222-a222-222222222222';
    trackRepo.find.mockResolvedValue([
      {
        id: t1,
        title: 'First Track',
        artistName: 'Artist One',
        durationMs: 210000,
        coverUrl: null,
        sources: [
          {
            status: TrackSourceStatus.Active,
            sourceType: TrackSourceType.External,
            provider: 'youtube',
            externalId: 'yt-111',
          },
        ],
      },
      {
        id: t2,
        title: 'Second Track',
        artistName: 'Artist Two',
        durationMs: 185000,
        coverUrl: null,
        sources: [
          {
            status: TrackSourceStatus.Active,
            sourceType: TrackSourceType.LocalFlac,
            provider: 'vault',
            mediaAssetId: 'asset-222',
          },
        ],
      },
    ]);

    const saved = await service.saveDraft(
      {
        trendingSongs: { source: 'custom', limit: 12, customItems: [] },
        trendingAlbums: {
          source: 'custom',
          limit: 12,
          customItems: [
            {
              id: 'alb-second',
              title: 'Second Album',
              artistName: 'Artist B',
              artworkUrl: '/api/discovery/artwork/cover-b.png',
              trackIds: [t2, t1, t2],
              order: 1,
              enabled: true,
              description: 'Ordered second',
            },
            {
              id: 'alb-first',
              title: 'First Album',
              artistName: 'Artist A',
              artworkUrl: null,
              trackIds: [t1, t2],
              order: 0,
              enabled: true,
              description: null,
            },
          ],
        },
      },
      'admin-1',
    );

    // Duplicate trackIds are cleanly deduplicated while preserving insertion order
    expect(saved.draft.trendingAlbums.customItems[0].trackIds).toEqual([t2, t1]);

    const pub = await service.publishDraft(undefined, 'admin-1');
    expect(pub.view.trendingAlbums.map((a) => a.id)).toEqual(['alb-first', 'alb-second']);
    expect(pub.view.trendingAlbums[0].artworkUrl).toBeNull();

    const albSecondTracks = await service.getAlbumTracklist({ customAlbumId: 'alb-second' });
    expect(albSecondTracks.tracks.map((t) => t.id)).toEqual([t2, t1]);

    const adminConfig = await service.getAdminConfig();
    expect(adminConfig.resolvedTracks?.[t1]?.title).toBe('First Track');
    expect(adminConfig.resolvedTracks?.[t2]?.title).toBe('Second Track');
  });
});
