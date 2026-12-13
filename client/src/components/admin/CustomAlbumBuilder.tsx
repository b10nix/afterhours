import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Disc3,
  Eye,
  EyeOff,
  ImageOff,
  Loader2,
  MoreHorizontal,
  Music2,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  adminDiscoveryApi,
  CustomDiscoveryAlbumItem,
  discoveryApi,
} from '../../api/discovery.api';
import { useUiStore } from '../../stores/ui.store';
import type { TrackDto } from '../../types/api.types';
import { isPreviewOnlyClientTrack } from '../../utils/search-relevance';
import { formatOptionalDuration } from '../../utils/title-cleaner';
import { OverlayPortal } from '../common/OverlayPortal';
import { AdminConfirmDialog } from './AdminConfirmDialog';

const ALLOWED_ARTWORK_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);
const MAX_ARTWORK_BYTES = 2 * 1024 * 1024;

function normalizeAlbumOrders(
  items: CustomDiscoveryAlbumItem[],
): CustomDiscoveryAlbumItem[] {
  return items.map((item, idx) => ({ ...item, order: idx }));
}

export interface CustomAlbumBuilderProps {
  albums: CustomDiscoveryAlbumItem[];
  onSaveAlbum: (nextAlbums: CustomDiscoveryAlbumItem[], mode: 'create' | 'edit', title: string) => Promise<boolean>;
  onReorderAlbums: (nextAlbums: CustomDiscoveryAlbumItem[]) => Promise<void> | void;
  onDeleteAlbum: (nextAlbums: CustomDiscoveryAlbumItem[], deletedTitle: string) => Promise<void> | void;
  onPreviewAlbum?: (album: CustomDiscoveryAlbumItem) => void;
  isReorderingAlbums?: boolean;
  catalogTracks: TrackDto[];
  trackQuery: string;
  onTrackQueryChange: (query: string) => void;
  onSearchCatalogTracks: (query: string) => void;
  isSearchingTracks: boolean;
  knownTracksById: Record<string, TrackDto>;
  onRegisterTracks: (tracks: TrackDto[]) => void;
}

interface AlbumEditorState {
  mode: 'create' | 'edit';
  id: string;
  title: string;
  artistName: string;
  description: string;
  artworkUrl: string | null;
  enabled: boolean;
  trackIds: string[];
}

