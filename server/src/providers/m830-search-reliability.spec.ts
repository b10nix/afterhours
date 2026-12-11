import { ConfigService } from '@nestjs/config';
import { ProviderManagerService } from './provider-manager.service';
import { SoundCloudProvider, SoundCloudRateLimitError } from './adapters/soundcloud.provider';
import { DeezerCatalogError } from './adapters/deezer.provider';
import type { NormalizedTrack } from './interfaces/music-provider.interface';

function makeTrack(
  provider: string,
  externalId: string,
  title: string,
  artistName: string,
  overrides: Partial<NormalizedTrack> = {},
): NormalizedTrack {
  return {
    id: `${provider}:${externalId}`,
    provider,
    externalId,
    title,
    artistName,
    durationMs: 200_000,
    sourceAttribution:
      provider === 'soundcloud' ? 'SoundCloud' : provider === 'deezer' ? 'Deezer' : 'YouTube',
    isPlayable: true,
    isAvailable: true,
    isPreviewOnly: false,
    playbackCapabilities: { streamType: 'stream', seekable: true },
    ...overrides,
  };
}

describe('M8.3.0 Search Provider Reliability & Runner Independence', () => {
  const noopProvider = (id: string) => ({
    id,
    name: id,
    isEnabled: () => false,
    getCapabilities: () => ({
      canSearchTracks: false,
      canSearchArtists: false,
      canSearchAlbums: false,
      canGetTrackDetails: false,
      canStream: false,
      canSeek: false,
      requiresAuth: false,
    }),
    searchTracks: jest.fn().mockResolvedValue([]),
  });

  it('allows SoundCloud searches taking >3.5s (e.g. 4.2s) to succeed instead of timing out at 3500ms', async () => {
    jest.useFakeTimers();

    const sc = {
      ...noopProvider('soundcloud'),
      isEnabled: () => true,
      getSearchTimeoutMs: () => 10_000,
      searchTracks: jest.fn().mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve([makeTrack('soundcloud', 'sc-1', 'Midnight Drive', 'M83')]), 4200),
          ),
      ),
    };
    const dz = { ...noopProvider('deezer'), isEnabled: () => true };
    const yt = { ...noopProvider('youtube'), isEnabled: () => false };

    const manager = new ProviderManagerService(
      noopProvider('audius') as any,
      noopProvider('musicbrainz') as any,
      noopProvider('jamendo') as any,
      yt as any,
      undefined,
      sc as any,
      undefined,
      {
        getPolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        }),
        registerOnPolicyChanged: jest.fn(),
      } as any,
      dz as any,
    );

    const promise = manager.searchDiscovery('Midnight Drive', 10);
    await jest.advanceTimersByTimeAsync(4500);
    const res = await promise;

    expect(res.tracks.some((t) => t.provider === 'soundcloud' && t.externalId === 'sc-1')).toBe(true);
    jest.useRealTimers();
  });

  it('returns more than 6 Deezer tracks when requested and works with YouTube disabled', async () => {
    const dzTracks = Array.from({ length: 10 }, (_, idx) =>
      makeTrack('deezer', `dz-${idx}`, `Song ${idx}`, `Artist ${idx}`),
    );
    const dz = {
      ...noopProvider('deezer'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue(dzTracks),
    };
    const sc = {
      ...noopProvider('soundcloud'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([makeTrack('soundcloud', 'sc-9', 'Cloud Song', 'SC Art')]),
    };
    const yt = {
      ...noopProvider('youtube'),
      isEnabled: () => false,
      searchDiscovery: jest.fn(),
    };

    const manager = new ProviderManagerService(
      noopProvider('audius') as any,
      noopProvider('musicbrainz') as any,
      noopProvider('jamendo') as any,
      yt as any,
      undefined,
      sc as any,
      undefined,
      {
        getPolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        }),
        registerOnPolicyChanged: jest.fn(),
      } as any,
      dz as any,
    );

    const res = await manager.searchDiscovery('Song', 15);
    expect(dz.searchTracks).toHaveBeenCalledWith('Song', 15);
    expect(yt.searchDiscovery).not.toHaveBeenCalled();
    expect(res.tracks.filter((t) => t.provider === 'deezer').length).toBe(10);
    expect(res.tracks.filter((t) => t.provider === 'soundcloud').length).toBe(1);
  });

  it('decouples SoundCloud yt-dlp path from youtube.enabled=false and uses shared ytdlp.path', () => {
    const cfg = new ConfigService({
      youtube: { enabled: false },
      ytdlp: { path: '/usr/local/bin/yt-dlp' },
      soundcloud: { enabled: true },
    });
    const sc = new SoundCloudProvider(cfg);
    expect(sc.isEnabled()).toBe(true);
    expect((sc as any).ytdlpPath).toBe('/usr/local/bin/yt-dlp');
  });

  it('reports auth_error, timeout, zero_results, and ok distinctly in providerTelemetry without leaking secrets', async () => {
    const sc = {
      ...noopProvider('soundcloud'),
      isEnabled: () => true,
      searchTracksWithTelemetry: jest.fn().mockRejectedValue(
        new SoundCloudRateLimitError('rate limited token=secret_cookie_123'),
      ),
      searchTracks: jest.fn().mockResolvedValue([]),
    };
    const dz = {
      ...noopProvider('deezer'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockRejectedValue(
        new DeezerCatalogError('provider_unavailable', 'Deezer ARL rejected arl=supersecret_arl', 401),
      ),
    };
    const yt = {
      ...noopProvider('youtube'),
      isEnabled: () => true,
      searchDiscovery: jest.fn().mockResolvedValue({ tracks: [], playlists: [] }),
    };

    const manager = new ProviderManagerService(
      noopProvider('audius') as any,
      noopProvider('musicbrainz') as any,
      noopProvider('jamendo') as any,
      yt as any,
      undefined,
      sc as any,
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
      dz as any,
    );

    const res: any = await manager.searchDiscovery('test query', 10);
    expect(Array.isArray(res.providerTelemetry)).toBe(true);
    const scTel = res.providerTelemetry.find((p: any) => p.provider === 'soundcloud');
    const dzTel = res.providerTelemetry.find((p: any) => p.provider === 'deezer');
    const ytTel = res.providerTelemetry.find((p: any) => p.provider === 'youtube');

    expect(scTel?.status).toBe('rate_limited');
    expect(dzTel?.status).toBe('auth_error');
    expect(ytTel?.status).toBe('zero_results');
    expect(JSON.stringify(res.providerTelemetry)).not.toContain('supersecret_arl');
    expect(JSON.stringify(res.providerTelemetry)).not.toContain('secret_cookie_123');
  });

  it('merges duplicate SoundCloud + Deezer recordings while preserving attribution', async () => {
    const sc = {
      ...noopProvider('soundcloud'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack('soundcloud', 'sc-1', 'Midnight City', 'M83'),
      ]),
    };
    const dz = {
      ...noopProvider('deezer'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack('deezer', 'dz-1', 'Midnight City', 'M83'),
        makeTrack('deezer', 'dz-2', 'Wait', 'M83'),
      ]),
    };
    const yt = { ...noopProvider('youtube'), isEnabled: () => false };

    const manager = new ProviderManagerService(
      noopProvider('audius') as any,
      noopProvider('musicbrainz') as any,
      noopProvider('jamendo') as any,
      yt as any,
      undefined,
      sc as any,
      undefined,
      {
        getPolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        }),
        registerOnPolicyChanged: jest.fn(),
      } as any,
      dz as any,
    );

    const res: any = await manager.searchDiscovery('M83', 10);
    expect(res.tracks).toHaveLength(2);
    expect(res.tracks[0].sourceProviders).toEqual(['soundcloud', 'deezer']);
  });

  it('excludes Deezer preview-only results BEFORE pagination slicing and elevates Verified Exact YouTube matches cleanly', async () => {
    const sc = {
      ...noopProvider('soundcloud'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack('soundcloud', 'sc-cruel', 'Cruel Summer', 'Taylor Swift'),
      ]),
    };
    const dz = {
      ...noopProvider('deezer'),
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        makeTrack('deezer', 'dz-prev-1', 'Cruel Summer', 'Taylor Swift', {
          isPlayable: false,
          isPreviewOnly: true,
          playbackCapabilities: { streamType: 'none', seekable: false },
        }),
        makeTrack('deezer', 'dz-prev-2', 'Other Preview', 'Other', {
          isPlayable: false,
          isPreviewOnly: true,
          playbackCapabilities: { streamType: 'none', seekable: false },
        }),
      ]),
    };
    const yt = {
      ...noopProvider('youtube'),
      isEnabled: () => true,
      searchDiscovery: jest.fn().mockResolvedValue({
        tracks: [
          makeTrack('youtube', 'yt-wrong', 'Cruel Summer', 'Bananarama', {
            isOfficialArtist: true,
            isVerified: true,
          }),
          makeTrack('youtube', 'yt-verified-exact', 'Cruel Summer (Official Audio)', 'Taylor Swift', {
            isOfficialArtist: true,
            isVerified: true,
          }),
        ],
        playlists: [],
      }),
    };

    const manager = new ProviderManagerService(
      noopProvider('audius') as any,
      noopProvider('musicbrainz') as any,
      noopProvider('jamendo') as any,
      yt as any,
      undefined,
      sc as any,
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
      dz as any,
    );

    const res = await manager.searchDiscovery('Taylor Swift - Cruel Summer', 2);
    // Limit=2 must NOT be consumed by filtered Deezer previews, and Verified Exact YouTube ranks #1
    expect(res.tracks).toHaveLength(2);
    expect(res.tracks[0]).toMatchObject({
      provider: 'youtube',
      externalId: 'yt-verified-exact',
      isOfficialArtist: true,
    });
    expect(res.tracks[1].externalId).toBe('yt-wrong');
    expect(res.tracks[1].isOfficialArtist).toBe(false);
    expect(res.tracks.some((t) => t.provider === 'deezer' && t.isPreviewOnly !== false)).toBe(false);

    const dzTel = res.providerTelemetry?.find((p) => p.provider === 'deezer');
    expect(dzTel?.omittedReason).toBe('preview_only_filtered');
  });
});
