// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lyricsApi } from '../../api/lyrics.api';
import { playbackService } from '../../services/playback.service';
import { usePlayerStore } from '../../stores/player.store';
import { useQueueStore } from '../../stores/queue.store';
import { useRoomStore } from '../../stores/room.store';
import { FullPlayer } from './FullPlayer';
import { LyricsViewer } from './LyricsViewer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SYNCED_LYRICS_DTO: any = {
  trackId: 't-fs-1',
  title: 'Late Signal',
  artist: 'Studio Lights',
  status: 'found',
  format: 'standard',
  instrumental: false,
  segments: [
    { timeMs: 0, timeSec: 0, text: 'Line 0 midnight rain' },
    { timeMs: 4000, timeSec: 4, text: 'Line 1 neon pavement' },
    { timeMs: 8000, timeSec: 8, text: 'Line 2 empty avenue' },
    { timeMs: 12000, timeSec: 12, text: 'Line 3 distant static' },
    { timeMs: 16000, timeSec: 16, text: 'Line 4 silver glass' },
    { timeMs: 20000, timeSec: 20, text: 'Line 5 slow horizon' },
    { timeMs: 24000, timeSec: 24, text: 'Line 6 fading echo' },
    { timeMs: 28000, timeSec: 28, text: 'Line 7 final refrain' },
  ],
};

const ENHANCED_LYRICS_DTO: any = {
  trackId: 't-fs-enh',
  title: 'Word Synced Cut',
  artist: 'Studio Lights',
  status: 'found',
  format: 'enhanced',
  instrumental: false,
  segments: [
    {
      timeMs: 0,
      timeSec: 0,
      text: 'Drift tonight',
      words: [
        { timeMs: 0, timeSec: 0, text: 'Drift', leadingSpace: false, trailingSpace: true },
        { timeMs: 1500, timeSec: 1.5, text: 'tonight', leadingSpace: false, trailingSpace: false },
      ],
    },
    {
      timeMs: 5000,
      timeSec: 5,
      text: 'After hours',
      words: [
        { timeMs: 5000, timeSec: 5, text: 'After', leadingSpace: false, trailingSpace: true },
        { timeMs: 6000, timeSec: 6, text: 'hours', leadingSpace: false, trailingSpace: false },
      ],
    },
  ],
};

