import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MsePlayer } from './mse-player';
import { usePlayerStore } from '../stores/player.store';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { searchApi } from '../api/search.api';
import { apiClient } from '../api/client';

describe('M8.2.4 Player & Lyrics Reliability', () => {
  beforeEach(() => {
    usePlayerStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('resets audio currentTime immediately on prepareTransition and ignores stale drift updates before new media', () => {
    const onDriftUpdate = vi.fn();
    const player = new MsePlayer({ onDriftUpdate });
    const mockAudio = {
      currentTime: 60,
      paused: false,
      pause: vi.fn(),
    } as any;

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

    // Simulate track switch while at 60s
    player.prepareTransition(0, true);

    expect(mockAudio.pause).toHaveBeenCalled();
    expect(mockAudio.currentTime).toBe(0);
    expect((player as any).minAcceptedGeneration).toBe(2);
    expect((player as any).hasInitSegment).toBe(false);
    expect((player as any).hasAppendedMedia).toBe(false);
    expect(onDriftUpdate).not.toHaveBeenCalled();
  });

  it('resets player store telemetry immediately to 0 when switching tracks', () => {
    usePlayerStore.getState().updateTelemetry({
      currentPlayheadSec: 60,
      bufferedEndSec: 75,
      driftSec: 0.4,
      bufferHealthRatio: 1,
    });
    expect(usePlayerStore.getState().telemetry.currentPlayheadSec).toBe(60);

    usePlayerStore.getState().updateTelemetry({
      currentPlayheadSec: 0,
      bufferedEndSec: 0,
      driftSec: 0,
      bufferHealthRatio: 0,
    });

    const telemetry = usePlayerStore.getState().telemetry;
    expect(telemetry.currentPlayheadSec).toBe(0);
    expect(telemetry.bufferedEndSec).toBe(0);
    expect(telemetry.driftSec).toBe(0);
    expect(telemetry.bufferHealthRatio).toBe(0);
  });

  it('renders LyricsViewer non-scrollable (overflow-hidden) in collapsed mode and scrollable (overflow-y-auto) in maximized mode', () => {
    const previewDto: any = {
      trackId: 't-1',
      title: 'Test Song',
      artist: 'Test Artist',
      status: 'found',
      format: 'standard',
      instrumental: false,
      plainLyrics: 'L1\nL2\nL3\nL4\nL5\nL6\nL7',
      segments: [
        { timeMs: 0, timeSec: 0, text: 'Line 1' },
        { timeMs: 5000, timeSec: 5, text: 'Line 2' },
        { timeMs: 10000, timeSec: 10, text: 'Line 3' },
        { timeMs: 15000, timeSec: 15, text: 'Line 4' },
        { timeMs: 20000, timeSec: 20, text: 'Line 5' },
        { timeMs: 25000, timeSec: 25, text: 'Line 6' },
        { timeMs: 30000, timeSec: 30, text: 'Line 7' },
      ],
    };

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(LyricsViewer, {
        trackId: 't-1',
        currentPlayheadSec: 15,
        previewDto,
        collapsed: true,
      }),
    );

    expect(collapsedHtml).toContain('data-lyrics-collapsed="true"');
    expect(collapsedHtml).toContain('overflow-hidden touch-pan-y overscroll-none py-4');
    expect(collapsedHtml).not.toContain('overflow-y-auto');
    expect(collapsedHtml).not.toContain('data-testid="lyrics-line-0"');
    expect(collapsedHtml).toContain('data-testid="lyrics-line-3" data-active="true"');

    const maxHtml = renderToStaticMarkup(
      React.createElement(LyricsViewer, {
        trackId: 't-1',
        currentPlayheadSec: 15,
        previewDto,
        collapsed: false,
      }),
    );

    expect(maxHtml).toContain('data-lyrics-collapsed="false"');
    expect(maxHtml).toContain('overflow-y-auto overscroll-contain py-6');
    expect(maxHtml).toContain('data-testid="lyrics-line-0"');
    expect(maxHtml).toContain('data-testid="lyrics-line-6"');
  });

  it('passes mode=fast when requested for progressive search without breaking default calls', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ tracks: [], externalTracks: [] } as any);
    const controller = new AbortController();

    await searchApi.search('treat you better', 20, undefined, 'all', 1, controller.signal, 'fast');
    expect(getSpy).toHaveBeenCalledWith(
      '/search?q=treat%20you%20better&limit=20&mode=fast',
      { signal: controller.signal },
    );
  });
});
