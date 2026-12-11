import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { SearchPage } from './SearchPage';
import { AlbumPage } from './AlbumPage';
import { ArtistPage } from './ArtistPage';
import { searchApi } from '../api/search.api';
import { catalogApi } from '../api/catalog.api';
import { apiClient } from '../api/client';
import { playbackService, toPlayableTrackFromCatalog } from '../services/playback.service';
import { useQueueStore } from '../stores/queue.store';
import { useUiStore } from '../stores/ui.store';
import { AlbumDto, ArtistDto, TrackDto } from '../types/api.types';
import { CatalogArtwork, isYoutubeThumbnailUrl } from '../components/common/CatalogArtwork';

const sampleArtist: ArtistDto = {
  id: 'art-uuid-27',
  provider: 'deezer',
  providerArtistId: '27',
  name: 'Daft Punk',
  nameNormalized: 'daft punk',
  bio: 'French electronic music duo formed in Paris in 1993.',
  artworkUrl: 'https://cdn-images.dzcdn.net/artist/27.jpg',
  verified: true,
  albumCount: 12,
  fanCount: 4500000,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const sampleTracks: TrackDto[] = [
  {
    id: 'canon-track-2',
    canonicalTrackId: 'canon-uuid-2',
    title: 'Aerodynamic',
    durationMs: 212000,
    artistName: 'Daft Punk',
    albumTitle: 'Discovery',
    coverUrl: 'https://cdn-images.dzcdn.net/album/302127.jpg',
    genreId: null,
    artistId: 'art-uuid-27',
    albumId: 'alb-uuid-302127',
    provider: 'deezer',
    externalId: '3003',
    trackPosition: 2,
    discNumber: 1,
    isPlayable: false,
    isPreviewOnly: true,
  },
  {
    id: 'canon-track-1',
    canonicalTrackId: 'canon-uuid-1',
    title: 'One More Time',
    durationMs: 320000,
    artistName: 'Daft Punk',
    albumTitle: 'Discovery',
    coverUrl: 'https://cdn-images.dzcdn.net/album/302127.jpg',
    genreId: null,
    artistId: 'art-uuid-27',
    albumId: 'alb-uuid-302127',
    provider: 'deezer',
    externalId: '3002',
    preferredProvider: 'youtube',
    preferredExternalId: 'FGBhQbmPwH8',
    trackPosition: 1,
    discNumber: 1,
    isPlayable: true,
    isPreviewOnly: false,
  },
  {
    id: 'canon-track-3',
    canonicalTrackId: 'canon-uuid-3',
    title: 'Horizon (Disc 2)',
    durationMs: 265000,
    artistName: 'Daft Punk',
    albumTitle: 'Discovery',
    coverUrl: 'https://cdn-images.dzcdn.net/album/302127.jpg',
    genreId: null,
    artistId: 'art-uuid-27',
    albumId: 'alb-uuid-302127',
    provider: 'youtube',
    externalId: 'yt-disc2',
    preferredProvider: 'youtube',
    preferredExternalId: 'yt-disc2',
    trackPosition: 1,
    discNumber: 2,
    isPlayable: true,
    isPreviewOnly: false,
  },
];

const sampleAlbum: AlbumDto = {
  id: 'alb-uuid-302127',
  provider: 'deezer',
  providerAlbumId: '302127',
  title: 'Discovery',
  titleNormalized: 'discovery',
  artistId: 'art-uuid-27',
  artist: sampleArtist,
  albumType: 'album',
  releaseDate: '2001-03-12',
  releaseYear: 2001,
  trackCount: 3,
  coverUrl: 'https://cdn-images.dzcdn.net/album/302127.jpg',
  createdAt: '2026-12-01T00:00:00.000Z',
  tracks: sampleTracks,
  providerStatus: 'available',
};

describe('M8.1 Album & Artist Catalog Frontend UI & Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useQueueStore.getState().clearQueue();
    if (useQueueStore.getState().shuffleEnabled) {
      useQueueStore.getState().toggleShuffle();
    }
  });

  describe('Catalog & Search API Clients', () => {
    it('passes category tab and pagination parameters for Albums and Artists', async () => {
      const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({
        query: 'daft punk',
        tracks: [],
        artists: [sampleArtist],
        albums: [sampleAlbum],
        rooms: [],
        playlists: [],
      });

      await searchApi.search('daft punk', 20, undefined, 'albums', 2);
      expect(getSpy).toHaveBeenCalledWith('/search?q=daft%20punk&limit=20&category=albums&page=2');

      await searchApi.search('daft punk', 20, undefined, 'artists', 1);
      expect(getSpy).toHaveBeenCalledWith('/search?q=daft%20punk&limit=20&category=artists');
    });

    it('calls catalog endpoints for albums search, artists search, tracklists, and discography', async () => {
      const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [] });

      await catalogApi.searchAlbums('discovery', 2, 10);
      expect(getSpy).toHaveBeenCalledWith('/albums/search?q=discovery&page=2&limit=10');

      await catalogApi.searchArtists('daft punk', 1, 15);
      expect(getSpy).toHaveBeenCalledWith('/artists/search?q=daft%20punk&page=1&limit=15');

      await catalogApi.getAlbum('deezer:302127');
      expect(getSpy).toHaveBeenCalledWith('/albums/deezer%3A302127');

      await catalogApi.getArtistAlbums('art-uuid-27', 1, 20, 'single');
      expect(getSpy).toHaveBeenCalledWith('/artists/art-uuid-27/albums?page=1&limit=20&type=single');
    });
  });

  describe('SearchPage Tabs & Catalog States', () => {
    it('renders Songs, Albums, and Artists tabs with shared input (no autofocus) and navigable album/artist links', () => {
      const html = renderToStaticMarkup(
        <MemoryRouter initialEntries={['/search?q=daft&tab=albums']}>
          <SearchPage
            initialQuery="daft"
            initialTab="albums"
            initialResults={{
              query: 'daft',
              tracks: [],
              externalTracks: [],
              artists: [sampleArtist],
              albums: [sampleAlbum],
              albumsMeta: { total: 1, page: 1, limit: 20, hasMore: false, providerStatus: 'available' },
              rooms: [],
              playlists: [],
            }}
          />
        </MemoryRouter>,
      );

      expect(html).not.toContain('autofocus');
      expect(html).toContain('data-testid="search-tab-songs"');
      expect(html).toContain('data-testid="search-tab-albums"');
      expect(html).toContain('data-testid="search-tab-artists"');
      expect(html).toContain('aria-selected="true" data-testid="search-tab-albums"');
      expect(html).toContain('value="daft"');
      expect(html).toContain('href="/album/alb-uuid-302127"');
      expect(html).toContain('Discovery');
    });

    it('renders artist tab results, loading, empty, error, and unavailable-provider states cleanly', () => {
      const artistHtml = renderToStaticMarkup(
        <MemoryRouter>
          <SearchPage
            initialQuery="daft"
            initialTab="artists"
            initialResults={{
              query: 'daft',
              tracks: [],
              externalTracks: [],
              artists: [sampleArtist],
              albums: [],
              artistsMeta: { total: 1, page: 1, limit: 20, hasMore: false, providerStatus: 'unavailable', availabilityReason: 'region_restricted' },
              rooms: [],
              playlists: [],
            }}
          />
        </MemoryRouter>,
      );
      expect(artistHtml).toContain('href="/artist/art-uuid-27"');
      expect(artistHtml).toContain('data-testid="catalog-provider-notice"');
      expect(artistHtml).toContain('region_restricted');

      const loadingHtml = renderToStaticMarkup(
        <MemoryRouter>
          <SearchPage initialQuery="daft" initialLoading />
        </MemoryRouter>,
      );
      expect(loadingHtml).toContain('data-testid="search-loading"');

      const errorHtml = renderToStaticMarkup(
        <MemoryRouter>
          <SearchPage initialQuery="daft" initialError="Gateway timeout" />
        </MemoryRouter>,
      );
      expect(errorHtml).toContain('data-testid="search-error"');
      expect(errorHtml).toContain('Gateway timeout');

      const emptyHtml = renderToStaticMarkup(
        <MemoryRouter>
          <SearchPage
            initialQuery="zzzzz"
            initialTab="albums"
            initialResults={{ query: 'zzzzz', tracks: [], externalTracks: [], artists: [], albums: [], rooms: [], playlists: [] }}
          />
        </MemoryRouter>,
      );
      expect(emptyHtml).toContain('data-testid="search-empty"');
    });
  });

  describe('AlbumPage & ArtistPage Rendering', () => {
    it('renders AlbumPage with metadata, artist link, deterministic track ordering, Play All, and Shuffle', () => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <AlbumPage initialAlbum={sampleAlbum} />
        </MemoryRouter>,
      );

      expect(html).toContain('Discovery');
      expect(html).toContain('2001-03-12');
      expect(html).toContain('href="/artist/art-uuid-27"');
      expect(html).toContain('data-testid="album-play-all-btn"');
      expect(html).toContain('data-testid="album-shuffle-btn"');
      expect(html).toContain('Disc 1');
      expect(html).toContain('Disc 2');
      // Playable tracks render in deterministic Disc 1 -> Disc 2 order while preview-only Deezer cards are excluded
      expect(html).toContain('One More Time');
      expect(html).toContain('Horizon (Disc 2)');
      expect(html.indexOf('One More Time')).toBeLessThan(html.indexOf('Horizon (Disc 2)'));
      expect(html).not.toContain('Aerodynamic');
      expect(html).not.toContain('Preview only');
    });

    it('renders AlbumPage loading and error states cleanly', () => {
      expect(
        renderToStaticMarkup(
          <MemoryRouter>
            <AlbumPage initialLoading />
          </MemoryRouter>,
        ),
      ).toContain('data-testid="album-loading"');

      expect(
        renderToStaticMarkup(
          <MemoryRouter>
            <AlbumPage initialError="Album not found" />
          </MemoryRouter>,
        ),
      ).toContain('data-testid="album-error"');
    });

    it('renders ArtistPage with top tracks, Albums, Singles & EPs, and omits missing bio honestly', () => {
      const artistWithDiscog: ArtistDto = {
        ...sampleArtist,
        bio: null,
        topTracks: [sampleTracks[1]],
        albums: [sampleAlbum],
        singlesAndEps: [
          {
            ...sampleAlbum,
            id: 'alb-single-1',
            title: 'Get Lucky',
            albumType: 'single',
            releaseYear: 2013,
            releaseDate: '2013-04-19',
          },
        ],
      };

      const html = renderToStaticMarkup(
        <MemoryRouter>
          <ArtistPage initialArtist={artistWithDiscog} />
        </MemoryRouter>,
      );

      expect(html).toContain('Daft Punk');
      expect(html).toContain('Verified Artist');
      expect(html).toContain('data-testid="artist-play-all-btn"');
      expect(html).toContain('data-testid="artist-shuffle-btn"');
      expect(html).toContain('data-testid="artist-top-tracks"');
      expect(html).toContain('data-testid="artist-albums-section"');
      expect(html).toContain('data-testid="artist-singles-section"');
      expect(html).toContain('href="/album/alb-uuid-302127"');
      expect(html).toContain('href="/album/alb-single-1"');
      expect(html).not.toContain('French electronic music duo');
    });
  });

  describe('Canonical Collection Playback & Shuffle', () => {
    it('resolves preferred full-track sibling assets cleanly and queues ordered or shuffled collection', async () => {
      const mapped = toPlayableTrackFromCatalog(sampleTracks[1]);
      expect(mapped.id).toBe('youtube:FGBhQbmPwH8');
      expect(mapped.canonicalTrackId).toBe('canon-uuid-1');
      expect(mapped.provider).toBe('youtube');
      expect(mapped.externalId).toBe('FGBhQbmPwH8');

      const orderedInput = [sampleTracks[1], sampleTracks[2], sampleTracks[0]];
      const playSpy = vi.spyOn(playbackService, 'playTrack').mockResolvedValue(true);

      const okOrder = await playbackService.playTrackCollection(orderedInput, undefined, { shuffle: false });
      expect(okOrder).toBe(true);
      expect(playSpy).toHaveBeenCalledTimes(1);
      const [firstTrack, , queueCtx] = playSpy.mock.calls[0];
      expect(firstTrack.id).toBe('youtube:FGBhQbmPwH8');
      expect(queueCtx?.map((t) => t.id)).toEqual(['youtube:FGBhQbmPwH8', 'youtube:yt-disc2']);

      // Shuffle mode toggles shuffle and passes shuffled playable queue
      const okShuffle = await playbackService.playTrackCollection(orderedInput, undefined, { shuffle: true });
      expect(okShuffle).toBe(true);
      expect(useQueueStore.getState().shuffleEnabled).toBe(true);

      // Release with zero full-track playable assets does not attempt playback
      playSpy.mockClear();
      const toastSpy = vi.spyOn(useUiStore.getState(), 'addToast');
      const okPreviewOnly = await playbackService.playTrackCollection([sampleTracks[0]], undefined);
      expect(okPreviewOnly).toBe(false);
      expect(playSpy).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalled();
    });
  });

  describe('M8.2 Artwork Fallback, Cached Fallback & Discography Pagination UI', () => {
    it('rejects YouTube thumbnails when rejectYoutubeThumbnails=true and renders placeholder fallback', () => {
      expect(isYoutubeThumbnailUrl('https://i.ytimg.com/vi/abc/hqdefault.jpg')).toBe(true);
      expect(isYoutubeThumbnailUrl('https://cdn-images.dzcdn.net/images/cover/123.jpg')).toBe(false);

      const ytAlbumHtml = renderToStaticMarkup(
        <CatalogArtwork
          src="https://i.ytimg.com/vi/abc/hqdefault.jpg"
          alt="Test Album"
          fallbackKind="album"
          rejectYoutubeThumbnails
        />,
      );
      expect(ytAlbumHtml).not.toContain('<img');

      const validAlbumHtml = renderToStaticMarkup(
        <CatalogArtwork
          src="https://cdn-images.dzcdn.net/images/cover/123.jpg"
          alt="Test Album"
          fallbackKind="album"
          rejectYoutubeThumbnails
        />,
      );
      expect(validAlbumHtml).toContain('<img');
      expect(validAlbumHtml).toContain('cdn-images.dzcdn.net');
    });

    it('renders cached fallback notice with Retry button, Show More Top Tracks, and View All discography button on ArtistPage', () => {
      const sixAlbums: AlbumDto[] = Array.from({ length: 6 }, (_, i) => ({
        ...sampleAlbum,
        id: `alb-${i + 1}`,
        title: `Album ${i + 1}`,
        albumType: 'album',
        releaseYear: 2020 + i,
      }));

      const artistWithFallback: ArtistDto = {
        ...sampleArtist,
        name: 'Olivia Rodrigo',
        topTracks: [sampleTracks[1]],
        topTracksHasMore: true,
        albums: sixAlbums,
        compilations: [
          {
            ...sampleAlbum,
            id: 'comp-1',
            title: 'Live Sessions',
            albumType: 'compilation',
          },
        ],
        providerStatus: 'unavailable',
        availabilityReason: 'region_restricted',
        isCachedFallback: true,
        cachedAt: '2026-12-01T10:00:00.000Z',
      };

      const html = renderToStaticMarkup(
        <MemoryRouter>
          <ArtistPage initialArtist={artistWithFallback} />
        </MemoryRouter>,
      );

      expect(html).toContain('data-testid="artist-provider-notice"');
      expect(html).toContain('Showing cached catalog information');
      expect(html).toContain('data-testid="artist-retry-btn"');
      expect(html).toContain('data-testid="artist-top-tracks-load-more"');
      expect(html).toContain('data-testid="artist-albums-section-view-all"');
      expect(html).toContain('data-testid="artist-compilations-section"');
    });
  });
});
