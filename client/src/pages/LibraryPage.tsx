/**
 * Library Page
 * Clean theme-aware saved-music layout with Liked Songs banner,
 * Cloud Playlists, and Recently Played tabs.
 */

import { useState, useEffect, FC } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ListMusic,
  Plus,
  Heart,
  Clock,
  Loader2,
  Lock,
  Globe,
  Music2,
  Play,
  Pause,
  FileUp,
} from 'lucide-react';
import { playlistsApi } from '../api/playlists.api';
import { catalogApi } from '../api/catalog.api';
import { PlaylistDto, TrackDto } from '../types/api.types';
import { useFavoritesStore } from '../stores/favorites.store';
import { usePlayerStore } from '../stores/player.store';
import { playbackService } from '../services/playback.service';
import { useAudioPlayer } from '../hooks/use-audio-player';
import { Modal } from '../components/common/Modal';
import { M3uImportModal } from '../components/playlists/M3uImportModal';
import { useUiStore } from '../stores/ui.store';
import { LyricsAvailabilityBadge } from '../components/common/LyricsAvailabilityBadge';

type LibraryTab = 'playlists' | 'liked' | 'recent';

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '03:30';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
}

export const LibraryPage: FC = () => {
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const favoriteIds = useFavoritesStore((s) => s.favoriteIds);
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

  return (
    <div className="space-y-6 animate-in fade-in duration-200 min-w-0 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
        <div>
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

        <div className="flex items-center gap-2 self-start sm:self-auto">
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
          <button
            type="button"
            onClick={() => setIsCreateModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Playlist</span>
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
        className="rounded-[20px] p-5 sm:p-6 flex items-center justify-between gap-4 cursor-pointer transition-transform hover:-translate-y-0.5"
        style={{
          background: 'var(--gradient-dusty-rose)',
          border: 'var(--border-width) solid var(--border-strong)',
          boxShadow: 'var(--card-shadow)',
        }}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-black/15 border border-white/30 flex items-center justify-center text-white shrink-0">
            <Heart className="w-5 h-5 fill-current" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold font-editorial-display text-white truncate">
              Liked Songs
            </h2>
            <p className="text-xs text-white/85 font-editorial-serif truncate">
              {favoriteIds.length > 0
                ? `${favoriteIds.length} saved track${favoriteIds.length === 1 ? '' : 's'} in your collection`
                : 'Tap the heart on any playing track to keep it here'}
            </p>
          </div>
        </div>
        <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-white/20 text-white border border-white/30 shrink-0">
          {favoriteIds.length}
        </span>
      </div>

      {/* Segmented Category Navigation */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {[
          { id: 'playlists' as LibraryTab, label: 'Playlists', count: cloudPlaylists.length },
          { id: 'liked' as LibraryTab, label: 'Liked Songs', count: favoriteIds.length },
          { id: 'recent' as LibraryTab, label: 'Recently Played' },
        ].map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors flex items-center gap-1.5"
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setIsCreateModalOpen(true)}
              className="p-4 rounded-[18px] border border-dashed flex flex-col items-center justify-center gap-2 text-center group transition-colors min-h-[118px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div
                className="w-9 h-9 rounded-full flex items-center justify-center"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Plus className="w-4 h-4" />
              </div>
              <div>
                <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                  Create Cloud Playlist
                </span>
                <span className="text-[11px] mt-0.5 block" style={{ color: 'var(--text-muted)' }}>
                  Sync across rooms and devices
                </span>
              </div>
            </button>

            {isLoading ? (
              <div className="col-span-full py-12 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
                <span>Loading playlists...</span>
              </div>
            ) : (
              cloudPlaylists.map((pl) => (
                <Link
                  key={pl.id}
                  to={`/playlist/${pl.id}`}
                  className="theme-card-soft p-4 flex flex-col justify-between gap-3 group transition-transform hover:-translate-y-0.5 min-h-[118px]"
                >
                  <div className="flex items-start justify-between">
                    <div
                      className="w-11 h-11 rounded-xl overflow-hidden flex items-center justify-center border"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--accent)',
                      }}
                    >
                      {pl.coverUrl ? (
                        <img
                          src={pl.coverUrl}
                          alt={pl.title}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ListMusic className="w-5 h-5" />
                      )}
                    </div>
                    <span
                      className="flex items-center gap-1 text-[10px] font-mono"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {pl.isPublic ? (
                        <>
                          <Globe className="w-3 h-3" style={{ color: 'var(--jam-indicator)' }} />
                          <span>Public</span>
                        </>
                      ) : (
                        <>
                          <Lock className="w-3 h-3" style={{ color: 'var(--accent)' }} />
                          <span>Private</span>
                        </>
                      )}
                    </span>
                  </div>

                  <div className="min-w-0">
                    <h3
                      className="text-sm font-semibold truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {pl.title}
                    </h3>
                    <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                      {pl.items?.length || 0} tracks • {new Date(pl.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </Link>
              ))
            )}
          </div>
        </section>
      )}

      {/* TAB CONTENT: Liked Songs */}
      {activeTab === 'liked' && (
        likedTracks.length > 0 ? (
          <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
            {likedTracks.map((track) => {
              const isCurrent = activeTrack?.id === track.id || activeTrack?.trackId === track.id;
              const isPlayingThis = isCurrent && playbackState === 'playing';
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
                  className="flex items-center justify-between py-2.5 px-2 rounded-xl gap-3 cursor-pointer"
                  style={{
                    backgroundColor: isCurrent ? 'var(--bg-active)' : 'transparent',
                    borderColor: 'var(--border-default)',
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      className="relative w-11 h-11 aspect-square rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-default)',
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
                        className="text-sm font-semibold truncate"
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </div>
                      <div className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                        {track.artistName || 'Unknown Artist'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <LyricsAvailabilityBadge format={track.lyricsFormat} compact />
                    <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      {formatDuration(track.durationMs)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void playbackService.addToQueue(track);
                      }}
                      className="p-2 rounded-full"
                      style={{ color: 'var(--text-secondary)' }}
                      aria-label={`Add ${track.title} to queue`}
                    >
                      <Plus className="w-4 h-4" />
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
        <div className="theme-card-soft p-8 text-center max-w-md mx-auto space-y-3">
          <div
            className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <Clock className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Recently played will appear here
            </h3>
            <p className="text-xs font-editorial-serif mt-1" style={{ color: 'var(--text-secondary)' }}>
              Listen to songs across Twin sessions and discover tracks to populate your history.
            </p>
          </div>
        </div>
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

      <M3uImportModal
        isOpen={isM3uModalOpen}
        onClose={() => setIsM3uModalOpen(false)}
        onImported={() => void loadPlaylists()}
      />
    </div>
  );
};

export default LibraryPage;
