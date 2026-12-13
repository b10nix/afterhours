// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogApi } from '../../api/catalog.api';
import { lyricsApi } from '../../api/lyrics.api';
import { personalPlaybackApi } from '../../api/personal-playback.api';
import { playlistsApi } from '../../api/playlists.api';
import { audioEngine } from '../../audio';
import { audioEffects } from '../../audio/audio-effects';
import { BrandMark } from '../../components/common/BrandMark';
import { Toaster } from '../../components/common/Toaster';
import { TrackRow } from '../../components/common/TrackRow';
import { DiscoveryView } from '../../components/discovery/DiscoveryView';
import { BottomNav } from '../../components/layout/BottomNav';
import { RootLayout } from '../../components/layout/RootLayout';
import { EditorialPlayerCards } from '../../components/player/EditorialPlayerCards';
import { MiniPlayer } from '../../components/player/MiniPlayer';
import { playbackService } from '../../services/playback.service';
import { useAuthStore } from '../../stores/auth.store';
import { useHistoryStore } from '../../stores/history.store';
import { usePlayerStore } from '../../stores/player.store';
import { useRoomStore } from '../../stores/room.store';
import { useUiStore } from '../../stores/ui.store';
import { LibraryPage } from '../LibraryPage';
import { ProfilePage } from '../ProfilePage';
import { SearchPage } from '../SearchPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async (ms = 20) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('Afterhours V2 — Anti-AI-Slop UI Polish Regression Checklist', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useUiStore.setState({
      isMobileKeyboardOpen: false,
      activeRoomId: null,
      activeRoomTitle: null,
      activeModal: null,
      toast: null,
    });
    useRoomStore.getState().reset();
    usePlayerStore.getState().reset();
    useAuthStore.setState({
      user: {
        id: 'user-1',
        globalRole: 'listener',
        createdAt: '2026-01-10T00:00:00.000Z',
        profile: {
          username: 'midnight_listener',
          displayName: 'Midnight Listener',
          bio: 'Editorial late-night audio',
          favoriteGenres: ['Ambient', 'Jazz'],
          currentlyListeningVisibility: 'private',
          avatarUrl: null,
        },
      } as any,
      isAuthenticated: true,
      initCompleted: true,
    });
    audioEffects.resetToFlat();
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      useUiStore.getState().clearToast();
      root.unmount();
    });
    container.remove();
  });

  it('1 & 2. BrandMark renders wordmark only without circular infinity SVG and BottomNav docks cleanly at 56px', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <BrandMark />
          <BottomNav />
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Afterhours');
    expect(container.querySelector('svg[viewBox="0 0 28 28"]')).toBeNull();

    const navContainer = container.querySelector('[data-testid="bottom-nav-container"]') as HTMLElement;
    const nav = container.querySelector('[data-testid="bottom-nav"]') as HTMLElement;
    expect(navContainer).not.toBeNull();
    expect(navContainer.style.borderTop).toContain('1px solid');
    expect(nav.className).toContain('h-[56px]');
    expect(nav.className).not.toContain('rounded-full');
    expect(container.textContent).toContain('Home');
    expect(container.textContent).toContain('Search');
    expect(container.textContent).toContain('Library');
    expect(container.textContent).toContain('Profile');
  });

  it('3. MiniPlayer hides when idle and renders compact 52px bar with square 38x38 artwork and 34px play button when active', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <MiniPlayer />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('[data-testid="mini-player-bar"]')).toBeNull();

    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 'track-1',
        trackId: 'track-1',
        title: 'Midnight Express',
        artist: 'Bohren',
        artworkUrl: 'https://example.com/cover.jpg',
        durationSec: 215,
      });
      usePlayerStore.getState().setPlaybackState('playing');
    });

    const bar = container.querySelector('[data-testid="mini-player-bar"]') as HTMLElement;
    const art = container.querySelector('[data-testid="mini-player-artwork"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.className).toContain('h-[52px]');
    expect(bar.className).toContain('rounded-xl');
    expect(bar.className).not.toContain('rounded-full');
    expect(art.className).toContain('w-[38px]');
    expect(art.className).toContain('h-[38px]');
    expect(art.className).toContain('rounded-lg');
    expect(art.className).not.toContain('rounded-full');
    const img = art.querySelector('img') as HTMLImageElement;
    expect(img.className).toContain('object-cover');

    const mobilePlayBtn = bar.querySelector('[data-testid="mini-player-mobile-play-btn"]') as HTMLElement;
    expect(mobilePlayBtn).not.toBeNull();
    expect(mobilePlayBtn.className).toContain('w-[34px]');
    expect(mobilePlayBtn.className).toContain('h-[34px]');
  });

  it('4 & 5. Toaster renders compact cream single-line pill without icon badges and auto-dismisses at ~2000ms', () => {
    vi.useFakeTimers();

    act(() => {
      root.render(
        <MemoryRouter>
          <Toaster />
        </MemoryRouter>,
      );
      useUiStore.getState().showToast('Saved to Favorites', 'success');
    });

    const pill = container.querySelector('[data-testid="global-toast-pill"]') as HTMLElement;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toBe('Saved to Favorites');
    expect(pill.querySelector('svg')).toBeNull();
    expect(pill.style.backgroundColor).toBe('rgb(245, 240, 230)');
    expect(pill.style.color).toBe('rgb(23, 22, 19)');

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(container.querySelector('[data-testid="global-toast-pill"]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('[data-testid="global-toast-pill"]')).toBeNull();
  });

  it('6 & 7. TrackRow removes bordered + button, hides missing/zero duration, keeps single borderless ... button and triggers playback on row click', () => {
    const onPlay = vi.fn();
    const onOpenMenu = vi.fn();

    act(() => {
      root.render(
        <div>
          <TrackRow
            id="t-zero"
            title="Zero Duration Track"
            artist="Artist One"
            durationText="0:00"
            artworkUrl="https://example.com/a.jpg"
            onPlay={onPlay}
            onOpenMenu={onOpenMenu}
          />
          <TrackRow
            id="t-valid"
            title="Valid Duration Track"
            artist="Artist Two"
            durationText="3:42"
            onPlay={onPlay}
            onOpenMenu={onOpenMenu}
          />
        </div>,
      );
    });

    expect(container.querySelector('[data-testid="track-quick-save-btn"]')).toBeNull();
    expect(container.textContent).not.toContain('0:00');
    expect(container.textContent).toContain('3:42');

    const menuBtns = container.querySelectorAll('[data-testid="track-menu-btn"]');
    expect(menuBtns.length).toBe(2);
    expect((menuBtns[0] as HTMLElement).className).toContain('min-w-[44px]');
    expect((menuBtns[0] as HTMLElement).className).toContain('min-h-[44px]');

    act(() => {
      (menuBtns[0] as HTMLButtonElement).click();
    });
    expect(onOpenMenu).toHaveBeenCalledTimes(1);
    expect(onPlay).not.toHaveBeenCalled();

    const rows = container.querySelectorAll('[data-testid="editorial-track-row"]');
    act(() => {
      (rows[0] as HTMLElement).click();
    });
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it('7 & 8. Library, Discovery, and Search hide zero/missing durations and remove card wrappers around tracks and albums', async () => {
    vi.spyOn(playlistsApi, 'getUserPlaylists').mockResolvedValue([]);
    vi.spyOn(catalogApi, 'getTracks').mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 50 } } as any);
    vi.spyOn(useHistoryStore.getState(), 'fetchHistory').mockResolvedValue(undefined);
    useHistoryStore.setState({
      hasLoaded: true,
      isLoading: false,
      items: [
        {
          id: 'h-1',
          trackId: 'tr-1',
          title: 'Unknown Length Track',
          artistName: 'No Time',
          durationMs: 0,
          sourceMode: 'personal',
          playedAt: '2026-12-12T10:00:00.000Z',
        } as any,
      ],
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <LibraryPage />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="library-new-playlist-btn"]')).not.toBeNull();
    const recentTab = container.querySelector('[data-testid="library-tab-recent"]') as HTMLButtonElement;
    act(() => {
      recentTab.click();
    });
    await flush();

    const recentList = container.querySelector('[data-testid="recently-played-list"]') as HTMLElement;
    expect(recentList).not.toBeNull();
    expect(recentList.textContent).not.toContain('03:30');
    expect(recentList.textContent).not.toContain('0:00');
    const recentRow = container.querySelector('[data-testid="recent-track-row-tr-1"]') as HTMLElement;
    expect(recentRow.className).not.toContain('rounded-2xl');

    act(() => {
      root.render(
        <MemoryRouter>
          <DiscoveryView
            view={{
              isPublished: true,
              isPreview: false,
              publishedAt: '2026-12-13T10:00:00Z',
              songsSource: 'custom',
              albumsSource: 'custom',
              warnings: [],
              trendingSongs: [
                {
                  id: 's-1',
                  trackId: 't-1',
                  rank: 1,
                  title: 'Evening Mist',
                  artistName: 'Hania Rani',
                  durationMs: null,
                  isPlayable: true,
                } as any,
              ],
              trendingAlbums: [
                {
                  id: 'alb-1',
                  rank: 1,
                  title: 'Esja',
                  artistName: 'Hania Rani',
                  playableTrackCount: 4,
                  isPlayable: true,
                } as any,
              ],
            }}
          />
          <SearchPage
            initialQuery="test"
            initialResults={{
              tracks: [
                {
                  id: 'st-1',
                  title: 'Frameless Song',
                  artistName: 'Artist',
                  durationMs: 0,
                } as any,
              ],
              albums: [
                {
                  id: 'sa-1',
                  title: 'Frameless Album',
                  artist: { name: 'Artist' },
                } as any,
              ],
              artists: [],
              playlists: [],
              externalTracks: [],
              externalPlaylists: [],
            } as any}
          />
        </MemoryRouter>,
      );
    });

    const albumCard = container.querySelector('[data-testid="discovery-album-card"]') as HTMLElement;
    expect(albumCard.className).not.toContain('theme-card-soft');
    const searchAlbumCard = container.querySelector('[data-testid="album-card-sa-1"]') as HTMLElement;
    expect(searchAlbumCard.className).not.toContain('theme-card-soft');
    expect(container.textContent).not.toContain('0:00');
  });

  it('9. ProfilePage removes Sound & Equalizer and duplicate gear button while preserving single Settings entry', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <ProfilePage />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('[data-testid="profile-eq-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="profile-settings-btn"]')).toBeNull();
    expect(container.textContent).not.toContain('Sound & Equalizer');
    expect(container.querySelector('[data-testid="profile-privacy-row"]')).not.toBeNull();
  });

  it('10. FullPlayer EQ omits Flat, toggles active preset back to neutral bypass on second tap, and hides Liner Notes when artistBio missing', async () => {
    vi.spyOn(catalogApi, 'getTrack').mockResolvedValue({
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Test Track',
      artistName: 'Test Artist',
      artist: { name: 'Test Artist', bio: null },
    } as any);
    vi.spyOn(lyricsApi, 'getLyrics').mockResolvedValue({
      format: 'unavailable',
      plainLyrics: null,
      syncedLyrics: null,
    } as any);

    const ref = { current: null };

    act(() => {
      root.render(
        <MemoryRouter>
          <EditorialPlayerCards
            lyricNotesRef={ref}
            currentTrack={{
              id: '11111111-1111-1111-1111-111111111111',
              trackId: '11111111-1111-1111-1111-111111111111',
              title: 'Test Track',
              artist: 'Test Artist',
              durationSec: 200,
            }}
            normalizedTitle="Test Track"
            normalizedArtist="Test Artist"
            detectedLyricsFormat={null}
            onLyricsFormatDetected={() => {}}
            onOpenFullscreenLyrics={() => {}}
            onOpenEqDrawer={() => {}}
            isRoomPlayback={false}
          />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="eq-quick-preset-flat"]')).toBeNull();
    expect(container.querySelector('[data-testid="liner-notes-card"]')).toBeNull();
    expect(container.textContent).not.toContain('✦');
    expect(container.textContent).not.toContain('LRC · Afterhours');
    expect(container.textContent).not.toContain('SOURCE:');
    expect(container.textContent).not.toContain('No verified artist biography');

    const warmBtn = container.querySelector('[data-testid="eq-quick-preset-warm"]') as HTMLButtonElement;
    const bassBtn = container.querySelector('[data-testid="eq-quick-preset-bass"]') as HTMLButtonElement;

    // 1st click: enable Warm
    act(() => {
      warmBtn.click();
    });
    expect(audioEffects.getState().eqEnabled).toBe(true);
    expect(audioEffects.getState().activePresetId).toBe('warm');

    // Switch to Bass Boost while EQ enabled
    act(() => {
      bassBtn.click();
    });
    expect(audioEffects.getState().eqEnabled).toBe(true);
    expect(audioEffects.getState().activePresetId).toBe('bass');

    // 2nd click on active Bass Boost: disable EQ -> neutral bypass
    act(() => {
      bassBtn.click();
    });
    expect(audioEffects.getState().eqEnabled).toBe(false);

    // Clicking Bass Boost when bypassed re-enables EQ with Bass Boost
    act(() => {
      bassBtn.click();
    });
    expect(audioEffects.getState().eqEnabled).toBe(true);
    expect(audioEffects.getState().activePresetId).toBe('bass');

    // When artistBio exists, Liner Notes displays cleanly without Sparkles/SOURCE metadata
    vi.spyOn(catalogApi, 'getTrack').mockResolvedValueOnce({
      id: '22222222-2222-2222-2222-222222222222',
      title: 'With Bio Track',
      artistName: 'Real Artist',
      artist: { name: 'Real Artist', bio: 'Composed in Warsaw at midnight.' },
    } as any);
    act(() => {
      root.render(
        <MemoryRouter>
          <EditorialPlayerCards
            lyricNotesRef={ref}
            currentTrack={{
              id: '22222222-2222-2222-2222-222222222222',
              trackId: '22222222-2222-2222-2222-222222222222',
              title: 'With Bio Track',
              artist: 'Real Artist',
              durationSec: 200,
            }}
            normalizedTitle="With Bio Track"
            normalizedArtist="Real Artist"
            detectedLyricsFormat={null}
            onLyricsFormatDetected={() => {}}
            onOpenFullscreenLyrics={() => {}}
            onOpenEqDrawer={() => {}}
            isRoomPlayback={false}
          />
        </MemoryRouter>,
      );
    });
    await flush();

    const linerNotes = container.querySelector('[data-testid="liner-notes-card"]') as HTMLElement;
    expect(linerNotes).not.toBeNull();
    expect(linerNotes.textContent).toContain('Liner Notes');
    expect(linerNotes.textContent).toContain('Composed in Warsaw at midnight.');
    expect(linerNotes.textContent).not.toContain('✦');
    expect(linerNotes.textContent).not.toContain('SOURCE:');
  });

  it('4. Playback start does not trigger noisy Playing success toasts while queue feedback remains concise', async () => {
    const spy = vi.spyOn(useUiStore.getState(), 'addToast');
    vi.spyOn(personalPlaybackApi, 'startPlayback').mockResolvedValue({
      userId: 'user-1',
      trackId: 't-toast-test',
      trackTitle: 'Quiet Playback',
      trackArtist: 'Silent Mode',
      durationMs: 180000,
      streamGeneration: 1,
      isPlaying: true,
      basePositionMs: 0,
      transportMode: 'direct',
      streamUrl: '/api/me/playback/stream?trackId=t-toast-test&gen=1',
      mimeType: 'audio/mp4',
      fileSizeBytes: 2_000_000,
      storageBackend: 'local',
    } as any);
    vi.spyOn(audioEngine, 'startDirectPlayback').mockResolvedValue(undefined);

    const ok = await playbackService.playTrack({
      id: 't-toast-test',
      title: 'Quiet Playback',
      artistName: 'Silent Mode',
      durationMs: 180000,
      isPlayable: true,
    } as any);
    expect(ok).toBe(true);
    const playingToasts = spy.mock.calls.filter((args) =>
      String(args[0]?.message || '').startsWith('Playing "'),
    );
    expect(playingToasts).toHaveLength(0);
    audioEngine.stopDirectPlayback();
  });

  it('11. RootLayout switches scrollable bottom padding cleanly between pb-20 (idle) and pb-36 (active MiniPlayer)', async () => {
    vi.spyOn(playbackService, 'playTrack').mockResolvedValue(true);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/library']}>
          <RootLayout>
            <div>Scrollable body</div>
          </RootLayout>
        </MemoryRouter>,
      );
    });
    await flush();

    const mainIdle = container.querySelector('main') as HTMLElement;
    expect(mainIdle.className).toContain('pb-20');
    expect(mainIdle.className).not.toContain('pb-36');

    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 'tr-pad',
        trackId: 'tr-pad',
        title: 'Pad Song',
        artist: 'Artist',
        durationSec: 180,
      });
    });

    const mainPlaying = container.querySelector('main') as HTMLElement;
    expect(mainPlaying.className).toContain('pb-36');
    expect(mainPlaying.className).not.toContain('pb-20');
  });
});
