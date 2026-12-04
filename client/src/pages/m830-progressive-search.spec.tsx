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

describe('M8.3.0 Progressive Search UX & Race Protection', () => {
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

  it('displays fast Deezer results immediately, appends SoundCloud results progressively, and preserves fast results if SoundCloud fails', async () => {
    const localDef = createDeferred<any>();
    const dzDef = createDeferred<any>();
    const scDef = createDeferred<any>();
    const ytDef = createDeferred<any>();

    const searchSpy = vi.spyOn(searchApi, 'search').mockImplementation(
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
          { initialEntries: ['/search?q=midnight'] },
          React.createElement(SearchPage, { initialQuery: 'midnight' }),
        ),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // Must dispatch progressive provider slices rather than blocking all providers behind one full call
    const calledProviders = searchSpy.mock.calls.map((c) => c[7]);
    expect(calledProviders).toContain('deezer');
    expect(calledProviders).toContain('soundcloud');

    // 1. Deezer resolves fast
    await act(async () => {
      localDef.resolve({
        query: 'midnight',
        tracks: [],
        externalTracks: [],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      dzDef.resolve({
        query: 'midnight',
        tracks: [],
        externalTracks: [
          {
            id: 'deezer:101',
            provider: 'deezer',
            externalId: '101',
            title: 'Midnight Signal (Deezer)',
            artistName: 'DZ Artist',
            durationMs: 200_000,
            sourceAttribution: 'Deezer',
            isPlayable: true,
            isAvailable: true,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Midnight Signal');
    expect(container.textContent).toContain('Deezer');

    // 2. SoundCloud arrives later -> appended without erasing Deezer!
    await act(async () => {
      scDef.resolve({
        query: 'midnight',
        tracks: [],
        externalTracks: [
          {
            id: 'soundcloud:202',
            provider: 'soundcloud',
            externalId: '202',
            title: 'Midnight Cloud (SoundCloud)',
            artistName: 'SC Artist',
            durationMs: 215_000,
            sourceAttribution: 'SoundCloud',
            isPlayable: true,
            isAvailable: true,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Midnight Signal');
    expect(container.textContent).toContain('Midnight Cloud');
    expect(container.textContent).toContain('Deezer');
    expect(container.textContent).toContain('SoundCloud');

    // 3. YouTube fails/times out -> MUST NOT erase existing Deezer or SoundCloud results!
    await act(async () => {
      ytDef.reject(new Error('YouTube timeout'));
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Midnight Signal');
    expect(container.textContent).toContain('Midnight Cloud');
  });

  it('rejects delayed provider responses from an older query after user types a newer query', async () => {
    const oldScDef = createDeferred<any>();
    const newDzDef = createDeferred<any>();

    vi.spyOn(searchApi, 'search').mockImplementation(
      (q, _limit, _cont, _cat, _page, _signal, _mode, provider?: string) => {
        if (q === 'alpha' && provider === 'soundcloud') return oldScDef.promise;
        if (q === 'beta' && provider === 'deezer') return newDzDef.promise;
        return Promise.resolve({
          query: q,
          tracks: [],
          externalTracks: [],
          artists: [],
          albums: [],
          rooms: [],
          playlists: [],
        });
      },
    );

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/search?q=alpha'] },
          React.createElement(SearchPage, { initialQuery: 'alpha' }),
        ),
      );
      await vi.advanceTimersByTimeAsync(500);
    });

    // Switch query to 'beta'
    const input = container.querySelector('input[type="text"], input[type="search"], input') as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'beta');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(500);
    });

    await act(async () => {
      newDzDef.resolve({
        query: 'beta',
        tracks: [],
        externalTracks: [
          {
            id: 'deezer:999',
            provider: 'deezer',
            externalId: '999',
            title: 'Beta Result',
            artistName: 'Beta Artist',
            durationMs: 180_000,
            sourceAttribution: 'Deezer',
            isPlayable: true,
            isAvailable: true,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    // Now delayed 'alpha' SoundCloud resolves -> MUST NOT appear or overwrite 'beta'
    await act(async () => {
      oldScDef.resolve({
        query: 'alpha',
        tracks: [],
        externalTracks: [
          {
            id: 'soundcloud:111',
            provider: 'soundcloud',
            externalId: '111',
            title: 'Stale Alpha Track',
            artistName: 'Old Artist',
            durationMs: 180_000,
            sourceAttribution: 'SoundCloud',
            isPlayable: true,
            isAvailable: true,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Beta Result');
    expect(container.textContent).not.toContain('Stale Alpha Track');
  });
});
