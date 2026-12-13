import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Disc3,
  Edit3,
  Eye,
  EyeOff,
  ImageOff,
  Loader2,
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
import { AdminConfirmDialog } from './AdminConfirmDialog';

const ALLOWED_ARTWORK_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);
const MAX_ARTWORK_BYTES = 2 * 1024 * 1024;

function formatTrackDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function normalizeAlbumOrders(
  items: CustomDiscoveryAlbumItem[],
): CustomDiscoveryAlbumItem[] {
  return items.map((item, idx) => ({ ...item, order: idx }));
}

export interface CustomAlbumBuilderProps {
  albums: CustomDiscoveryAlbumItem[];
  onChange: (nextAlbums: CustomDiscoveryAlbumItem[]) => void;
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
  onChange,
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
  const [isHydratingAlbumTracks, setIsHydratingAlbumTracks] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CustomDiscoveryAlbumItem | null>(null);

  const playableSearchResults = useMemo(
    () => catalogTracks.filter((track) => !isPreviewOnlyClientTrack(track)),
    [catalogTracks],
  );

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
        // Ignore gracefully; unresolved track IDs remain removable in the editor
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

  const handleSaveEditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor) return;
    const trimmedTitle = editor.title.trim();
    const trimmedArtist = editor.artistName.trim();
    if (!trimmedTitle || !trimmedArtist) {
      setFormError('Album title and artist name are required.');
      return;
    }

    const sanitizedTrackIds = Array.from(
      new Set(editor.trackIds.map((id) => id.trim()).filter(Boolean)),
    );

    if (editor.mode === 'create') {
      const created: CustomDiscoveryAlbumItem = {
        id: editor.id,
        title: trimmedTitle,
        artistName: trimmedArtist,
        artworkUrl: editor.artworkUrl || null,
        trackIds: sanitizedTrackIds,
        order: orderedAlbums.length,
        enabled: editor.enabled,
        description: editor.description.trim() || null,
      };
      onChange(normalizeAlbumOrders([...orderedAlbums, created]));
      addToast({ type: 'info', message: `Added "${trimmedTitle}" to Discovery draft.` });
    } else {
      const updated = orderedAlbums.map((alb) =>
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
      );
      onChange(normalizeAlbumOrders(updated));
      addToast({ type: 'info', message: `Updated "${trimmedTitle}" in Discovery draft.` });
    }
    setEditor(null);
    setFormError(null);
    setArtworkError(null);
  };

  const handleMoveAlbum = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= orderedAlbums.length) return;
    const next = [...orderedAlbums];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(normalizeAlbumOrders(next));
  };

  const handleToggleAlbumEnabled = (albumId: string) => {
    const next = orderedAlbums.map((alb) =>
      alb.id === albumId ? { ...alb, enabled: !alb.enabled } : alb,
    );
    onChange(normalizeAlbumOrders(next));
  };

  const handleConfirmDeleteAlbum = () => {
    if (!deleteTarget) return;
    const remaining = orderedAlbums.filter((alb) => alb.id !== deleteTarget.id);
    onChange(normalizeAlbumOrders(remaining));
    if (editor?.id === deleteTarget.id) {
      setEditor(null);
    }
    addToast({
      type: 'info',
      message: `Removed "${deleteTarget.title}" from draft. Save Draft or Publish to persist.`,
    });
    setDeleteTarget(null);
  };

  return (
    <div data-testid="custom-album-builder" className="theme-card p-4 sm:p-5 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h3
            className="text-sm font-sans font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            Custom Album Builder ({orderedAlbums.length})
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Assemble curated albums from playable catalog tracks and set their display order.
          </p>
        </div>

        <button
          type="button"
          data-testid="custom-album-new-btn"
          onClick={openCreateEditor}
          className="theme-btn-primary min-h-[44px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New Custom Album</span>
        </button>
      </div>

      {/* Inline Album Editor Panel */}
      {editor && (
        <form
          data-testid="custom-album-editor"
          onSubmit={handleSaveEditor}
          className="rounded-2xl border p-3.5 sm:p-4 space-y-4 min-w-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h4
              className="text-sm font-sans font-semibold min-w-0 truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {editor.mode === 'create' ? 'Create Custom Album' : `Edit Album: ${editor.title || 'Untitled'}`}
            </h4>
            <button
              type="button"
              onClick={() => {
                setEditor(null);
                setFormError(null);
                setArtworkError(null);
              }}
              aria-label="Close album editor"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {formError && (
            <div
              data-testid="album-builder-form-error"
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
                onChange={(e) => setEditor((p) => (p ? { ...p, title: e.target.value } : p))}
                placeholder="e.g. Late Night Vinyl"
                className="w-full min-w-0 min-h-[44px] rounded-xl px-3 py-2 text-xs border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div className="space-y-1 min-w-0">
              <label
                htmlFor="album-builder-artist"
                className="block text-[11px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Artist / Curator *
              </label>
              <input
                id="album-builder-artist"
                data-testid="album-builder-artist-input"
                type="text"
                value={editor.artistName}
                onChange={(e) => setEditor((p) => (p ? { ...p, artistName: e.target.value } : p))}
                placeholder="e.g. Various Artists"
                className="w-full min-w-0 min-h-[44px] rounded-xl px-3 py-2 text-xs border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end min-w-0">
            <div className="space-y-1 min-w-0">
              <label
                htmlFor="album-builder-desc"
                className="block text-[11px] font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Description (optional)
              </label>
              <input
                id="album-builder-desc"
                data-testid="album-builder-desc-input"
                type="text"
                value={editor.description}
                onChange={(e) => setEditor((p) => (p ? { ...p, description: e.target.value } : p))}
                placeholder="Short editorial note shown in the album sheet..."
                className="w-full min-w-0 min-h-[44px] rounded-xl px-3 py-2 text-xs border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <button
              type="button"
              data-testid="album-builder-enabled-toggle"
              onClick={() => setEditor((p) => (p ? { ...p, enabled: !p.enabled } : p))}
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 shrink-0"
              style={{
                backgroundColor: editor.enabled ? 'var(--bg-surface)' : 'var(--bg-active)',
                borderColor: 'var(--border-default)',
                color: editor.enabled ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {editor.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>{editor.enabled ? 'Visible on Publish' : 'Hidden'}</span>
            </button>
          </div>

          {/* Artwork Upload & Reference Clearing */}
          <div
            className="rounded-xl border p-3 space-y-2.5 min-w-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div
                className="w-16 h-16 rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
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
                    className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 cursor-pointer"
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
                      className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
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
                </div>

                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  PNG, JPEG, or WEBP up to 2 MB. Removing clears the reference on this album draft without deleting published assets.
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
          </div>

          {/* Tracklist Picker + Ordered Tracklist */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 min-w-0">
            {/* Search & Pick Playable Catalog Tracks */}
            <div
              className="rounded-xl border p-3 space-y-2.5 min-w-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                Add Playable Catalog Tracks
              </p>
              <div className="flex gap-2 min-w-0">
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
                    placeholder="Search title, artist, album..."
                    className="w-full min-w-0 min-h-[44px] rounded-xl pl-8 pr-3 py-2 text-xs border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <button
                  type="button"
                  data-testid="album-builder-track-search-btn"
                  onClick={() => onSearchCatalogTracks(trackQuery)}
                  className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border shrink-0"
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
                className="max-h-56 overflow-y-auto divide-y rounded-xl border"
                style={{ borderColor: 'var(--border-default)' }}
              >
                {playableSearchResults.length === 0 ? (
                  <p
                    className="p-3 text-xs text-center"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    No matching playable catalog tracks found.
                  </p>
                ) : (
                  playableSearchResults.map((track) => {
                    const alreadyAdded = editor.trackIds.includes(track.id);
                    const artistLabel = track.artistName || track.artist?.name || 'Artist';
                    return (
                      <div
                        key={track.id}
                        data-testid={`album-builder-picker-track-${track.id}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs min-w-0"
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className="font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {track.title}
                          </p>
                          <p
                            className="text-[11px] truncate tabular-nums"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {artistLabel} · {formatTrackDuration(track.durationMs)}
                          </p>
                        </div>
                        <button
                          type="button"
                          data-testid={`album-builder-add-track-${track.id}`}
                          disabled={alreadyAdded}
                          onClick={() => handleAddTrackToEditor(track)}
                          className="min-h-[44px] px-3 rounded-xl text-xs font-semibold shrink-0 disabled:opacity-55"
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

            {/* Selected Ordered Album Tracklist */}
            <div
              className="rounded-xl border p-3 space-y-2.5 min-w-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Album Tracklist ({editor.trackIds.length} tracks)
                </p>
                {isHydratingAlbumTracks && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--text-muted)' }} />
                )}
              </div>

              {editor.trackIds.length === 0 ? (
                <div
                  className="py-6 px-3 rounded-xl border border-dashed text-center text-xs"
                  style={{
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-muted)',
                  }}
                >
                  Select playable tracks on the left to build this album&apos;s ordered tracklist.
                </div>
              ) : (
                <div
                  data-testid="album-builder-selected-tracks"
                  className="max-h-56 overflow-y-auto divide-y rounded-xl border"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  {editor.trackIds.map((tid, idx) => {
                    const track = knownTracksById[tid];
                    const titleLabel = track ? track.title : `Track ${tid.slice(0, 8)}...`;
                    const subLabel = track
                      ? `${track.artistName || track.artist?.name || 'Artist'} · ${formatTrackDuration(track.durationMs)}`
                      : 'Metadata unavailable or non-playable track';

                    return (
                      <div
                        key={tid}
                        data-testid={`album-builder-track-row-${idx}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs min-w-0"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            className="w-5 text-[11px] font-mono text-right shrink-0 tabular-nums"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p
                              className="font-medium truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {titleLabel}
                            </p>
                            <p
                              className="text-[11px] truncate"
                              style={{ color: track ? 'var(--text-secondary)' : 'var(--danger)' }}
                            >
                              {subLabel}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveEditorTrack(idx, -1)}
                            aria-label={`Move track ${idx + 1} up`}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === editor.trackIds.length - 1}
                            onClick={() => handleMoveEditorTrack(idx, 1)}
                            aria-label={`Move track ${idx + 1} down`}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveEditorTrack(tid)}
                            aria-label={`Remove track ${idx + 1} from album`}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-[var(--danger-soft)]"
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

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setEditor(null);
                setFormError(null);
                setArtworkError(null);
              }}
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="album-builder-save-btn"
              className="theme-btn-primary min-h-[44px] px-5 rounded-xl text-xs font-semibold"
            >
              {editor.mode === 'create' ? 'Add Album to Draft' : 'Apply Changes to Draft'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Custom Albums List */}
      {orderedAlbums.length === 0 ? (
        <div
          data-testid="custom-album-empty"
          className="rounded-xl border border-dashed p-6 text-center text-xs"
          style={{
            borderColor: 'var(--border-default)',
            color: 'var(--text-muted)',
          }}
        >
          No custom albums in this Discovery draft yet. Click &ldquo;New Custom Album&rdquo; to curate one.
        </div>
      ) : (
        <div data-testid="custom-album-list" className="space-y-2.5">
          {orderedAlbums.map((alb, idx) => (
            <div
              key={alb.id}
              data-testid={`custom-album-row-${alb.id}`}
              className="rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div
                  className="w-12 h-12 rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                  }}
                >
                  {alb.artworkUrl ? (
                    <img
                      src={alb.artworkUrl}
                      alt={alb.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Disc3 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="text-[11px] font-mono tabular-nums shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      #{idx + 1}
                    </span>
                    <p
                      className="text-sm font-semibold truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {alb.title}
                    </p>
                    {!alb.enabled && (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-active)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        Hidden
                      </span>
                    )}
                  </div>
                  <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                    {alb.artistName} · {alb.trackIds.length}{' '}
                    {alb.trackIds.length === 1 ? 'track' : 'tracks'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => handleMoveAlbum(idx, -1)}
                  aria-label={`Move ${alb.title} up`}
                  className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center disabled:opacity-35"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === orderedAlbums.length - 1}
                  onClick={() => handleMoveAlbum(idx, 1)}
                  aria-label={`Move ${alb.title} down`}
                  className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center disabled:opacity-35"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleAlbumEnabled(alb.id)}
                  aria-label={alb.enabled ? `Hide ${alb.title}` : `Show ${alb.title}`}
                  className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {alb.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  data-testid={`custom-album-edit-${alb.id}`}
                  onClick={() => openEditEditor(alb)}
                  className="min-h-[44px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  data-testid={`custom-album-delete-${alb.id}`}
                  onClick={() => setDeleteTarget(alb)}
                  aria-label={`Delete ${alb.title}`}
                  className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--danger-soft)',
                    borderColor: 'var(--danger)',
                    color: 'var(--danger)',
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <AdminConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove Custom Album from Draft"
        description={
          deleteTarget
            ? `Remove "${deleteTarget.title}" from the Discovery draft? Existing uploaded cover files remain preserved on disk, and the public Discover page updates only after you Publish.`
            : ''
        }
        confirmLabel="Remove Album"
        destructive
        onConfirm={handleConfirmDeleteAlbum}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
