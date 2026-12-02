import { BadRequestException } from '@nestjs/common';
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
import { LastFmProvider } from '../providers/adapters/lastfm.provider';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { DiscoveryService } from './discovery.service';
import { sanitizeApprovedArtworkUrl } from './discovery.types';

describe('DiscoveryService (M6.11)', () => {
  let service: DiscoveryService;
  let settingsStore: Map<string, any>;
  let trackRepo: any;
  let lastFmProvider: any;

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
              externalId: 'yt-about-you',
            },
          ],
        },
      ]),
      findOne: jest.fn(),
    };

    const trackSourceRepo = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
    const auditRepo = { create: jest.fn((d) => d), save: jest.fn(async (d) => d) };
    let publicUseApproved = false;
    const configService = {
      get: jest.fn((key: string, fallback?: any) => {
        if (key === 'storage.dataDir') return './data';
        if (key === 'lastfm.publicUseApproved') return publicUseApproved;
        return fallback;
      }),
    } as unknown as ConfigService & { __setApproved?: (v: boolean) => void };
    (configService as any).__setApproved = (v: boolean) => {
      publicUseApproved = v;
    };

    lastFmProvider = {
      isConfigured: jest.fn().mockReturnValue(true),
      getGlobalTopTracks: jest.fn().mockResolvedValue([
        {
          rank: 1,
          artistName: 'Sabrina Carpenter',
          trackName: 'Espresso',
          url: 'https://www.last.fm/music/Sabrina+Carpenter/_/Espresso',
          listeners: 1200000,
          playcount: null,
          mbid: null,
        },
      ]),
      getCountryTopTracks: jest.fn().mockResolvedValue([]),
      getTagTopAlbums: jest.fn().mockImplementation(async (tag: string) => [
        {
          rank: 1,
          albumName: 'Being Funny',
          artistName: 'The 1975',
          url: 'https://www.last.fm/music/The+1975/Being+Funny',
          mbid: 'mbid-bf',
          tag,
        },
      ]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DiscoveryService,
        { provide: getRepositoryToken(SystemSetting), useValue: settingRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(AuditLog), useValue: auditRepo },
        { provide: ConfigService, useValue: configService },
        { provide: LastFmProvider, useValue: lastFmProvider },
        { provide: ProviderManagerService, useValue: { searchTracks: jest.fn() } },
      ],
    }).compile();

    service = module.get<DiscoveryService>(DiscoveryService);
  });

  it('blocks publishing Last.fm public content until publicApprovalConfirmed is true, while allowing Draft Preview', async () => {
    const draft = {
      trendingSongs: { source: 'lastfm' as const, lastfmMode: 'global' as const, country: 'US', limit: 10, customItems: [] },
      trendingAlbums: { source: 'lastfm_tags' as const, tags: ['indie', 'pop'], limit: 10, customItems: [] },
      lastfm: { enabled: true, refreshIntervalMinutes: 60, publicApprovalConfirmed: false, attributionText: 'Data provided by Last.fm' },
    };

    const preview = await service.previewDraft(draft);
    expect(preview.isPreview).toBe(true);
    expect(preview.trendingSongs[0].title).toBe('Espresso');
    expect(preview.trendingAlbums).toHaveLength(1); // deduplicated across indie + pop by mbid!
    expect(preview.trendingAlbums[0].tagLabel).toBe('Popular in Indie');
    expect(preview.trendingSongs[0].artworkUrl).toBeNull();
    expect(preview.trendingAlbums[0].artworkUrl).toBeNull();

    await expect(service.publishDraft(draft, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);

    // Even if draft sets publicApprovalConfirmed=true, server-side LASTFM_PUBLIC_USE_APPROVED=false blocks publish
    const fakeApprovedDraft = { ...draft, lastfm: { ...draft.lastfm, publicApprovalConfirmed: true } };
    await expect(service.publishDraft(fakeApprovedDraft, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);

    // Only when server-side LASTFM_PUBLIC_USE_APPROVED=true is set can Last.fm be published
    ((service as any).configService as any).__setApproved(true);
    const pub = await service.publishDraft(fakeApprovedDraft, 'admin-1');
    expect(pub.view.isPublished).toBe(true);
    expect(pub.view.attribution.usesLastFm).toBe(true);
  });

  it('supports independent Custom Songs + Custom Albums publishing, unpublish, and artwork sanitization', async () => {
    expect(sanitizeApprovedArtworkUrl('https://lastfm.freetls.fastly.net/i/u/300x300/abc.jpg')).toBeNull();
    expect(sanitizeApprovedArtworkUrl('/api/discovery/artwork/abc.png')).toBe('/api/discovery/artwork/abc.png');

    const customConfig = {
      trendingSongs: {
        source: 'custom' as const,
        lastfmMode: 'global' as const,
        country: 'US',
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
        tags: ['indie'],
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
      lastfm: { enabled: false, refreshIntervalMinutes: 60, publicApprovalConfirmed: false, attributionText: 'Data provided by Last.fm' },
    };

    const pub = await service.publishDraft(customConfig, 'admin-1');
    expect(pub.view.trendingSongs[0].title).toBe('About You');
    expect(pub.view.trendingAlbums[0].isPlayable).toBe(true);

    const publicView = await service.getPublicDiscovery();
    expect(publicView.isPublished).toBe(true);

    await service.unpublish('admin-1');
    const afterUnpublish = await service.getPublicDiscovery();
    expect(afterUnpublish.isPublished).toBe(false);
    expect(afterUnpublish.trendingSongs).toEqual([]);
  });
});
