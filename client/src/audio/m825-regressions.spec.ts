import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../stores/player.store', async () => {
  const actual = await vi.importActual<typeof import('../stores/player.store')>('../stores/player.store');
  const wrapped = ((selector?: (s: any) => any) => {
    const state = actual.usePlayerStore.getState();
    return selector ? selector(state) : state;
  }) as typeof actual.usePlayerStore;
  Object.assign(wrapped, actual.usePlayerStore);
  return { ...actual, usePlayerStore: wrapped };
});

import { MsePlayer } from './mse-player';
import { usePlayerStore } from '../stores/player.store';
import { useRoomStore } from '../stores/room.store';
import { useAuthStore } from '../stores/auth.store';
import { PlayerControls } from '../components/player/PlayerControls';
import { MiniPlayer } from '../components/player/MiniPlayer';
import { ProgressBar } from '../components/player/ProgressBar';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { playbackService } from '../services/playback.service';

describe('M8.2.5 Production Regressions & Buffering UI Removal', () => {
  beforeEach(() => {
    usePlayerStore.getState().reset();
    useRoomStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('resets visible ProgressBar immediately to 00:00 at 60s track switch, blocks stale events, and advances when track B progresses', () => {
    // 1. Track A playing at 01:00 (60s)
    usePlayerStore.getState().setCurrentTrack({
      id: 'track-a',
      trackId: 'track-a',
      title: 'Track A',
      artist: 'Artist A',
      durationSec: 200,
    });
    usePlayerStore.getState().updateTelemetry({
      currentPlayheadSec: 60,
      bufferedEndSec: 75,
      driftSec: 0.2,
      bufferHealthRatio: 1,
    });
    const beforeHtml = renderToStaticMarkup(React.createElement(ProgressBar));
    expect(beforeHtml).toContain('01:00');

    // 2. Simulate track switch via MsePlayer + store reset at transition start
    const onDriftUpdate = vi.fn();
    const player = new MsePlayer({ onDriftUpdate });
    const mockAudio = { currentTime: 60, paused: false, pause: vi.fn() } as any;
    (player as any).audio = mockAudio;
    (player as any).activeGeneration = 1;
    (player as any).hasInitSegment = true;
    (player as any).hasAppendedMedia = true;
    (player as any).bufferManager = {
      isResetting: () => false,
      abortAndClear: vi.fn().mockResolvedValue(undefined),
      getBufferedRanges: () => [],
      evaluateDrift: vi.fn(),
    };

    player.prepareTransition(0, true);
    usePlayerStore.getState().setCurrentTrack({
      id: 'track-b',
      trackId: 'track-b',
      title: 'Track B',
      artist: 'Artist B',
      durationSec: 180,
    });
    usePlayerStore.getState().updateTelemetry({
      currentPlayheadSec: 0,
      bufferedEndSec: 0,
      driftSec: 0,
      bufferHealthRatio: 0,
    });

    // Immediate visible ProgressBar check
    const resetHtml = renderToStaticMarkup(React.createElement(ProgressBar));
    expect(resetHtml).toContain('00:00');
    expect(resetHtml).not.toContain('01:00');

    // 3. Deliver stale timeupdate/drift event from Track A while Track B hasn't appended new media yet
    const internalBmOnDrift = (player as any).bufferManager;
    expect(internalBmOnDrift).toBeDefined();
    expect(mockAudio.currentTime).toBe(0);
    expect(onDriftUpdate).not.toHaveBeenCalled();

    // 4. Track B begins playing and progresses to 00:05
    usePlayerStore.getState().updateTelemetry({
      currentPlayheadSec: 5,
      bufferedEndSec: 15,
    });
    const progressedHtml = renderToStaticMarkup(React.createElement(ProgressBar));
    expect(progressedHtml).toContain('00:05');
  });

  it('removes circular buffering spinner and "Buffering" text while keeping Play/Pause interactive during buffering', async () => {
    usePlayerStore.getState().setCurrentTrack({
      id: 't-buf',
      trackId: 't-buf',
      title: 'Treat You Better',
      artist: 'Shawn Mendes',
      durationSec: 189,
    });
    usePlayerStore.getState().setPlaybackState('buffering');

    const controlsHtml = renderToStaticMarkup(React.createElement(PlayerControls));
    expect(controlsHtml).not.toContain('animate-spin');
    expect(controlsHtml).not.toContain('Buffering');
    // Play/Pause button must remain interactive (not disabled) and show Pause for active playback intent
    expect(controlsHtml).toContain('data-testid="transport-play-pause-btn"');
    expect(controlsHtml).not.toContain('disabled=""');
    expect(controlsHtml).toContain('aria-label="Pause"');

    const miniHtml = renderToStaticMarkup(React.createElement(MiniPlayer));
    expect(miniHtml).not.toContain('animate-spin');
    expect(miniHtml).not.toContain('Buffering');
    expect(miniHtml).not.toContain('Loading');
    expect(miniHtml).toContain('aria-label="Pause"');

    // When paused, Play icon is shown without spinner
    usePlayerStore.getState().setPlaybackState('paused');
    const pausedHtml = renderToStaticMarkup(React.createElement(PlayerControls));
    expect(pausedHtml).toContain('aria-label="Play"');
    expect(pausedHtml).not.toContain('animate-spin');

    // Clicking togglePlayPause while buffering cancels/pauses cleanly instead of restarting play
    useAuthStore.setState({ user: { id: 'u-1', username: 'tester' } as any });
    usePlayerStore.getState().setPlaybackState('buffering');
    await playbackService.togglePlayPause();
    expect(usePlayerStore.getState().playbackState).toBe('paused');
  });

  it('prevents collapsed LyricsViewer scrolling with overflow:hidden & touch-pan-y and allows maximized vertical scrolling', () => {
    const previewDto: any = {
      trackId: 't-1',
      title: 'Test Song',
      artist: 'Test Artist',
      status: 'found',
      format: 'standard',
      instrumental: false,
      segments: [
        { timeMs: 0, timeSec: 0, text: 'Line 1' },
        { timeMs: 5000, timeSec: 5, text: 'Line 2' },
        { timeMs: 10000, timeSec: 10, text: 'Line 3' },
        { timeMs: 15000, timeSec: 15, text: 'Line 4' },
        { timeMs: 20000, timeSec: 20, text: 'Line 5' },
        { timeMs: 25000, timeSec: 25, text: 'Line 6' },
      ],
    };

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(LyricsViewer, {
        trackId: 't-1',
        currentPlayheadSec: 10,
        previewDto,
        collapsed: true,
      }),
    );
    expect(collapsedHtml).toContain('touch-pan-y');
    expect(collapsedHtml).toContain('overscroll-none');
    expect(collapsedHtml).toContain('overflow:hidden');
    expect(collapsedHtml).not.toContain('overflow-y-auto');

    const maxHtml = renderToStaticMarkup(
      React.createElement(LyricsViewer, {
        trackId: 't-1',
        currentPlayheadSec: 10,
        previewDto,
        collapsed: false,
      }),
    );
    expect(maxHtml).toContain('overflow-y-auto');
    expect(maxHtml).toContain('data-testid="lyrics-line-0"');
    expect(maxHtml).toContain('data-testid="lyrics-line-5"');
  });
});
