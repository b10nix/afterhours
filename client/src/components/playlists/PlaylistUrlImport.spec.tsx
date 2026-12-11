// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { M3uImportModal } from './M3uImportModal';
import { playlistsApi } from '../../api/playlists.api';
import { PlaylistPage } from '../../pages/PlaylistPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../api/playlists.api', async () => {
  const actual = await vi.importActual<typeof import('../../api/playlists.api')>('../../api/playlists.api');
  return {
    ...actual,
    playlistsApi: {
      ...actual.playlistsApi,
      startUrlImport: vi.fn(),
      getImportJob: vi.fn(),
      retryImportJob: vi.fn(),
      getPlaylist: vi.fn(),
    },
  };
});

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function flushMicrotasks(rounds = 5) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('Playlist URL Import UI & Unmatched Track Rendering', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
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

  it('starts URL import, shows staged progress & per-track statuses, and supports Retry Unmatched', async () => {
    const completedJob = {
      jobId: 'job-1',
      userId: 'user-1',
      sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      platform: 'spotify' as const,
      stage: 'completed' as const,
      playlistTitle: 'Night Synth',
      playlistDescription: 'Imported from spotify',
      coverUrl: null,
      playlistId: 'pl-123',
      totalTracks: 3,
      processedTracks: 3,
      summary: {
        youtubeMatched: 1,
        fallbackMatched: 1,
        unmatched: 1,
        failed: 0,
      },
      tracks: [
        {
          position: 0,
          title: 'Midnight City',
          artist: 'M83',
          durationMs: 243000,
          status: 'youtube_matched' as const,
          provider: 'youtube',
          externalId: 'yt-1',
          trackId: 'tr-1',
          matchTier: 'verified_exact',
          matchMethod: 'youtube_verified_exact',
          confidence: 0.98,
          reason: 'Matched on YouTube',
          isDuplicate: false,
        },
        {
          position: 1,
          title: 'Resonance',
          artist: 'HOME',
          durationMs: 212000,
          status: 'fallback_matched' as const,
          provider: 'soundcloud',
          externalId: 'sc-1',
          trackId: 'tr-2',
          matchTier: 'exact',
          matchMethod: 'soundcloud_fallback_progressive',
          confidence: 0.92,
          reason: 'Fallback matched on SoundCloud',
          isDuplicate: false,
        },
        {
          position: 2,
          title: 'Obscure B-Side',
          artist: 'Unknown Indie',
          durationMs: 180000,
          status: 'unmatched' as const,
          provider: null,
          externalId: null,
          trackId: null,
          matchTier: null,
          matchMethod: 'unmatched',
          confidence: 0,
          reason: 'No match',
          isDuplicate: false,
        },
      ],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    vi.mocked(playlistsApi.startUrlImport).mockResolvedValueOnce(completedJob);
    vi.mocked(playlistsApi.retryImportJob).mockResolvedValueOnce({
      ...completedJob,
      summary: { youtubeMatched: 1, fallbackMatched: 2, unmatched: 0, failed: 0 },
      tracks: completedJob.tracks.map((t, i) =>
        i === 2
          ? {
              ...t,
              status: 'fallback_matched' as const,
              provider: 'soundcloud',
              trackId: 'tr-3',
              reason: 'Resolved',
            }
          : t,
      ),
    });

    const onImported = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <M3uImportModal isOpen onClose={onClose} onImported={onImported} />
        </MemoryRouter>,
      );
    });

    const input = document.body.querySelector('[data-testid="playlist-url-input"]') as HTMLInputElement;
    expect(input).toBeTruthy();

    await act(async () => {
      setNativeInputValue(input, 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    });

    const submitBtn = document.body.querySelector('[data-testid="url-import-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();

    const progressBox = document.body.querySelector('[data-testid="url-import-progress"]');
    expect(progressBox).toBeTruthy();
    expect(document.body.querySelector('[data-testid="url-import-stage-badge"]')?.textContent).toBe('Completed');
    expect(progressBox?.textContent).toContain('YouTube matched: 1');
    expect(progressBox?.textContent).toContain('Fallback matched: 1');
    expect(progressBox?.textContent).toContain('Unmatched: 1');
    expect(onImported).toHaveBeenCalledWith('pl-123');

    const retryBtn = document.body.querySelector('[data-testid="retry-unmatched-btn"]') as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn.click();
    });
    await flushMicrotasks();

    expect(playlistsApi.retryImportJob).toHaveBeenCalledWith('job-1');
  });

  it('PlaylistPage displays unmatched imported items visibly with original metadata and disabled play button', async () => {
    const cloudId = '11111111-1111-4111-a111-111111111123';
    vi.mocked(playlistsApi.getPlaylist).mockResolvedValueOnce({
      id: cloudId,
      userId: 'user-1',
      title: 'Imported Mix',
      description: 'Spotify Mix',
      isPublic: true,
      coverUrl: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: 'item-1',
          playlistId: cloudId,
          trackId: 'tr-1',
          position: 0,
          isAvailable: true,
          addedAt: new Date().toISOString(),
          track: {
            id: 'tr-1',
            title: 'Midnight City',
            artistName: 'M83',
            albumTitle: null,
            coverUrl: null,
            genreId: null,
            artistId: null,
            albumId: null,
            durationMs: 243000,
            createdAt: new Date().toISOString(),
          },
        },
        {
          id: 'item-2',
          playlistId: cloudId,
          trackId: null,
          position: 1,
          titleOverride: 'Lost Demo Song',
          artistOverride: 'Rare Band',
          isAvailable: false,
          addedAt: new Date().toISOString(),
          track: null,
        },
      ],
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/playlist/${cloudId}`]}>
          <Routes>
            <Route path="/playlist/:id" element={<PlaylistPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Midnight City');
    expect(container.textContent).toContain('Lost Demo Song');
    expect(container.textContent).toContain('Rare Band');
    expect(container.querySelector('[data-testid="playlist-unmatched-badge-1"]')?.textContent).toBe('Unmatched');

    const disabledPlayBtn = container.querySelector(
      'button[title="No playable source matched during import"]',
    ) as HTMLButtonElement;
    expect(disabledPlayBtn).toBeTruthy();
    expect(disabledPlayBtn.disabled).toBe(true);
  });

  it('halts bounded sequential polling after consecutive errors, shows Refresh Status, and resumes without duplicate startUrlImport', async () => {
    const baseJob = {
      jobId: 'job-poll-1',
      userId: 'user-1',
      sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      platform: 'spotify' as const,
      stage: 'matching' as const,
      playlistTitle: 'Poll Recovery',
      playlistDescription: null,
      coverUrl: null,
      playlistId: null,
      totalTracks: 1,
      processedTracks: 0,
      summary: { youtubeMatched: 0, fallbackMatched: 0, unmatched: 0, failed: 0 },
      tracks: [],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const completedJob = {
      ...baseJob,
      stage: 'completed' as const,
      playlistId: 'pl-recovered',
      processedTracks: 1,
      summary: { youtubeMatched: 1, fallbackMatched: 0, unmatched: 0, failed: 0 },
    };

    vi.mocked(playlistsApi.startUrlImport).mockResolvedValueOnce(baseJob);
    vi.mocked(playlistsApi.getImportJob)
      .mockRejectedValueOnce(new Error('Network down 1'))
      .mockRejectedValueOnce(new Error('Network down 2'))
      .mockRejectedValueOnce(new Error('Network down 3'))
      .mockResolvedValueOnce(completedJob);

    const onImported = vi.fn();
    await act(async () => {
      root.render(
        <MemoryRouter>
          <M3uImportModal
            isOpen
            onClose={vi.fn()}
            onImported={onImported}
            pollIntervalMs={5}
            maxPollAttempts={20}
            maxConsecutiveErrors={3}
          />
        </MemoryRouter>,
      );
    });

    const input = document.body.querySelector('[data-testid="playlist-url-input"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(input, 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    });

    const submitBtn = document.body.querySelector('[data-testid="url-import-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });

    // Wait for 3 consecutive poll failures (5ms interval each)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    await flushMicrotasks();

    expect(playlistsApi.startUrlImport).toHaveBeenCalledTimes(1);
    expect(playlistsApi.getImportJob).toHaveBeenCalledTimes(3);

    const refreshBtn = document.body.querySelector(
      '[data-testid="refresh-import-status-btn"]',
    ) as HTMLButtonElement;
    expect(refreshBtn).toBeTruthy();

    await act(async () => {
      refreshBtn.click();
    });
    await flushMicrotasks();

    // Resumed polling without re-calling startUrlImport
    expect(playlistsApi.startUrlImport).toHaveBeenCalledTimes(1);
    expect(playlistsApi.getImportJob).toHaveBeenCalledTimes(4);
    expect(onImported).toHaveBeenCalledWith('pl-recovered');
  });

  it('stops polling cleanly when modal unmounts mid-import', async () => {
    const activeJob = {
      jobId: 'job-unmount-1',
      userId: 'user-1',
      sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      platform: 'spotify' as const,
      stage: 'matching' as const,
      playlistTitle: 'Unmount Cleanup',
      playlistDescription: null,
      coverUrl: null,
      playlistId: null,
      totalTracks: 1,
      processedTracks: 0,
      summary: { youtubeMatched: 0, fallbackMatched: 0, unmatched: 0, failed: 0 },
      tracks: [],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    vi.mocked(playlistsApi.startUrlImport).mockResolvedValueOnce(activeJob);
    vi.mocked(playlistsApi.getImportJob).mockResolvedValue(activeJob);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <M3uImportModal
            isOpen
            onClose={vi.fn()}
            onImported={vi.fn()}
            pollIntervalMs={15}
            maxPollAttempts={20}
            maxConsecutiveErrors={5}
          />
        </MemoryRouter>,
      );
    });

    const input = document.body.querySelector('[data-testid="playlist-url-input"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(input, 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    });
    const submitBtn = document.body.querySelector('[data-testid="url-import-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();

    await act(async () => {
      root.unmount();
    });
    const callsAtUnmount = vi.mocked(playlistsApi.getImportJob).mock.calls.length;

    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(vi.mocked(playlistsApi.getImportJob).mock.calls.length).toBe(callsAtUnmount);
  });

  it('displays Partially Imported badge and explicit warnings for truncated playlists', async () => {
    const partialJob = {
      jobId: 'job-partial-1',
      userId: 'user-1',
      sourceUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      platform: 'spotify' as const,
      stage: 'completed' as const,
      status: 'completed' as const,
      playlistTitle: 'Giant Mix',
      playlistDescription: 'Imported from spotify',
      coverUrl: null,
      playlistId: 'pl-partial-1',
      isComplete: false,
      truncated: true,
      sourceTrackCount: 150,
      warnings: ['Extracted 100 of 150 tracks from Spotify public embed.'],
      totalTracks: 100,
      processedTracks: 100,
      summary: {
        youtubeMatched: 90,
        fallbackMatched: 5,
        unmatched: 5,
        failed: 0,
      },
      tracks: [],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    vi.mocked(playlistsApi.startUrlImport).mockResolvedValueOnce(partialJob);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <M3uImportModal isOpen onClose={vi.fn()} onImported={vi.fn()} />
        </MemoryRouter>,
      );
    });

    const input = document.body.querySelector('[data-testid="playlist-url-input"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(input, 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    });
    const submitBtn = document.body.querySelector('[data-testid="url-import-submit-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();

    expect(document.body.querySelector('[data-testid="url-import-stage-badge"]')?.textContent).toBe(
      'Partially Imported',
    );
    const warningEl = document.body.querySelector('[data-testid="url-import-partial-warning"]');
    expect(warningEl).toBeTruthy();
    expect(warningEl?.textContent).toContain('Extracted 100 of 150 tracks');
  });
});
