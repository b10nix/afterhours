// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminDiscoveryApi, discoveryApi } from '../../api/discovery.api';
import { AdminDiscoverySection } from './AdminDiscoverySection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRACK_A = {
  id: '11111111-1111-4111-a111-111111111111',
  title: 'Midnight Drift',
  artistName: 'Luna Echo',
  albumTitle: 'Afterhours Sessions',
  durationMs: 215000,
  trackNumber: 1,
  isPlayable: true,
} as any;

const TRACK_B = {
  id: '22222222-2222-4222-a222-222222222222',
  title: 'Paper Lanterns',
  artistName: 'Noir Static',
  albumTitle: 'Warm Tape',
  durationMs: 194000,
  trackNumber: 2,
  isPlayable: true,
} as any;

const DEEZER_PREVIEW_TRACK = {
  id: '33333333-3333-4333-a333-333333333333',
  title: 'Preview Only Track',
  artistName: 'Deezer Artist',
  durationMs: 30000,
  provider: 'deezer',
  isPreviewOnly: true,
  isPlayable: false,
} as any;

const flush = async (ms = 10) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('CustomAlbumBuilder & AdminDiscoverySection', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    vi.spyOn(adminDiscoveryApi, 'getConfig').mockResolvedValue({
      draft: {
        trendingSongs: { source: 'custom', limit: 12, customItems: [] },
        trendingAlbums: { source: 'custom', limit: 12, customItems: [] },
      },
      published: null,
      isPublished: false,
      publishedAt: null,
    });
    vi.spyOn(adminDiscoveryApi, 'searchCatalogTracks').mockResolvedValue([
      TRACK_A,
      TRACK_B,
      DEEZER_PREVIEW_TRACK,
    ]);
    vi.spyOn(discoveryApi, 'getAlbumTracklist').mockResolvedValue({
      title: 'Existing',
      artistName: 'Curator',
      tracks: [TRACK_A],
      isPlayable: true,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const renderSection = async () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <AdminDiscoverySection refreshToken={0} />
        </MemoryRouter>,
      );
    });
    await flush(20);
  };

  it('creates a custom album, excludes preview-only tracks, preserves trackIds order, uploads artwork, clears artwork reference cleanly, and saves draft/publish', async () => {
    const uploadSpy = vi
      .spyOn(adminDiscoveryApi, 'uploadArtwork')
      .mockResolvedValue({ artworkUrl: '/api/discovery/artwork/cover-123.png' });
    const saveDraftSpy = vi
      .spyOn(adminDiscoveryApi, 'saveDraft')
      .mockImplementation(async (cfg) => ({ draft: cfg }));
    const publishSpy = vi
      .spyOn(adminDiscoveryApi, 'publish')
      .mockImplementation(async (cfg) => ({
        published: cfg!,
        publishedAt: '2026-12-13T12:00:00Z',
        view: {
          isPublished: true,
          isPreview: false,
          publishedAt: '2026-12-13T12:00:00Z',
          songsSource: 'custom',
          albumsSource: 'custom',
          trendingSongs: [],
          trendingAlbums: [],
          warnings: [],
        },
      }));

    await renderSection();

    // Open New Custom Album editor
    const newBtn = container.querySelector('[data-testid="custom-album-new-btn"]') as HTMLButtonElement;
    expect(newBtn).not.toBeNull();
    await act(async () => {
      newBtn.click();
    });

    // Deezer preview-only track is excluded from picker while playable tracks show
    expect(container.querySelector(`[data-testid="album-builder-picker-track-${TRACK_A.id}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-testid="album-builder-picker-track-${TRACK_B.id}"]`)).not.toBeNull();
    expect(
      container.querySelector(`[data-testid="album-builder-picker-track-${DEEZER_PREVIEW_TRACK.id}"]`),
    ).toBeNull();

    // Reject oversized (>2MB) and invalid MIME artwork before FileReader / API call
    const artInput = container.querySelector('[data-testid="album-builder-artwork-input"]') as HTMLInputElement;
    const badMimeFile = new File(['abc'], 'bad.gif', { type: 'image/gif' });
    await act(async () => {
      Object.defineProperty(artInput, 'files', { value: [badMimeFile], configurable: true });
      artInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="album-builder-artwork-error"]')?.textContent).toContain(
      'PNG, JPEG, or WEBP',
    );
    expect(uploadSpy).not.toHaveBeenCalled();

    const oversizedFile = new File([new Uint8Array(2 * 1024 * 1024 + 10)], 'huge.png', {
      type: 'image/png',
    });
    await act(async () => {
      Object.defineProperty(artInput, 'files', { value: [oversizedFile], configurable: true });
      artInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="album-builder-artwork-error"]')?.textContent).toContain(
      '2 MB',
    );
    expect(uploadSpy).not.toHaveBeenCalled();

    // Fill title and artist using React value setter helper
    const setInputValue = (el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const titleInput = container.querySelector('[data-testid="album-builder-title-input"]') as HTMLInputElement;
    const artistInput = container.querySelector('[data-testid="album-builder-artist-input"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(titleInput, 'Nocturnal Tape');
      setInputValue(artistInput, 'Afterhours Curator');
    });

    // Add Track A and Track B, then move Track B up so order becomes [TRACK_B, TRACK_A]
    await act(async () => {
      (container.querySelector(`[data-testid="album-builder-add-track-${TRACK_A.id}"]`) as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector(`[data-testid="album-builder-add-track-${TRACK_B.id}"]`) as HTMLButtonElement).click();
    });
    const addBtnADuplicate = container.querySelector(
      `[data-testid="album-builder-add-track-${TRACK_A.id}"]`,
    ) as HTMLButtonElement;
    expect(addBtnADuplicate.disabled).toBe(true);

    // Move second track up
    const moveUpRow1 = container.querySelector(
      '[data-testid="album-builder-track-row-1"] button[aria-label="Move track 2 up"]',
    ) as HTMLButtonElement;
    await act(async () => {
      moveUpRow1.click();
    });

    // Mock valid FileReader artwork upload
    const originalFileReader = globalThis.FileReader;
    class MockFileReader {
      result: string | null = null;
      onload: null | (() => void) = null;
      onerror: null | (() => void) = null;
      readAsDataURL() {
        this.result = 'data:image/png;base64,iVBORw0KGgo=';
        this.onload?.();
      }
    }
    (globalThis as any).FileReader = MockFileReader;
    try {
      const validFile = new File(['pngbytes'], 'cover.png', { type: 'image/png' });
      await act(async () => {
        Object.defineProperty(artInput, 'files', { value: [validFile], configurable: true });
        artInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush(10);
      expect(uploadSpy).toHaveBeenCalledTimes(1);

      // Reference-only removal sets artworkUrl=null cleanly and labels honestly
      const removeCoverBtn = container.querySelector(
        '[data-testid="album-builder-remove-artwork-btn"]',
      ) as HTMLButtonElement;
      expect(removeCoverBtn.textContent).toContain('Remove cover from album');
      await act(async () => {
        removeCoverBtn.click();
      });
      expect(container.querySelector('[data-testid="album-builder-remove-artwork-btn"]')).toBeNull();
    } finally {
      (globalThis as any).FileReader = originalFileReader;
    }

    // Apply album into draft
    await act(async () => {
      (container.querySelector('[data-testid="album-builder-save-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="discovery-unsaved-badge"]')).not.toBeNull();

    // Save Draft -> verifies trackIds order & artworkUrl null
    await act(async () => {
      (container.querySelector('[data-testid="discovery-save-draft-btn"]') as HTMLButtonElement).click();
    });
    await flush(10);
    expect(saveDraftSpy).toHaveBeenCalledTimes(1);
    const savedConfig = saveDraftSpy.mock.calls[0][0];
    expect(savedConfig.trendingAlbums.customItems).toHaveLength(1);
    expect(savedConfig.trendingAlbums.customItems[0].title).toBe('Nocturnal Tape');
    expect(savedConfig.trendingAlbums.customItems[0].artistName).toBe('Afterhours Curator');
    expect(savedConfig.trendingAlbums.customItems[0].artworkUrl).toBeNull();
    expect(savedConfig.trendingAlbums.customItems[0].trackIds).toEqual([TRACK_B.id, TRACK_A.id]);
    expect(savedConfig.trendingAlbums.customItems[0].order).toBe(0);

    // Publish
    await act(async () => {
      (container.querySelector('[data-testid="discovery-publish-btn"]') as HTMLButtonElement).click();
    });
    await flush(10);
    expect(publishSpy).toHaveBeenCalledTimes(1);
  });

  it('reorders and deletes custom albums via AdminConfirmDialog and normalizes remaining order indices', async () => {
    vi.spyOn(adminDiscoveryApi, 'getConfig').mockResolvedValue({
      draft: {
        trendingSongs: { source: 'custom', limit: 12, customItems: [] },
        trendingAlbums: {
          source: 'custom',
          limit: 12,
          customItems: [
            {
              id: 'alb-1',
              title: 'First Collection',
              artistName: 'Curator One',
              artworkUrl: null,
              trackIds: [TRACK_A.id],
              order: 0,
              enabled: true,
              description: null,
            },
            {
              id: 'alb-2',
              title: 'Second Collection',
              artistName: 'Curator Two',
              artworkUrl: null,
              trackIds: [TRACK_B.id],
              order: 1,
              enabled: true,
              description: null,
            },
          ],
        },
      },
      published: null,
      isPublished: false,
      publishedAt: null,
    });
    const saveDraftSpy = vi
      .spyOn(adminDiscoveryApi, 'saveDraft')
      .mockImplementation(async (cfg) => ({ draft: cfg }));

    await renderSection();

    // Move Second Collection up -> becomes order 0
    await act(async () => {
      (
        container.querySelector(
          'button[aria-label="Move Second Collection up"]',
        ) as HTMLButtonElement
      ).click();
    });

    // Delete First Collection (now index 1) -> requires AdminConfirmDialog
    await act(async () => {
      (container.querySelector('[data-testid="custom-album-delete-alb-1"]') as HTMLButtonElement).click();
    });
    const dialog = document.body.querySelector('[data-testid="admin-confirm-dialog"]');
    expect(dialog).not.toBeNull();
    await act(async () => {
      (document.body.querySelector('[data-testid="admin-confirm-submit"]') as HTMLButtonElement).click();
    });

    await act(async () => {
      (container.querySelector('[data-testid="discovery-save-draft-btn"]') as HTMLButtonElement).click();
    });
    await flush(10);

    const saved = saveDraftSpy.mock.calls[0][0];
    expect(saved.trendingAlbums.customItems.map((a) => ({ id: a.id, order: a.order }))).toEqual([
      { id: 'alb-2', order: 0 },
    ]);
  });
});
