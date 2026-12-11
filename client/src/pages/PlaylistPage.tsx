/**
 * Playlist Management Page (Cloud & Local Fallback)
 * Supports editing title/description/visibility, uploading/changing/removing
 * custom cover artwork with preview, removing & reordering tracks, and deletion.
 */

import { useState, useEffect, FC, FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ListMusic,
  Trash2,
  Edit2,
  Music,
  ArrowLeft,
  Play,
  ArrowUp,
  ArrowDown,
  ImagePlus,
  Globe,
  Lock,
  Loader2,
} from 'lucide-react';
import { Button } from '../components/common/Button';
import { Modal } from '../components/common/Modal';
import { useUiStore } from '../stores/ui.store';
import { playlistsApi } from '../api/playlists.api';
import { playbackService } from '../services/playback.service';
import type { PlaylistDto, PlaylistItemDto } from '../types/api.types';

interface LocalTrack {
  id: string;
  itemId?: string;
  title: string;
  artist: string;
  durationMs: number;
  coverUrl?: string | null;
}

interface LocalPlaylist {
  id: string;
  title: string;
  description?: string;
  isPublic?: boolean;
  coverUrl?: string | null;
  createdAt: string;
  tracks: LocalTrack[];
  isCloud?: boolean;
}

const LOCAL_STORAGE_PLAYLISTS_KEY = 'afterhours_local_playlists';
const DEFAULT_PLAYLISTS: LocalPlaylist[] = [
  {
    id: 'default',
    title: 'Afterhours Favorites',
    description: 'Local curated favorites playlist.',
    createdAt: new Date().toISOString(),
    tracks: [],
  },
];

