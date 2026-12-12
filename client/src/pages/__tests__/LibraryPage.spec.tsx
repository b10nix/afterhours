// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryPage } from '../LibraryPage';
import { playlistsApi } from '../../api/playlists.api';
import { catalogApi } from '../../api/catalog.api';
import { historyApi } from '../../api/history.api';
import { playbackService } from '../../services/playback.service';
import { useAuthStore } from '../../stores/auth.store';
import { useFavoritesStore } from '../../stores/favorites.store';
import { useHistoryStore } from '../../stores/history.store';
import { usePlayerStore } from '../../stores/player.store';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../api/playlists.api', async () => {
  const actual = await vi.importActual<typeof import('../../api/playlists.api')>('../../api/playlists.api');
  return {
    ...actual,
    playlistsApi: {
      ...actual.playlistsApi,
      getUserPlaylists: vi.fn(),
      getPlaylist: vi.fn(),
      createPlaylist: vi.fn(),
      updatePlaylist: vi.fn(),
      deletePlaylist: vi.fn(),
    },
  };
});

vi.mock('../../api/catalog.api', () => ({
  catalogApi: {
    getTracks: vi.fn().mockResolvedValue({ data: [] }),
  },
}));

vi.mock('../../api/history.api', () => ({
  historyApi: {
    getRecentlyPlayed: vi.fn(),
    confirmPlaybackStart: vi.fn(),
  },
}));

vi.mock('../../services/playback.service', () => ({
  playbackService: {
    playTrack: vi.fn().mockResolvedValue(true),
    playTrackCollection: vi.fn().mockResolvedValue(true),
    addToQueue: vi.fn().mockResolvedValue(true),
  },
}));

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const SAMPLE_PLAYLISTS = [
  {
    id: 'pl-1',
    userId: 'user-1',
    title: 'An Unreasonably Long Late Night Driving Synthwave Collection Title That Should Truncate Safely Without Overflow',
    description: 'Warm analog synth',
    isPublic: true,
    coverUrl: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    items: [
      {
        id: 'item-1',
        playlistId: 'pl-1',
        trackId: 'tr-1',
        position: 0,
        isAvailable: true,
        addedAt: '2026-12-01T10:00:00.000Z',
        track: {
          id: 'tr-1',
          title: 'Sunset',
          artistName: 'The Midnight',
          albumTitle: 'Endless Summer',
          coverUrl: 'https://cdn.example/c1.jpg',
          durationMs: 240000,
          genreId: null,
          artistId: null,
          albumId: null,
        },
      },
      {
        id: 'item-2',
        playlistId: 'pl-1',
        trackId: 'tr-2',
        position: 1,
        isAvailable: true,
        addedAt: '2026-12-01T10:01:00.000Z',
        track: {
          id: 'tr-2',
          title: 'Tokyo Rose',
          artistName: 'M83',
          albumTitle: 'Hurry Up',
          coverUrl: 'https://cdn.example/c2.jpg',
          durationMs: 210000,
          genreId: null,
          artistId: null,
          albumId: null,
        },
      },
      {
        id: 'item-3',
        playlistId: 'pl-1',
        trackId: 'tr-3',
        position: 2,
        isAvailable: true,
        addedAt: '2026-12-01T10:02:00.000Z',
        track: {
          id: 'tr-3',
          title: 'Nightcall',
          artistName: 'Kavinsky',
          albumTitle: 'OutRun',
          coverUrl: 'https://cdn.example/c3.jpg',
          durationMs: 255000,
          genreId: null,
          artistId: null,
          albumId: null,
        },
      },
      {
        id: 'item-4',
        playlistId: 'pl-1',
        trackId: 'tr-4',
        position: 3,
        isAvailable: true,
        addedAt: '2026-12-01T10:03:00.000Z',
        track: {
          id: 'tr-4',
          title: 'Resonance',
          artistName: 'HOME',
          albumTitle: 'Odyssey',
          coverUrl: 'https://cdn.example/c4.jpg',
          durationMs: 212000,
          genreId: null,
          artistId: null,
          albumId: null,
        },
      },
    ],
  },
  {
    id: 'pl-2',
    userId: 'user-1',
    title: 'Quiet Rain',
    description: null,
    isPublic: false,
    coverUrl: 'https://cdn.example/custom-cover.jpg',
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    items: [],
  },
];

