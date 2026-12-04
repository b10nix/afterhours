// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LyricsViewer } from './LyricsViewer';
import { FullPlayer } from './FullPlayer';
import { usePlayerStore } from '../../stores/player.store';
import { useRoomStore } from '../../stores/room.store';
import { useQueueStore } from '../../stores/queue.store';
import { playbackService } from '../../services/playback.service';
import { lyricsApi } from '../../api/lyrics.api';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SYNCED_DTO: any = {
  trackId: 't-lyrics-1',
  title: 'Night Drive',
  artist: 'City Lights',
  status: 'found',
  format: 'standard',
  instrumental: false,
  segments: [
    { timeMs: 0, timeSec: 0, text: 'Line 1 opening verse' },
    { timeMs: 5000, timeSec: 5, text: 'Line 2 neon reflections' },
    { timeMs: 10000, timeSec: 10, text: 'Line 3 midnight highway' },
    { timeMs: 15000, timeSec: 15, text: 'Line 4 glowing skylines' },
    { timeMs: 20000, timeSec: 20, text: 'Line 5 echoes fading' },
    { timeMs: 25000, timeSec: 25, text: 'Line 6 dawn approaching' },
    { timeMs: 30000, timeSec: 30, text: 'Line 7 final chorus' },
  ],
};

