// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoveryApi, type DiscoveryViewDto } from '../../api/discovery.api';
import { DiscoverPage } from '../../pages/DiscoverPage';
import { playbackService } from '../../services/playback.service';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async (ms = 15) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('DiscoverPage & DiscoveryView (Public Catalog Cleanup & Album Detail Sheet)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders clean honest unpublished empty state with search/library actions when nothing is published', async () => {
    vi.spyOn(discoveryApi, 'getPublicDiscovery').mockResolvedValue({
      isPublished: false,
      isPreview: false,
      publishedAt: null,
      songsSource: 'custom',
      albumsSource: 'custom',
      trendingSongs: [],
      trendingAlbums: [],
      warnings: [],
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <DiscoverPage />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="discovery-unpublished-empty"]')).not.toBeNull();
    expect(container.textContent).toContain('Search Catalog');
    expect(container.textContent).toContain('Open Library');
  });

  it('renders Featured Songs compact list and Featured Albums grid, opening Album Detail Sheet with Play/Queue actions', async () => {
    const view: DiscoveryViewDto = {
      isPublished: true,
      isPreview: false,
      publishedAt: '2026-12-13T10:00:00Z',
      songsSource: 'custom',
      albumsSource: 'custom',
      trendingSongs: [
        {
          id: 'song-1',
          trackId: 'track-1',
          title: 'Very Long Featured Song Title That Should Truncate Gracefully On Small Viewports',
          artistName: 'Very Long Featured Artist Name For Testing Responsive Overflow',
          albumTitle: 'Night Album',
          rank: 1,
          listeners: null,
          durationMs: 215000,
          artworkUrl: null,
          description: 'Opening track',
          source: 'custom',
          isPlayable: true,
          attribution: null,
        },
      ],
      trendingAlbums: [
        {
          id: 'custom-alb-1',
          title: 'Extended Midnight Editorial Compilation Title',
          artistName: 'Curator Collective With Long Attribution',
          rank: 1,
          artworkUrl: null,
          description: 'Warm analog cuts for late hours.',
          source: 'custom',
          tag: null,
          tagLabel: null,
          attribution: null,
          trackCount: 2,
          playableTrackCount: 2,
          isPlayable: true,
          trackIds: ['t-1', 't-2'],
        },
      ],
      warnings: [],
    };

    vi.spyOn(discoveryApi, 'getPublicDiscovery').mockResolvedValue(view);
    const tracklistSpy = vi.spyOn(discoveryApi, 'getAlbumTracklist').mockResolvedValue({
      title: 'Extended Midnight Editorial Compilation Title',
      artistName: 'Curator Collective',
      isPlayable: true,
      tracks: [
        { id: 't-1', title: 'Track Alpha', artistName: 'Artist One', durationMs: 180000 } as any,
        { id: 't-2', title: 'Track Beta', artistName: 'Artist Two', durationMs: 205000 } as any,
      ],
    });
    const playSpy = vi.spyOn(playbackService, 'playTrack').mockResolvedValue(true);

    act(() => {
      root.render(
        <MemoryRouter>
          <DiscoverPage />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="editorial-track-row"]')).not.toBeNull();
    const albumCard = container.querySelector('[data-testid="discovery-album-card"]') as HTMLButtonElement;
    expect(albumCard).not.toBeNull();

    await act(async () => {
      albumCard.click();
    });
    await flush();

    expect(tracklistSpy).toHaveBeenCalledWith({
      customAlbumId: 'custom-alb-1',
      albumTitle: 'Extended Midnight Editorial Compilation Title',
      artistName: 'Curator Collective With Long Attribution',
    });

    const modal = document.body.querySelector('[data-testid="discovery-album-modal"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.textContent).toContain('Warm analog cuts for late hours.');
    expect(modal.textContent).toContain('Track Alpha');
    expect(modal.textContent).toContain('Track Beta');

    await act(async () => {
      (document.body.querySelector('[data-testid="discovery-album-play-btn"]') as HTMLButtonElement).click();
    });
    expect(playSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      (document.body.querySelector('button[aria-label="Close album tracklist"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="discovery-album-modal"]')).toBeNull();
  });
});
