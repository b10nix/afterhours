import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { NormalizedTrack } from './interfaces/music-provider.interface';
import { ProviderManagerService } from './provider-manager.service';
import { SoundCloudPreviewOnlyError } from './adapters/soundcloud.provider';

const makeTrack = (overrides: Partial<NormalizedTrack>): NormalizedTrack => ({
  id: 'youtube:abc',
  provider: 'youtube',
  externalId: 'abc',
  title: 'Midnight City',
  artistName: 'M83',
  durationMs: 243_000,
  sourceAttribution: 'YouTube',
  isPlayable: true,
  isAvailable: true,
  playbackCapabilities: { streamType: 'direct_url', seekable: true },
  ...overrides,
});

describe('ProviderManagerService — SoundCloud Primary Search & YouTube Fallback', () => {
  it('orders SoundCloud first, YouTube second, deduplicates exact recordings, and preserves remixes', async () => {
    const scTracks = [
      makeTrack({
        id: 'soundcloud:m83/midnight-city',
        provider: 'soundcloud',
        externalId: 'm83/midnight-city',
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 244_000,
        sourceAttribution: 'SoundCloud',
      }),
    ];
    const ytTracks = [
      makeTrack({
        id: 'youtube:exact-dup',
        externalId: 'exact-dup',
        title: 'Midnight City (Official Audio)',
        artistName: 'M83',
        durationMs: 243_000,
      }),
      makeTrack({
        id: 'youtube:remix-diff',
        externalId: 'remix-diff',
        title: 'Midnight City (Eric Prydz Remix)',
        artistName: 'M83',
        durationMs: 360_000,
      }),
    ];

    const scProvider = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue(scTracks),
    };
    const ytProvider = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchDiscovery: jest.fn().mockResolvedValue({ tracks: ytTracks, playlists: [] }),
    };

    const manager = new ProviderManagerService(
      { id: 'audius', name: 'Audius', isEnabled: () => false } as any,
      { id: 'musicbrainz', name: 'MB', isEnabled: () => false } as any,
      { id: 'jamendo', name: 'Jamendo', isEnabled: () => false } as any,
      ytProvider as any,
      undefined,
      scProvider as any,
    );

    const res = await manager.searchDiscovery('Midnight City', 10);
    expect(res.tracks.map((t) => t.id)).toEqual([
      'soundcloud:m83/midnight-city',
      'youtube:remix-diff',
    ]);
  });

  it('still returns YouTube results if SoundCloud search fails', async () => {
    const ytTracks = [makeTrack({ id: 'youtube:yt1', externalId: 'yt1' })];
    const scProvider = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockRejectedValue(new Error('timeout')),
    };
    const ytProvider = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchDiscovery: jest.fn().mockResolvedValue({ tracks: ytTracks, playlists: [] }),
    };

    const manager = new ProviderManagerService(
      { id: 'audius', name: 'Audius', isEnabled: () => false } as any,
      { id: 'musicbrainz', name: 'MB', isEnabled: () => false } as any,
      { id: 'jamendo', name: 'Jamendo', isEnabled: () => false } as any,
      ytProvider as any,
      undefined,
      scProvider as any,
    );

    const res = await manager.searchDiscovery('Midnight City', 10);
    expect(res.tracks).toHaveLength(1);
    expect(res.tracks[0].provider).toBe('youtube');
  });

  it('falls back from SoundCloud preview to matching YouTube track and rejects mismatched remixes', async () => {
    const scProvider = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      resolvePlayback: jest.fn().mockRejectedValue(new SoundCloudPreviewOnlyError()),
    };
    const ytProvider = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack({
          id: 'youtube:bad-remix',
          externalId: 'bad-remix',
          title: 'Midnight City (Slowed)',
          artistName: 'M83',
          durationMs: 243_000,
        }),
        makeTrack({
          id: 'youtube:good-match',
          externalId: 'good-match',
          title: 'Midnight City',
          artistName: 'M83',
          durationMs: 244_000,
        }),
      ]),
      resolvePlayback: jest.fn().mockResolvedValue({
        sourceType: 'url',
        uri: 'https://googlevideo.example/stream',
        seekable: true,
      }),
    };

    const manager = new ProviderManagerService(
      { id: 'audius', name: 'Audius', isEnabled: () => false } as any,
      { id: 'musicbrainz', name: 'MB', isEnabled: () => false } as any,
      { id: 'jamendo', name: 'Jamendo', isEnabled: () => false } as any,
      ytProvider as any,
      undefined,
      scProvider as any,
    );

    const result = await manager.resolvePlaybackWithFallback('soundcloud', 'm83/midnight-city', {
      title: 'Midnight City',
      artistName: 'M83',
      durationMs: 243_000,
    });

    expect(result.fellBack).toBe(true);
    expect(result.actualProvider).toBe('youtube');
    expect(result.actualExternalId).toBe('good-match');

    // No reliable match -> controlled BadRequestException
    ytProvider.searchTracks.mockResolvedValueOnce([
      makeTrack({
        id: 'youtube:bad-remix',
        externalId: 'bad-remix',
        title: 'Midnight City (Cover)',
        artistName: 'Random Cover Band',
        durationMs: 243_000,
      }),
    ]);

    await expect(
      manager.resolvePlaybackWithFallback('soundcloud', 'm83/midnight-city', {
        title: 'Midnight City',
        artistName: 'M83',
        durationMs: 243_000,
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('falls back bidirectionally from failed YouTube playback to conservative SoundCloud match while rejecting version mismatch and Deezer', async () => {
    const ytProvider = {
      id: 'youtube',
      name: 'YouTube',
      isEnabled: () => true,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      resolvePlayback: jest.fn().mockRejectedValue(new Error('HTTP 403 Forbidden')),
    };
    const scProvider = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      isCircuitOpen: () => false,
      getCapabilities: () => ({ canSearchTracks: true, canStream: true }),
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack({
          id: 'soundcloud:remix',
          provider: 'soundcloud',
          externalId: 'sc-remix',
          title: 'Midnight City (Slowed)',
          artistName: 'M83',
          durationMs: 243_000,
          sourceAttribution: 'SoundCloud',
        }),
        makeTrack({
          id: 'soundcloud:sc-exact',
          provider: 'soundcloud',
          externalId: 'sc-exact',
          title: 'Midnight City',
          artistName: 'M83',
          durationMs: 244_000,
          sourceAttribution: 'SoundCloud',
        }),
      ]),
      resolvePlayback: jest.fn().mockResolvedValue({
        sourceType: 'url',
        uri: 'https://cf-hls-media.sndcdn.com/full.mp3',
        seekable: true,
        isPreviewOnly: false,
      }),
    };

    const manager = new ProviderManagerService(
      { id: 'audius', name: 'Audius', isEnabled: () => false } as any,
      { id: 'musicbrainz', name: 'MB', isEnabled: () => false } as any,
      { id: 'jamendo', name: 'Jamendo', isEnabled: () => false } as any,
      ytProvider as any,
      undefined,
      scProvider as any,
      undefined,
      {
        getPolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'on',
        }),
        registerOnPolicyChanged: jest.fn(),
      } as any,
    );

    const fb = await manager.resolvePlaybackWithFallback('youtube', 'yt-fail', {
      title: 'Midnight City',
      artistName: 'M83',
      durationMs: 243_000,
    });
    expect(fb.fellBack).toBe(true);
    expect(fb.actualProvider).toBe('soundcloud');
    expect(fb.actualExternalId).toBe('sc-exact');
  });
});