export const PlaylistPage: FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { addToast, showToast } = useUiStore();

  const isCloudId = Boolean(id && id.includes('-') && id.length > 20);
  const [cloudPlaylist, setCloudPlaylist] = useState<PlaylistDto | null>(null);
  const [playlists, setPlaylists] = useState<LocalPlaylist[]>([]);
  const [activePlaylistId, setActivePlaylistId] = useState<string>(id || 'default');
  const [isLoading, setIsLoading] = useState(isCloudId);

  // Edit & Cover modal state
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editIsPublic, setEditIsPublic] = useState(true);
  const [pendingCoverPreview, setPendingCoverPreview] = useState<string | null>(null);
  const [pendingCoverMeta, setPendingCoverMeta] = useState<{ mimeType: string; filename: string } | null>(null);
  const [removeCoverOnSave, setRemoveCoverOnSave] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const loadCloudPlaylist = async (playlistId: string) => {
    setIsLoading(true);
    try {
      const pl = await playlistsApi.getPlaylist(playlistId);
      setCloudPlaylist(pl);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Unable to load playlist.' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isCloudId && id) {
      void loadCloudPlaylist(id);
      return;
    }
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_PLAYLISTS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setPlaylists(parsed);
          setActivePlaylistId(id && id !== 'new' ? id : parsed[0].id);
          return;
        }
      }
    } catch {
      // fallback
    }
    setPlaylists(DEFAULT_PLAYLISTS);
    setActivePlaylistId(id && id !== 'new' ? id : DEFAULT_PLAYLISTS[0].id);
  }, [id, isCloudId]);

  const openEditModal = () => {
    const src = isCloudId ? cloudPlaylist : playlists.find((p) => p.id === activePlaylistId);
    if (!src) return;
    setEditTitle(src.title);
    setEditDescription(src.description || '');
    setEditIsPublic(src.isPublic ?? true);
    setPendingCoverPreview(null);
    setPendingCoverMeta(null);
    setRemoveCoverOnSave(false);
    setIsEditOpen(true);
  };

  const handleCoverFilePick = (file: File) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      addToast({ type: 'error', message: 'Cover must be JPEG, PNG, or WebP.' });
      return;
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
      addToast({ type: 'error', message: 'Cover image must be under 5 MB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setPendingCoverPreview(String(reader.result || ''));
      setPendingCoverMeta({ mimeType: file.type, filename: file.name });
      setRemoveCoverOnSave(false);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTitle.trim()) return;
    if (isCloudId && cloudPlaylist) {
      setIsSavingEdit(true);
      try {
        await playlistsApi.updatePlaylist(cloudPlaylist.id, {
          title: editTitle.trim(),
          description: editDescription.trim(),
          isPublic: editIsPublic,
        });
        if (removeCoverOnSave) {
          await playlistsApi.removeCover(cloudPlaylist.id);
        } else if (pendingCoverPreview && pendingCoverMeta) {
          await playlistsApi.uploadCover(cloudPlaylist.id, {
            dataBase64: pendingCoverPreview,
            mimeType: pendingCoverMeta.mimeType,
            filename: pendingCoverMeta.filename,
          });
        }
        await loadCloudPlaylist(cloudPlaylist.id);
        setIsEditOpen(false);
        addToast({ type: 'success', message: 'Playlist updated.' });
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Failed to update playlist.' });
      } finally {
        setIsSavingEdit(false);
      }
    } else {
      const updated = playlists.map((p) =>
        p.id === activePlaylistId
          ? { ...p, title: editTitle.trim(), description: editDescription.trim() || undefined }
          : p,
      );
      setPlaylists(updated);
      localStorage.setItem(LOCAL_STORAGE_PLAYLISTS_KEY, JSON.stringify(updated));
      setIsEditOpen(false);
      showToast('Playlist updated.', 'success');
    }
  };

  const handleRemoveCloudTrack = async (item: PlaylistItemDto) => {
    if (!cloudPlaylist) return;
    try {
      await playlistsApi.removeTrackFromPlaylist(cloudPlaylist.id, item.id);
      await loadCloudPlaylist(cloudPlaylist.id);
      addToast({ type: 'info', message: 'Track removed from playlist.' });
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to remove track.' });
    }
  };

  const handleReorderCloudTrack = async (item: PlaylistItemDto, targetPos: number) => {
    if (!cloudPlaylist) return;
    try {
      await playlistsApi.reorderPlaylistTracks(cloudPlaylist.id, item.id, targetPos);
      await loadCloudPlaylist(cloudPlaylist.id);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to reorder track.' });
    }
  };

  const handleDeletePlaylist = async () => {
    if (isCloudId && cloudPlaylist) {
      try {
        await playlistsApi.deletePlaylist(cloudPlaylist.id);
        addToast({ type: 'info', message: 'Playlist deleted.' });
        navigate('/library');
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Failed to delete playlist.' });
      }
    }
  };

  const formatDuration = (ms?: number) => {
    if (!ms || ms <= 0) return '--:--';
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${sec.toString().padStart(2, '0')}`;
  };

  const currentLocal = playlists.find((p) => p.id === activePlaylistId) || playlists[0];
  const displayTitle = isCloudId ? cloudPlaylist?.title : currentLocal?.title;
  const displayDesc = isCloudId ? cloudPlaylist?.description : currentLocal?.description;
  const displayCover = isCloudId ? cloudPlaylist?.coverUrl : currentLocal?.coverUrl;
  const displayIsPublic = isCloudId ? cloudPlaylist?.isPublic : true;
  const cloudItems = cloudPlaylist?.items || [];

  return (
    <div className="max-w-3xl mx-auto space-y-6 pb-36 animate-in fade-in duration-200 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => navigate('/library')}
          className="inline-flex items-center gap-1.5 text-xs font-semibold hover:opacity-80"
          style={{ color: 'var(--text-secondary)' }}
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Library</span>
        </button>
      </div>

      {isLoading ? (
        <div className="theme-card p-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
          <span>Loading playlist...</span>
        </div>
      ) : (
        <div className="theme-card p-5 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <div
                className="w-20 h-20 rounded-2xl overflow-hidden shrink-0 flex items-center justify-center border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--accent)',
                }}
              >
                {displayCover ? (
                  <img
                    data-testid="playlist-detail-cover"
                    src={displayCover}
                    alt={displayTitle || 'Playlist cover'}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <ListMusic className="w-8 h-8" />
                )}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1
                    className="text-xl sm:text-2xl font-bold font-editorial-display truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {displayTitle || 'Playlist'}
                  </h1>
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-muted)' }}
                  >
                    {displayIsPublic ? <Globe className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                    <span>{displayIsPublic ? 'Public' : 'Private'}</span>
                  </span>
                </div>
                {displayDesc && (
                  <p className="text-xs font-editorial-serif mt-1 line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                    {displayDesc}
                  </p>
                )}
                <p className="text-[11px] font-mono mt-1" style={{ color: 'var(--text-muted)' }}>
                  {isCloudId ? cloudItems.length : currentLocal?.tracks.length || 0} tracks
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="playlist-edit-btn"
                onClick={openEditModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border hover:bg-[var(--bg-active)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              >
                <Edit2 className="w-3.5 h-3.5" />
                <span>Edit &amp; Cover</span>
              </button>
              {isCloudId && (
                <button
                  type="button"
                  data-testid="playlist-delete-btn"
                  onClick={() => setConfirmDeleteOpen(true)}
                  className="p-2 rounded-full hover:bg-[var(--danger-soft)]"
                  style={{ color: 'var(--danger)' }}
                  aria-label="Delete playlist"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Tracks */}
          <div className="divide-y divide-dashed" style={{ borderColor: 'var(--border-default)' }}>
            {isCloudId ? (
              cloudItems.length > 0 ? (
                cloudItems.map((item, idx) => {
                  const t = item.track;
                  const isPlayableRow = Boolean(t) && item.isAvailable !== false;
                  const displayTitle = t?.title || item.titleOverride || 'Unmatched Track';
                  const displayArtist = t?.artistName || item.artistOverride || 'Unknown Artist';
                  return (
                    <div
                      key={item.id}
                      data-testid={`playlist-item-row-${idx}`}
                      className="flex items-center justify-between gap-2 py-2.5 px-1"
                      style={{
                        borderColor: 'var(--border-default)',
                        opacity: isPlayableRow ? 1 : 0.72,
                      }}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <span className="w-5 text-xs font-mono text-right shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          disabled={!isPlayableRow}
                          onClick={() => {
                            if (!t || !isPlayableRow) return;
                            void playbackService.playTrack(t, navigate);
                          }}
                          className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border disabled:opacity-45 disabled:cursor-not-allowed"
                          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
                          title={isPlayableRow ? 'Play track' : 'No playable source matched during import'}
                        >
                          {t?.coverUrl ? (
                            <img
                              src={t.coverUrl}
                              alt={displayTitle}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Play className="w-4 h-4" style={{ color: isPlayableRow ? 'var(--accent)' : 'var(--text-muted)' }} />
                          )}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {displayTitle}
                            </p>
                            {!isPlayableRow && (
                              <span
                                data-testid={`playlist-unmatched-badge-${idx}`}
                                className="px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0"
                                style={{
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                Unmatched
                              </span>
                            )}
                          </div>
                          <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                            {displayArtist}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-[11px] font-mono mr-1 hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
                          {formatDuration(t?.durationMs)}
                        </span>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleReorderCloudTrack(item, idx - 1)}
                          className="p-1.5 rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                          aria-label="Move track up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === cloudItems.length - 1}
                          onClick={() => void handleReorderCloudTrack(item, idx + 1)}
                          className="p-1.5 rounded-lg hover:bg-[var(--bg-active)] disabled:opacity-30"
                          aria-label="Move track down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveCloudTrack(item)}
                          className="p-1.5 rounded-lg hover:bg-[var(--danger-soft)]"
                          style={{ color: 'var(--danger)' }}
                          aria-label="Remove track from playlist"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="py-10 text-center space-y-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                  <Music className="w-7 h-7 mx-auto opacity-50" />
                  <p>No tracks in this playlist yet.</p>
                </div>
              )
            ) : (
              <div className="py-10 text-center space-y-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <Music className="w-7 h-7 mx-auto opacity-50" />
                <p>Select a cloud playlist from your Library.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit Playlist & Cover Modal */}
      <Modal
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        title="Edit Playlist"
        size="md"
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div className="flex items-center gap-4">
            <div
              className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 flex items-center justify-center border"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
            >
              {!removeCoverOnSave && (pendingCoverPreview || displayCover) ? (
                <img
                  src={pendingCoverPreview || displayCover || ''}
                  alt="Playlist cover preview"
                  className="w-full h-full object-cover"
                />
              ) : (
                <ListMusic className="w-6 h-6" style={{ color: 'var(--text-muted)' }} />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer hover:bg-[var(--bg-active)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>{displayCover || pendingCoverPreview ? 'Change Cover' : 'Upload Cover'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) handleCoverFilePick(f);
                  }}
                />
              </label>
              {(displayCover || pendingCoverPreview) && !removeCoverOnSave && (
                <button
                  type="button"
                  data-testid="playlist-remove-cover-btn"
                  onClick={() => {
                    setPendingCoverPreview(null);
                    setPendingCoverMeta(null);
                    setRemoveCoverOnSave(true);
                  }}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold"
                  style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                >
                  Remove Cover
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
              Title *
            </label>
            <input
              type="text"
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              maxLength={100}
              className="w-full h-10 px-3 rounded-xl text-sm theme-input"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
              Description
            </label>
            <textarea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              rows={2}
              maxLength={500}
              className="w-full px-3 py-2 rounded-xl text-sm theme-input resize-none"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Visibility
            </span>
            <button
              type="button"
              onClick={() => setEditIsPublic(!editIsPublic)}
              className="px-3 py-1.5 rounded-full text-xs font-semibold border"
              style={{ borderColor: 'var(--border-default)' }}
            >
              {editIsPublic ? 'Public' : 'Private'}
            </button>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setIsEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={isSavingEdit}>
              {isSavingEdit ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title="Delete Playlist?"
        description="This permanently deletes the playlist. Tracks remain in the catalog."
        size="sm"
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDeleteOpen(false)}>
            Cancel
          </Button>
          <button
            type="button"
            onClick={() => void handleDeletePlaylist()}
            className="px-4 py-2 rounded-full text-xs font-semibold"
            style={{ backgroundColor: 'var(--danger)', color: '#FFFFFF' }}
          >
            Delete
          </button>
        </div>
      </Modal>
    </div>
  );
};

export default PlaylistPage;