describe('M8.2.7 Objective B — Lyric Notes Collapsed vs Maximized Behavior', () => {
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
    vi.spyOn(lyricsApi, 'getLyrics').mockResolvedValue(SAMPLE_SYNCED_DTO);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('1-4. collapsed mode disables inline scrolling, removes Follow playback, and removes Tap-to-seek while preserving preview lines', () => {
    const seekSpy = vi.spyOn(playbackService, 'seekTo').mockResolvedValue(true);

    act(() => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-lyrics-1',
          trackTitle: 'Night Drive',
          artist: 'City Lights',
          currentPlayheadSec: 15,
          previewDto: SAMPLE_SYNCED_DTO,
          collapsed: true,
        }),
      );
    });

    const scrollContainer = container.querySelector('[data-testid="lyrics-scroll-container"]') as HTMLElement;
    expect(scrollContainer).not.toBeNull();

    // 1. Inline scroll disabled completely
    expect(scrollContainer.className).toContain('overflow-hidden');
    expect(scrollContainer.className).not.toContain('overflow-y-auto');
    expect(scrollContainer.style.overflowY).toBe('hidden');
    expect(scrollContainer.style.overflow).toBe('hidden');

    // Attempt wheel, touchMove, and direct scroll event -> scrollTop remains 0 and Follow playback never appears
    act(() => {
      scrollContainer.scrollTop = 40;
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
      scrollContainer.dispatchEvent(new Event('wheel', { bubbles: true }));
      scrollContainer.dispatchEvent(new Event('touchmove', { bubbles: true }));
    });
    expect(scrollContainer.scrollTop).toBe(0);

    // 2. Follow playback button does NOT exist in collapsed mode
    expect(container.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();
    expect(container.textContent).not.toContain('Follow playback');

    // 3. Tap-to-seek removed / disabled completely in collapsed mode
    expect(container.textContent).not.toContain('Tap any line to seek');
    const activeLine = container.querySelector('[data-testid="lyrics-line-3"]') as HTMLElement;
    expect(activeLine).not.toBeNull();
    expect(activeLine.tagName.toLowerCase()).not.toBe('button');
    expect(container.querySelectorAll('[data-testid^="lyrics-line-"] button').length).toBe(0);

    act(() => {
      activeLine.click();
    });
    expect(seekSpy).not.toHaveBeenCalled();

    // 4. Preserves collapsed active line & bounded preview slice
    expect(activeLine.getAttribute('data-active')).toBe('true');
    expect(activeLine.textContent).toContain('Line 4 glowing skylines');
    expect(container.querySelector('[data-testid="lyrics-line-0"]')).toBeNull();
  });

  it('5-7. maximized mode enables vertical scrolling (overflow-y-auto + min-h-0), Tap-to-seek, and Follow playback', async () => {
    const seekSpy = vi.spyOn(playbackService, 'seekTo').mockResolvedValue(true);

    await act(async () => {
      root.render(
        React.createElement(LyricsViewer, {
          trackId: 't-lyrics-1',
          trackTitle: 'Night Drive',
          artist: 'City Lights',
          currentPlayheadSec: 10,
          collapsed: false,
          heightClassName: 'flex-1 min-h-0',
        }),
      );
    });

    const scrollContainer = container.querySelector('[data-testid="lyrics-scroll-container"]') as HTMLElement;
    expect(scrollContainer.className).toContain('overflow-y-auto');
    expect(scrollContainer.className).toContain('min-h-0');

    // All 7 lines rendered and interactive as buttons in maximized mode
    expect(container.querySelector('[data-testid="lyrics-line-0"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="lyrics-line-6"]')).not.toBeNull();
    const targetLine = container.querySelector('[data-testid="lyrics-line-5"]') as HTMLElement;
    expect(targetLine.tagName.toLowerCase()).toBe('button');

    // Tap-to-seek seeks cleanly
    act(() => {
      targetLine.click();
    });
    expect(seekSpy).toHaveBeenCalledWith(25);

    // Manual scroll triggers Follow playback button in maximized mode
    act(() => {
      scrollContainer.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    const followBtn = container.querySelector('[data-testid="lyrics-follow-btn"]') as HTMLButtonElement;
    expect(followBtn).not.toBeNull();
    expect(followBtn.textContent).toContain('Follow playback');

    // Clicking Follow playback clears scrolled state and hides the button
    act(() => {
      followBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();
  });

  it('8. opening and closing Fullscreen Lyrics modal in FullPlayer keeps collapsed Lyric Notes non-scrollable with zero leaked scroll state', async () => {
    vi.spyOn(playbackService, 'seekTo').mockResolvedValue(true);

    await act(async () => {
      usePlayerStore.getState().setCurrentTrack({
        id: 't-lyrics-1',
        trackId: 't-lyrics-1',
        title: 'Night Drive',
        artist: 'City Lights',
        durationSec: 180,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      usePlayerStore.getState().updateTelemetry({ currentPlayheadSec: 10 });
      usePlayerStore.getState().setFullPlayerOpen(true);

      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(FullPlayer),
        ),
      );
    });

    // Collapsed Lyric Notes inside FullPlayer
    const collapsedCard = container.querySelector('[data-testid="lyric-notes-card"]') as HTMLElement;
    expect(collapsedCard).not.toBeNull();
    expect(collapsedCard.textContent).not.toContain('Tap any line to drift there');
    const collapsedViewer = container.querySelector('[data-testid="lyrics-viewer"][data-lyrics-collapsed="true"]') as HTMLElement;
    expect(collapsedViewer).not.toBeNull();
    expect(collapsedViewer.textContent).not.toContain('Tap any line to seek');
    expect(collapsedViewer.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();

    // Open fullscreen lyrics modal
    const expandBtn = container.querySelector('button[aria-label="Expand lyrics fullscreen"]') as HTMLButtonElement;
    expect(expandBtn).not.toBeNull();
    await act(async () => {
      expandBtn.click();
    });

    const modal = container.querySelector('[data-testid="lyrics-fullscreen-modal"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');

    const maxViewer = container.querySelector('[data-testid="lyrics-viewer"][data-lyrics-collapsed="false"]') as HTMLElement;
    expect(maxViewer).not.toBeNull();
    const maxScroll = maxViewer.querySelector('[data-testid="lyrics-scroll-container"]') as HTMLElement;
    expect(maxScroll.className).toContain('overflow-y-auto');
    expect(maxScroll.className).toContain('min-h-0');

    // Scroll inside maximized modal -> Follow playback appears inside modal ONLY
    act(() => {
      maxScroll.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    expect(maxViewer.querySelector('[data-testid="lyrics-follow-btn"]')).not.toBeNull();
    expect(collapsedViewer.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();

    // Close fullscreen modal -> collapsed card still non-scrollable and clean
    const closeBtn = container.querySelector('button[aria-label="Close fullscreen lyrics"]') as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-viewer"][data-lyrics-collapsed="false"]')).toBeNull();
    expect(collapsedViewer.querySelector('[data-testid="lyrics-follow-btn"]')).toBeNull();
    const collapsedScroll = collapsedViewer.querySelector('[data-testid="lyrics-scroll-container"]') as HTMLElement;
    expect(collapsedScroll.className).toContain('overflow-hidden');

    // Reopen fullscreen modal and close via Escape key
    await act(async () => {
      expandBtn.click();
    });
    expect(container.querySelector('[data-testid="lyrics-fullscreen-modal"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="lyrics-fullscreen-modal"]')).toBeNull();
  });
});
