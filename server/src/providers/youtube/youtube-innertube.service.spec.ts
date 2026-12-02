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
