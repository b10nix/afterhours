import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  Album,
  Artist,
  Playlist,
  Profile,
  Room,
  Track,
  VisibilityLevel,
} from '../database/entities';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;

  const mockTrack = { id: 't1', title: 'Love Me Not', artistName: 'Ravyn Lenae' };
  const mockArtist = { id: 'a1', name: 'Ravyn Lenae', nameNormalized: 'ravyn lenae' };
  const mockAlbum = { id: 'al1', title: 'Sugaring Season', titleNormalized: 'sugaring season' };
  const mockRoom = { id: 'r1', title: 'Late Night Chill', inviteCode: 'LATE12' };
  const mockPlaylist = { id: 'p1', title: 'My Favorites', isPublic: true };
  const mockProfile = { id: 'pr1', displayName: 'AliceHost', username: 'alice', isPublic: true };

  const mockTrackRepo = { find: jest.fn().mockResolvedValue([mockTrack]) };
  const mockArtistRepo = { find: jest.fn().mockResolvedValue([mockArtist]) };
  const mockAlbumRepo = { find: jest.fn().mockResolvedValue([mockAlbum]) };
  const mockRoomRepo = { find: jest.fn().mockResolvedValue([mockRoom]) };
  const mockPlaylistRepo = { find: jest.fn().mockResolvedValue([mockPlaylist]) };
  const mockProfileRepo = { find: jest.fn().mockResolvedValue([mockProfile]) };
  const mockProviderManager = {
    searchTracks: jest.fn().mockResolvedValue([
      {
        id: 'youtube:yt1',
        provider: 'youtube',
        externalId: 'yt1',
        title: 'External Love Song',
        artistName: 'Different Artist',
        durationMs: 180000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
      },
    ]),
    searchDiscovery: jest.fn().mockResolvedValue({
      tracks: [
        {
          id: 'youtube:yt1',
          provider: 'youtube',
          externalId: 'yt1',
          title: 'External Love Song',
          artistName: 'Different Artist',
          durationMs: 180000,
          sourceAttribution: 'YouTube',
          isPlayable: true,
          isAvailable: true,
        },
      ],
      playlists: [
        {
          id: 'youtube_playlist:PL1',
          provider: 'youtube',
          externalId: 'PL1',
          title: 'Love Mix',
          channelName: 'Music',
          sourceAttribution: 'YouTube',
        },
      ],
      continuation: 'CONT_TOKEN_1',
    }),
    getRelatedTracks: jest.fn().mockResolvedValue([
      {
        id: 'youtube:rel1',
        provider: 'youtube',
        externalId: 'rel1',
        title: 'Related Track',
        artistName: 'Similar Artist',
        durationMs: 200000,
        sourceAttribution: 'YouTube',
        isPlayable: true,
        isAvailable: true,
      },
    ]),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: getRepositoryToken(Track), useValue: mockTrackRepo },
        { provide: getRepositoryToken(Artist), useValue: mockArtistRepo },
        { provide: getRepositoryToken(Album), useValue: mockAlbumRepo },
        { provide: getRepositoryToken(Room), useValue: mockRoomRepo },
        { provide: getRepositoryToken(Playlist), useValue: mockPlaylistRepo },
        { provide: getRepositoryToken(Profile), useValue: mockProfileRepo },
        { provide: ProviderManagerService, useValue: mockProviderManager },
      ],
    }).compile();

    service = module.get<SearchService>(SearchService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return aggregated results for query with category all including external tracks and no public rooms', async () => {
    const res = await service.search('Love', 'all', 10);
    expect(res.tracks).toHaveLength(1);
    expect(res.externalTracks).toHaveLength(1);
    expect(res.artists).toHaveLength(1);
    expect(res.albums).toHaveLength(1);
    expect(res.rooms).toHaveLength(0);
    expect(res.playlists).toHaveLength(1);
    expect(res.externalPlaylists).toHaveLength(1);
    expect(res.people).toHaveLength(1);
    expect(res.total).toBe(7);
  });

  it('should filter only tracks when category is tracks', async () => {
    const res = await service.search('Love', 'tracks', 10);
    expect(res.tracks).toHaveLength(1);
    expect(res.externalTracks).toHaveLength(1);
    expect(res.artists).toHaveLength(0);
    expect(res.albums).toHaveLength(0);
  });

  it('should handle empty query gracefully without error', async () => {
    const res = await service.search('', 'all', 10);
    expect(res).toBeDefined();
    expect(Array.isArray(res.tracks)).toBe(true);
    expect(res.externalTracks).toEqual([]);
  });

  it('should pass continuation token and return externalPlaylists and related tracks', async () => {
    const res = await service.search('Love', 'all', 10, 'PAGE_2');
    expect(mockProviderManager.searchDiscovery).toHaveBeenCalledWith('Love', 10, 'PAGE_2');
    expect(res.externalPlaylists).toHaveLength(1);
    expect(res.continuation).toBe('CONT_TOKEN_1');

    const related = await service.getRelatedTracks('yt1', 10);
    expect(related).toHaveLength(1);
    expect(related[0].externalId).toBe('rel1');
  });

  it('delegates albums and artists category search to CatalogDiscoveryService with pagination metadata', async () => {
    const mockDiscovery: any = {
      searchAlbums: jest.fn().mockResolvedValue({
        items: [{ id: 'alb-1', title: 'Discovery', albumType: 'album' }],
        total: 12,
        page: 2,
        limit: 10,
        hasMore: true,
        providerStatus: 'available',
      }),
      searchArtists: jest.fn().mockResolvedValue({
        items: [{ id: 'art-1', name: 'Daft Punk' }],
        total: 0,
        page: 1,
        limit: 10,
        hasMore: false,
        providerStatus: 'unavailable',
        availabilityReason: 'region_restricted',
      }),
    };

    const wiredService = new SearchService(
      mockTrackRepo as any,
      mockArtistRepo as any,
      mockAlbumRepo as any,
      mockRoomRepo as any,
      mockPlaylistRepo as any,
      mockProfileRepo as any,
      mockProviderManager as any,
      undefined,
      mockDiscovery,
    );

    const albumRes = await wiredService.search('daft', 'albums', 10, undefined, 2);
    expect(mockDiscovery.searchAlbums).toHaveBeenCalledWith('daft', 2, 10);
    expect(albumRes.albums).toHaveLength(1);
    expect(albumRes.albumsMeta).toMatchObject({ total: 12, page: 2, hasMore: true, providerStatus: 'available' });

    const artistRes = await wiredService.search('daft', 'artists', 10, undefined, 1);
    expect(mockDiscovery.searchArtists).toHaveBeenCalledWith('daft', 1, 10);
    expect(artistRes.artistsMeta).toMatchObject({ providerStatus: 'unavailable', availabilityReason: 'region_restricted' });
  });

  it('filters people search by both isPublic: true and currentlyListeningVisibility: public', async () => {
    mockProfileRepo.find.mockClear();
    await service.search('Alice', 'people', 10);
    expect(mockProfileRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: [
          expect.objectContaining({
            isPublic: true,
            currentlyListeningVisibility: VisibilityLevel.Public,
          }),
          expect.objectContaining({
            isPublic: true,
            currentlyListeningVisibility: VisibilityLevel.Public,
          }),
        ],
      }),
    );
  });

  it('excludes preview-only Deezer results and Deezer-only local tracks from search API output', async () => {
    const trackRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 't-dz-only',
          title: 'Preview Only Song',
          artistName: 'Test Artist',
          sources: [{ sourceType: 'external', status: 'active', provider: 'deezer' }],
        },
        {
          id: 't-yt-local',
          title: 'Playable Local Song',
          artistName: 'Test Artist',
          sources: [{ sourceType: 'external', status: 'active', provider: 'youtube' }],
        },
      ]),
    } as any;
    const emptyRepo = { find: jest.fn().mockResolvedValue([]) } as any;
    const pm = {
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [
          {
            id: 'deezer:100',
            provider: 'deezer',
            externalId: '100',
            title: 'Deezer Preview',
            artistName: 'Artist',
            durationMs: 200000,
            isPlayable: false,
            isAvailable: true,
            isPreviewOnly: true,
            hasFullTrackPlayback: false,
            sourceAttribution: 'Deezer',
            playbackCapabilities: { streamType: 'none', seekable: false },
          },
          {
            id: 'youtube:yt-ok',
            provider: 'youtube',
            externalId: 'yt-ok',
            title: 'Real YouTube Track',
            artistName: 'Artist',
            durationMs: 200000,
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: false,
            hasFullTrackPlayback: true,
            sourceAttribution: 'YouTube',
            playbackCapabilities: { streamType: 'direct_url', seekable: true },
          },
        ],
        playlists: [],
      }),
    } as any;

    const svc = new SearchService(
      trackRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      emptyRepo,
      pm,
    );

    const res = await svc.search('Artist Song', 'tracks', 20);
    expect(res.tracks.map((t) => t.id)).toEqual(['t-yt-local']);
    expect(res.externalTracks.map((t) => t.id)).toEqual(['youtube:yt-ok']);
    expect(res.externalTracks.some((t) => t.provider === 'deezer')).toBe(false);
  });
});
