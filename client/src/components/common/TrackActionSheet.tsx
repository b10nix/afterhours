import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Heart,
  ListMusic,
  ListPlus,
  Radio,
  Send,
  X,
  Check,
  Loader2,
  Plus,
  ImagePlus,
  Trash2,
  ArrowLeft,
} from 'lucide-react';
import { playlistsApi } from '../../api/playlists.api';
import { playbackService, PlayableTrack } from '../../services/playback.service';
import { shareTrackViaTelegram } from '../../services/telegram.service';
import { useFavoritesStore } from '../../stores/favorites.store';
import { usePlayerStore } from '../../stores/player.store';
import { useUiStore } from '../../stores/ui.store';
import type { PlaylistDto } from '../../types/api.types';
import { OverlayPortal } from './OverlayPortal';

export interface TrackActionSheetProps {
  track: PlayableTrack | null;
  onClose: () => void;
  onResolveCanonicalTrack?: () => Promise<PlayableTrack>;
}

export const TrackActionSheet: React.FC<TrackActionSheetProps> = ({
  track,
  onClose,
  onResolveCanonicalTrack,
}) => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const isFav = useFavoritesStore((s) => (track ? s.isFavorite(track.id) : false));
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);

  const [showPlaylists, setShowPlaylists] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [playlists, setPlaylists] = useState<PlaylistDto[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Quick Create state
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [coverMeta, setCoverMeta] = useState<{ mimeType: string; filename: string } | null>(null);
  const [partialCreatedPlaylist, setPartialCreatedPlaylist] = useState<{
    playlist: PlaylistDto;
    track: PlayableTrack;
  } | null>(null);
  const creatingRef = useRef(false);

  useEffect(() => {
    if (!track) {
      setShowPlaylists(false);
      setShowCreateForm(false);
      setBusyAction(null);
      setNewTitle('');
      setNewDesc('');
      setIsPublic(true);
      setCoverPreview(null);
      setCoverMeta(null);
      setPartialCreatedPlaylist(null);
      creatingRef.current = false;
    }
  }, [track]);

  if (!track) return null;

  const resolveTrack = async (): Promise<PlayableTrack> => {
    if (onResolveCanonicalTrack) {
      return onResolveCanonicalTrack();
    }
    return track;
  };

  const handleShareTelegram = async () => {
    setBusyAction('share');
    try {
      const target = await resolveTrack();
      const res = await shareTrackViaTelegram({
        trackId: target.id,
        title: target.title,
        artist: target.artistName || undefined,
      });
      if (res.method === 'clipboard') {
        addToast({ type: 'success', message: 'Telegram track link copied to clipboard.' });
      } else if (res.method === 'unavailable') {
        addToast({
          type: 'info',
          message: 'Telegram Bot Username is not configured for share links.',
        });
      }
      onClose();
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Unable to share track.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPlaylists = async () => {
    setShowPlaylists(true);
    setShowCreateForm(false);
    setLoadingPlaylists(true);
    try {
      const list = await playlistsApi.getUserPlaylists();
      setPlaylists(list);
    } catch {
      addToast({ type: 'error', message: 'Sign in to add tracks to playlists.' });
      setShowPlaylists(false);
    } finally {
      setLoadingPlaylists(false);
    }
  };

  const handleAddToPlaylist = async (playlist: PlaylistDto) => {
    setBusyAction(`pl:${playlist.id}`);
    try {
      const target = await resolveTrack();
      await playlistsApi.addTrackToPlaylist(playlist.id, target.id);
      addToast({ type: 'success', message: `Added "${target.title}" to ${playlist.title}.` });
      onClose();
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to add to playlist.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCoverSelect = (file: File) => {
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
      setCoverPreview(String(reader.result || ''));
      setCoverMeta({ mimeType: file.type, filename: file.name });
    };
    reader.readAsDataURL(file);
  };

  const handleQuickCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creatingRef.current || busyAction !== null) return;

    creatingRef.current = true;
    setBusyAction('create_playlist');
    try {
      const target = await resolveTrack();
      let created: PlaylistDto;
      try {
        created = await playlistsApi.createPlaylist({
          title: newTitle.trim(),
          description: newDesc.trim() || undefined,
          isPublic,
          initialTrackId: target.id,
        });
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Failed to create playlist.' });
        return;
      }

      if (coverPreview && coverMeta) {
        try {
          created = await playlistsApi.uploadCover(created.id, {
            dataBase64: coverPreview,
            mimeType: coverMeta.mimeType,
            filename: coverMeta.filename,
          });
        } catch (coverErr: any) {
          addToast({
            type: 'warning',
            message: coverErr?.message || 'Playlist created, but cover upload failed.',
          });
        }
      }

      addToast({
        type: 'success',
        message: `Created "${created.title}" and added "${target.title}".`,
      });
      setPlaylists((prev) => [created, ...prev]);
      onClose();
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to add track to new playlist.' });
    } finally {
      creatingRef.current = false;
      setBusyAction(null);
    }
  };

  const handleRetryPartialAdd = async () => {
    if (!partialCreatedPlaylist || busyAction !== null) return;
    setBusyAction('retry_add');
    try {
      await playlistsApi.addTrackToPlaylist(
        partialCreatedPlaylist.playlist.id,
        partialCreatedPlaylist.track.id,
      );
      addToast({
        type: 'success',
        message: `Added "${partialCreatedPlaylist.track.title}" to ${partialCreatedPlaylist.playlist.title}.`,
      });
      onClose();
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Retry failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleFavorite = () => {
    const added = toggleFavorite(track.id);
    addToast({
      type: 'success',
      message: added
        ? `Saved "${track.title}" to Favorites.`
        : `Removed "${track.title}" from Favorites.`,
    });
    onClose();
  };

  const handleAddAndGoToQueue = async () => {
    setBusyAction('queue');
    try {
      const target = await resolveTrack();
      const ok = await playbackService.addToQueue(target);
      if (ok) {
        onClose();
        usePlayerStore.getState().setFullPlayerOpen(true);
      }
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to queue track.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartJam = async () => {
    const selectionIntent = playbackService.beginSelectionIntent();
    setBusyAction('jam');
    try {
      const target = await resolveTrack();
      if (!playbackService.isSelectionIntentCurrent(selectionIntent)) {
        onClose();
        return;
      }
      onClose();
      await playbackService.playTrack(target, navigate);
      navigate('/rooms');
    } catch (err: any) {
      if (playbackService.isSelectionIntentCurrent(selectionIntent)) {
        addToast({ type: 'error', message: err?.message || 'Unable to start Twin.' });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const artistDisplay =
    track.artistName ||
    (typeof track.artist === 'string' ? track.artist : track.artist?.name) ||
    'Unknown Artist';

  return (
    <OverlayPortal isOpen={Boolean(track)} onClose={onClose}>
      <div
        data-testid="track-action-sheet-backdrop"
        className="w-full h-full flex items-end sm:items-center justify-center p-0 sm:p-4"
        style={{ backgroundColor: 'var(--bg-overlay)' }}
        onClick={onClose}
      >
        <div
          data-testid="track-action-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={`Actions for ${track.title}`}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-md max-h-[85dvh] flex flex-col overflow-hidden rounded-t-[24px] sm:rounded-[24px] animate-in slide-in-from-bottom-4 duration-200"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: 'var(--border-width) solid var(--border-strong)',
            boxShadow: 'var(--modal-shadow)',
            color: 'var(--text-primary)',
          }}
        >
          {/* Sticky Header */}
          <div
            className="shrink-0 flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b border-dashed"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <div className="min-w-0">
              <h3 className="text-base font-bold font-editorial-display truncate" style={{ color: 'var(--text-primary)' }}>
                {showCreateForm
                  ? 'Create New Playlist'
                  : showPlaylists
                    ? 'Add to Playlist'
                    : track.title}
              </h3>
              <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                {showCreateForm || showPlaylists ? track.title : artistDisplay}
              </p>
            </div>
            <button
              type="button"
              data-testid="track-action-sheet-close"
              onClick={onClose}
              aria-label="Close track menu"
              className="p-1.5 rounded-full hover:bg-[var(--bg-active)] shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Body with Safe-Area Bottom Padding */}
          <div
            className="flex-1 overflow-y-auto px-5 pt-3"
            style={{
              paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))',
            }}
          >
            {showCreateForm ? (
              <form onSubmit={handleQuickCreateSubmit} className="space-y-3.5 py-1">
                {partialCreatedPlaylist && (
                  <div
                    className="p-3 rounded-xl border text-xs space-y-2"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    <p>
                      Playlist "{partialCreatedPlaylist.playlist.title}" was created, but the initial track could not be added.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleRetryPartialAdd()}
                      className="px-3 py-1 rounded-full font-semibold theme-btn-primary"
                    >
                      Retry Add Track
                    </button>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                    Playlist Name *
                  </label>
                  <input
                    type="text"
                    required
                    data-testid="quick-create-playlist-title"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g., Late Night Vinyl"
                    maxLength={100}
                    className="w-full h-10 px-3 rounded-xl text-sm theme-input"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
                    Description (optional)
                  </label>
                  <textarea
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="Mood or notes..."
                    rows={2}
                    maxLength={500}
                    className="w-full px-3 py-2 rounded-xl text-sm theme-input resize-none"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Visibility
                  </span>
                  <div
                    className="inline-flex rounded-lg p-0.5 border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setIsPublic(true)}
                      className="px-3 py-1 rounded-md text-xs font-semibold"
                      style={
                        isPublic
                          ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)' }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      Public
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsPublic(false)}
                      className="px-3 py-1 rounded-md text-xs font-semibold"
                      style={
                        !isPublic
                          ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)' }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      Private
                    </button>
                  </div>
                </div>

                {/* Optional Cover Image Upload + Preview */}
                <div className="flex items-center gap-3">
                  <div
                    className="w-14 h-14 rounded-xl overflow-hidden shrink-0 flex items-center justify-center border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    {coverPreview ? (
                      <img src={coverPreview} alt="Cover preview" className="w-full h-full object-cover" />
                    ) : (
                      <ListMusic className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                    )}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <label
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer hover:bg-[var(--bg-active)]"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>{coverPreview ? 'Change Cover' : 'Cover Image'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) handleCoverSelect(f);
                        }}
                      />
                    </label>
                    {coverPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setCoverPreview(null);
                          setCoverMeta(null);
                        }}
                        className="p-1.5 rounded-full hover:bg-[var(--danger-soft)]"
                        style={{ color: 'var(--danger)' }}
                        aria-label="Remove selected cover"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="px-4 py-2 rounded-full text-xs font-semibold border"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="quick-create-playlist-submit"
                    disabled={!newTitle.trim() || busyAction !== null}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-40"
                  >
                    {busyAction === 'create_playlist' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Create &amp; Add</span>
                  </button>
                </div>
              </form>
            ) : showPlaylists ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 pb-1">
                  <button
                    type="button"
                    onClick={() => setShowPlaylists(false)}
                    className="inline-flex items-center gap-1 text-xs font-semibold"
                    style={{ color: 'var(--accent)' }}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    data-testid="action-create-new-playlist"
                    onClick={() => setShowCreateForm(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create New Playlist</span>
                  </button>
                </div>

                {loadingPlaylists ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Loading playlists...</span>
                  </div>
                ) : playlists.length === 0 ? (
                  <p className="py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    No playlists yet. Tap "Create New Playlist" above to make one.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {playlists.map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleAddToPlaylist(pl)}
                        className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-left text-sm hover:bg-[var(--bg-elevated)]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                            }}
                          >
                            {pl.coverUrl ? (
                              <img src={pl.coverUrl} alt={pl.title} className="w-full h-full object-cover" />
                            ) : (
                              <ListMusic className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                            )}
                          </div>
                          <span className="truncate font-medium">{pl.title}</span>
                        </div>
                        <span className="text-xs font-mono shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {pl.items?.length ?? 0}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  data-testid="action-share-telegram"
                  disabled={busyAction !== null}
                  onClick={() => void handleShareTelegram()}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  <Send className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  <span>Share via Telegram</span>
                </button>

                <button
                  type="button"
                  data-testid="action-add-playlist"
                  disabled={busyAction !== null}
                  onClick={() => void handleOpenPlaylists()}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  <ListPlus className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
                  <span>Add to Playlist</span>
                </button>

                <button
                  type="button"
                  data-testid="action-toggle-favorite"
                  disabled={busyAction !== null}
                  onClick={handleToggleFavorite}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  {isFav ? (
                    <Check className="w-4 h-4" style={{ color: 'var(--jam-indicator)' }} />
                  ) : (
                    <Heart className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
                  )}
                  <span>{isFav ? 'Remove from Favorites' : 'Save to Favorites'}</span>
                </button>

                <button
                  type="button"
                  data-testid="action-add-go-queue"
                  disabled={busyAction !== null}
                  onClick={() => void handleAddAndGoToQueue()}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  <ListMusic className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
                  <span>Add &amp; Go to Queue</span>
                </button>

                <button
                  type="button"
                  data-testid="action-start-jam"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartJam()}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  <Radio className="w-4 h-4" style={{ color: 'var(--jam-indicator)' }} />
                  <span>Start a Twin</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
};
