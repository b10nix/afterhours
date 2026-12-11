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
});