describe('LibraryPage Compact Playlist List & Recently Played UI', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      isAuthenticated: true,
      initCompleted: true,
      user: { id: 'user-1', globalRole: 'user', status: 'active' } as any,
    });
    useFavoritesStore.setState({ favoriteIds: [] } as any);
    useHistoryStore.getState().reset();
    usePlayerStore.setState({ currentTrack: null, playbackState: 'idle', playbackGeneration: 0 });
    (playlistsApi.getUserPlaylists as any).mockResolvedValue(SAMPLE_PLAYLISTS);
    (catalogApi.getTracks as any).mockResolvedValue({ data: [] });
    (historyApi.getRecentlyPlayed as any).mockResolvedValue({
      items: [
        {
          id: 'hist-1',
          trackId: 'tr-1',
          canonicalTrackId: 'ct-1',
          title: 'Midnight Drive',
          artistName: 'FM-84',
          albumTitle: 'Atlas',
          coverUrl: 'https://cdn.example/fm84.jpg',
          durationMs: 220000,
          sourceMode: 'personal',
          playedAt: '2026-12-12T11:58:00.000Z',
        },
      ],
      total: 1,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = '';
  });

  const renderLibrary = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/library']}>
          <Routes>
            <Route path="/library" element={<LibraryPage />} />
            <Route
              path="/playlist/:id"
              element={<div data-testid="playlist-detail-route">Playlist Detail</div>}
            />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flushMicrotasks();
  };

  it('renders compact horizontal playlist rows with square rounded-xl covers, collage, truncation, and visibility badges', async () => {
    await renderLibrary();

    expect(container.textContent).not.toContain('Create Cloud Playlist');

    const newBtn = container.querySelector('[data-testid="library-new-playlist-btn"]') as HTMLButtonElement;
    expect(newBtn).toBeTruthy();

    const row1 = container.querySelector('[data-testid="playlist-row-pl-1"]') as HTMLElement;
    const cover1 = container.querySelector('[data-testid="playlist-cover-pl-1"]') as HTMLElement;
    const collage1 = container.querySelector('[data-testid="playlist-collage-pl-1"]') as HTMLElement;
    const badge1 = container.querySelector('[data-testid="playlist-visibility-pl-1"]') as HTMLElement;
    const badge2 = container.querySelector('[data-testid="playlist-visibility-pl-2"]') as HTMLElement;

    expect(row1).toBeTruthy();
    expect(cover1.className).toContain('w-14');
    expect(cover1.className).toContain('h-14');
    expect(cover1.className).toContain('rounded-xl');
    expect(cover1.className).not.toContain('rounded-full');
    expect(collage1).toBeTruthy();
    expect(collage1.querySelectorAll('img')).toHaveLength(4);
    expect(row1.querySelector('h3')?.className).toContain('truncate');
    expect(badge1.textContent).toContain('Public');
    expect(badge2.textContent).toContain('Private');
  });

  it('opens Create Playlist modal from + New button without the oversized card', async () => {
    await renderLibrary();

    const newBtn = container.querySelector('[data-testid="library-new-playlist-btn"]') as HTMLButtonElement;
    await act(async () => {
      newBtn.click();
    });

    expect(document.body.textContent).toContain('Create Cloud Playlist');
  });

  it('Quick Play triggers playback without navigating and More menu actions do not trigger navigation', async () => {
    await renderLibrary();

    const quickPlay1 = container.querySelector('[data-testid="playlist-quick-play-pl-1"]') as HTMLButtonElement;
    await act(async () => {
      quickPlay1.click();
    });
    await flushMicrotasks();

    expect(playbackService.playTrackCollection).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="playlist-detail-route"]')).toBeNull();

    // Open More menu without navigating
    const more1 = container.querySelector('[data-testid="playlist-more-pl-1"]') as HTMLButtonElement;
    await act(async () => {
      more1.click();
    });
    expect(container.querySelector('[data-testid="playlist-menu-pl-1"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="playlist-detail-route"]')).toBeNull();

    // Toggle visibility via More menu
    (playlistsApi.updatePlaylist as any).mockResolvedValue({
      ...SAMPLE_PLAYLISTS[0],
      isPublic: false,
    });
    const toggleVisBtn = Array.from(
      container.querySelectorAll('[data-testid="playlist-menu-pl-1"] button'),
    ).find((b) => b.textContent?.includes('Make Private')) as HTMLButtonElement;
    expect(toggleVisBtn).toBeTruthy();
    await act(async () => {
      toggleVisBtn.click();
    });
    await flushMicrotasks();
    expect(playlistsApi.updatePlaylist).toHaveBeenCalledWith('pl-1', { isPublic: false });
    expect(container.querySelector('[data-testid="playlist-visibility-pl-1"]')?.textContent).toContain('Private');

    // Delete second playlist via More menu + modal confirmation
    (playlistsApi.deletePlaylist as any).mockResolvedValue(undefined);
    const more2 = container.querySelector('[data-testid="playlist-more-pl-2"]') as HTMLButtonElement;
    await act(async () => {
      more2.click();
    });
    const deleteMenuBtn = Array.from(
      container.querySelectorAll('[data-testid="playlist-menu-pl-2"] button'),
    ).find((b) => b.textContent?.includes('Delete Playlist')) as HTMLButtonElement;
    await act(async () => {
      deleteMenuBtn.click();
    });
    const confirmDeleteBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Delete',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmDeleteBtn.click();
    });
    await flushMicrotasks();
    expect(playlistsApi.deletePlaylist).toHaveBeenCalledWith('pl-2');
    expect(container.querySelector('[data-testid="playlist-row-pl-2"]')).toBeNull();
  });

  it('navigates to playlist detail when tapping the row outside action buttons', async () => {
    await renderLibrary();

    const row1 = container.querySelector('[data-testid="playlist-row-pl-1"]') as HTMLElement;
    await act(async () => {
      row1.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('[data-testid="playlist-detail-route"]')).toBeTruthy();
  });

  it('displays persisted Recently Played tracks and updates live on confirmed playback', async () => {
    await renderLibrary();

    const recentTab = container.querySelector('[data-testid="library-tab-recent"]') as HTMLButtonElement;
    await act(async () => {
      recentTab.click();
    });
    await flushMicrotasks();

    const list = container.querySelector('[data-testid="recently-played-list"]') as HTMLElement;
    expect(list).toBeTruthy();
    expect(list.textContent).toContain('Midnight Drive');

    // Live confirmed play arrives without manual refresh
    await act(async () => {
      useHistoryStore.getState().recordConfirmedItem({
        id: 'hist-2',
        trackId: 'tr-99',
        canonicalTrackId: 'ct-99',
        title: 'Live Track Confirmed',
        artistName: 'Gunship',
        albumTitle: 'Dark All Day',
        coverUrl: null,
        durationMs: 250000,
        sourceMode: 'twin',
        roomId: 'room-1',
        playedAt: '2026-12-12T12:10:00.000Z',
      });
    });

    expect(list.textContent).toContain('Live Track Confirmed');
    expect(list.textContent).toContain('Twin');

    const newRecentRow = container.querySelector('[data-testid="recent-track-row-tr-99"]') as HTMLElement;
    await act(async () => {
      newRecentRow.click();
    });
    expect(playbackService.playTrack).toHaveBeenCalled();
  });
});
