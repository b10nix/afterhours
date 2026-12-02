import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ConfirmM3uImportDto } from './playlists.controller';
import { PlaylistImportService } from './playlist-import.service';

describe('PlaylistImportService (M6.13 M3U/M3U8)', () => {
  let service: PlaylistImportService;
  let trackStore: any[];
  let trackSourceStore: any[];

  beforeEach(() => {
    trackStore = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Midnight City',
        artistName: 'M83',
        albumTitle: 'Hurry Up',
        durationMs: 243000,
        coverUrl: null,
        sources: [{ provider: 'telegram_vault', externalId: 'tg:-100:1' }],
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        title: 'Midnight City (Live)',
        artistName: 'M83',
        albumTitle: 'Live',
        durationMs: 260000,
        coverUrl: null,
        sources: [{ provider: 'telegram_vault', externalId: 'tg:-100:2' }],
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        title: 'Afterhours',
        artistName: 'The Weeknd',
        albumTitle: 'After Hours',
        durationMs: 361000,
        coverUrl: null,
        sources: [{ provider: 'youtube', externalId: 'ygTZZp2nkmM' }],
      },
    ];
    trackSourceStore = [
      {
        provider: 'youtube',
        externalId: 'ygTZZp2nkmM',
        trackId: '33333333-3333-4333-8333-333333333333',
        track: trackStore[2],
      },
    ];

    const trackRepo: any = {
      find: jest.fn(async () => trackStore),
      findOne: jest.fn(async ({ where }: any) => trackStore.find((t) => t.id === where.id) ?? null),
    };
    const trackSourceRepo: any = {
      findOne: jest.fn(async ({ where }: any) =>
        trackSourceStore.find(
          (s) => s.provider === where.provider && s.externalId === where.externalId,
        ) ?? null,
      ),
    };
    const playlistsService: any = {
      createPlaylist: jest.fn(async (_u, dto) => ({ id: 'pl-new', ...dto })),
      getPlaylistById: jest.fn(async (id) => ({ id, items: [] })),
    };

    service = new PlaylistImportService(trackRepo, trackSourceRepo, playlistsService);
  });

  it('parses UTF-8 BOM, CRLF/LF, #PLAYLIST, #EXTINF, duplicates, local paths, and YouTube URLs safely', () => {
    const raw =
      '\uFEFF#EXTM3U\r\n' +
      '#PLAYLIST:Night Drive\r\n' +
      '#EXTINF:243,M83 - Midnight City\r\n' +
      'C:\\Users\\Evil\\../../etc/passwd.mp3\r\n' +
      '#EXTINF:361,The Weeknd - Afterhours\r\n' +
      'https://www.youtube.com/watch?v=ygTZZp2nkmM\r\n' +
      '#EXTINF:243,M83 - Midnight City\r\n' +
      '/local/M83 - Midnight City.mp3\r\n' +
      'https://evil.example.com/payload.mp3\r\n';

    const parsed = service.parseM3uContent(raw);
    expect(parsed.detectedTitle).toBe('Night Drive');
    expect(parsed.entries).toHaveLength(4);
    expect(parsed.entries[0].sourceType).toBe('local_path');
    expect(parsed.entries[0].artist).toBe('M83');
    expect(parsed.entries[0].title).toBe('Midnight City');
    expect(parsed.entries[1].recognizedExternalId).toBe('ygTZZp2nkmM');
    expect(parsed.entries[2].isDuplicate).toBe(true);
    expect(parsed.entries[3].sourceType).toBe('remote_url');
  });

  it('rejects HLS streaming manifests', () => {
    expect(() =>
      service.parseM3uContent('#EXTM3U\n#EXT-X-TARGETDURATION:10\nseg0.ts'),
    ).toThrow(BadRequestException);
  });

  it('matches catalog tracks by artist+title, preserves Live/Remix versions, and rejects title-only matching', async () => {
    const raw =
      '#EXTM3U\n' +
      '#EXTINF:243,M83 - Midnight City\n' +
      'track1.mp3\n' +
      '#EXTINF:260,M83 - Midnight City (Live)\n' +
      'track2.mp3\n' +
      '#EXTINF:200,Midnight City\n' +
      'no_artist.mp3\n' +
      '#EXTINF:361,The Weeknd - Afterhours\n' +
      'https://youtu.be/ygTZZp2nkmM\n' +
      'https://arbitrary-cdn.example.com/stream.mp3\n';

    const preview = await service.previewM3uImport({ content: raw, filename: 'test.m3u8' });
    expect(preview.entries[0].status).toBe('exact_match');
    expect(preview.entries[0].selectedTrackId).toBe('11111111-1111-4111-8111-111111111111');
    expect(preview.entries[1].selectedTrackId).toBe('22222222-2222-4222-8222-222222222222');
    // Missing artist -> never matches by title alone
    expect(preview.entries[2].status).toBe('unmatched');
    expect(preview.entries[2].selectedTrackId).toBeNull();
    // Exact YouTube source match
    expect(preview.entries[3].status).toBe('exact_match');
    expect(preview.entries[3].selectedTrackId).toBe('33333333-3333-4333-8333-333333333333');
    // Arbitrary remote URL rejected
    expect(preview.entries[4].status).toBe('unavailable');
  });

  it('safely normalizes %20, %25, %%%, malformed % sequences, and Song - Artist without crashing', async () => {
    const raw =
      '#EXTM3U\n' +
      'M83%20-%20Midnight%20City.mp3\n' +
      'Midnight%20City%20-%20M83.flac\n' +
      'Midnight City %%% M83.m4a\n' +
      'Song%25Name.mp3\n' +
      'Song%2520Name.mp3\n' +
      'Song%%%Name.mp3\n' +
      'Broken%ZZ%E0%A4%A.mp3\n';

    const preview = await service.previewM3uImport({ content: raw, filename: 'encoded.m3u8' });
    expect(preview.entries).toHaveLength(7);

    // M83%20-%20Midnight%20City.mp3 -> Artist - Song exact match
    expect(preview.entries[0].status).toBe('exact_match');
    expect(preview.entries[0].artist).toBe('M83');
    expect(preview.entries[0].title).toBe('Midnight City');
    expect(preview.entries[0].selectedTrackId).toBe('11111111-1111-4111-8111-111111111111');

    // Midnight%20City%20-%20M83.flac -> Song - Artist orientation matched confidently
    expect(preview.entries[1].status).toBe('exact_match');
    expect(preview.entries[1].selectedTrackId).toBe('11111111-1111-4111-8111-111111111111');

    // Midnight City %%% M83.m4a -> %%% separator matched confidently
    expect(preview.entries[2].status).toBe('exact_match');
    expect(preview.entries[2].selectedTrackId).toBe('11111111-1111-4111-8111-111111111111');

    // Literal %25 -> Song%Name -> unmatched (no artist, no crash)
    expect(preview.entries[3].status).toBe('unmatched');
    expect(preview.entries[3].title).toBe('Song Name');

    // %2520 -> %20 (no double-decoding to space)
    expect(preview.entries[4].status).toBe('unmatched');
    expect(preview.entries[4].title).toBe('Song 20Name');

    // Song%%%Name.mp3 -> sensible normalization, no crash
    expect(preview.entries[5].status).toBe('unmatched');
    expect(preview.entries[5].title).toBe('Song Name');

    // Malformed %ZZ%E0%A4%A -> no URIError crash
    expect(preview.entries[6].status).toBe('unmatched');
  });

  it('validates ConfirmM3uImportDto with nested entries and confirms mixed catalog + YouTube + excluded entries', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    });

    const payload = {
      title: 'Road Trip',
      isPublic: true,
      entries: [
        {
          position: 0,
          trackId: '11111111-1111-4111-8111-111111111111',
          provider: 'telegram_vault',
          externalId: 'tg:-100:1',
          title: 'Midnight City',
          artistName: 'M83',
          durationMs: 243000,
          coverUrl: null,
          exclude: false,
        },
        {
          position: 1,
          trackId: null,
          provider: 'youtube',
          externalId: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up',
          artistName: 'Rick Astley',
          durationMs: 213000,
          coverUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
          exclude: false,
        },
        {
          position: 2,
          trackId: null,
          provider: null,
          externalId: null,
          title: 'Unmatched Song',
          artistName: null,
          durationMs: 0,
          coverUrl: null,
          exclude: true,
        },
      ],
    };

    const validated = await pipe.transform(payload, {
      type: 'body',
      metatype: ConfirmM3uImportDto,
    });
    expect(validated.entries).toHaveLength(3);

    // Mock save/create for YouTube track materialization
    const createdTrackId = '44444444-4444-4444-8444-444444444444';
    (service as any).trackRepo.create = jest.fn((x) => x);
    (service as any).trackRepo.save = jest.fn(async (x) => ({ id: createdTrackId, ...x }));
    (service as any).trackSourceRepo.create = jest.fn((x) => x);
    (service as any).trackSourceRepo.save = jest.fn(async (x) => x);

    const res = await service.confirmM3uImport('user-1', validated);
    expect(res.importedCount).toBe(2);
    expect(res.excludedCount).toBe(1);
    expect((service as any).playlistsService.createPlaylist).toHaveBeenCalledWith('user-1', {
      title: 'Road Trip',
      description: undefined,
      isPublic: true,
      trackIds: ['11111111-1111-4111-8111-111111111111', createdTrackId],
    });
  });

  it('rejects non-UUID trackId in confirmM3uImport with BadRequestException', async () => {
    await expect(
      service.confirmM3uImport('user-1', {
        title: 'Bad',
        entries: [
          {
            position: 0,
            trackId: 'youtube:abc123',
            exclude: false,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
