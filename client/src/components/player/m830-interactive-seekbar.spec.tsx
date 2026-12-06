// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ProgressBar } from './ProgressBar';
import { usePlayerStore } from '../../stores/player.store';
import { playbackService } from '../../services/playback.service';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mockTrackRect(el: Element, left = 100, width = 200) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      right: left + width,
      top: 50,
      bottom: 80,
      width,
      height: 30,
      x: left,
      y: 50,
      toJSON: () => ({}),
    }),
  });
}

function makePointerEvent(
  type: string,
  clientX: number,
  pointerId = 1,
  pointerType = 'mouse',
): Event {
  if (typeof PointerEvent !== 'undefined') {
    return new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY: 65,
      pointerId,
      pointerType,
      button: 0,
    });
  }
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY: 65,
    button: 0,
  });
  Object.defineProperty(ev, 'pointerId', { value: pointerId });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  return ev;
}

describe('Phase 3 Interactive Seekbar Regression Suite', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlayerStore.getState().reset();
    vi.restoreAllMocks();
    vi.spyOn(playbackService, 'seekTo').mockResolvedValue(undefined as any);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const setupSeekableTrack = (trackId = 't-seek-1', durationSec = 200, currentPlayheadSec = 40, bufferedEndSec = 100) => {
    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: trackId,
        trackId,
        title: 'Seekable Song',
        artist: 'Afterhours',
        durationSec,
      });
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec,
        bufferedEndSec,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      root.render(React.createElement(ProgressBar));
    });
    const track = container.querySelector('[data-testid="progress-bar-track"]') as HTMLElement;
    expect(track).not.toBeNull();
    mockTrackRect(track, 100, 200);
    return track;
  };

  it('1. Click seek jumps accurately without double-firing', () => {
    const track = setupSeekableTrack();
    act(() => {
      track.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 250 }));
    });
    expect(playbackService.seekTo).toHaveBeenCalledTimes(1);
    expect(playbackService.seekTo).toHaveBeenCalledWith(150);
  });

  it('2. Mouse drag updates preview bar/timestamp live during move and commits seekTo ONCE on pointerup', () => {
    const track = setupSeekableTrack();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 150, 1, 'mouse'));
    });
    expect(playbackService.seekTo).not.toHaveBeenCalled();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointermove', 220, 1, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 260, 1, 'mouse'));
    });

    // Must not seek while still dragging
    expect(playbackService.seekTo).not.toHaveBeenCalled();
    const playedBar = container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement;
    // clientX 260 on rect [100..300] => 80% => 160s (02:40)
    expect(playedBar.style.width).toBe('80%');
    expect(container.querySelector('[data-testid="progress-preview-time"]')?.textContent).toContain('02:40');

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerup', 260, 1, 'mouse'));
    });
    expect(playbackService.seekTo).toHaveBeenCalledTimes(1);
    expect(playbackService.seekTo).toHaveBeenCalledWith(160);
  });

  it('3. Dragging past track boundaries strictly clamps to [0, duration]', () => {
    const track = setupSeekableTrack();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 180, 2, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 10, 2, 'mouse'));
    });
    expect((container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width).toBe('0%');

    act(() => {
      track.dispatchEvent(makePointerEvent('pointermove', 450, 2, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointerup', 450, 2, 'mouse'));
    });
    expect(playbackService.seekTo).toHaveBeenCalledWith(200);
  });

  it('4. Desktop hover shows accurate preview tooltip without triggering seek, and hides on pointerleave', () => {
    const track = setupSeekableTrack();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointermove', 200, 3, 'mouse'));
    });
    const tooltip = container.querySelector('[data-testid="progress-hover-tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain('01:40'); // 50% of 200s = 100s = 01:40
    expect(playbackService.seekTo).not.toHaveBeenCalled();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerout', 200, 3, 'mouse'));
      track.dispatchEvent(makePointerEvent('mouseleave', 200, 3, 'mouse'));
    });
    expect(container.querySelector('[data-testid="progress-hover-tooltip"]')).toBeNull();
  });

  it('5. Mobile touch drag scrubs smoothly, marks touch-action none on interactive track, and commits once on pointerup', () => {
    const track = setupSeekableTrack();
    expect(track.className).toContain('touch-none');

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 120, 7, 'touch'));
      track.dispatchEvent(makePointerEvent('pointermove', 190, 7, 'touch'));
    });
    expect(playbackService.seekTo).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="progress-thumb"]')).not.toBeNull();

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerup', 190, 7, 'touch'));
    });
    expect(playbackService.seekTo).toHaveBeenCalledTimes(1);
    expect(playbackService.seekTo).toHaveBeenCalledWith(90);
  });

  it('6. pointercancel aborts active drag and discards preview without calling seekTo', () => {
    const track = setupSeekableTrack('t-cancel', 200, 40, 100);

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 150, 4, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 250, 4, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointercancel', 250, 4, 'mouse'));
    });

    expect(playbackService.seekTo).not.toHaveBeenCalled();
    // Reverts back to authoritative currentPlayheadSec = 40 (20%)
    const playedBar = container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement;
    expect(playedBar.style.width).toBe('20%');
  });

  it('7. Track switch during active drag cancels drag cleanly and ignores stale pointerup', () => {
    const track = setupSeekableTrack('track-A', 200, 50, 120);

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 150, 5, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 260, 5, 'mouse'));
    });

    // Track switches mid-drag
    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 'track-B',
        trackId: 'track-B',
        title: 'New Track B',
        artist: 'Artist B',
        durationSec: 180,
      });
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 0,
        bufferedEndSec: 0,
      });
    });

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerup', 260, 5, 'mouse'));
    });
    expect(playbackService.seekTo).not.toHaveBeenCalled();
    expect((container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement).style.width).toBe('0%');
  });

  it('8. Preserves buffered progress layer beneath played & drag preview layers', () => {
    setupSeekableTrack('t-buf', 200, 20, 80);
    const bufBar = container.querySelector('[data-testid="progress-buffered-bar"]') as HTMLElement;
    const playedBar = container.querySelector('[data-testid="progress-played-bar"]') as HTMLElement;
    expect(bufBar).not.toBeNull();
    expect(bufBar.style.width).toBe('40%');
    expect(playedBar.style.width).toBe('10%');
  });

  it('9. Disables drag, hover tooltip, and seekTo for live / non-seekable streams', () => {
    act(() => {
      usePlayerStore.getState().setCurrentTrack({
        id: 't-live',
        trackId: 't-live',
        title: 'Live Stream',
        artist: 'Twin Radio',
        durationSec: 0,
        isLiveStream: true,
      });
      usePlayerStore.getState().updateTelemetry({
        currentPlayheadSec: 30,
        bufferedEndSec: 33,
      });
      usePlayerStore.getState().setPlaybackState('playing');
      root.render(React.createElement(ProgressBar));
    });
    const track = container.querySelector('[data-testid="progress-bar-track"]') as HTMLElement;
    mockTrackRect(track, 100, 200);

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 200, 6, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 240, 6, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointerup', 240, 6, 'mouse'));
      track.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 200 }));
    });

    expect(track.getAttribute('role')).toBeNull();
    expect(container.querySelector('[data-testid="progress-hover-tooltip"]')).toBeNull();
    expect(playbackService.seekTo).not.toHaveBeenCalled();
  });

  it('10. Supports keyboard accessibility (ArrowLeft, ArrowRight, Home, End, aria attributes)', () => {
    const track = setupSeekableTrack('t-kb', 200, 40, 120);
    expect(track.getAttribute('role')).toBe('slider');
    expect(track.tabIndex).toBe(0);
    expect(track.getAttribute('aria-valuemin')).toBe('0');
    expect(track.getAttribute('aria-valuemax')).toBe('200');
    expect(track.getAttribute('aria-valuenow')).toBe('40');

    act(() => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(playbackService.seekTo).toHaveBeenCalledWith(45);

    act(() => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    expect(playbackService.seekTo).toHaveBeenCalledWith(35);

    act(() => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    });
    expect(playbackService.seekTo).toHaveBeenCalledWith(0);

    act(() => {
      track.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    expect(playbackService.seekTo).toHaveBeenCalledWith(200);
  });

  it('11. Unmounting during active drag cleans up cleanly without errors or delayed seekTo', () => {
    const track = setupSeekableTrack('t-unmount', 200, 40, 120);
    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 160, 8, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 220, 8, 'mouse'));
    });
    act(() => {
      root.unmount();
    });
    expect(playbackService.seekTo).not.toHaveBeenCalled();
  });

  it('12. Trailing browser click dispatched in next macrotask after pointerup does not double-fire seekTo', async () => {
    const track = setupSeekableTrack('t-trailing-click', 200, 20, 120);

    act(() => {
      track.dispatchEvent(makePointerEvent('pointerdown', 150, 9, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointermove', 250, 9, 'mouse'));
      track.dispatchEvent(makePointerEvent('pointerup', 250, 9, 'mouse'));
    });

    // Yield microtasks & next browser event task (simulates real Chromium pointerup -> click dispatch)
    await new Promise((r) => setTimeout(r, 10));
    act(() => {
      track.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 250 }));
    });

    expect(playbackService.seekTo).toHaveBeenCalledTimes(1);
    expect(playbackService.seekTo).toHaveBeenCalledWith(150);
  });
});
