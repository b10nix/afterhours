import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AudiusProvider } from './adapters/audius.provider';
import { JamendoProvider } from './adapters/jamendo.provider';
import { MusicBrainzProvider } from './adapters/musicbrainz.provider';
import { YouTubeProvider } from './adapters/youtube.provider';
import { ProviderManagerService } from './provider-manager.service';

describe('ProviderManagerService', () => {
  let manager: ProviderManagerService;
  let audiusProvider: jest.Mocked<AudiusProvider>;
  let musicBrainzProvider: jest.Mocked<MusicBrainzProvider>;
  let jamendoProvider: jest.Mocked<JamendoProvider>;
  let youtubeProvider: jest.Mocked<YouTubeProvider>;

  beforeEach(() => {
    audiusProvider = {
      id: 'audius',
      name: 'Audius',
      isEnabled: jest.fn().mockReturnValue(true),
      getCapabilities: jest.fn().mockReturnValue({
        canSearchTracks: true,
        canSearchArtists: true,
        canSearchAlbums: false,
        canGetTrackDetails: true,
        canStream: true,
        canSeek: true,
        requiresAuth: false,
      }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'audius:t1',
          provider: 'audius',
          externalId: 't1',
          title: 'Playable Audius Track',
          artistName: 'Artist A',
          durationMs: 120000,
          sourceAttribution: 'Audius',
          isPlayable: true,
          isAvailable: true,
          playbackCapabilities: { streamType: 'direct_url', seekable: true },
        },
      ]),
      getTrackDetails: jest.fn(),
      resolvePlayback: jest.fn().mockResolvedValue({
        sourceType: 'url',
        uri: 'https://creatornode.audius.co/stream/t1.mp3',
        bitrateKbps: 320,
        seekable: true,
      }),
    } as any;

    musicBrainzProvider = {
      id: 'musicbrainz',
      name: 'MusicBrainz',
      isEnabled: jest.fn().mockReturnValue(true),
      getCapabilities: jest.fn().mockReturnValue({
        canSearchTracks: true,
        canSearchArtists: true,
        canSearchAlbums: true,
        canGetTrackDetails: true,
        canStream: false,
        canSeek: false,
        requiresAuth: false,
      }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'musicbrainz:mb1',
          provider: 'musicbrainz',
          externalId: 'mb1',
          title: 'Metadata Only Track',
          artistName: 'Artist B',
          durationMs: 240000,
          sourceAttribution: 'MusicBrainz (Metadata)',
          isPlayable: false,
          isAvailable: true,
          playbackCapabilities: { streamType: 'none', seekable: false },
        },
      ]),
      getTrackDetails: jest.fn(),
      resolvePlayback: jest.fn().mockResolvedValue(null),
    } as any;

    jamendoProvider = {
      id: 'jamendo',
      name: 'Jamendo',
      isEnabled: jest.fn().mockReturnValue(false), // Disabled by default
      getCapabilities: jest.fn().mockReturnValue({
        canSearchTracks: true,
        canSearchArtists: true,
        canSearchAlbums: true,
        canGetTrackDetails: true,
        canStream: true,
        canSeek: true,
        requiresAuth: true,
      }),
      searchTracks: jest.fn().mockResolvedValue([]),
      getTrackDetails: jest.fn(),
      resolvePlayback: jest.fn(),
    } as any;

    youtubeProvider = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: jest.fn().mockReturnValue(true),
      getCapabilities: jest.fn().mockReturnValue({
        canSearchTracks: true,
        canSearchArtists: false,
        canSearchAlbums: false,
        canGetTrackDetails: true,
        canStream: true,
        canSeek: true,
        requiresAuth: false,
      }),
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'youtube:dQw4w9WgXcQ',
          provider: 'youtube',
          externalId: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up',
          artistName: 'Rick Astley',
          durationMs: 213000,
          sourceAttribution: 'YouTube',
          isOfficialArtist: true,
          isPlayable: true,
          isAvailable: true,
          playbackCapabilities: { streamType: 'direct_url', seekable: true },
        },
      ]),
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [
          {
            id: 'youtube:dQw4w9WgXcQ',
            provider: 'youtube',
            externalId: 'dQw4w9WgXcQ',
            title: 'Never Gonna Give You Up',
            artistName: 'Rick Astley',
            durationMs: 213000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isPlayable: true,
            isAvailable: true,
            playbackCapabilities: { streamType: 'direct_url', seekable: true },
          },
        ],
        playlists: [
          {
            id: 'youtube_playlist:PL123',
            provider: 'youtube',
            externalId: 'PL123',
            title: '80s Classics',
            channelName: 'Hits',
            sourceAttribution: 'YouTube',
          },
        ],
        continuation: 'NEXT_TOKEN',
      }),
      getRelatedTracks: jest.fn().mockResolvedValue([]),
      getTrackDetails: jest.fn(),
      resolvePlayback: jest.fn(),
    } as any;

    manager = new ProviderManagerService(
      audiusProvider,
      musicBrainzProvider,
      jamendoProvider,
      youtubeProvider,
    );
  });

  it('dispatches search strictly to YouTube discovery and excludes Audius/MusicBrainz/Jamendo', async () => {
    const results = await manager.searchTracks('Rick Astley', 10);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('youtube:dQw4w9WgXcQ');
    expect(results[0].provider).toBe('youtube');

    // Audius, MusicBrainz, and Jamendo must NOT be queried for new search discovery
    expect(audiusProvider.searchTracks).not.toHaveBeenCalled();
    expect(musicBrainzProvider.searchTracks).not.toHaveBeenCalled();
    expect(jamendoProvider.searchTracks).not.toHaveBeenCalled();
    expect(youtubeProvider.searchTracks).toHaveBeenCalledTimes(1);
  });

  it('delegates searchDiscovery and getRelatedTracks exclusively to YouTube', async () => {
    const discovery = await manager.searchDiscovery('Rick Astley', 20, 'CONT_1');
    expect(discovery.tracks).toHaveLength(1);
    expect(discovery.playlists).toHaveLength(1);
    expect(discovery.continuation).toBe('NEXT_TOKEN');
    expect(youtubeProvider.searchDiscovery).toHaveBeenCalledWith('Rick Astley', 20, 'CONT_1');

    await manager.getRelatedTracks('youtube', 'dQw4w9WgXcQ', 8);
    expect(youtubeProvider.getRelatedTracks).toHaveBeenCalledWith('dQw4w9WgXcQ', 8);

    const audiusRelated = await manager.getRelatedTracks('audius', 't1', 8);
    expect(audiusRelated).toEqual([]);
  });

  it('still resolves legacy Audius track playback for backward compatibility', async () => {
    const source = await manager.resolvePlayback('audius', 't1');
    expect(source.sourceType).toBe('url');
    expect(source.uri).toBe('https://creatornode.audius.co/stream/t1.mp3');
    expect(source.seekable).toBe(true);
  });

  it('rejects resolvePlayback for non-streaming provider', async () => {
    await expect(
      manager.resolvePlayback('musicbrainz', 'mb1'),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects resolvePlayback for disabled provider', async () => {
    await expect(
      manager.resolvePlayback('jamendo', 'jam1'),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('caches search results for repeated queries', async () => {
    await manager.searchTracks('repeated', 10);
    expect(youtubeProvider.searchTracks).toHaveBeenCalledTimes(1);

    // Second query with same parameters should return from cache
    const cached = await manager.searchTracks('repeated', 10);
    expect(cached).toHaveLength(1);
    expect(youtubeProvider.searchTracks).toHaveBeenCalledTimes(1);
  });
});
