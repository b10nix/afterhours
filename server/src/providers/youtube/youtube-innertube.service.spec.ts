import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from '../cache/redis-cache.service';
import { ParsedInnertubeVideo, YouTubeInnertubeService } from './youtube-innertube.service';

describe('YouTubeInnertubeService', () => {
  let service: YouTubeInnertubeService;
  let cache: jest.Mocked<RedisCacheService>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.searchCacheTtlSec') return 300;
        if (key === 'youtube.metadataCacheTtlSec') return 900;
        return def;
      }),
    } as unknown as jest.Mocked<ConfigService>;

    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<RedisCacheService>;

    service = new YouTubeInnertubeService(configService, cache);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses videoRenderer strictly preserving official badges and filtering shorts/live streams', () => {
    const official = service.parseVideoRenderer({
      videoId: 'dQw4w9WgXcQ',
      title: { runs: [{ text: 'Rick Astley - Never Gonna Give You Up (Official Video)' }] },
      ownerText: { runs: [{ text: 'Rick Astley' }] },
      ownerBadges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_OFFICIAL_ARTIST' } }],
      lengthText: { simpleText: '3:33' },
      viewCountText: { simpleText: '1.5B views' },
    });

    expect(official).not.toBeNull();
    expect(official!.isOfficialArtist).toBe(true);
    expect(official!.isVerified).toBe(true);
    expect(official!.durationSec).toBe(213);
    expect(official!.views).toBe(1_500_000_000);

    const verifiedArtist2026 = service.parseVideoRenderer({
      videoId: 'e-ORhEE9VVg',
      title: { runs: [{ text: 'Taylor Swift - Blank Space' }] },
      ownerText: { runs: [{ text: 'Taylor Swift' }] },
      ownerBadges: [
        {
          metadataBadgeRenderer: {
            icon: { iconType: 'AUDIO_BADGE' },
            style: 'BADGE_STYLE_TYPE_VERIFIED_ARTIST',
            tooltip: 'Official Artist Channel',
          },
        },
      ],
      lengthText: { simpleText: '4:32' },
      viewCountText: { simpleText: '3.5B views' },
    });
    expect(verifiedArtist2026?.isOfficialArtist).toBe(true);
    expect(verifiedArtist2026?.isVerified).toBe(true);

    const liveStream = service.parseVideoRenderer({
      videoId: 'live1234567',
      title: { simpleText: '24/7 Lofi Beats Live' },
      lengthText: { simpleText: 'LIVE' },
    });
    expect(liveStream).toBeNull();

    const shortClip = service.parseVideoRenderer({
      videoId: 'short123456',
      title: { simpleText: 'Quick teaser #shorts' },
      lengthText: { simpleText: '0:18' },
    });
    expect(shortClip).toBeNull();
  });

  it('ranks official artist releases above karaoke, tutorials, reactions, and unofficial covers while keeping legitimate versions', () => {
    const candidates: ParsedInnertubeVideo[] = [
      {
        videoId: 'react123456',
        title: 'Vocal Coach REACTS to Taylor Swift - Blank Space!',
        channelName: 'Reaction Guy',
        durationSec: 420,
        views: 2_000_000,
        isOfficialArtist: false,
        isVerified: true,
        isTopicChannel: false,
        thumbnail: 'https://i.ytimg.com/vi/react123456/hqdefault.jpg',
      },
      {
        videoId: 'karaoke1234',
        title: 'Blank Space - Taylor Swift (Karaoke Version)',
        channelName: 'Sing King',
        durationSec: 231,
        views: 5_000_000,
        isOfficialArtist: false,
        isVerified: true,
        isTopicChannel: false,
        thumbnail: 'https://i.ytimg.com/vi/karaoke1234/hqdefault.jpg',
      },
      {
        videoId: 'taylorsver1',
        title: "Blank Space (Taylor's Version) (Lyric Video)",
        channelName: 'Taylor Swift',
        durationSec: 232,
        views: 30_000_000,
        isOfficialArtist: true,
        isVerified: true,
        isTopicChannel: false,
        thumbnail: 'https://i.ytimg.com/vi/taylorsver1/hqdefault.jpg',
      },
      {
        videoId: 'official123',
        title: 'Taylor Swift - Blank Space (Official Music Video)',
        channelName: 'Taylor Swift',
        durationSec: 272,
        views: 3_500_000_000,
        isOfficialArtist: true,
        isVerified: true,
        isTopicChannel: false,
        thumbnail: 'https://i.ytimg.com/vi/official123/hqdefault.jpg',
      },
    ];

    const ranked = service.rankAndFilterVideos(candidates, 'Taylor Swift Blank Space');
    expect(ranked.map((v) => v.videoId).slice(0, 2)).toEqual(['official123', 'taylorsver1']);
    expect(ranked[ranked.length - 1].videoId).toBe('react123456');

    // Explicit karaoke query should respect user intent and promote karaoke
    const karaokeRanked = service.rankAndFilterVideos(candidates, 'Taylor Swift Blank Space karaoke');
    expect(karaokeRanked[0].videoId).toBe('karaoke1234');
  });

  it('fetches InnerTube video search, playlists, and continuation tokens', async () => {
    const fetchMock = jest.spyOn(global, 'fetch' as any);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          contents: {
            twoColumnSearchResultsRenderer: {
              primaryContents: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            videoRenderer: {
                              videoId: 'e-ORhEE9VVg',
                              title: { simpleText: 'Taylor Swift - Blank Space' },
                              ownerText: { runs: [{ text: 'Taylor Swift' }] },
                              ownerBadges: [{ metadataBadgeRenderer: { style: 'OFFICIAL_ARTIST_BADGE' } }],
                              lengthText: { simpleText: '4:32' },
                              viewCountText: { simpleText: '3.4B views' },
                            },
                          },
                        ],
                      },
                    },
                    {
                      continuationItemRenderer: {
                        continuationEndpoint: {
                          continuationCommand: { token: 'CONT_PAGE_2' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          contents: {
            twoColumnSearchResultsRenderer: {
              primaryContents: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            playlistRenderer: {
                              playlistId: 'PL_TS_1989',
                              title: { simpleText: "1989 (Taylor's Version)" },
                              shortBylineText: { runs: [{ text: 'Taylor Swift' }] },
                              videoCount: '21',
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      } as any);

    const res = await service.searchDiscovery('Taylor Swift Blank Space', 10);
    expect(res.tracks).toHaveLength(1);
    expect(res.tracks[0].id).toBe('youtube:e-ORhEE9VVg');
    expect(res.tracks[0].isOfficialArtist).toBe(true);
    expect(res.playlists).toHaveLength(1);
    expect(res.playlists[0].externalId).toBe('PL_TS_1989');
    expect(res.continuation).toBe('CONT_PAGE_2');
  });

  it('discovers deduplicated related tracks via YouTube Music InnerTube excluding active videoId', async () => {
    const fetchMock = jest.spyOn(global, 'fetch' as any);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          contents: {
            singleColumnMusicWatchNextResultsRenderer: {
              tabbedRenderer: {
                watchNextTabbedResultsRenderer: {
                  tabs: [
                    {
                      tabRenderer: {
                        content: {
                          musicQueueRenderer: {
                            content: {
                              playlistPanelRenderer: {
                                contents: [
                                  {
                                    playlistPanelVideoRenderer: {
                                      videoId: 'dQw4w9WgXcQ',
                                      title: { runs: [{ text: 'Never Gonna Give You Up' }] },
                                      shortBylineText: { runs: [{ text: 'Rick Astley' }] },
                                      lengthText: { simpleText: '3:33' },
                                    },
                                  },
                                  {
                                    automixPreviewVideoRenderer: {
                                      content: {
                                        automixPlaylistVideoRenderer: {
                                          navigationEndpoint: {
                                            watchPlaylistEndpoint: {
                                              playlistId: 'RDAMVMdQw4w9WgXcQ',
                                              params: 'wAEB',
                                            },
                                          },
                                        },
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          contents: {
            singleColumnMusicWatchNextResultsRenderer: {
              tabbedRenderer: {
                watchNextTabbedResultsRenderer: {
                  tabs: [
                    {
                      tabRenderer: {
                        content: {
                          musicQueueRenderer: {
                            content: {
                              playlistPanelRenderer: {
                                contents: [
                                  {
                                    playlistPanelVideoRenderer: {
                                      videoId: 'dQw4w9WgXcQ',
                                      title: { runs: [{ text: 'Never Gonna Give You Up' }] },
                                      shortBylineText: { runs: [{ text: 'Rick Astley' }] },
                                      lengthText: { simpleText: '3:33' },
                                    },
                                  },
                                  {
                                    playlistPanelVideoRenderer: {
                                      videoId: 'yPYZpwSpKmA',
                                      title: { runs: [{ text: 'Together Forever' }] },
                                      shortBylineText: { runs: [{ text: 'Rick Astley' }] },
                                      lengthText: { simpleText: '3:25' },
                                    },
                                  },
                                  {
                                    playlistPanelVideoRenderer: {
                                      videoId: 'dupTogether1',
                                      title: { runs: [{ text: 'Together Forever (Official Video)' }] },
                                      shortBylineText: { runs: [{ text: 'Rick Astley - Topic' }] },
                                      lengthText: { simpleText: '3:25' },
                                    },
                                  },
                                  {
                                    playlistPanelVideoRenderer: {
                                      videoId: 'djV11Xbc914',
                                      title: { runs: [{ text: 'Take On Me' }] },
                                      shortBylineText: { runs: [{ text: 'a-ha' }] },
                                      lengthText: { simpleText: '3:48' },
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
      } as any)
      .mockResolvedValue({
        ok: true,
        json: async () => ({}),
      } as any);

    const related = await service.getRelatedTracks('dQw4w9WgXcQ', 10);
    expect(related.map((t) => t.externalId)).toEqual(['yPYZpwSpKmA', 'djV11Xbc914']);
    expect(related[0].artistName).toBe('Rick Astley');
  });
});

describe('YouTubeInnertubeService — Smart Queue V2 Circuit Breaker, Cache & Single-Flight', () => {
  let service: YouTubeInnertubeService;
  let cache: jest.Mocked<RedisCacheService>;
  let configService: jest.Mocked<ConfigService>;

  const makeRadioPayload = (items: Array<{ videoId: string; title: string; artist: string }>) => ({
    contents: {
      singleColumnMusicWatchNextResultsRenderer: {
        tabbedRenderer: {
          watchNextTabbedResultsRenderer: {
            tabs: [
              {
                tabRenderer: {
                  content: {
                    musicQueueRenderer: {
                      content: {
                        playlistPanelRenderer: {
                          contents: items.map((i) => ({
                            playlistPanelVideoRenderer: {
                              videoId: i.videoId,
                              title: { runs: [{ text: i.title }] },
                              shortBylineText: { runs: [{ text: i.artist }] },
                              lengthText: { simpleText: '3:55' },
                            },
                          })),
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-13T12:00:00Z'));

    configService = {
      get: jest.fn((_k: string, def?: any) => def),
    } as unknown as jest.Mocked<ConfigService>;

    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<RedisCacheService>;

    service = new YouTubeInnertubeService(configService, cache);
    service.resetRadioCircuitState();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('caches up to 25 radio results under smartqueue:v2:ytm:radio:{videoId} and deduplicates alternate versions', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () =>
          makeRadioPayload([
            { videoId: 'seedVid1111', title: 'Love Story', artist: 'Taylor Swift' },
            { videoId: 'altLive1111', title: 'Speak Now (Live Acoustic)', artist: 'Taylor Swift' },
            { videoId: 'speakNow111', title: 'Speak Now', artist: 'Taylor Swift' },
            { videoId: 'dupSlow1111', title: 'Speak Now (Slowed + Reverb)', artist: 'Taylor Swift' },
            { videoId: 'youBelong11', title: 'You Belong With Me', artist: 'Taylor Swift' },
          ]),
      } as any)
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({}),
      } as any);
    global.fetch = fetchMock as any;

    const results = await service.getRelatedTracks('seedVid1111', 8);
    expect(results.map((r) => r.externalId)).toEqual(['speakNow111', 'youBelong11']);
    expect(cache.set).toHaveBeenCalledWith(
      'smartqueue:v2:ytm:radio:seedVid1111',
      expect.any(Array),
      1800,
    );
  });

  it('coalesces concurrent getRelatedTracks calls for the same seed via single-flight', async () => {
    let resolveFetch!: (val: any) => void;
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as any);
    global.fetch = fetchMock as any;

    const p1 = service.getRelatedTracks('dQw4w9WgXcQ', 8);
    const p2 = service.getRelatedTracks('dQw4w9WgXcQ', 5);

    for (let i = 0; i < 20 && !resolveFetch; i++) {
      await Promise.resolve();
    }
    resolveFetch({
      ok: true,
      status: 200,
      json: async () =>
        makeRadioPayload([
          { videoId: 'yPYZpwSpKmA', title: 'Together Forever', artist: 'Rick Astley' },
          { videoId: 'djV11Xbc914', title: 'Take On Me', artist: 'a-ha' },
        ]),
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    // 1 YTM Music call + 1 Watch Next fallback (because < 5 tracks in payload), NOT 2x YTM calls
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r1).toHaveLength(2);
    expect(r2).toHaveLength(2);
  });

  it('opens circuit immediately on HTTP 429, short-circuits during cooldown, and recovers on half-open probe', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
    } as any);
    global.fetch = fetchMock as any;

    expect(await service.getRelatedTracks('dQw4w9WgXcQ', 8)).toEqual([]);
    const statusOpen = service.getRadioCircuitStatus();
    expect(statusOpen.state).toBe('open');
    expect(statusOpen.openCount).toBe(1);
    expect(statusOpen.cooldownRemainingMs).toBeGreaterThan(0);

    // Subsequent call during open window short-circuits without hitting fetch
    expect(await service.getRelatedTracks('otherVid111', 8)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Advance past 60s base cooldown -> half-open probe succeeds (mock both YTM + optional watch fallback cleanly)
    jest.advanceTimersByTime(61_000);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () =>
          makeRadioPayload([
            { videoId: 'speakNow001', title: 'Speak Now', artist: 'Taylor Swift' },
          ]),
      } as any)
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as any);

    const recovered = await service.getRelatedTracks('otherVid111', 8);
    expect(recovered.map((t) => t.externalId)).toEqual(['speakNow001']);
    expect(service.getRadioCircuitStatus().state).toBe('closed');
    expect(service.getRadioCircuitStatus().consecutiveFailures).toBe(0);
  });

  it('opens circuit after 2 consecutive 5xx/network failures, doubles backoff on failed probe, and does NOT trip on empty 200 OK', async () => {
    // Empty 200 OK must NOT trip circuit (both YTM next and Watch Next return empty 200)
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as any);
    global.fetch = fetchMock as any;

    expect(await service.getRelatedTracks('emptySeed01', 8)).toEqual([]);
    expect(await service.getRelatedTracks('emptySeed02', 8)).toEqual([]);
    expect(await service.getRelatedTracks('emptySeed03', 8)).toEqual([]);
    expect(service.getRadioCircuitStatus().state).toBe('closed');
    expect(service.getRadioCircuitStatus().consecutiveFailures).toBe(0);

    // 2 consecutive 5xx / timeout errors on music.youtube.com trip the breaker
    let ytmCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('music.youtube.com')) {
        ytmCalls += 1;
        if (ytmCalls === 1) throw new Error('ETIMEDOUT');
        if (ytmCalls === 2) return { ok: false, status: 503, statusText: 'Unavailable' } as any;
        return { ok: false, status: 500, statusText: 'Err' } as any;
      }
      return { ok: true, status: 200, json: async () => ({}) } as any;
    });

    await service.getRelatedTracks('failSeed001', 8);
    expect(service.getRadioCircuitStatus().state).toBe('closed');
    await service.getRelatedTracks('failSeed002', 8);
    expect(service.getRadioCircuitStatus().state).toBe('open');
    expect(service.getRadioCircuitStatus().openCount).toBe(1);

    // Advance past 60s, fail half-open probe -> re-opens with extended backoff (120s)
    jest.advanceTimersByTime(61_000);
    await service.getRelatedTracks('probeFail01', 8);
    const reOpened = service.getRadioCircuitStatus();
    expect(reOpened.state).toBe('open');
    expect(reOpened.openCount).toBe(2);
    expect(reOpened.cooldownRemainingMs).toBeGreaterThan(60_000);
  });

  it('extracts actual Artist - Title on lyrics channels, strips spurious badges, and preserves uploaderName', () => {
    const lyricVideo: ParsedInnertubeVideo = {
      videoId: 'lyric123456',
      title: 'Taylor Swift - Cruel Summer (Official Lyric Video)',
      channelName: 'Lyrics4U',
      durationSec: 178,
      views: 5_000_000,
      isOfficialArtist: false,
      isVerified: true, // YouTube channel checkmark for a third-party lyric uploader
      isTopicChannel: false,
      thumbnail: 'https://i.ytimg.com/vi/lyric123456/hqdefault.jpg',
    };
    const normalized = service.toNormalizedTrack(lyricVideo);
    expect(normalized.artistName).toBe('Taylor Swift');
    expect(normalized.title).toBe('Cruel Summer');
    expect(normalized.uploaderName).toBe('Lyrics4U');
    expect(normalized.isVerified).toBe(false);
    expect(normalized.isOfficialArtist).toBe(false);

    const officialVideo: ParsedInnertubeVideo = {
      videoId: 'off12345678',
      title: 'Taylor Swift - Cruel Summer (Official Audio)',
      channelName: 'Taylor Swift',
      durationSec: 178,
      views: 120_000_000,
      isOfficialArtist: true,
      isVerified: true,
      isTopicChannel: false,
      thumbnail: 'https://i.ytimg.com/vi/off12345678/hqdefault.jpg',
    };
    const officialNormalized = service.toNormalizedTrack(officialVideo);
    expect(officialNormalized.artistName).toBe('Taylor Swift');
    expect(officialNormalized.title).toBe('Cruel Summer');
    expect(officialNormalized.isOfficialArtist).toBe(true);
    expect(officialNormalized.isVerified).toBe(true);
  });
});
