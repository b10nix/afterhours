import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { SoundCloudProvider } from './adapters/soundcloud.provider';
import { ProviderManagerService } from './provider-manager.service';

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return {
    ...actual,
    execFile: jest.fn(),
  };
});

describe('Phase 2 SoundCloud Search Reliability & Independence', () => {
  const mockedExecFile = execFile as unknown as jest.Mock;

  beforeEach(() => {
    mockedExecFile.mockReset();
  });

  it('falls back to cookie-less public search when cookie-backed scsearch hits 429 or auth error without tripping circuit breaker', async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sc-fallback-test-'));
    const cookiePath = path.join(tmpDir, 'sc_cookies.txt');
    await fs.promises.writeFile(
      cookiePath,
      '# Netscape HTTP Cookie File\n.soundcloud.com\tTRUE\t/\tTRUE\t0\toauth_token\tSECRET_COOKIE_VAL\n',
    );

    const cfg = new ConfigService({
      soundcloud: {
        enabled: true,
        cookiesFile: cookiePath,
        searchTimeoutMs: 12000,
        maxConcurrent: 2,
      },
      ytdlp: { path: 'yt-dlp' },
      youtube: { enabled: false },
    });
    const provider = new SoundCloudProvider(cfg);

    mockedExecFile.mockImplementation((_bin, args: string[], _opts, cb) => {
      const hasCookies = args.includes('--cookies');
      if (hasCookies) {
        const err = Object.assign(new Error('HTTP Error 429: Too Many Requests'), {
          stderr: 'ERROR: HTTP Error 429: Too Many Requests for cookie session SECRET_COOKIE_VAL',
        });
        cb(err, '', err.stderr);
        return {} as any;
      }
      const ndjson = JSON.stringify({
        id: '9001',
        title: 'Midnight Echoes',
        uploader: 'Afterhours Artist',
        duration: 210,
        webpage_url: 'https://soundcloud.com/afterhours/midnight-echoes',
      });
      cb(null, { stdout: ndjson, stderr: '' });
      return {} as any;
    });

    const telemetry = await provider.searchTracksWithTelemetry('midnight echoes', 10);
    expect(telemetry.status).toBe('ok');
    expect(telemetry.tracks).toHaveLength(1);
    expect(telemetry.tracks[0].externalId).toBe('afterhours/midnight-echoes');
    expect(mockedExecFile).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(telemetry)).not.toContain('SECRET_COOKIE_VAL');

    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('allows SoundCloud searches taking >8.5s (e.g. 9.2s) within configured 12000ms searchTimeoutMs', async () => {
    jest.useFakeTimers();

    const sc = {
      id: 'soundcloud',
      name: 'SoundCloud',
      isEnabled: () => true,
      getSearchTimeoutMs: () => 12000,
      getCapabilities: () => ({
        canSearchTracks: true,
        canSearchArtists: false,
        canSearchAlbums: false,
        canGetTrackDetails: true,
        canStream: true,
        canSeek: true,
        requiresAuth: false,
      }),
      searchTracks: jest.fn(),
      searchTracksWithTelemetry: jest.fn().mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  tracks: [
                    {
                      id: 'soundcloud:sc-9200',
                      provider: 'soundcloud',
                      externalId: 'sc-9200',
                      title: 'Late Night Synth',
                      artistName: 'Cloud Producer',
                      durationMs: 210_000,
                      sourceAttribution: 'SoundCloud',
                      isPlayable: true,
                      isAvailable: true,
                      playbackCapabilities: { streamType: 'direct_url', seekable: true },
                    },
                  ],
                  rawCount: 1,
                  normalizedCount: 1,
                  status: 'ok',
                }),
              9200,
            ),
          ),
      ),
    };

    const noop = (id: string) => ({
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

    const manager = new ProviderManagerService(
      noop('audius') as any,
      noop('musicbrainz') as any,
      noop('jamendo') as any,
      noop('youtube') as any,
      undefined,
      sc as any,
      undefined,
      {
        getPolicy: jest.fn().mockResolvedValue({
          vaultEnabled: true,
          deezerEnabled: false,
          soundcloudEnabled: true,
          youtubeMode: 'off',
        }),
        registerOnPolicyChanged: jest.fn(),
      } as any,
      noop('deezer') as any,
    );

    const promise = manager.searchDiscovery('Late Night Synth', 10, undefined, {
      provider: 'soundcloud',
    });
    await jest.advanceTimersByTimeAsync(9300);
    const result = await promise;

    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].provider).toBe('soundcloud');
    expect(result.providerTelemetry?.[0]?.status).toBe('ok');

    jest.useRealTimers();
  });
});
