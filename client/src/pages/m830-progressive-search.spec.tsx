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

  it('dispatches immediate fast YouTube+SoundCloud slices without blocking on Deezer, preserves fast results on failure, and hydrates enriched metadata in-place without reordering', async () => {
    const localDef = createDeferred<any>();
    const scDef = createDeferred<any>();
    const ytDef = createDeferred<any>();

    const searchSpy = vi.spyOn(searchApi, 'search').mockImplementation(
      (_q, _limit, _cont, _cat, _page, _signal, _mode, provider?: string) => {
        if (provider === 'local') return localDef.promise;
        if (provider === 'soundcloud') return scDef.promise;
        if (provider === 'youtube') return ytDef.promise;
        return localDef.promise;
      },
    );
    const enrichSpy = vi.spyOn(searchApi, 'getEnrichment').mockResolvedValue({
      tracks: [
        {
          canonicalTrackId: 'canon-yt-1',
          title: 'Midnight Signal',
          artistName: 'Official Band',
          artists: ['Official Band'],
          albumTitle: 'Night Album',
          artworkUrl: 'https://e-cdns-images.dzcdn.net/images/cover/enriched/500x500.jpg',
          releaseDate: '2020-01-01',
          isrc: 'US123456',
          explicit: false,
          durationMs: 200_000,
          metadataSource: 'deezer',
          metadataConfidence: 0.94,
        },
      ],
    });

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

    // Stage 3 fast search dispatches ['local', 'youtube', 'soundcloud'] in fast mode — NEVER 'deezer'
    const calledProviders = searchSpy.mock.calls.map((c) => c[7]);
    const calledModes = searchSpy.mock.calls.map((c) => c[6]);
    expect(calledProviders).not.toContain('deezer');
    expect(calledProviders).toContain('youtube');
    expect(calledProviders).toContain('soundcloud');
    expect(calledModes.every((m) => m === 'fast')).toBe(true);

    // 1. YouTube resolves fast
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
      ytDef.resolve({
        query: 'midnight',
        tracks: [],
        externalTracks: [
          {
            id: 'youtube:101',
            canonicalTrackId: 'canon-yt-1',
            provider: 'youtube',
            externalId: '101',
            title: 'Midnight Signal (Official Audio)',
            artistName: 'YT Channel',
            durationMs: 200_000,
            sourceAttribution: 'YouTube',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: false,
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
    expect(container.textContent).toContain('YouTube');

    // 2. SoundCloud fails/times out -> MUST NOT erase fast YouTube results!
    await act(async () => {
      scDef.reject(new Error('SoundCloud timeout'));
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Midnight Signal');

    // 3. Background enrichment hydrates clean Deezer catalog artist & album in-place without reordering
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
    });
    expect(enrichSpy).toHaveBeenCalledWith(['canon-yt-1'], expect.any(AbortSignal));
    expect(container.textContent).toContain('Official Band');
    expect(container.textContent).toContain('Night Album');
  });

  it('rejects delayed provider responses from an older query after user types a newer query', async () => {
    const oldScDef = createDeferred<any>();
    const newYtDef = createDeferred<any>();

    vi.spyOn(searchApi, 'search').mockImplementation(
      (q, _limit, _cont, _cat, _page, _signal, _mode, provider?: string) => {
        if (q === 'alpha' && provider === 'soundcloud') return oldScDef.promise;
        if (q === 'beta' && provider === 'youtube') return newYtDef.promise;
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
      newYtDef.resolve({
        query: 'beta',
        tracks: [],
        externalTracks: [
          {
            id: 'youtube:999',
            provider: 'youtube',
            externalId: '999',
            title: 'Beta Result',
            artistName: 'Beta Artist',
            durationMs: 180_000,
            sourceAttribution: 'YouTube',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: false,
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

  it('places Verified Exact YouTube match first with checkmark, hides checkmark on non-verified/wrong-artist, excludes Deezer previews, and stays stable on Load More', async () => {
    const localDef = createDeferred<any>();
    const dzDef = createDeferred<any>();
    const scDef = createDeferred<any>();
    const ytDef = createDeferred<any>();
    const contDef = createDeferred<any>();

    vi.spyOn(searchApi, 'search').mockImplementation(
      (_q, _limit, cont, _cat, _page, _signal, _mode, provider?: string) => {
        if (cont === 'cont-page-2') return contDef.promise;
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
          { initialEntries: ['/search?q=Taylor%20Swift%20-%20Cruel%20Summer'] },
          React.createElement(SearchPage, { initialQuery: 'Taylor Swift - Cruel Summer' }),
        ),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // 1. Deezer returns only 30s preview-only tracks -> zero cards rendered!
    // 2. SoundCloud returns an exact match
    await act(async () => {
      localDef.resolve({ query: 'Taylor Swift - Cruel Summer', tracks: [], externalTracks: [], artists: [], albums: [], rooms: [], playlists: [] });
      dzDef.resolve({
        query: 'Taylor Swift - Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'deezer:30s-prev',
            provider: 'deezer',
            externalId: '30s-prev',
            title: 'Deezer Preview Only Track',
            artistName: 'Taylor Swift',
            durationMs: 30_000,
            sourceAttribution: 'Deezer',
            isPlayable: false,
            isAvailable: true,
            isPreviewOnly: true,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      scDef.resolve({
        query: 'Taylor Swift - Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'soundcloud:sc-exact',
            provider: 'soundcloud',
            externalId: 'sc-exact',
            title: 'Cruel Summer',
            artistName: 'Taylor Swift',
            durationMs: 178_000,
            sourceAttribution: 'SoundCloud',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: false,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain('Deezer Preview Only Track');

    // 3. YouTube arrives late with Verified Exact match + wrong-artist ->
    //    Verified Exact YouTube MUST rise to row #1 with its Official Artist checkmark!
    await act(async () => {
      ytDef.resolve({
        query: 'Taylor Swift - Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'youtube:yt-wrong',
            provider: 'youtube',
            externalId: 'yt-wrong',
            title: 'Cruel Summer (Cover)',
            artistName: 'Random Cover Artist',
            durationMs: 185_000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isVerified: true,
            isPlayable: true,
            isAvailable: true,
          },
          {
            id: 'youtube:yt-verified-exact',
            provider: 'youtube',
            externalId: 'yt-verified-exact',
            title: 'Cruel Summer (Official Audio)',
            artistName: 'Taylor Swift',
            durationMs: 178_000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isVerified: true,
            isPlayable: true,
            isAvailable: true,
          },
        ],
        continuation: 'cont-page-2',
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      await Promise.resolve();
    });

    const rowsAfterYt = Array.from(container.querySelectorAll('h4')).map((el) =>
      (el.textContent || '').trim(),
    );
    expect(rowsAfterYt[0]).toBe('Cruel Summer');
    // Verified checkmark appears ONLY on row #0 (Official Artist verified exact match) and NOT on wrong-artist cover!
    const badges = container.querySelectorAll('[aria-label="Official Artist"]');
    expect(badges).toHaveLength(1);
    const firstRowText = container.querySelectorAll('h4')[0]?.closest('.group')?.textContent || '';
    expect(firstRowText).toContain('YouTube');
    expect(firstRowText).toContain('SoundCloud');

    // 4. Load More continuation appends non-preview tracks cleanly while keeping existing Top-1 locked & filtering previews
    const loadMoreBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent || '').includes('Load More Songs'),
    );
    expect(loadMoreBtn).toBeDefined();
    await act(async () => {
      loadMoreBtn!.click();
      contDef.resolve({
        query: 'Taylor Swift - Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'deezer:cont-preview',
            provider: 'deezer',
            externalId: 'cont-preview',
            title: 'Hidden Continuation Preview',
            artistName: 'Taylor Swift',
            durationMs: 30_000,
            sourceAttribution: 'Deezer',
            isPlayable: false,
            isAvailable: true,
            isPreviewOnly: true,
          },
          {
            id: 'youtube:yt-live-cont',
            provider: 'youtube',
            externalId: 'yt-live-cont',
            title: 'Cruel Summer (Live Acoustic)',
            artistName: 'Taylor Swift',
            durationMs: 210_000,
            sourceAttribution: 'YouTube',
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

    const rowsAfterLoadMore = Array.from(container.querySelectorAll('h4')).map((el) =>
      (el.textContent || '').trim(),
    );
    expect(rowsAfterLoadMore[0]).toBe('Cruel Summer');
    expect(rowsAfterLoadMore).not.toContain('Hidden Continuation Preview');
    expect(container.textContent).toContain('Cruel Summer (Live Acoustic)');
  });

  it('ranks Verified Exact YouTube #1 with checkmark preserved and strips checkmarks from wrong-artist/live variants on unhyphenated query "Taylor Swift Cruel Summer"', async () => {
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
          { initialEntries: ['/search?q=Taylor%20Swift%20Cruel%20Summer'] },
          React.createElement(SearchPage, { initialQuery: 'Taylor Swift Cruel Summer' }),
        ),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    await act(async () => {
      localDef.resolve({ query: 'Taylor Swift Cruel Summer', tracks: [], externalTracks: [], artists: [], albums: [], rooms: [], playlists: [] });
      dzDef.resolve({ query: 'Taylor Swift Cruel Summer', tracks: [], externalTracks: [], artists: [], albums: [], rooms: [], playlists: [] });
      scDef.resolve({
        query: 'Taylor Swift Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'soundcloud:sc-exact',
            provider: 'soundcloud',
            externalId: 'sc-exact',
            title: 'Cruel Summer',
            artistName: 'Taylor Swift',
            durationMs: 178_000,
            sourceAttribution: 'SoundCloud',
            isPlayable: true,
            isAvailable: true,
            isPreviewOnly: false,
          },
        ],
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      });
      ytDef.resolve({
        query: 'Taylor Swift Cruel Summer',
        tracks: [],
        externalTracks: [
          {
            id: 'youtube:yt-wrong-artist',
            provider: 'youtube',
            externalId: 'yt-wrong-artist',
            title: 'Cruel Summer',
            artistName: 'Bananarama',
            durationMs: 210_000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isVerified: true,
            isPlayable: true,
            isAvailable: true,
          },
          {
            id: 'youtube:yt-live',
            provider: 'youtube',
            externalId: 'yt-live',
            title: 'Cruel Summer (Live at The Eras Tour)',
            artistName: 'Taylor Swift',
            durationMs: 220_000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isVerified: true,
            isPlayable: true,
            isAvailable: true,
          },
          {
            id: 'youtube:yt-verified-exact',
            provider: 'youtube',
            externalId: 'yt-verified-exact',
            title: 'Taylor Swift - Cruel Summer (Official Audio)',
            artistName: 'Taylor Swift',
            durationMs: 178_000,
            sourceAttribution: 'YouTube',
            isOfficialArtist: true,
            isVerified: true,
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

    const rows = Array.from(container.querySelectorAll('h4'));
    const rowTitles = rows.map((el) => (el.textContent || '').trim());
    const rowTexts = rows.map((el) => el.closest('.group')?.textContent || '');
    expect(rowTitles).toEqual([
      'Cruel Summer',
      'Cruel Summer',
      'Cruel Summer (Live at The Eras Tour)',
      'Cruel Summer',
    ]);
    // 1. Priority 1 Verified Exact YouTube at index 0 with Official Artist badge
    expect(rowTexts[0]).toContain('Taylor Swift');
    expect(rowTexts[0]).toContain('YouTube');
    expect(rows[0].parentElement?.querySelector('[aria-label="Official Artist"]')).not.toBeNull();
    // 2. Priority 2 Exact SoundCloud at index 1
    expect(rowTexts[1]).toContain('Taylor Swift');
    expect(rowTexts[1]).toContain('SoundCloud');
    // 3. Priority 3 Live variant at index 2, above Priority 4 wrong-artist at index 3
    expect(rowTexts[2]).toContain('Taylor Swift');
    expect(rowTexts[3]).toContain('Bananarama');
    // Exactly ONE Official Artist badge: wrong-artist and live variant must NOT have checkmark
    const badges = container.querySelectorAll('[aria-label="Official Artist"]');
    expect(badges).toHaveLength(1);
  });
});
