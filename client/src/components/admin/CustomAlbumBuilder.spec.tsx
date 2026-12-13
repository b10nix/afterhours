// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogApi } from '../../api/catalog.api';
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

const TRACK_C = {
  id: '44444444-4444-4444-a444-444444444444',
  title: 'Velvet Rain',
  artistName: 'City Mist',
  albumTitle: 'Solstice',
  coverUrl: 'https://example.com/velvet.jpg',
  durationMs: 204000,
  trackNumber: 1,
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

const UNRESOLVED_UUID = 'dd7ce96c-dead-4bee-8000-000000000000';

const flush = async (ms = 15) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

const setInputValue = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('CustomAlbumBuilder & AdminDiscoverySection (1-Click Publish, Compact Status Menu & Featured Songs)', () => {
  let container: HTMLDivElement;
  let root: Root;

  const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.body.querySelector(`[data-testid="${id}"]`);
    if (!el) throw new Error(`Missing element [data-testid="${id}"]`);
    return el as T;
  };

  const queryTestId = (id: string): HTMLElement | null =>
    document.body.querySelector(`[data-testid="${id}"]`);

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
      resolvedTracks: {},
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

  it('opens single-sheet builder, validates fields/artwork, preserves tracks across search changes, prevents duplicates & double-submit, and Save Album publishes to Live Discovery', async () => {
    const uploadSpy = vi
      .spyOn(adminDiscoveryApi, 'uploadArtwork')
      .mockResolvedValue({ artworkUrl: '/api/discovery/artwork/cover-123.png' });

    let resolvePublish: ((val: any) => void) | null = null;
    const publishSpy = vi.spyOn(adminDiscoveryApi, 'publish').mockImplementation(
      (cfg) =>
        new Promise((res) => {
          resolvePublish = () =>
            res({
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
            });
        }),
    );

    await renderSection();

    // Status bar initially shows Draft
    expect(byTestId('discovery-status-label').textContent).toBe('Draft');

    // Open New Custom Album single sheet
    await act(async () => {
      byTestId<HTMLButtonElement>('custom-album-new-btn').click();
    });
    const editorDialog = byTestId('custom-album-editor');
    expect(editorDialog.getAttribute('role')).toBe('dialog');
    expect(editorDialog.getAttribute('aria-modal')).toBe('true');

    // Validation requires title & artist before publishing
    await act(async () => {
      byTestId<HTMLButtonElement>('album-builder-save-btn').click();
    });
    expect(byTestId('album-builder-form-error').textContent).toContain('required');
    expect(publishSpy).not.toHaveBeenCalled();

    // Deezer preview-only track is excluded from picker while playable tracks show
    expect(queryTestId(`album-builder-picker-track-${TRACK_A.id}`)).not.toBeNull();
    expect(queryTestId(`album-builder-picker-track-${TRACK_B.id}`)).not.toBeNull();
    expect(queryTestId(`album-builder-picker-track-${DEEZER_PREVIEW_TRACK.id}`)).toBeNull();

    // Reject invalid MIME & >2MB artwork
    const artInput = byTestId<HTMLInputElement>('album-builder-artwork-input');
    await act(async () => {
      Object.defineProperty(artInput, 'files', {
        value: [new File(['abc'], 'bad.gif', { type: 'image/gif' })],
        configurable: true,
      });
      artInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(byTestId('album-builder-artwork-error').textContent).toContain('PNG, JPEG, or WEBP');
    expect(uploadSpy).not.toHaveBeenCalled();

    await act(async () => {
      Object.defineProperty(artInput, 'files', {
        value: [new File([new Uint8Array(2 * 1024 * 1024 + 10)], 'huge.png', { type: 'image/png' })],
        configurable: true,
      });
      artInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(byTestId('album-builder-artwork-error').textContent).toContain('2 MB');

    // Fill title and artist
    await act(async () => {
      setInputValue(byTestId<HTMLInputElement>('album-builder-title-input'), 'Nocturnal Tape');
      setInputValue(byTestId<HTMLInputElement>('album-builder-artist-input'), 'Afterhours Curator');
    });

    // Add Track A & Track B immediately, verify duplicate prevention, then reorder [TRACK_B, TRACK_A]
    await act(async () => {
      byTestId<HTMLButtonElement>(`album-builder-add-track-${TRACK_A.id}`).click();
    });
    await act(async () => {
      byTestId<HTMLButtonElement>(`album-builder-add-track-${TRACK_B.id}`).click();
    });
    expect(byTestId<HTMLButtonElement>(`album-builder-add-track-${TRACK_A.id}`).disabled).toBe(true);

    // Search query updates preserve already-selected tracks
    vi.spyOn(adminDiscoveryApi, 'searchCatalogTracks').mockResolvedValueOnce([TRACK_C]);
    await act(async () => {
      setInputValue(byTestId<HTMLInputElement>('album-builder-track-search'), 'Velvet');
    });
    await act(async () => {
      byTestId<HTMLButtonElement>('album-builder-track-search-btn').click();
    });
    await flush(15);
    expect(queryTestId('album-builder-track-row-0')).not.toBeNull();
    expect(queryTestId('album-builder-track-row-1')).not.toBeNull();

    // Add Track C, move Track B up, then remove Track C
    await act(async () => {
      byTestId<HTMLButtonElement>(`album-builder-add-track-${TRACK_C.id}`).click();
    });
    await act(async () => {
      (
        document.body.querySelector(
          '[data-testid="album-builder-track-row-1"] button[aria-label="Move track 2 up"]',
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.body.querySelector(
          '[data-testid="album-builder-track-row-2"] button[aria-label="Remove track 3 from album"]',
        ) as HTMLButtonElement
      ).click();
    });

    // Artwork upload + clearing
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
      await act(async () => {
        Object.defineProperty(artInput, 'files', {
          value: [new File(['pngbytes'], 'cover.png', { type: 'image/png' })],
          configurable: true,
        });
        artInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush(10);
      expect(uploadSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        byTestId<HTMLButtonElement>('album-builder-remove-artwork-btn').click();
      });
      expect(queryTestId('album-builder-remove-artwork-btn')).toBeNull();
    } finally {
      (globalThis as any).FileReader = originalFileReader;
    }

    // Repeated Save Album clicks while publish in-flight trigger only 1 publish call
    await act(async () => {
      byTestId<HTMLButtonElement>('album-builder-save-btn').click();
      byTestId<HTMLButtonElement>('album-builder-save-btn').click();
    });
    expect(publishSpy).toHaveBeenCalledTimes(1);
    const publishedPayload = publishSpy.mock.calls[0][0]!;
    expect(publishedPayload.trendingAlbums.customItems[0]).toEqual(
      expect.objectContaining({
        title: 'Nocturnal Tape',
        artistName: 'Afterhours Curator',
        artworkUrl: null,
        trackIds: [TRACK_B.id, TRACK_A.id],
        order: 0,
      }),
    );

    // Resolve server publish -> sheet closes and status becomes Live
    await act(async () => {
      resolvePublish?.(undefined);
    });
    await flush(15);

    expect(queryTestId('custom-album-editor')).toBeNull();
    expect(byTestId('discovery-status-label').textContent).toBe('Live');
  });

  it('preserves entered data when Save Album publish fails, supports editing an existing album by clicking card directly, and stops arrow/menu click bubbling', async () => {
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
      resolvedTracks: {
        [TRACK_A.id]: TRACK_A,
        [TRACK_B.id]: TRACK_B,
      },
    });

    const saveDraftSpy = vi
      .spyOn(adminDiscoveryApi, 'saveDraft')
      .mockImplementation(async (cfg) => ({ draft: cfg }));
    const publishSpy = vi
      .spyOn(adminDiscoveryApi, 'publish')
      .mockRejectedValueOnce(new Error('Network timeout during publish'));

    await renderSection();

    // Clicking move-up arrow must NOT open the edit modal and persists normalized order cleanly
    await act(async () => {
      (
        container.querySelector('button[aria-label="Move Second Collection up"]') as HTMLButtonElement
      ).click();
    });
    await flush(15);
    expect(queryTestId('custom-album-editor')).toBeNull();
    expect(saveDraftSpy).toHaveBeenCalledTimes(1);
    expect(saveDraftSpy.mock.calls[0][0].trendingAlbums.customItems.map((a) => a.id)).toEqual([
      'alb-2',
      'alb-1',
    ]);

    // Clicking album card directly opens its Edit Sheet
    await act(async () => {
      byTestId('custom-album-row-alb-1').click();
    });
    expect(byTestId('custom-album-editor')).toBeTruthy();
    expect(byTestId<HTMLInputElement>('album-builder-title-input').value).toBe('First Collection');

    // Edit title, trigger failed publish -> sheet remains open with edited title preserved!
    await act(async () => {
      setInputValue(byTestId<HTMLInputElement>('album-builder-title-input'), 'Edited Collection');
    });
    await act(async () => {
      byTestId<HTMLButtonElement>('album-builder-save-btn').click();
    });
    await flush(15);

    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(byTestId('custom-album-editor')).toBeTruthy();
    expect(byTestId<HTMLInputElement>('album-builder-title-input').value).toBe('Edited Collection');
    expect(byTestId('album-builder-form-error').textContent).toContain('Network timeout');
    expect(byTestId('discovery-status-label').textContent).toBe('Draft');

    // Close modal, open overflow menu -> Preview & Delete
    await act(async () => {
      (document.body.querySelector('button[aria-label="Close album editor"]') as HTMLButtonElement).click();
    });
    const previewSpy = vi.spyOn(adminDiscoveryApi, 'previewDraft').mockResolvedValue({
      isPublished: false,
      isPreview: true,
      publishedAt: null,
      songsSource: 'custom',
      albumsSource: 'custom',
      trendingSongs: [],
      trendingAlbums: [],
      warnings: [],
    });

    await act(async () => {
      byTestId('custom-album-menu-alb-1').click();
    });
    await act(async () => {
      byTestId('custom-album-preview-alb-1').click();
    });
    await flush(15);
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(byTestId('discovery-preview-panel')).toBeTruthy();

    // Delete via overflow menu + AdminConfirmDialog
    await act(async () => {
      byTestId('custom-album-menu-alb-1').click();
    });
    await act(async () => {
      byTestId('custom-album-delete-alb-1').click();
    });
    expect(byTestId('admin-confirm-dialog')).toBeTruthy();
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(queryTestId('custom-album-row-alb-1')).toBeNull();
  });

  it('renders state-dependent compact publishing menu and resolves Featured Songs metadata without raw UUIDs plus on-demand note editor', async () => {
    vi.spyOn(adminDiscoveryApi, 'getConfig').mockResolvedValue({
      draft: {
        trendingSongs: {
          source: 'custom',
          limit: 12,
          customItems: [
            {
              id: 'fs-1',
              trackId: TRACK_C.id,
              order: 0,
              enabled: true,
              description: 'Initial vibe note',
            },
            {
              id: 'fs-2',
              trackId: UNRESOLVED_UUID,
              order: 1,
              enabled: true,
              description: null,
            },
          ],
        },
        trendingAlbums: { source: 'custom', limit: 12, customItems: [] },
      },
      published: {
        trendingSongs: { source: 'custom', limit: 12, customItems: [] },
        trendingAlbums: { source: 'custom', limit: 12, customItems: [] },
      },
      isPublished: true,
      publishedAt: '2026-12-13T11:00:00Z',
      resolvedTracks: {
        [TRACK_C.id]: TRACK_C,
      },
    });
    vi.spyOn(catalogApi, 'getTrack').mockRejectedValue(new Error('Not found'));

    const unpublishSpy = vi.spyOn(adminDiscoveryApi, 'unpublish').mockResolvedValue({ isPublished: false });
    const restoreSpy = vi.spyOn(adminDiscoveryApi, 'restore').mockResolvedValue({
      draft: {
        trendingSongs: { source: 'custom', limit: 12, customItems: [] },
        trendingAlbums: { source: 'custom', limit: 12, customItems: [] },
      },
    });

    await renderSection();

    // Featured Songs resolved title/artist and replaced raw UUID with Unavailable track
    const featuredList = byTestId('featured-songs-list');
    expect(featuredList.textContent).toContain('Velvet Rain');
    expect(featuredList.textContent).toContain('City Mist');
    expect(featuredList.textContent).toContain('Unavailable track');
    expect(featuredList.textContent).not.toContain(UNRESOLVED_UUID);
    expect(featuredList.textContent).not.toContain('dd7ce96c');

    // Note input is hidden by default until Edit clicked; cancel preserves original note
    expect(queryTestId('featured-song-note-input-fs-1')).toBeNull();
    expect(byTestId('featured-song-note-text-fs-1').textContent).toBe('Initial vibe note');

    await act(async () => {
      byTestId('featured-song-note-edit-fs-1').click();
    });
    const noteInput = byTestId<HTMLInputElement>('featured-song-note-input-fs-1');
    expect(noteInput.value).toBe('Initial vibe note');
    await act(async () => {
      setInputValue(noteInput, 'Discarded edit');
    });
    await act(async () => {
      byTestId('featured-song-note-cancel-fs-1').click();
    });
    expect(queryTestId('featured-song-note-input-fs-1')).toBeNull();
    expect(byTestId('featured-song-note-text-fs-1').textContent).toBe('Initial vibe note');

    // Edit again and save note -> shows Unsaved changes
    await act(async () => {
      byTestId('featured-song-note-edit-fs-1').click();
    });
    await act(async () => {
      setInputValue(byTestId<HTMLInputElement>('featured-song-note-input-fs-1'), 'Updated curation note');
    });
    await act(async () => {
      byTestId('featured-song-note-save-fs-1').click();
    });
    expect(byTestId('featured-song-note-text-fs-1').textContent).toBe('Updated curation note');
    expect(byTestId('discovery-unsaved-badge')).toBeTruthy();

    // Reorder unresolved featured song cleanly without losing trackId
    await act(async () => {
      (container.querySelector('button[aria-label="Move featured song 2 up"]') as HTMLButtonElement).click();
    });
    expect(byTestId('featured-song-row-0').textContent).toContain('Unavailable track');

    // Publishing menu in Live state with unsaved changes offers Save Draft, Preview, Publish, Restore, Unpublish
    await act(async () => {
      byTestId('discovery-publish-menu-btn').click();
    });
    expect(queryTestId('discovery-save-draft-btn')).not.toBeNull();
    expect(queryTestId('discovery-preview-btn')).not.toBeNull();
    expect(queryTestId('discovery-publish-btn')).not.toBeNull();
    expect(queryTestId('discovery-restore-btn')).not.toBeNull();
    expect(queryTestId('discovery-unpublish-btn')).not.toBeNull();

    // Unpublish with confirmation updates status to Draft
    await act(async () => {
      byTestId('discovery-unpublish-btn').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(unpublishSpy).toHaveBeenCalledTimes(1);
    expect(byTestId('discovery-status-label').textContent).toBe('Draft');

    // Restore Published (requires confirm when dirty) restores clean published draft
    await act(async () => {
      byTestId('discovery-publish-menu-btn').click();
    });
    await act(async () => {
      byTestId('discovery-restore-btn').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(restoreSpy).toHaveBeenCalledTimes(1);
    expect(queryTestId('discovery-unsaved-badge')).toBeNull();
  });
});
