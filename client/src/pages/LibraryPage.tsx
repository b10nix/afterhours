/**
 * Library Page
 * Clean theme-aware saved-music layout with Liked Songs banner,
 * compact Cloud Playlists horizontal list, and persistent Recently Played tab.
 */

import { useState, useEffect, FC } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ListMusic,
  Plus,
  Heart,
  Clock,
  Loader2,
  Music2,
  Play,
  Pause,
  FileUp,
  MoreHorizontal,
} from 'lucide-react';
import { playlistsApi } from '../api/playlists.api';
import { catalogApi } from '../api/catalog.api';
import type { ListeningHistoryItemDto, PlaylistDto, TrackDto } from '../types/api.types';
import { useAuthStore } from '../stores/auth.store';
import { useFavoritesStore } from '../stores/favorites.store';
import { useHistoryStore } from '../stores/history.store';
import { usePlayerStore } from '../stores/player.store';
import { playbackService, type PlayableTrack } from '../services/playback.service';
import { useAudioPlayer } from '../hooks/use-audio-player';
import { Modal } from '../components/common/Modal';
import { M3uImportModal } from '../components/playlists/M3uImportModal';
import { PlaylistRow } from '../components/playlists/PlaylistRow';
import { TrackActionSheet } from '../components/common/TrackActionSheet';
import { useUiStore } from '../stores/ui.store';
import { LyricsAvailabilityBadge } from '../components/common/LyricsAvailabilityBadge';
import { formatOptionalDuration } from '../utils/title-cleaner';

type LibraryTab = 'playlists' | 'liked' | 'recent';

