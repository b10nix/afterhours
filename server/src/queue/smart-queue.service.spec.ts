import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { Artist, CanonicalTrack, Track, TrackSource } from '../database/entities';
import { DeezerProvider } from '../providers/adapters/deezer.provider';
import { ProviderManagerService } from '../providers/provider-manager.service';
import {
  buildQueuePrewarmHints,
  SmartQueueService,
} from './smart-queue.service';

describe('SmartQueueService (Deezer Primary Recommendation Engine)', () => {
  let service: SmartQueueService;
  let trackRepo: any;
  let trackSourceRepo: any;
  let canonicalTrackRepo: any;
  let artistRepo: any;
  let deezerProvider: any;
  let providerManager: any;

  const seedTrack = {
    id: 'track-about-you',
    title: 'About You',
    artistName: 'The 1975',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };

  beforeEach(async () => {
    trackRepo = {
      findOne: jest.fn().mockResolvedValue(seedTrack),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => ({
        id: `uuid-${String(d.title || 'x').toLowerCase().replace(/\s+/g, '-')}`,
        ...d,
      })),
    };

    trackSourceRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
    };

    canonicalTrackRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    artistRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    deezerProvider = {
      getSimilarTrackRecommendations: jest.fn().mockResolvedValue([
        {
          artistName: 'The 1975',
          trackName: 'Robbers',
          deezerTrackId: 'dz-robbers',
          source: 'deezer_radio',
        },
        {
          artistName: 'Cigarettes After Sex',
          trackName: 'Apocalypse',
          deezerTrackId: 'dz-apoc',
          source: 'deezer_radio',
        },
        {
          artistName: 'Weak Artist',
          trackName: 'Unresolvable Track',
          deezerTrackId: 'dz-weak',
          source: 'deezer_related',
        },
      ]),
    };

    providerManager = {
      getSourcePolicy: jest.fn().mockResolvedValue({ youtubeMode: 'on' }),
      getProvider: jest.fn().mockReturnValue(null),
      searchTracks: jest.fn().mockImplementation(async (query: string) => {
        if (query.includes('Robbers')) {
          return [
            {
              id: 'youtube:robbers-karaoke',
              provider: 'youtube',
              externalId: 'robbers-karaoke',
              title: 'The 1975 - Robbers (Karaoke Version)',
              artistName: 'Karaoke Channel',
              durationMs: 250000,
              isPlayable: true,
              isPreviewOnly: false,
            },
            {
              id: 'youtube:yt-robbers-123',
              provider: 'youtube',
              externalId: 'yt-robbers-123',
              title: 'Robbers (Official Video)',
              artistName: 'The 1975',
              durationMs: 254000,
              isPlayable: true,
              isPreviewOnly: false,
            },
          ];
        }
        if (query.includes('Apocalypse')) {
          return [
            {
              id: 'soundcloud:cas/apocalypse',
              provider: 'soundcloud',
              externalId: 'cas/apocalypse',
              title: 'Apocalypse',
              artistName: 'Cigarettes After Sex',
              durationMs: 290000,
              isPlayable: true,
              isPreviewOnly: false,
            },
          ];
        }
        return [
          {
            id: 'youtube:unrelated-999',
            provider: 'youtube',
            externalId: 'unrelated-999',
            title: 'Random Lo-Fi Mix',
            artistName: 'Someone Else',
            durationMs: 200000,
            isPlayable: true,
            isPreviewOnly: false,
          },
        ];
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SmartQueueService,
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(CanonicalTrack), useValue: canonicalTrackRepo },
        { provide: getRepositoryToken(Artist), useValue: artistRepo },
        { provide: DeezerProvider, useValue: deezerProvider },
        { provide: ProviderManagerService, useValue: providerManager },
      ],
    }).compile();

    service = module.get<SmartQueueService>(SmartQueueService);
  });

  it('discovers tracks solely via Deezer, rejects weak/karaoke matches, and persists actual playable provider identity', async () => {
    const candidates = await service.generateCandidates({
      seedTrackId: 'track-about-you',
      limit: 4,
    });

    expect(candidates).toHaveLength(2);
    expect(candidates[0].track.title).toBe('Robbers');
    expect(candidates[0].provider).toBe('youtube');
    expect(candidates[0].youtubeVideoId).toBe('yt-robbers-123');
    expect(candidates[0].reason).toContain('Artist radio');

    expect(candidates[1].track.title).toBe('Apocalypse');
    expect(candidates[1].provider).toBe('soundcloud');
    expect(candidates[1].externalId).toBe('cas/apocalypse');
    expect(candidates[1].youtubeVideoId).toBeUndefined();
    expect(trackSourceRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'soundcloud',
        externalId: 'cas/apocalypse',
      }),
    );
  });

  it('resolves Deezer artistId from attached Track.artist, CanonicalTrack.artistCredits, or Artist catalog before calling Deezer', async () => {
    trackRepo.findOne.mockResolvedValueOnce({
      ...seedTrack,
      artist: { id: 'a-1', provider: 'deezer', providerArtistId: '7575', name: 'The 1975' },
    });
    await service.generateCandidates({ seedTrackId: 'track-about-you', limit: 2 });
    expect(deezerProvider.getSimilarTrackRecommendations).toHaveBeenLastCalledWith(
      'The 1975',
      'About You',
      expect.any(Number),
      expect.objectContaining({ artistId: '7575' }),
    );

    // CanonicalTrack credit fallback
    trackRepo.findOne.mockResolvedValueOnce(null);
    canonicalTrackRepo.findOne.mockResolvedValueOnce({
      id: 'ct-seed-1',
      title: 'About You',
      primaryArtist: 'The 1975',
      artistCredits: [{ artist: { provider: 'deezer', providerArtistId: '8888' } }],
    });
    await service.generateCandidates({ seedTrackId: 'ct-seed-1', limit: 2 });
    expect(deezerProvider.getSimilarTrackRecommendations).toHaveBeenLastCalledWith(
      'The 1975',
      'About You',
      expect.any(Number),
      expect.objectContaining({ artistId: '8888' }),
    );

    // Artist repo fallback
    trackRepo.findOne.mockResolvedValueOnce(null);
    canonicalTrackRepo.findOne.mockResolvedValueOnce(null);
    artistRepo.findOne.mockResolvedValueOnce({
      provider: 'deezer',
      providerArtistId: '9999',
      nameNormalized: 'the 1975',
    });
    await service.generateCandidates({
      seedTrackId: null,
      seedArtist: 'The 1975',
      seedTitle: 'About You',
      limit: 2,
    });
    expect(deezerProvider.getSimilarTrackRecommendations).toHaveBeenLastCalledWith(
      'The 1975',
      'About You',
      expect.any(Number),
      expect.objectContaining({ artistId: '9999' }),
    );
  });

  it('returns empty array gracefully on Deezer errors or ambiguous empty lookups without throwing', async () => {
    deezerProvider.getSimilarTrackRecommendations.mockRejectedValueOnce(new Error('Deezer 503'));
    expect(await service.generateCandidates({ seedTrackId: 'track-about-you', limit: 4 })).toEqual([]);

    deezerProvider.getSimilarTrackRecommendations.mockResolvedValueOnce([]);
    expect(await service.generateCandidates({ seedTrackId: 'track-about-you', limit: 4 })).toEqual([]);
  });

  it('excludes seed track, active queue items, recentlyPlayedTrackIds, duplicate asset IDs, and enforces diversity caps', async () => {
    deezerProvider.getSimilarTrackRecommendations.mockResolvedValueOnce([
      { artistName: 'The 1975', trackName: 'About You', source: 'deezer_radio' },
      { artistName: 'The 1975', trackName: 'Robbers', source: 'deezer_radio' },
      { artistName: 'The 1975', trackName: 'Somebody Else', source: 'deezer_radio' },
      { artistName: 'Cigarettes After Sex', trackName: 'Apocalypse', source: 'deezer_related' },
      { artistName: 'Cigarettes After Sex', trackName: 'Sunsetz', source: 'deezer_related' },
      { artistName: 'Alvvays', trackName: 'Archie', source: 'deezer_related' },
    ]);

    // Pretend "Somebody Else" is already recently played by track ID
    trackRepo.find.mockResolvedValueOnce([
      { id: 'recent-track-1', artistName: 'The 1975', title: 'Somebody Else' },
    ]);

    providerManager.searchTracks.mockImplementation(async (query: string) => [
      {
        id: `soundcloud:${query.replace(/\s+/g, '-')}`,
        provider: 'soundcloud',
        externalId: query.toLowerCase().replace(/\s+/g, '-'),
        title: query.replace(/^(The 1975|Cigarettes After Sex|Alvvays)\s+/, ''),
        artistName: query.startsWith('The 1975')
          ? 'The 1975'
          : query.startsWith('Cigarettes After Sex')
            ? 'Cigarettes After Sex'
            : 'Alvvays',
        durationMs: 210000,
        isPlayable: true,
        isPreviewOnly: false,
      },
    ]);

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-about-you',
      recentlyPlayedTrackIds: ['recent-track-1'],
      limit: 4,
    });

    const titles = candidates.map((c) => c.track.title);
    expect(titles).not.toContain('About You');
    expect(titles).not.toContain('Somebody Else');
    expect(titles).toContain('Robbers');
    expect(titles).toContain('Apocalypse');
    expect(titles).toContain('Archie');
  });

  it('never inserts Deezer 30s previews as playable tracks, while allowing genuine short full-length songs', async () => {
    providerManager.searchTracks.mockImplementation(async (query: string) => {
      if (query.includes('Robbers')) {
        return [
          {
            id: 'deezer:999',
            provider: 'deezer',
            externalId: '999',
            title: 'Robbers',
            artistName: 'The 1975',
            durationMs: 30000,
            isPlayable: false,
            isPreviewOnly: true,
          },
          {
            id: 'soundcloud:the-1975/robbers-short',
            provider: 'soundcloud',
            externalId: 'the-1975/robbers-short',
            title: 'Robbers',
            artistName: 'The 1975',
            durationMs: 25000,
            isPlayable: true,
            isPreviewOnly: false,
          },
        ];
      }
      return [];
    });

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-about-you',
      limit: 2,
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].provider).toBe('soundcloud');
    expect(candidates[0].externalId).toBe('the-1975/robbers-short');
  });

  it('respects youtubeMode policy (off vs fallback_only vs on)', async () => {
    // When youtubeMode === 'off', YouTube candidates must NEVER be returned even if returned by search
    providerManager.getSourcePolicy.mockResolvedValue({ youtubeMode: 'off' });
    const offRes = await service.generateCandidates({ seedTrackId: 'track-about-you', limit: 4 });
    expect(offRes.every((c) => c.provider !== 'youtube')).toBe(true);
    expect(offRes.map((c) => c.provider)).toEqual(['soundcloud']);

    // When youtubeMode === 'fallback_only', SoundCloud misses trigger YouTube provider fallback
    providerManager.getSourcePolicy.mockResolvedValue({ youtubeMode: 'fallback_only' });
    const ytFallbackProvider = {
      isEnabled: () => true,
      searchTracks: jest.fn().mockResolvedValue([
        {
          id: 'youtube:yt-robbers-123',
          provider: 'youtube',
          externalId: 'yt-robbers-123',
          title: 'Robbers',
          artistName: 'The 1975',
          durationMs: 254000,
          isPlayable: true,
          isPreviewOnly: false,
        },
      ]),
    };
    providerManager.getProvider.mockReturnValue(ytFallbackProvider);
    providerManager.searchTracks.mockImplementation(async (query: string) => {
      if (query.includes('Apocalypse')) {
        return [
          {
            id: 'soundcloud:cas/apocalypse',
            provider: 'soundcloud',
            externalId: 'cas/apocalypse',
            title: 'Apocalypse',
            artistName: 'Cigarettes After Sex',
            durationMs: 290000,
            isPlayable: true,
            isPreviewOnly: false,
          },
        ];
      }
      return [];
    });

    const fallbackRes = await service.generateCandidates({ seedTrackId: 'track-about-you', limit: 4 });
    expect(fallbackRes.find((c) => c.track.title === 'Robbers')?.provider).toBe('youtube');
    expect(fallbackRes.find((c) => c.track.title === 'Apocalypse')?.provider).toBe('soundcloud');
  });

  it('builds pre-warm metadata hints cleanly', () => {
    const hints = buildQueuePrewarmHints(
      'track-current',
      [
        { trackId: 'manual-1', origin: 'manual' },
        { trackId: 'manual-2', origin: 'manual' },
        { trackId: 'smart-1', origin: 'smart' },
      ],
      14,
    );

    expect(hints).toEqual({
      currentTrackId: 'track-current',
      nextManualTrackId: 'manual-1',
      secondManualTrackId: 'manual-2',
      smartTrackIds: ['smart-1'],
      queueRevision: 14,
    });
  });

  it('verifies Last.fm is completely removed from SmartQueue, ProvidersModule, Config, and Docker Compose', () => {
    const serverRoot = path.resolve(__dirname, '../..');
    const repoRoot = path.resolve(serverRoot, '..');

    expect(fs.existsSync(path.join(serverRoot, 'src/providers/adapters/lastfm.provider.ts'))).toBe(false);
    expect(fs.existsSync(path.join(serverRoot, 'src/providers/adapters/lastfm.provider.spec.ts'))).toBe(false);

    const smartQueueSrc = fs.readFileSync(path.join(__dirname, 'smart-queue.service.ts'), 'utf-8');
    expect(smartQueueSrc).not.toMatch(/LastFmProvider|lastfm\.provider|LASTFM_API_KEY/);

    const providersModSrc = fs.readFileSync(path.join(serverRoot, 'src/providers/providers.module.ts'), 'utf-8');
    expect(providersModSrc).not.toMatch(/LastFmProvider|lastfm\.provider/);

    const configSrc = fs.readFileSync(path.join(serverRoot, 'src/config/configuration.ts'), 'utf-8');
    expect(configSrc).not.toMatch(/LASTFM_API_KEY|lastfm/);

    const composeDev = fs.readFileSync(path.join(repoRoot, 'deploy/docker-compose.yml'), 'utf-8');
    const composeVps = fs.readFileSync(path.join(repoRoot, 'deploy/docker-compose.vps.yml'), 'utf-8');
    expect(composeDev).not.toContain('LASTFM_');
    expect(composeVps).not.toContain('LASTFM_');
  });
});
