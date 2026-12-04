// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { FullPlayer } from '../components/player/FullPlayer';
import { MiniPlayer } from '../components/player/MiniPlayer';
import { ProgressBar } from '../components/player/ProgressBar';
import { PlayerControls } from '../components/player/PlayerControls';
import { PlayerErrorBoundary } from '../components/player/PlayerErrorBoundary';
import { resolveBufferedEndForPosition } from './buffer-manager';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { useQueueStore } from '../stores/queue.store';
import { lyricsApi } from '../api/lyrics.api';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeTimeRanges(pairs: Array<[number, number]>): TimeRanges {
  return {
    length: pairs.length,
    start: (i: number) => pairs[i][0],
    end: (i: number) => pairs[i][1],
  };
}

describe('M8.2.6 React Hook Order & Spotify-Inspired Buffered Seek Bar', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    useQueueStore.getState().clearQueue();
    vi.restoreAllMocks();
    vi.spyOn(lyricsApi, 'getLyrics').mockResolvedValue({
      trackId: 't-1',
      title: 'Track 1',
      artist: 'Artist 1',
      status: 'unavailable',
      format: 'unavailable',
      instrumental: false,
      provider: 'lrclib',
      segments: [],
    } as any);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('maintains identical hook order in LyricsViewer across loading, unavailable, resolved, collapsed, and maximized transitions', () => {
    const sampleDto: any = {
      trackId: 't-1',
      title: 'Song A',
      artist: 'Artist A',
      status: 'found',
      format: 'standard',
      instrumental: false,
      segments: [
        { timeMs: 0, timeSec: 0, text: 'Line 1' },
        { timeMs: 4000, timeSec: 4, text: 'Line 2' },
        { timeMs: 8000, timeSec: 8, text: 'Line 3' },
        { timeMs: 12000, timeSec: 12, text: 'Line 4' },
        { timeMs: 16000, timeSec: 16, text: 'Line 5' },
        { timeMs: 20000, timeSec: 20, text: 'Line 6' },
      ],
    };

    // 1. Unavailable / null lyrics (early return branch)
    act(() => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-1',
          currentPlayheadSec: 0,
          previewDto: null,
          collapsed: true,
        }),
      );
    });
    expect(container.querySelector('[data-testid="lyrics-unavailable-state"]')).not.toBeNull();

    // 2. Lyrics become available (crosses from early return to main render with useMemo!)
    act(() => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-1',
          currentPlayheadSec: 8,
          previewDto: sampleDto,
          collapsed: true,
        }),
      );
    });
    expect(container.querySelector('[data-testid="lyrics-viewer"]')).not.toBeNull();

    // 3. Switch to maximized mode (collapsed -> false)
    act(() => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-1',
          currentPlayheadSec: 8,
          previewDto: sampleDto,
          collapsed: false,
        }),
      );
    });
    expect(container.querySelector('[data-testid="lyrics-scroll-container"]')?.className).toContain(
      'overflow-y-auto',
    );

    // 4. Lyrics become unavailable again
    act(() => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-2',
          currentPlayheadSec: 0,
          previewDto: null,
          collapsed: true,
        }),
      );
    });
    expect(container.querySelector('[data-testid="lyrics-unavailable-state"]')).not.toBeNull();
  });

  it('re-renders FullPlayer & MiniPlayer without hook order violations across track, buffering, minimize/maximize, and Jam transitions', () => {
    const Tree: React.FC = () =>
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          PlayerErrorBoundary,
          null,
          React.createElement(MiniPlayer),
          React.createElement(FullPlayer),
        ),
      );

    // 1. Mounted with no active track & minimized
    act(() => {
      root.render(React.createElement(Tree));
    });

    // 2. Active track becomes available & FullPlayer maximizes
    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 't-a',
        trackId: 't-a',
        title: 'Track A',
        artist: 'Artist A',
        durationSec: 200,
      });
      usePlayerStore.getState().setPlaybackState('loading');
      usePlayerStore.getState().setFullPlayerOpen(true);
    });
    expect(container.querySelector('[data-testid="full-player-overlay"]')).not.toBeNull();

    // 3. Buffering -> Playing
    act(() => {
      usePlayerStore.getState().setPlaybackState('buffering');
    });
    act(() => {
      usePlayerStore.getState().setPlaybackState('playing');
    });

    // 4. Track A -> Track B + Jam mount/unmount + Minimize -> Maximize
    act(() => {
      useRoomStore.getState().setRoom({
        id: 'room-1',
        title: 'Late Night Jam',
        status: 'active',
        hostId: 'u-1',
      } as any);
      useRoomStore.getState().setJoined(true);
      usePlayerStore.getState().setCurrentTrack({
        id: 't-b',
        trackId: 't-b',
        title: 'Track B',
        artist: 'Artist B',
        durationSec: 180,
      });
    });

    act(() => {
      usePlayerStore.getState().setFullPlayerOpen(false);
    });
    act(() => {
      useRoomStore.getState().reset();
      usePlayerStore.getState().setFullPlayerOpen(true);
    });
    expect(container.querySelector('[data-testid="full-player-overlay"]')).not.toBeNull();
  });

  it('resolves contiguous TimeRange containing current playback position without combining disconnected ranges', () => {
    const ranges = makeTimeRanges([
      [0, 15],
      [120, 145],
    ]);
    expect(resolveBufferedEndForPosition(ranges, 5)).toBe(15);
    expect(resolveBufferedEndForPosition(ranges, 125)).toBe(145);
    // Ahead of gap when playhead is at 50s -> points to upcoming range end [120, 145] -> 145, not prior 15
    expect(resolveBufferedEndForPosition(ranges, 50)).toBe(145);
    expect(resolveBufferedEndForPosition(makeTimeRanges([]), 0)).toBe(0);
  });

  it('displays indeterminate seek sweep before audio arrives, transitions to real MSE buffer range, preserves played=0, and clears animation when playing', () => {
    const SeekAndControls: React.FC = () =>
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ProgressBar),
        React.createElement(PlayerControls),
      );

    // 1. Initial playback load: played = 0, no MSE buffer yet -> indeterminate sweep visible, no spinner, no "Buffering" label
    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 't-1',
        trackId: 't-1',
        title: 'Treat You Better',
        artist: 'Shawn Mendes',
        durationSec: 200,
      });
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 0,
        bufferedEndSec: 0,
        driftSec: 0,
        bufferHealthRatio: 0,
      });
      usePlayerStore.getState().setPlaybackState('loading');
      root.render(React.createElement(SeekAndControls));
    });

    expect(container.querySelector('[data-testid="progress-indeterminate-sweep"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="progress-buffered-bar"]')).toBeNull();
    const playedBar1 = container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement;
    expect(playedBar1.style.width).toBe('0%');
    expect(container.textContent).not.toContain('Buffering');
    expect(container.querySelector('.animate-spin')).toBeNull();
    const playPauseBtn = container.querySelector(
      '[data-testid="transport-play-pause-btn"]',
    ) as HTMLButtonElement;
    expect(playPauseBtn.disabled).toBe(false);

    // 2. MSE appends [0..20s] while still buffering -> indeterminate sweep replaced by real 10% buffered bar; played stays 0%
    act(() => {
      usePlayerStore.getState().setPlaybackState('buffering');
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 0,
        bufferedEndSec: 20,
      });
    });

    expect(container.querySelector('[data-testid="progress-indeterminate-sweep"]')).toBeNull();
    const bufBar = container.querySelector('[data-testid="progress-buffered-bar"]') as HTMLElement;
    expect(bufBar).not.toBeNull();
    expect(bufBar.style.width).toBe('10%');
    expect(
      (container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width,
    ).toBe('0%');

    // 3. Playback advances to 10s (5%) with 40s buffered (20%) and ends buffering
    act(() => {
      usePlayerStore.getState().setPlaybackState('playing');
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 10,
        bufferedEndSec: 40,
      });
    });

    expect(container.querySelector('[data-testid="progress-indeterminate-sweep"]')).toBeNull();
    expect(
      (container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width,
    ).toBe('5%');
    expect(
      (container.querySelector('[data-testid="progress-buffered-bar"]') as HTMLElement).style.width,
    ).toBe('20%');

    // 4. Mid-playback stall at 12s (6%) with unmeasured buffer ahead -> preserves played=6%, shows sweep, Pause stays clickable
    act(() => {
      usePlayerStore.getState().setPlaybackState('buffering');
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 12,
        bufferedEndSec: 12,
      });
    });
    expect(container.querySelector('[data-testid="progress-indeterminate-sweep"]')).not.toBeNull();
    expect(
      (container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width,
    ).toBe('6%');
    expect(playPauseBtn.disabled).toBe(false);
  });

  it('isolates crashes in PlayerErrorBoundary without crashing the outer shell', () => {
    const Thrower: React.FC = () => {
      throw new Error('Synthetic player crash');
    };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    act(() => {
      root.render(
        React.createElement(
          'div',
          { 'data-testid': 'app-shell' },
          React.createElement(
            PlayerErrorBoundary,
            null,
            React.createElement(Thrower),
          ),
          React.createElement('span', { 'data-testid': 'shell-alive' }, 'Shell OK'),
        ),
      );
    });

    expect(container.querySelector('[data-testid="shell-alive"]')?.textContent).toBe('Shell OK');
    expect(errSpy).toHaveBeenCalled();
  });
});