export const CustomAlbumBuilder: React.FC<CustomAlbumBuilderProps> = ({
  albums,
  onSaveAlbum,
  onReorderAlbums,
  onDeleteAlbum,
  onPreviewAlbum,
  isReorderingAlbums = false,
  catalogTracks,
  trackQuery,
  onTrackQueryChange,
  onSearchCatalogTracks,
  isSearchingTracks,
  knownTracksById,
  onRegisterTracks,
}) => {
  const { addToast } = useUiStore();
  const orderedAlbums = useMemo(
    () => [...albums].sort((a, b) => a.order - b.order),
    [albums],
  );

  const [editor, setEditor] = useState<AlbumEditorState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [artworkError, setArtworkError] = useState<string | null>(null);
  const [isUploadingArtwork, setIsUploadingArtwork] = useState(false);
  const [isSubmittingAlbum, setIsSubmittingAlbum] = useState(false);
  const submitLockRef = useRef(false);
  const [isHydratingAlbumTracks, setIsHydratingAlbumTracks] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CustomDiscoveryAlbumItem | null>(null);
  const [openMenuAlbumId, setOpenMenuAlbumId] = useState<string | null>(null);

  const playableSearchResults = useMemo(
    () => catalogTracks.filter((track) => !isPreviewOnlyClientTrack(track)),
    [catalogTracks],
  );

  // Close album overflow menu on outside click or Escape
  useEffect(() => {
    if (!openMenuAlbumId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuAlbumId(null);
    };
    const onDocClick = () => setOpenMenuAlbumId(null);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocClick);
    };
  }, [openMenuAlbumId]);

  // Hydrate missing track metadata for persisted custom albums when opened for editing
  useEffect(() => {
    if (!editor || editor.mode !== 'edit') return;
    const hasMissing = editor.trackIds.some((id) => !knownTracksById[id]);
    if (!hasMissing) return;

    let cancelled = false;
    setIsHydratingAlbumTracks(true);
    discoveryApi
      .getAlbumTracklist({ customAlbumId: editor.id })
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res?.tracks) && res.tracks.length > 0) {
          onRegisterTracks(res.tracks);
        }
      })
      .catch(() => {
        // Ignore gracefully; unresolved track IDs show a safe fallback label and stay removable
      })
      .finally(() => {
        if (!cancelled) setIsHydratingAlbumTracks(false);
      });

    return () => {
      cancelled = true;
    };
  }, [editor?.id, editor?.mode]);

  const openCreateEditor = () => {
    setFormError(null);
    setArtworkError(null);
    setOpenMenuAlbumId(null);
    setEditor({
      mode: 'create',
      id: `alb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: '',
      artistName: '',
      description: '',
      artworkUrl: null,
      enabled: true,
      trackIds: [],
    });
  };

  const openEditEditor = (album: CustomDiscoveryAlbumItem) => {
    setFormError(null);
    setArtworkError(null);
    setOpenMenuAlbumId(null);
    setEditor({
      mode: 'edit',
      id: album.id,
      title: album.title,
      artistName: album.artistName,
      description: album.description || '',
      artworkUrl: album.artworkUrl || null,
      enabled: album.enabled !== false,
      trackIds: [...album.trackIds],
    });
  };

  const closeEditor = () => {
    if (isSubmittingAlbum) return;
    setEditor(null);
    setFormError(null);
    setArtworkError(null);
  };

  const handleArtworkSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setArtworkError(null);
    const mime = (file.type || '').toLowerCase();
    if (!ALLOWED_ARTWORK_MIME_TYPES.has(mime)) {
      const msg = 'Artwork must be a PNG, JPEG, or WEBP image.';
      setArtworkError(msg);
      addToast({ type: 'error', message: msg });
      return;
    }

    if (file.size <= 0 || file.size > MAX_ARTWORK_BYTES) {
      const msg = 'Artwork image must be between 1 byte and 2 MB.';
      setArtworkError(msg);
      addToast({ type: 'error', message: msg });
      return;
    }

    setIsUploadingArtwork(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setIsUploadingArtwork(false);
      const msg = 'Unable to read selected artwork file.';
      setArtworkError(msg);
      addToast({ type: 'error', message: msg });
    };
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const res = await adminDiscoveryApi.uploadArtwork(dataUrl);
        setEditor((prev) => (prev ? { ...prev, artworkUrl: res.artworkUrl } : prev));
        addToast({ type: 'success', message: 'Album artwork uploaded.' });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Artwork upload failed.';
        setArtworkError(msg);
        addToast({ type: 'error', message: msg });
      } finally {
        setIsUploadingArtwork(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAddTrackToEditor = (track: TrackDto) => {
    onRegisterTracks([track]);
    setEditor((prev) => {
      if (!prev || prev.trackIds.includes(track.id)) return prev;
      return { ...prev, trackIds: [...prev.trackIds, track.id] };
    });
  };

  const handleMoveEditorTrack = (index: number, direction: -1 | 1) => {
    setEditor((prev) => {
      if (!prev) return prev;
      const target = index + direction;
      if (target < 0 || target >= prev.trackIds.length) return prev;
      const nextTrackIds = [...prev.trackIds];
      const [moved] = nextTrackIds.splice(index, 1);
      nextTrackIds.splice(target, 0, moved);
      return { ...prev, trackIds: nextTrackIds };
    });
  };

  const handleRemoveEditorTrack = (trackId: string) => {
    setEditor((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        trackIds: prev.trackIds.filter((id) => id !== trackId),
      };
    });
  };

  const handleSaveEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || submitLockRef.current || isSubmittingAlbum) return;

    const trimmedTitle = editor.title.trim();
    const trimmedArtist = editor.artistName.trim();
    if (!trimmedTitle || !trimmedArtist) {
      setFormError('Album title and artist name are required.');
      return;
    }

    const sanitizedTrackIds = Array.from(
      new Set(editor.trackIds.map((id) => id.trim()).filter(Boolean)),
    );

    const nextAlbums =
      editor.mode === 'create'
        ? normalizeAlbumOrders([
            ...orderedAlbums,
            {
              id: editor.id,
              title: trimmedTitle,
              artistName: trimmedArtist,
              artworkUrl: editor.artworkUrl || null,
              trackIds: sanitizedTrackIds,
              order: orderedAlbums.length,
              enabled: editor.enabled,
              description: editor.description.trim() || null,
            },
          ])
        : normalizeAlbumOrders(
            orderedAlbums.map((alb) =>
              alb.id === editor.id
                ? {
                    ...alb,
                    title: trimmedTitle,
                    artistName: trimmedArtist,
                    artworkUrl: editor.artworkUrl || null,
                    trackIds: sanitizedTrackIds,
                    enabled: editor.enabled,
                    description: editor.description.trim() || null,
                  }
                : alb,
            ),
          );

    submitLockRef.current = true;
    setIsSubmittingAlbum(true);
    setFormError(null);
    try {
      const ok = await onSaveAlbum(nextAlbums, editor.mode, trimmedTitle);
      if (ok) {
        setEditor(null);
        setFormError(null);
        setArtworkError(null);
      } else {
        setFormError('Could not publish album. Please check your connection and try again.');
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to save and publish album.');
    } finally {
      submitLockRef.current = false;
      setIsSubmittingAlbum(false);
    }
  };

  const handleMoveAlbum = (index: number, direction: -1 | 1) => {
    if (isReorderingAlbums) return;
    const target = index + direction;
    if (target < 0 || target >= orderedAlbums.length) return;
    const next = [...orderedAlbums];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    void onReorderAlbums(normalizeAlbumOrders(next));
  };

  const handleConfirmDeleteAlbum = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const remaining = normalizeAlbumOrders(
      orderedAlbums.filter((alb) => alb.id !== target.id),
    );
    setDeleteTarget(null);
    if (editor?.id === target.id) {
      setEditor(null);
    }
    await onDeleteAlbum(remaining, target.title);
  };

  return (
    <div data-testid="custom-album-builder" className="space-y-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h3
            className="text-sm font-sans font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            Custom Albums ({orderedAlbums.length})
          </h3>
        </div>

        <button
          type="button"
          data-testid="custom-album-new-btn"
          onClick={openCreateEditor}
          className="theme-btn-primary min-h-[40px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Custom Album</span>
        </button>
      </div>

      {/* Compact Square Custom Album Cards */}
      {orderedAlbums.length === 0 ? (
        <div
          data-testid="custom-album-empty"
          className="rounded-2xl border p-6 text-center text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          No custom albums yet. Click &ldquo;New Custom Album&rdquo; to create and publish one.
        </div>
      ) : (
        <div
          data-testid="custom-album-list"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 min-w-0"
        >
          {orderedAlbums.map((alb, idx) => {
            const isMenuOpen = openMenuAlbumId === alb.id;
            return (
              <div
                key={alb.id}
                role="button"
                tabIndex={0}
                data-testid={`custom-album-row-${alb.id}`}
                onClick={() => openEditEditor(alb)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openEditEditor(alb);
                  }
                }}
                aria-label={`Edit ${alb.title}`}
                className="group relative flex flex-col gap-2 text-left min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-xl"
              >
                <div
                  className="aspect-square w-full rounded-xl overflow-hidden flex items-center justify-center relative shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {alb.artworkUrl ? (
                    <img
                      src={alb.artworkUrl}
                      alt={alb.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <Disc3 className="w-8 h-8" style={{ color: 'var(--accent)' }} />
                  )}

                  <span
                    className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono"
                    style={{ backgroundColor: 'var(--bg-overlay)', color: '#FFFFFF' }}
                  >
                    #{idx + 1}
                  </span>

                  {!alb.enabled && (
                    <span
                      className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      style={{ backgroundColor: 'var(--bg-overlay)', color: '#FFFFFF' }}
                    >
                      Hidden
                    </span>
                  )}
                </div>

                <div className="min-w-0 space-y-0.5">
                  <p
                    className="text-sm font-medium font-sans truncate leading-snug"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {alb.title}
                  </p>
                  <p
                    className="text-xs truncate leading-snug"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {alb.artistName} · {alb.trackIds.length}{' '}
                    {alb.trackIds.length === 1 ? 'track' : 'tracks'}
                  </p>
                </div>

                {/* Compact Card Action Controls (stopPropagation preserves card click to edit) */}
                <div
                  className="flex items-center justify-between gap-1 pt-0.5 relative"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0 || isReorderingAlbums}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleMoveAlbum(idx, -1);
                      }}
                      aria-label={`Move ${alb.title} up`}
                      className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)] disabled:opacity-30"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedAlbums.length - 1 || isReorderingAlbums}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleMoveAlbum(idx, 1);
                      }}
                      aria-label={`Move ${alb.title} down`}
                      className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)] disabled:opacity-30"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="relative">
                    <button
                      type="button"
                      data-testid={`custom-album-menu-${alb.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuAlbumId((curr) => (curr === alb.id ? null : alb.id));
                      }}
                      aria-label={`Actions for ${alb.title}`}
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>

                    {isMenuOpen && (
                      <div
                        role="menu"
                        data-testid={`custom-album-menu-list-${alb.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute right-0 bottom-full mb-1 z-30 w-36 rounded-xl py-1 border shadow-lg"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-default)',
                        }}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={`custom-album-preview-${alb.id}`}
                          onClick={() => {
                            setOpenMenuAlbumId(null);
                            onPreviewAlbum?.(alb);
                          }}
                          className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)]"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={`custom-album-delete-${alb.id}`}
                          onClick={() => {
                            setOpenMenuAlbumId(null);
                            setDeleteTarget(alb);
                          }}
                          className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--danger-soft)]"
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Single-Sheet Custom Album Create/Edit Modal */}
      {editor && (
        <OverlayPortal isOpen={Boolean(editor)} onClose={closeEditor}>
          <div
            data-testid="custom-album-sheet-backdrop"
            className="w-full h-full flex items-end sm:items-center justify-center p-0 sm:p-4"
            style={{ backgroundColor: 'var(--bg-overlay)' }}
            onClick={closeEditor}
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-label={editor.mode === 'create' ? 'New Custom Album' : `Edit ${editor.title || 'Album'}`}
              data-testid="custom-album-editor"
              onSubmit={(e) => void handleSaveEditor(e)}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-2xl max-h-[90dvh] rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden min-w-0 animate-in slide-in-from-bottom-4 duration-200"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                boxShadow: 'var(--modal-shadow)',
                color: 'var(--text-primary)',
              }}
            >
              {/* Sticky Sheet Header */}
              <div
                className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <h4 className="text-base font-semibold font-sans truncate">
                  {editor.mode === 'create' ? 'New Custom Album' : `Edit ${editor.title || 'Album'}`}
                </h4>
                <button
                  type="button"
                  disabled={isSubmittingAlbum}
                  onClick={closeEditor}
                  aria-label="Close album editor"
                  className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] shrink-0 disabled:opacity-40"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Scrollable Sheet Body */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 min-w-0">
                {formError && (
                  <div
                    data-testid="album-builder-form-error"
                    role="alert"
                    className="rounded-xl border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    {formError}
                  </div>
                )}

                {/* Album Information */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                  <div className="space-y-1 min-w-0">
                    <label
                      htmlFor="album-builder-title"
                      className="block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Album Title *
                    </label>
                    <input
                      id="album-builder-title"
                      data-testid="album-builder-title-input"
                      type="text"
                      value={editor.title}
                      onChange={(e) => {
                        setFormError(null);
                        setEditor((p) => (p ? { ...p, title: e.target.value } : p));
                      }}
                      placeholder="e.g. Late Night Vinyl"
                      className="w-full min-w-0 min-h-[42px] rounded-xl px-3 py-2 text-xs theme-input"
                    />
                  </div>

                  <div className="space-y-1 min-w-0">
                    <label
                      htmlFor="album-builder-artist"
                      className="block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Artist *
                    </label>
                    <input
                      id="album-builder-artist"
                      data-testid="album-builder-artist-input"
                      type="text"
                      value={editor.artistName}
                      onChange={(e) => {
                        setFormError(null);
                        setEditor((p) => (p ? { ...p, artistName: e.target.value } : p));
                      }}
                      placeholder="e.g. Various Artists"
                      className="w-full min-w-0 min-h-[42px] rounded-xl px-3 py-2 text-xs theme-input"
                    />
                  </div>
                </div>

                {/* Cover Artwork & Optional Visibility / Note */}
                <div
                  className="flex flex-wrap items-center gap-3 pb-3 border-b min-w-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="w-16 h-16 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {editor.artworkUrl ? (
                      <img
                        src={editor.artworkUrl}
                        alt={editor.title || 'Album cover preview'}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Disc3 className="w-6 h-6" style={{ color: 'var(--accent)' }} />
                    )}
                  </div>

                  <div className="flex-1 min-w-[180px] space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className="min-h-[38px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--bg-active)]"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {isUploadingArtwork ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>{editor.artworkUrl ? 'Replace Cover' : 'Upload Cover'}</span>
                        <input
                          data-testid="album-builder-artwork-input"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={isUploadingArtwork}
                          className="hidden"
                          onChange={handleArtworkSelected}
                        />
                      </label>

                      {editor.artworkUrl && (
                        <button
                          type="button"
                          data-testid="album-builder-remove-artwork-btn"
                          onClick={() => {
                            setArtworkError(null);
                            setEditor((p) => (p ? { ...p, artworkUrl: null } : p));
                          }}
                          className="min-h-[38px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1.5 hover:bg-[var(--bg-active)]"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <ImageOff className="w-3.5 h-3.5" />
                          <span>Remove cover from album</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="album-builder-enabled-toggle"
                        onClick={() => setEditor((p) => (p ? { ...p, enabled: !p.enabled } : p))}
                        className="min-h-[38px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1.5"
                        style={{
                          backgroundColor: editor.enabled ? 'var(--bg-elevated)' : 'var(--bg-active)',
                          borderColor: 'var(--border-default)',
                          color: editor.enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {editor.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        <span>{editor.enabled ? 'Visible' : 'Hidden'}</span>
                      </button>
                    </div>

                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      PNG, JPEG, or WEBP up to 2 MB.
                    </p>
                    {artworkError && (
                      <p
                        data-testid="album-builder-artwork-error"
                        className="text-[11px] font-medium"
                        style={{ color: 'var(--danger)' }}
                      >
                        {artworkError}
                      </p>
                    )}
                  </div>
                </div>

                {/* Track Search & Ordered Tracklist */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
                  {/* Search Tracks */}
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Add Tracks
                    </p>
                    <div className="flex gap-1.5 min-w-0">
                      <div className="relative flex-1 min-w-0">
                        <Search
                          className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                          style={{ color: 'var(--text-muted)' }}
                        />
                        <input
                          data-testid="album-builder-track-search"
                          type="text"
                          value={trackQuery}
                          onChange={(e) => onTrackQueryChange(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              onSearchCatalogTracks(trackQuery);
                            }
                          }}
                          placeholder="Search playable tracks..."
                          className="w-full min-w-0 min-h-[40px] rounded-xl pl-8 pr-3 py-1.5 text-xs theme-input"
                        />
                      </div>
                      <button
                        type="button"
                        data-testid="album-builder-track-search-btn"
                        onClick={() => onSearchCatalogTracks(trackQuery)}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-medium border shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {isSearchingTracks ? '...' : 'Search'}
                      </button>
                    </div>

                    <div
                      className="max-h-52 overflow-y-auto divide-y rounded-xl border"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {playableSearchResults.length === 0 ? (
                        <p className="p-3 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
                          No matching playable tracks.
                        </p>
                      ) : (
                        playableSearchResults.map((track) => {
                          const alreadyAdded = editor.trackIds.includes(track.id);
                          const artistLabel = track.artistName || track.artist?.name || 'Artist';
                          const durLabel = formatOptionalDuration(track.durationMs);
                          return (
                            <div
                              key={track.id}
                              data-testid={`album-builder-picker-track-${track.id}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs min-w-0"
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <div
                                  className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                                >
                                  {track.coverUrl || track.artworkUrl ? (
                                    <img
                                      src={track.coverUrl || track.artworkUrl || ''}
                                      alt={track.title}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <Music2 className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                    {track.title}
                                  </p>
                                  <p className="text-[11px] truncate tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                    {artistLabel}
                                    {durLabel ? ` · ${durLabel}` : ''}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                data-testid={`album-builder-add-track-${track.id}`}
                                disabled={alreadyAdded}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAddTrackToEditor(track);
                                }}
                                className="min-h-[36px] px-3 rounded-lg text-xs font-semibold shrink-0 disabled:opacity-50"
                                style={
                                  alreadyAdded
                                    ? {
                                        backgroundColor: 'var(--bg-elevated)',
                                        color: 'var(--text-muted)',
                                        border: '1px solid var(--border-default)',
                                      }
                                    : {
                                        backgroundColor: 'var(--button-primary-bg)',
                                        color: 'var(--button-primary-text)',
                                      }
                                }
                              >
                                {alreadyAdded ? 'Added' : '+ Add'}
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Selected Album Tracklist */}
                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Tracklist ({editor.trackIds.length})
                      </p>
                      {isHydratingAlbumTracks && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--text-muted)' }} />
                      )}
                    </div>

                    {editor.trackIds.length === 0 ? (
                      <div
                        className="py-6 px-3 rounded-xl border text-center text-xs"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        Click + Add on tracks to build this album.
                      </div>
                    ) : (
                      <div
                        data-testid="album-builder-selected-tracks"
                        className="max-h-52 overflow-y-auto divide-y rounded-xl border"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {editor.trackIds.map((tid, idx) => {
                          const track = knownTracksById[tid];
                          const titleLabel = track ? track.title : 'Unavailable track';
                          const durLabel = track ? formatOptionalDuration(track.durationMs) : null;
                          const subLabel = track
                            ? `${track.artistName || track.artist?.name || 'Unknown Artist'}${durLabel ? ` · ${durLabel}` : ''}`
                            : 'Track unavailable in catalog';

                          return (
                            <div
                              key={tid}
                              data-testid={`album-builder-track-row-${idx}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs min-w-0"
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <span
                                  className="w-4 text-[11px] font-mono text-right shrink-0 tabular-nums"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {idx + 1}
                                </span>
                                <div
                                  className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                                >
                                  {track?.coverUrl || track?.artworkUrl ? (
                                    <img
                                      src={track.coverUrl || track.artworkUrl || ''}
                                      alt={titleLabel}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <Music2 className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                    {titleLabel}
                                  </p>
                                  <p
                                    className="text-[11px] truncate"
                                    style={{ color: track ? 'var(--text-secondary)' : 'var(--text-muted)' }}
                                  >
                                    {subLabel}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center shrink-0">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMoveEditorTrack(idx, -1);
                                  }}
                                  aria-label={`Move track ${idx + 1} up`}
                                  className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === editor.trackIds.length - 1}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMoveEditorTrack(idx, 1);
                                  }}
                                  aria-label={`Move track ${idx + 1} down`}
                                  className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRemoveEditorTrack(tid);
                                  }}
                                  aria-label={`Remove track ${idx + 1} from album`}
                                  className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg hover:bg-[var(--danger-soft)]"
                                  style={{ color: 'var(--danger)' }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Sticky Footer — Single Primary Save Album Action */}
              <div
                className="shrink-0 flex items-center justify-end gap-2 px-4 sm:px-5 py-3 border-t"
                style={{
                  borderColor: 'var(--border-subtle)',
                  paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))',
                }}
              >
                <button
                  type="button"
                  disabled={isSubmittingAlbum}
                  onClick={closeEditor}
                  className="min-h-[40px] px-4 rounded-xl text-xs font-medium border disabled:opacity-45"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="album-builder-save-btn"
                  disabled={isSubmittingAlbum || isUploadingArtwork}
                  className="theme-btn-primary min-h-[40px] px-5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-55"
                >
                  {isSubmittingAlbum && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isSubmittingAlbum ? 'Saving...' : 'Save Album'}</span>
                </button>
              </div>
            </form>
          </div>
        </OverlayPortal>
      )}

      <AdminConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Custom Album"
        description={
          deleteTarget
            ? `Delete "${deleteTarget.title}" from Custom Discovery? Uploaded artwork files remain untouched on disk.`
            : ''
        }
        confirmLabel="Delete Album"
        destructive
        onConfirm={() => void handleConfirmDeleteAlbum()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