const flush = async (ms = 15) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('Correction B — Fullscreen Lyrics, Playback Dock, Scroll Follow & Render Isolation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    useQueueStore.getState().clearQueue();
    vi.spyOn(lyricsApi, 'getLyrics').mockResolvedValue(SYNCED_LYRICS_DTO);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const mountFullPlayer = async () => {
    await act(async () => {
      usePlayerStore.getState().setCurrentTrack({
        id: 't-fs-1',
        trackId: 't-fs-1',
        title: 'Late Signal',
        artist: 'Studio Lights',
        durationSec: 200,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: 4, bufferedEndSec: 60 });
      usePlayerStore.getState().setFullPlayerOpen(true);

      root.render(
        <MemoryRouter>
          <FullPlayer />
        </MemoryRouter>,
      );
    });
    await flush();
  };

  it('1 & 2. opens/closes Fullscreen Lyrics and closes on Escape while leaving outer FullPlayer open', async () => {
    await mountFullPlayer();

    const expandBtn = container.querySelector('button[aria-label="Expand lyrics fullscreen"]') as HTMLButtonElement;
    expect(expandBtn).not.toBeNull();

    await act(async () => {
      expandBtn.click();
    });

    const modal = container.querySelector('[data-testid="lyrics-fullscreen-modal"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    expect(modal.textContent).toContain('Late Signal');
    expect(modal.textContent).toContain('Studio Lights');

    const closeBtn = container.querySelector('[data-testid="fullscreen-lyrics-close-btn"]') as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();

    await act(async () => {
      closeBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-fullscreen-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="full-player-overlay"]')).not.toBeNull();

    // Reopen and close via Escape key
    await act(async () => {
      expandBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-fullscreen-modal"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="lyrics-fullscreen-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="full-player-overlay"]')).not.toBeNull();
  });

  it('3. Fullscreen Playback Dock handles play/pause, previous/next, and ProgressBar seek while enforcing disableSeek preview mode', async () => {
    const toggleSpy = vi.spyOn(playbackService, 'togglePlayPause').mockResolvedValue(undefined);
    const prevSpy = vi.spyOn(playbackService, 'playPrevious').mockResolvedValue(true);
    const nextSpy = vi.spyOn(playbackService, 'playNext').mockResolvedValue(true);
    const seekSpy = vi.spyOn(playbackService, 'seekTo').mockResolvedValue(true);

    await mountFullPlayer();
    await act(async () => {
      (container.querySelector('button[aria-label="Expand lyrics fullscreen"]') as HTMLButtonElement).click();
    });

    const dock = container.querySelector('[data-testid="fullscreen-lyrics-playback-dock"]') as HTMLElement;
    expect(dock).not.toBeNull();

    await act(async () => {
      (dock.querySelector('[data-testid="fullscreen-lyrics-play-pause-btn"]') as HTMLButtonElement).click();
      (dock.querySelector('[data-testid="fullscreen-lyrics-prev-btn"]') as HTMLButtonElement).click();
      (dock.querySelector('[data-testid="fullscreen-lyrics-next-btn"]') as HTMLButtonElement).click();
    });
    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(prevSpy).toHaveBeenCalledTimes(1);
    expect(nextSpy).toHaveBeenCalledTimes(1);

    const dockTrack = dock.querySelector('[data-testid="progress-bar-track"]') as HTMLElement;
    expect(dockTrack).not.toBeNull();
    dockTrack.getBoundingClientRect = () =>
      ({ left: 0, width: 200, right: 200, top: 0, bottom: 28, height: 28, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);

    await act(async () => {
      dockTrack.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 100 }));
    });
    expect(seekSpy).toHaveBeenCalledWith(100);

    // Also verify disableSeek blocks tap-to-seek when rendered in standalone preview mode
    seekSpy.mockClear();
    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-1"
          previewDto={SYNCED_LYRICS_DTO}
          currentPlayheadSec={4}
          collapsed={false}
          disableSeek
        />,
      );
    });
    const lineBtn = container.querySelector('[data-testid="lyrics-line-4"]') as HTMLElement;
    expect(lineBtn.tagName.toLowerCase()).toBe('div');
    await act(async () => {
      lineBtn.click();
    });
    expect(seekSpy).not.toHaveBeenCalled();
  });

  it('4 & 5. manual scrolling pauses automatic scroll follow and Follow Playback restores it', async () => {
    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-1"
          previewDto={SYNCED_LYRICS_DTO}
          currentPlayheadSec={4}
          collapsed={false}
          heightClassName="flex-1 min-h-0"
        />,
      );
    });

    const scrollContainer = container.querySelector('[data-testid="lyrics-scroll-container"]') as HTMLDivElement;
    const scrollToSpy = vi.fn();
    scrollContainer.scrollTo = scrollToSpy;
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 240, configurable: true });

    const line3 = container.querySelector('[data-testid="lyrics-line-3"]') as HTMLElement;
    Object.defineProperty(line3, 'offsetTop', { value: 180, configurable: true });
    Object.defineProperty(line3, 'clientHeight', { value: 48, configurable: true });

    // User scrolls manually -> pauses auto-follow
    await act(async () => {
      scrollContainer.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="lyrics-follow-btn"]')).not.toBeNull();
    scrollToSpy.mockClear();

    // Advance playhead to line 3 while paused -> must NOT auto-scroll
    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-1"
          previewDto={SYNCED_LYRICS_DTO}
          currentPlayheadSec={12.5}
          collapsed={false}
          heightClassName="flex-1 min-h-0"
        />,
      );
    });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Clicking "Follow playback" clears paused state and scrolls back to active line
    const followBtn = container.querySelector('[data-testid="lyrics-follow-btn"]') as HTMLButtonElement;
    await act(async () => {
      followBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('6. active-line changes re-render only transitioning lines without full-tree re-renders on frequent progress updates', async () => {
    const renderedLines: number[] = [];
    const handleLineRender = (idx: number) => {
      renderedLines.push(idx);
    };

    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-1"
          previewDto={SYNCED_LYRICS_DTO}
          currentPlayheadSec={0.2}
          collapsed={false}
          onLineRender={handleLineRender}
        />,
      );
    });
    expect(renderedLines).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    renderedLines.length = 0;

    // Frequent playback progress updates within the same active line (line 0) -> 0 line row re-renders
    for (const sec of [0.8, 1.6, 2.4, 3.2]) {
      await act(async () => {
        root.render(
          <LyricsViewer
            trackId="t-fs-1"
            previewDto={SYNCED_LYRICS_DTO}
            currentPlayheadSec={sec}
            collapsed={false}
            onLineRender={handleLineRender}
          />,
        );
      });
    }
    expect(renderedLines).toEqual([]);

    // Active line advances from line 0 -> line 1 -> ONLY lines 0 and 1 re-render
    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-1"
          previewDto={SYNCED_LYRICS_DTO}
          currentPlayheadSec={4.2}
          collapsed={false}
          onLineRender={handleLineRender}
        />,
      );
    });
    expect(renderedLines).toEqual([0, 1]);
  });

  it('7. component unmount cancels active animation frames and cleans up visibility/keyboard listeners', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const addDocListenerSpy = vi.spyOn(document, 'addEventListener');
    const removeDocListenerSpy = vi.spyOn(document, 'removeEventListener');

    await act(async () => {
      root.render(
        <LyricsViewer
          trackId="t-fs-enh"
          previewDto={ENHANCED_LYRICS_DTO}
          previewPlaying
          currentPlayheadSec={0.5}
          collapsed={false}
        />,
      );
    });

    expect(rafSpy).toHaveBeenCalled();
    expect(
      addDocListenerSpy.mock.calls.some(([type]) => type === 'visibilitychange'),
    ).toBe(true);

    await act(async () => {
      root.unmount();
    });
    // Recreate empty root for afterEach safe cleanup
    root = createRoot(container);

    expect(cafSpy).toHaveBeenCalled();
    expect(
      removeDocListenerSpy.mock.calls.some(([type]) => type === 'visibilitychange'),
    ).toBe(true);
  });
});
