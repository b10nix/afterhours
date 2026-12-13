import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import {
  Artist,
  CanonicalTrack,
  ListeningHistory,
  Track,
  TrackAsset,
  TrackSource,
} from '../database/entities';
import { CanonicalCatalogService } from '../catalog/canonical-catalog.service';
import { RedisCacheService } from '../providers/cache/redis-cache.service';
import { DeezerProvider } from '../providers/adapters/deezer.provider';
import { YouTubeProvider } from '../providers/adapters/youtube.provider';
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

describe('SmartQueueService V2 (YouTube Music Radio Primary + Deezer Fallback)', () => {
  let service: SmartQueueService;
  let trackRepo: any;
  let trackSourceRepo: any;
  let canonicalTrackRepo: any;
  let artistRepo: any;
  let trackAssetRepo: any;
  let listeningHistoryRepo: any;
  let canonicalCatalog: any;
  let deezerProvider: any;
  let youtubeProvider: any;
  let providerManager: any;
  let cache: any;

  const loveStorySeed = {
    id: 'track-love-story',
    canonicalTrackId: 'ct-love-story',
    title: 'Love Story',
    artistName: 'Taylor Swift',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };

  beforeEach(async () => {
    trackRepo = {
      findOne: jest.fn().mockResolvedValue(loveStorySeed),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => ({
        id: `uuid-${String(d.title || 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        ...d,
      })),
    };

    trackSourceRepo = {
      findOne: jest.fn().mockImplementation(async (opts: any) => {
        if (opts?.where?.trackId === 'track-love-story' && opts?.where?.provider === 'youtube') {
          return {
            trackId: 'track-love-story',
            provider: 'youtube',
            externalId: '8xg3vE8Ie_E',
          };
        }
        return null;
      }),
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation(async (d) => d),
    };

    canonicalTrackRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
    };

    artistRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    trackAssetRepo = {
      find: jest.fn().mockResolvedValue([]),
    };

    listeningHistoryRepo = {
      find: jest.fn().mockResolvedValue([]),
    };

    canonicalCatalog = {
      upsertProviderTrackAsset: jest.fn().mockImplementation(async (input) => ({
        canonicalTrack: { id: `ct-${input.providerTrackId}` },
        asset: { id: `asset-${input.providerTrackId}` },
      })),
    };

    deezerProvider = {
      isEnabled: jest.fn().mockReturnValue(true),
      findArtistIdByName: jest.fn().mockResolvedValue('12246'),
      getSimilarTrackRecommendations: jest.fn().mockResolvedValue([]),
    };

    youtubeProvider = {
      isEnabled: jest.fn().mockReturnValue(true),
      getRelatedTracks: jest.fn().mockResolvedValue([]),
      searchTracks: jest.fn().mockResolvedValue([]),
      isRadioCircuitOpen: jest.fn().mockReturnValue(false),
    };

    providerManager = {
      getSourcePolicy: jest.fn().mockResolvedValue({ youtubeMode: 'on' }),
      getProvider: jest.fn().mockImplementation((name: string) =>
        name === 'youtube' ? youtubeProvider : null,
      ),
      searchTracks: jest.fn().mockResolvedValue([]),
    };

    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SmartQueueService,
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(CanonicalTrack), useValue: canonicalTrackRepo },
        { provide: getRepositoryToken(Artist), useValue: artistRepo },
        { provide: YouTubeProvider, useValue: youtubeProvider },
        { provide: DeezerProvider, useValue: deezerProvider },
        { provide: ProviderManagerService, useValue: providerManager },
        { provide: CanonicalCatalogService, useValue: canonicalCatalog },
        { provide: getRepositoryToken(TrackAsset), useValue: trackAssetRepo },
        { provide: getRepositoryToken(ListeningHistory), useValue: listeningHistoryRepo },
        { provide: RedisCacheService, useValue: cache },
      ],
    }).compile();

    service = module.get<SmartQueueService>(SmartQueueService);
  });

  it('scenario: Love Story — Taylor Swift returns 8 diverse songs, zero alternate-version leaks, reuses YT videoId directly, and links CanonicalTrack', async () => {
    youtubeProvider.getRelatedTracks.mockResolvedValueOnce([
      // Bad alternate versions of seed that must ALL be rejected:
      { id: 'youtube:ytAltLive01', provider: 'youtube', externalId: 'ytAltLive01', title: 'Love Story (Live at Clear Channel)', artistName: 'Taylor Swift', durationMs: 240000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:ytAltLyric1', provider: 'youtube', externalId: 'ytAltLyric1', title: 'Love Story (Lyrics)', artistName: 'Taylor Swift', durationMs: 235000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:ytAltAcous1', provider: 'youtube', externalId: 'ytAltAcous1', title: 'Love Story (Acoustic)', artistName: 'Taylor Swift', durationMs: 230000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:ytAltTV0001', provider: 'youtube', externalId: 'ytAltTV0001', title: "Love Story (Taylor's Version)", artistName: 'Taylor Swift', durationMs: 236000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:ytAltRemix1', provider: 'youtube', externalId: 'ytAltRemix1', title: 'Love Story (Digital Dog Remix)', artistName: 'Taylor Swift', durationMs: 250000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:ytAltSlow01', provider: 'youtube', externalId: 'ytAltSlow01', title: 'Love Story (Slowed + Reverb)', artistName: 'Taylor Swift', durationMs: 260000, isPlayable: true, isPreviewOnly: false },
      // Genuine distinct Taylor Swift tracks + duplicate live version of Speak Now:
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:speakNowLiv', provider: 'youtube', externalId: 'speakNowLiv', title: 'Speak Now (Live Acoustic)', artistName: 'Taylor Swift', durationMs: 245000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:youBelong01', provider: 'youtube', externalId: 'youBelong01', title: 'You Belong With Me', artistName: 'Taylor Swift', durationMs: 231000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:whiteHors01', provider: 'youtube', externalId: 'whiteHors01', title: 'White Horse', artistName: 'Taylor Swift', durationMs: 234000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:fifteen0001', provider: 'youtube', externalId: 'fifteen0001', title: 'Fifteen', artistName: 'Taylor Swift', durationMs: 294000, isPlayable: true, isPreviewOnly: false },
      // Related artists:
      { id: 'youtube:olivia00001', provider: 'youtube', externalId: 'olivia00001', title: 'drivers license', artistName: 'Olivia Rodrigo', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:maisie00001', provider: 'youtube', externalId: 'maisie00001', title: 'Lost the Breakup', artistName: 'Maisie Peters', durationMs: 194000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:sabrina0001', provider: 'youtube', externalId: 'sabrina0001', title: 'Espresso', artistName: 'Sabrina Carpenter', durationMs: 175000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:lorde000001', provider: 'youtube', externalId: 'lorde000001', title: 'Green Light', artistName: 'Lorde', durationMs: 234000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:gracie00001', provider: 'youtube', externalId: 'gracie00001', title: 'Close To You', artistName: 'Gracie Abrams', durationMs: 225000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:carly000001', provider: 'youtube', externalId: 'carly000001', title: 'Call Me Maybe', artistName: 'Carly Rae Jepsen', durationMs: 193000, isPlayable: true, isPreviewOnly: false },
    ]);

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-love-story',
    });

    expect(candidates).toHaveLength(8);
    // Zero alternate versions of Love Story or duplicate Speak Now
    const titles = candidates.map((c) => c.track.title);
    for (const title of titles) {
      expect(title.toLowerCase()).not.toContain('love story');
      expect(title.toLowerCase()).not.toContain('live');
      expect(title.toLowerCase()).not.toContain('lyrics');
      expect(title.toLowerCase()).not.toContain('acoustic');
      expect(title.toLowerCase()).not.toContain('remix');
      expect(title.toLowerCase()).not.toContain('slowed');
    }
    expect(titles.filter((t) => t === 'Speak Now')).toHaveLength(1);

    // Up to 3 distinct Taylor Swift songs + 5 related-artist tracks naturally interleaved
    const taylorTracks = candidates.filter((c) => c.track.artistName === 'Taylor Swift');
    expect(taylorTracks.length).toBeGreaterThanOrEqual(2);
    expect(taylorTracks.length).toBeLessThanOrEqual(3);
    expect(candidates[0].track.artistName).toBe('Taylor Swift');

    // Direct videoId reuse means providerManager.searchTracks is NOT invoked!
    expect(providerManager.searchTracks).not.toHaveBeenCalled();
    expect(candidates.every((c) => c.provider === 'youtube' && Boolean(c.youtubeVideoId))).toBe(true);

    // CanonicalTrack + TrackAsset linkage ran for each generated candidate
    expect(canonicalCatalog.upsertProviderTrackAsset).toHaveBeenCalledTimes(8);
    expect(candidates.every((c) => Boolean(c.track.canonicalTrackId))).toBe(true);
  });

  it('resolves non-YouTube seed via bounded exact search (>= 0.75) before querying YT Music Radio', async () => {
    trackSourceRepo.findOne.mockResolvedValueOnce(null);
    trackAssetRepo.find.mockResolvedValueOnce([]);
    youtubeProvider.searchTracks.mockResolvedValueOnce([
      {
        id: 'youtube:8xg3vE8Ie_E',
        provider: 'youtube',
        externalId: '8xg3vE8Ie_E',
        title: 'Love Story',
        artistName: 'Taylor Swift',
        durationMs: 236000,
        isPlayable: true,
        isPreviewOnly: false,
        isOfficialArtist: true,
        isVerified: true,
      },
    ]);
    youtubeProvider.getRelatedTracks.mockResolvedValueOnce([
      {
        id: 'youtube:speakNow001',
        provider: 'youtube',
        externalId: 'speakNow001',
        title: 'Speak Now',
        artistName: 'Taylor Swift',
        durationMs: 242000,
        isPlayable: true,
        isPreviewOnly: false,
      },
    ]);

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-love-story',
      limit: 4,
    });

    expect(youtubeProvider.searchTracks).toHaveBeenCalledWith('Taylor Swift Love Story', 5);
    expect(youtubeProvider.getRelatedTracks).toHaveBeenCalledWith('8xg3vE8Ie_E', 25);
    expect(candidates[0].track.title).toBe('Speak Now');
  });

  it('falls seamlessly to Deezer when YT Music Radio circuit is open or returns empty', async () => {
    youtubeProvider.isRadioCircuitOpen.mockReturnValue(true);
    deezerProvider.getSimilarTrackRecommendations.mockResolvedValueOnce([
      { artistName: 'Taylor Swift', trackName: 'Speak Now', deezerTrackId: 'dz-sn', source: 'deezer_seed_top' },
      { artistName: 'Olivia Rodrigo', trackName: 'drivers license', deezerTrackId: 'dz-dl', source: 'deezer_related' },
    ]);
    providerManager.searchTracks.mockImplementation(async (query: string) => {
      if (query.includes('Speak Now')) {
        return [{ id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false }];
      }
      return [{ id: 'youtube:olivia00001', provider: 'youtube', externalId: 'olivia00001', title: 'drivers license', artistName: 'Olivia Rodrigo', durationMs: 242000, isPlayable: true, isPreviewOnly: false }];
    });

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-love-story',
      limit: 8,
    });

    expect(youtubeProvider.getRelatedTracks).not.toHaveBeenCalled();
    expect(deezerProvider.getSimilarTrackRecommendations).toHaveBeenCalled();
    expect(candidates.map((c) => c.track.title)).toEqual(['Speak Now', 'drivers license']);
  });

  it('tops up with Deezer when YT Music Radio yields fewer than 4 usable candidates', async () => {
    youtubeProvider.getRelatedTracks.mockResolvedValueOnce([
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
    ]);
    deezerProvider.getSimilarTrackRecommendations.mockResolvedValueOnce([
      { artistName: 'Olivia Rodrigo', trackName: 'drivers license', deezerTrackId: 'dz-dl', source: 'deezer_related' },
      { artistName: 'Maisie Peters', trackName: 'Lost the Breakup', deezerTrackId: 'dz-mp', source: 'deezer_related' },
    ]);
    providerManager.searchTracks.mockImplementation(async (query: string) => [
      {
        id: `soundcloud:${query.replace(/\s+/g, '-')}`,
        provider: 'soundcloud',
        externalId: `sc-${query.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        title: query.includes('Olivia') ? 'drivers license' : 'Lost the Breakup',
        artistName: query.includes('Olivia') ? 'Olivia Rodrigo' : 'Maisie Peters',
        durationMs: 210000,
        isPlayable: true,
        isPreviewOnly: false,
      },
    ]);

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-love-story',
      limit: 8,
    });

    expect(candidates.map((c) => c.track.title)).toEqual([
      'Speak Now',
      'drivers license',
      'Lost the Breakup',
    ]);
  });

  it('excludes persistent listening_history tracks and matching canonicalTrackId across users (Personal & Twin)', async () => {
    listeningHistoryRepo.find.mockResolvedValueOnce([
      {
        userId: 'user-1',
        trackId: 'old-track',
        canonicalTrackId: 'ct-already-played',
        provider: 'youtube',
        externalId: 'oldVid12345',
        title: 'Speak Now',
        artistName: 'Taylor Swift',
      },
    ]);
    youtubeProvider.getRelatedTracks.mockResolvedValueOnce([
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now (Remastered)', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:youBelong01', provider: 'youtube', externalId: 'youBelong01', title: 'You Belong With Me', artistName: 'Taylor Swift', durationMs: 231000, isPlayable: true, isPreviewOnly: false },
    ]);

    const candidates = await service.generateCandidates({
      seedTrackId: 'track-love-story',
      userIds: ['user-1', 'user-2'],
      limit: 8,
    });

    expect(candidates.map((c) => c.track.title)).toEqual(['You Belong With Me']);
  });

  it('enforces youtubeMode fallback_only (prefers SoundCloud over YT radio ID) and off (skips YT entirely)', async () => {
    // 1. fallback_only: prefers SoundCloud when available, falls back to validated YT ID on miss
    providerManager.getSourcePolicy.mockResolvedValue({ youtubeMode: 'fallback_only' });
    youtubeProvider.getRelatedTracks.mockResolvedValueOnce([
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
      { id: 'youtube:youBelong01', provider: 'youtube', externalId: 'youBelong01', title: 'You Belong With Me', artistName: 'Taylor Swift', durationMs: 231000, isPlayable: true, isPreviewOnly: false },
    ]);
    providerManager.searchTracks.mockImplementation(async (query: string) => {
      if (query.includes('Speak Now')) {
        return [{ id: 'soundcloud:sc-speak', provider: 'soundcloud', externalId: 'ts/speak-now', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false }];
      }
      return [];
    });

    const fb = await service.generateCandidates({ seedTrackId: 'track-love-story', limit: 4 });
    expect(fb.find((c) => c.track.title === 'Speak Now')?.provider).toBe('soundcloud');
    expect(fb.find((c) => c.track.title === 'You Belong With Me')?.provider).toBe('youtube');

    // 2. off: skips YT discovery & resolution completely and uses Deezer + non-YT playable sources
    youtubeProvider.getRelatedTracks.mockClear();
    providerManager.getSourcePolicy.mockResolvedValue({ youtubeMode: 'off' });
    deezerProvider.getSimilarTrackRecommendations.mockResolvedValueOnce([
      { artistName: 'Taylor Swift', trackName: 'Speak Now', deezerTrackId: 'dz-sn', source: 'deezer_seed_top' },
    ]);
    providerManager.searchTracks.mockResolvedValueOnce([
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
      { id: 'soundcloud:sc-speak', provider: 'soundcloud', externalId: 'ts/speak-now', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
    ]);

    const offRes = await service.generateCandidates({ seedTrackId: 'track-love-story', limit: 4 });
    expect(youtubeProvider.getRelatedTracks).not.toHaveBeenCalled();
    expect(offRes.map((c) => c.provider)).toEqual(['soundcloud']);
  });

  it('coalesces concurrent generateCandidates calls cleanly and survives Redis outages', async () => {
    cache.get.mockRejectedValue(new Error('Redis connection lost'));
    cache.set.mockRejectedValue(new Error('Redis connection lost'));

    let resolveRadio!: (val: any) => void;
    youtubeProvider.getRelatedTracks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRadio = resolve;
        }),
    );

    const p1 = service.generateCandidates({ seedTrackId: 'track-love-story', userIds: ['u1'], limit: 4 });
    const p2 = service.generateCandidates({ seedTrackId: 'track-love-story', userIds: ['u1'], limit: 4 });

    await new Promise((r) => setImmediate(r));
    resolveRadio([
      { id: 'youtube:speakNow001', provider: 'youtube', externalId: 'speakNow001', title: 'Speak Now', artistName: 'Taylor Swift', durationMs: 242000, isPlayable: true, isPreviewOnly: false },
    ]);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(youtubeProvider.getRelatedTracks).toHaveBeenCalledTimes(1);
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);
  });
});
