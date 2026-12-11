// @vitest-environment jsdom
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SearchPage } from './SearchPage';
import { searchApi } from '../api/search.api';
import { catalogApi } from '../api/catalog.api';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTrack(provider: 'deezer' | 'soundcloud' | 'youtube', id: string, title: string, artist: string) {
  return {
    id: `${provider}:${id}`,
    provider,
    externalId: id,
    title,
    artistName: artist,
    durationMs: 205_000,
    sourceAttribution:
      provider === 'soundcloud' ? 'SoundCloud' : provider === 'deezer' ? 'Deezer' : 'YouTube',
    isPlayable: true,
    isAvailable: true,
    isPreviewOnly: false,
  };
}

describe('Phase 2 Progressive Search SoundCloud Visibility & Top-2 Pinning', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    vi.spyOn(catalogApi, 'getTracks').mockResolvedValue({ data: [] } as any);
    vi.spyOn(catalogApi, 'getArtists').mockResolvedValue({ data: [] } as any);
    vi.spyOn(catalogApi, 'getAlbums').mockResolvedValue({ data: [] } as any);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pins Top-2 fast results, places late-arriving SoundCloud hits right beneath Top-2 above YouTube/long-tail, and surfaces SoundCloud attribution on deduped matches', async () => {
    const localDef = createDeferred<any>();
    const dzDef = createDeferred<any>();
    const scDef = createDeferred<any>();
    const ytDef = createDeferred<any>();

    vi.spyOn(searchApi, 'search').mockImplementation(
      (_q, _limit, _cont, _cat, _page, _signal, _mode, provider?: string) => {
        if (provider === 'local') return localDef.promise;
        if (provider === 'deezer') return dzDef.promise;
        if (provider === 'soundcloud') return scDef.promise;
        if (provider === 'youtube') return ytDef.promise;
        return localDef.promise;
      },
    );

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/search?q=afterhours'] },
          React.createElement(SearchPage, { initialQuery: 'afterhours' }),
        ),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // Deezer and YouTube arrive BEFORE SoundCloud
    await act(async () => {
      localDef.resolve({
        query: 'afterhours',
        tracks: [],
        externalTracks: [],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      dzDef.resolve({
        query: 'afterhours',
        tracks: [],
        externalTracks: [
          makeTrack('deezer', 'dz-0', 'After Hours', 'The Weeknd'),
          makeTrack('deezer', 'dz-1', 'Pinned Second', 'Artist Two'),
          makeTrack('deezer', 'dz-2', 'Deezer Tail Three', 'Artist Three'),
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      ytDef.resolve({
        query: 'afterhours',
        tracks: [],
        externalTracks: [
          makeTrack('youtube', 'yt-0', 'YouTube Result One', 'YT Artist'),
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    // Now SoundCloud arrives with one matching track ("After Hours") and one distinct SC remix
    await act(async () => {
      scDef.resolve({
        query: 'afterhours',
        tracks: [],
        externalTracks: [
          makeTrack('soundcloud', 'sc-dup', 'After Hours', 'The Weeknd'),
          makeTrack('soundcloud', 'sc-unique', 'After Hours (Club Remix)', 'SC Producer'),
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    const rowTitles = Array.from(container.querySelectorAll('h4')).map((el) =>
      (el.textContent || '').trim(),
    );

    // Top-2 must stay pinned first; distinct SoundCloud track must appear BEFORE Deezer Tail / YouTube!
    expect(rowTitles[0]).toBe('After Hours');
    expect(rowTitles[1]).toBe('Pinned Second');
    expect(rowTitles.indexOf('After Hours (Club Remix)')).toBe(2);
    expect(rowTitles.indexOf('After Hours (Club Remix)')).toBeLessThan(
      rowTitles.indexOf('YouTube Result One'),
    );

    // Merged Top-1 track must show SoundCloud attribution alongside Deezer!
    const topRowText = container.querySelectorAll('h4')[0]?.closest('.group')?.textContent || '';
    expect(topRowText).toContain('Deezer');
    expect(topRowText).toContain('SoundCloud');
  });
});