function formatPlayedAt(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function extractPlayablePlaylistTracks(playlist: PlaylistDto): PlayableTrack[] {
  const items = Array.isArray(playlist.items) ? [...playlist.items] : [];
  items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const tracks: PlayableTrack[] = [];
  for (const item of items) {
    if (item.track && item.isAvailable !== false) {
      tracks.push(item.track);
    }
  }
  return tracks;
}

function toPlayableHistoryTrack(item: ListeningHistoryItemDto): PlayableTrack {
  const effectiveId =
    item.trackId ||
    item.canonicalTrackId ||
    (item.provider && item.externalId ? `${item.provider}:${item.externalId}` : item.id);
  return {
    id: effectiveId,
    canonicalTrackId: item.canonicalTrackId || undefined,
    title: item.title,
    artistName: item.artistName,
    albumTitle: item.albumTitle,
    coverUrl: item.coverUrl,
    durationMs: item.durationMs,
    provider: item.provider || undefined,
    externalId: item.externalId || undefined,
    isPlayable: item.isPlayable !== false,
  };
}

export const LibraryPage: FC = () => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const currentUser = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const favoriteIds = useFavoritesStore((s) => s.favoriteIds);
  const recentItems = useHistoryStore((s) => s.items);
  const isRecentLoading = useHistoryStore((s) => s.isLoading);
  const hasLoadedRecent = useHistoryStore((s) => s.hasLoaded);
  const fetchHistory = useHistoryStore((s) => s.fetchHistory);
  const activeTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const { togglePlayPause } = useAudioPlayer();

  const [activeTab, setActiveTab] = useState<LibraryTab>('playlists');
  const [cloudPlaylists, setCloudPlaylists] = useState<PlaylistDto[]>([]);
  const [catalogTracks, setCatalogTracks] = useState<TrackDto[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isM3uModalOpen, setIsM3uModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [openMenuPlaylistId, setOpenMenuPlaylistId] = useState<string | null>(null);
  const [quickPlayingPlaylistId, setQuickPlayingPlaylistId] = useState<string | null>(null);

  const [editingPlaylist, setEditingPlaylist] = useState<PlaylistDto | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editIsPublic, setEditIsPublic] = useState(true);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [deletingPlaylist, setDeletingPlaylist] = useState<PlaylistDto | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [menuTrack, setMenuTrack] = useState<PlayableTrack | null>(null);

  const loadPlaylists = async () => {
    setIsLoading(true);
    try {
      const data = await playlistsApi.getUserPlaylists();
      setCloudPlaylists(Array.isArray(data) ? data : []);
    } catch {
      setCloudPlaylists([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadPlaylists();
    catalogApi
      .getTracks(1, 50)
      .then((res) => setCatalogTracks(res.data || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (isAuthenticated && !hasLoadedRecent) {
      void fetchHistory();
    }
  }, [isAuthenticated, hasLoadedRecent, fetchHistory]);

  useEffect(() => {
    if (activeTab === 'recent' && isAuthenticated && !hasLoadedRecent) {
      void fetchHistory();
    }
  }, [activeTab, isAuthenticated, hasLoadedRecent, fetchHistory]);

  const likedTracks = catalogTracks.filter((t) => favoriteIds.includes(t.id));

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    setIsSubmitting(true);
    try {
      const created = await playlistsApi.createPlaylist({
        title: newTitle.trim(),
        description: newDescription.trim() || undefined,
        isPublic,
      });
      addToast({
        type: 'success',
        message: `Created playlist "${created.title}".`,
      });
      setIsCreateModalOpen(false);
      setNewTitle('');
      setNewDescription('');
      await loadPlaylists();
      navigate(`/playlist/${created.id}`);
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to create playlist.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleQuickPlayPlaylist = async (playlist: PlaylistDto) => {
    setOpenMenuPlaylistId(null);
    let tracks = extractPlayablePlaylistTracks(playlist);
    if (tracks.length === 0) {
      setQuickPlayingPlaylistId(playlist.id);
      try {
        const detailed = await playlistsApi.getPlaylist(playlist.id);
        tracks = extractPlayablePlaylistTracks(detailed);
      } catch {
        tracks = [];
      } finally {
        setQuickPlayingPlaylistId(null);
      }
    }

    if (tracks.length === 0) {
      addToast({
        type: 'info',
        message: 'No playable tracks in this playlist yet.',
      });
      return;
    }

    await playbackService.playTrackCollection(tracks, navigate);
  };

  const handleOpenEditModal = (playlist: PlaylistDto) => {
    setEditingPlaylist(playlist);
    setEditTitle(playlist.title);
    setEditDescription(playlist.description || '');
    setEditIsPublic(playlist.isPublic);
  };

  const handleSaveEditPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlaylist || !editTitle.trim()) return;

    setIsSavingEdit(true);
    try {
      const updated = await playlistsApi.updatePlaylist(editingPlaylist.id, {
        title: editTitle.trim(),
        description: editDescription.trim() || undefined,
        isPublic: editIsPublic,
      });
      setCloudPlaylists((prev) =>
        prev.map((pl) => (pl.id === updated.id ? { ...pl, ...updated } : pl)),
      );
      addToast({
        type: 'success',
        message: `Updated playlist "${updated.title}".`,
      });
      setEditingPlaylist(null);
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to update playlist.',
      });
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleTogglePlaylistVisibility = async (playlist: PlaylistDto) => {
    try {
      const updated = await playlistsApi.updatePlaylist(playlist.id, {
        isPublic: !playlist.isPublic,
      });
      setCloudPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === updated.id ? { ...pl, ...updated, isPublic: updated.isPublic } : pl,
        ),
      );
      addToast({
        type: 'success',
        message: `"${updated.title}" is now ${updated.isPublic ? 'Public' : 'Private'}.`,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to update playlist visibility.',
      });
    }
  };

  const handleConfirmDeletePlaylist = async () => {
    if (!deletingPlaylist) return;
    setIsDeleting(true);
    try {
      await playlistsApi.deletePlaylist(deletingPlaylist.id);
      setCloudPlaylists((prev) => prev.filter((pl) => pl.id !== deletingPlaylist.id));
      addToast({
        type: 'success',
        message: `Deleted playlist "${deletingPlaylist.title}".`,
      });
      setDeletingPlaylist(null);
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to delete playlist.',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const recentAsPlayable = recentItems.map(toPlayableHistoryTrack);

  return (
    <div className="space-y-5 animate-in fade-in duration-200 min-w-0 pb-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h1
            className="text-2xl sm:text-3xl font-bold font-editorial-display tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Your Library
          </h1>
          <p className="text-xs sm:text-sm font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            Cloud playlists and saved music across your devices.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          <button
            type="button"
            data-testid="library-import-m3u-btn"
            onClick={() => setIsM3uModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border transition-colors hover:bg-[var(--bg-active)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>Import Playlist</span>
          </button>
        </div>
      </div>

      {/* Restrained Liked Songs Banner */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setActiveTab('liked')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setActiveTab('liked');
          }
        }}
        className="rounded-2xl p-4 flex items-center justify-between gap-4 cursor-pointer transition-colors hover:bg-[var(--bg-elevated)]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
        }}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div
            className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <Heart className="w-5 h-5 fill-current" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold font-sans truncate" style={{ color: 'var(--text-primary)' }}>
              Liked Songs
            </h2>
            <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
              {favoriteIds.length > 0
                ? `${favoriteIds.length} saved track${favoriteIds.length === 1 ? '' : 's'} in your collection`
                : 'Tap the heart on any playing track to keep it here'}
            </p>
          </div>
        </div>
        <span
          className="px-2.5 py-0.5 rounded-full text-[11px] font-mono tabular-nums shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {favoriteIds.length}
        </span>
      </div>

      {/* Segmented Category Navigation */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {[
          { id: 'playlists' as LibraryTab, label: 'Playlists', count: cloudPlaylists.length },
          { id: 'liked' as LibraryTab, label: 'Liked Songs', count: favoriteIds.length },
          {
            id: 'recent' as LibraryTab,
            label: 'Recently Played',
            count: recentItems.length > 0 ? recentItems.length : undefined,
          },
        ].map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`library-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors flex items-center gap-1.5 shrink-0"
              style={{
                backgroundColor: isSelected ? 'var(--button-primary-bg)' : 'var(--bg-surface)',
                color: isSelected ? 'var(--button-primary-text)' : 'var(--text-secondary)',
                border: 'var(--border-width) solid var(--border-default)',
              }}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span className="text-[10px] opacity-80 font-mono">{tab.count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB CONTENT: Playlists */}
      {activeTab === 'playlists' && (
        <section className="space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <h2
              className="text-sm font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              Playlists
            </h2>
            <button
              type="button"
              data-testid="library-new-playlist-btn"
              onClick={() => setIsCreateModalOpen(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold theme-btn-primary shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          </div>

          {isLoading ? (
            <div
              className="py-10 flex items-center justify-center gap-2 text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
              <span>Loading playlists...</span>
            </div>
          ) : cloudPlaylists.length === 0 ? (
            <div
              data-testid="library-playlists-empty"
              className="theme-card-soft p-8 text-center max-w-md mx-auto space-y-3"
            >
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <ListMusic className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  No playlists yet
                </h3>
                <p className="text-xs font-editorial-serif mt-1" style={{ color: 'var(--text-secondary)' }}>
                  Create a cloud playlist or import one to start organizing your tracks.
                </p>
              </div>
            </div>
          ) : (
            <div
              data-testid="library-playlists-list"
              className="flex flex-col min-w-0"
            >
              {cloudPlaylists.map((pl) => {
                const canManage = Boolean(
                  currentUser && (pl.userId === currentUser.id || currentUser.globalRole === 'admin'),
                );
                return (
                  <PlaylistRow
                    key={pl.id}
                    playlist={pl}
                    canManage={canManage}
                    isPlayingLoading={quickPlayingPlaylistId === pl.id}
                    isMenuOpen={openMenuPlaylistId === pl.id}
                    onToggleMenu={(id) =>
                      setOpenMenuPlaylistId((curr) => (curr === id ? null : id))
                    }
                    onCloseMenu={() => setOpenMenuPlaylistId(null)}
                    onOpen={(target) => navigate(`/playlist/${target.id}`)}
                    onQuickPlay={(target) => void handleQuickPlayPlaylist(target)}
                    onEdit={handleOpenEditModal}
                    onToggleVisibility={(target) => void handleTogglePlaylistVisibility(target)}
                    onDelete={(target) => setDeletingPlaylist(target)}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB CONTENT: Liked Songs */}
      {activeTab === 'liked' && (
        likedTracks.length > 0 ? (
          <div className="-mx-2 sm:mx-0 min-w-0">
            {likedTracks.map((track) => {
              const isCurrent = activeTrack?.id === track.id || activeTrack?.trackId === track.id;
              const isPlayingThis = isCurrent && playbackState === 'playing';
              const durationText = formatOptionalDuration(track.durationMs);
              return (
                <div
                  key={track.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (isCurrent) togglePlayPause();
                    else void playbackService.playTrack(track, navigate, likedTracks);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isCurrent) togglePlayPause();
                      else void playbackService.playTrack(track, navigate, likedTracks);
                    }
                  }}
                  className="flex items-center justify-between px-4 py-2.5 border-b gap-3 cursor-pointer hover:bg-[var(--bg-elevated)] transition-colors"
                  style={{
                    backgroundColor: isCurrent ? 'var(--bg-active)' : undefined,
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      className="relative w-11 h-11 aspect-square rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                      }}
                    >
                      {track.coverUrl ? (
                        <img
                          src={track.coverUrl}
                          alt={track.title}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                      )}
                      {isCurrent && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">
                          {isPlayingThis ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[14px] font-medium font-sans truncate leading-snug"
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </div>
                      <div className="text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                        {track.artistName || 'Unknown Artist'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <LyricsAvailabilityBadge format={track.lyricsFormat} compact />
                    {durationText && (
                      <span className="text-[11px] font-mono tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {durationText}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid="track-menu-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuTrack(track as PlayableTrack);
                      }}
                      className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
                      style={{ color: 'var(--text-secondary)' }}
                      aria-label={`More actions for ${track.title}`}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="theme-card-soft p-8 text-center max-w-md mx-auto space-y-3">
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto"
              style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              <Heart className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                No liked tracks yet
              </h3>
              <p className="text-xs font-editorial-serif mt-1" style={{ color: 'var(--text-secondary)' }}>
                Tap the heart icon on any playing song to add it to your collection.
              </p>
            </div>
          </div>
        )
      )}

      {/* TAB CONTENT: Recently Played */}
      {activeTab === 'recent' && (
        isRecentLoading && !hasLoadedRecent ? (
          <div
            className="py-10 flex items-center justify-center gap-2 text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
            <span>Loading listening history...</span>
          </div>
        ) : recentItems.length > 0 ? (
          <div
            data-testid="recently-played-list"
            className="-mx-2 sm:mx-0 flex flex-col min-w-0"
          >
            {recentItems.map((item) => {
              const playable = toPlayableHistoryTrack(item);
              const isCurrent =
                (item.trackId && (activeTrack?.trackId === item.trackId || activeTrack?.id === item.trackId)) ||
                (item.canonicalTrackId && activeTrack?.canonicalTrackId === item.canonicalTrackId);
              const isPlayingThis = Boolean(isCurrent && playbackState === 'playing');
              const playedLabel = formatPlayedAt(item.playedAt);
              const durationText = formatOptionalDuration(item.durationMs);

              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`recent-track-row-${item.trackId || item.id}`}
                  onClick={() => {
                    if (isCurrent) togglePlayPause();
                    else void playbackService.playTrack(playable, navigate, recentAsPlayable);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isCurrent) togglePlayPause();
                      else void playbackService.playTrack(playable, navigate, recentAsPlayable);
                    }
                  }}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 border-b cursor-pointer transition-colors hover:bg-[var(--bg-elevated)] min-w-0"
                  style={{
                    backgroundColor: isCurrent ? 'var(--bg-active)' : undefined,
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      className="relative w-11 h-11 aspect-square rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                      }}
                    >
                      {item.coverUrl ? (
                        <img
                          src={item.coverUrl}
                          alt={item.title}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                      )}
                      {isCurrent && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">
                          {isPlayingThis ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[14px] font-medium font-sans truncate leading-snug"
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                      >
                        {item.title}
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                        <span className="truncate">{item.artistName || 'Unknown Artist'}</span>
                        {playedLabel && (
                          <span className="shrink-0 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            · {playedLabel}
                          </span>
                        )}
                        {item.sourceMode === 'twin' && (
                          <span className="shrink-0 text-[11px]" style={{ color: 'var(--jam-indicator)' }}>
                            · Twin
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {durationText && (
                      <span className="text-[11px] font-mono tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {durationText}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid="track-menu-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuTrack(playable);
                      }}
                      className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
                      style={{ color: 'var(--text-secondary)' }}
                      aria-label={`More actions for ${item.title}`}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            data-testid="recently-played-empty"
            className="theme-card-soft p-8 text-center max-w-md mx-auto space-y-3"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Clock className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                No recently played tracks yet
              </h3>
              <p className="text-xs font-editorial-serif mt-1" style={{ color: 'var(--text-secondary)' }}>
                Tracks you play in Personal Listening or Twin sessions will appear here automatically.
              </p>
            </div>
          </div>
        )
      )}

      {/* Create Playlist Modal */}
      <Modal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        title="Create Cloud Playlist"
        size="md"
      >
        <form onSubmit={handleCreatePlaylist} className="space-y-4">
          <div>
            <label className="text-xs font-semibold block mb-1.5" style={{ color: 'var(--text-primary)' }}>
              Playlist Name
            </label>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. Late Night Vibes"
              className="w-full h-10 px-3 rounded-xl text-sm theme-input"
              required
            />
          </div>

          <div>
            <label className="text-xs font-semibold block mb-1.5" style={{ color: 'var(--text-primary)' }}>
              Description (optional)
            </label>
            <textarea
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="Nocturnal synth and warm keys..."
              rows={3}
              className="w-full p-3 rounded-xl text-xs theme-input resize-none"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id="isPublic"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="rounded w-4 h-4"
            />
            <label
              htmlFor="isPublic"
              className="text-xs cursor-pointer select-none"
              style={{ color: 'var(--text-primary)' }}
            >
              Make playlist public
            </label>
          </div>

          <div
            className="flex items-center justify-end gap-2.5 pt-3 border-t"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <button
              type="button"
              onClick={() => setIsCreateModalOpen(false)}
              className="px-4 py-2 rounded-full text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: 'var(--border-width) solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !newTitle.trim()}
              className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-50"
            >
              {isSubmitting ? 'Creating...' : 'Create Playlist'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Playlist Modal */}
      <Modal
        isOpen={Boolean(editingPlaylist)}
        onClose={() => setEditingPlaylist(null)}
        title="Edit Playlist"
        size="md"
      >
        <form onSubmit={handleSaveEditPlaylist} className="space-y-4">
          <div>
            <label className="text-xs font-semibold block mb-1.5" style={{ color: 'var(--text-primary)' }}>
              Playlist Name
            </label>
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full h-10 px-3 rounded-xl text-sm theme-input"
              required
            />
          </div>

          <div>
            <label className="text-xs font-semibold block mb-1.5" style={{ color: 'var(--text-primary)' }}>
              Description (optional)
            </label>
            <textarea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              rows={3}
              className="w-full p-3 rounded-xl text-xs theme-input resize-none"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              id="editIsPublic"
              checked={editIsPublic}
              onChange={(e) => setEditIsPublic(e.target.checked)}
              className="rounded w-4 h-4"
            />
            <label
              htmlFor="editIsPublic"
              className="text-xs cursor-pointer select-none"
              style={{ color: 'var(--text-primary)' }}
            >
              Make playlist public
            </label>
          </div>

          <div
            className="flex items-center justify-end gap-2.5 pt-3 border-t"
            style={{ borderColor: 'var(--border-default)' }}
          >
            <button
              type="button"
              onClick={() => setEditingPlaylist(null)}
              className="px-4 py-2 rounded-full text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: 'var(--border-width) solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingEdit || !editTitle.trim()}
              className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-50"
            >
              {isSavingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Playlist Confirmation Modal */}
      <Modal
        isOpen={Boolean(deletingPlaylist)}
        onClose={() => setDeletingPlaylist(null)}
        title="Delete Playlist?"
        description={
          deletingPlaylist
            ? `Permanently delete "${deletingPlaylist.title}"? Tracks remain in the catalog.`
            : undefined
        }
        size="sm"
      >
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setDeletingPlaylist(null)}
            className="px-4 py-2 rounded-full text-xs font-semibold"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: 'var(--border-width) solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isDeleting}
            onClick={() => void handleConfirmDeletePlaylist()}
            className="px-4 py-2 rounded-full text-xs font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--danger)', color: '#FFFFFF' }}
          >
            {isDeleting ? 'Deleting...' : 'Delete'}
          </button>
        </div>
      </Modal>

      <M3uImportModal
        isOpen={isM3uModalOpen}
        onClose={() => setIsM3uModalOpen(false)}
        onImported={() => void loadPlaylists()}
      />

      <TrackActionSheet
        track={menuTrack}
        onClose={() => setMenuTrack(null)}
      />
    </div>
  );
};

export default LibraryPage;
