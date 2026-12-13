import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Disc3,
  Loader2,
  MoreHorizontal,
  Music2,
  Play,
  Plus,
  X,
} from 'lucide-react';
import {
  discoveryApi,
  DiscoveryAlbumDto,
  DiscoverySongDto,
  DiscoveryViewDto,
} from '../../api/discovery.api';
import { useAudioPlayer } from '../../hooks/use-audio-player';
import { playbackService, PlayableTrack } from '../../services/playback.service';
import { usePlayerStore } from '../../stores/player.store';
import { useUiStore } from '../../stores/ui.store';
import type { TrackDto } from '../../types/api.types';
import { formatOptionalDuration } from '../../utils/title-cleaner';
import { OverlayPortal } from '../common/OverlayPortal';
import { TrackActionSheet } from '../common/TrackActionSheet';
import { TrackRow } from '../common/TrackRow';

function formatListeners(count?: number | null): string | null {
  if (!count || count <= 0) return null;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M listeners`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}K listeners`;
  return `${count} listeners`;
}

interface DiscoveryViewProps {
  view: DiscoveryViewDto;
  isPreviewMobile?: boolean;
}

export const DiscoveryView: React.FC<DiscoveryViewProps> = ({
  view,
  isPreviewMobile = false,
}) => {
  const navigate = useNavigate();
  const activeTrack = usePlayerStore((s) => s.currentTrack);
  const { playbackState } = useAudioPlayer();
  const { addToast } = useUiStore();

  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [unavailableIds, setUnavailableIds] = useState<Record<string, boolean>>({});
  const [selectedAlbum, setSelectedAlbum] = useState<DiscoveryAlbumDto | null>(null);
  const [albumTracks, setAlbumTracks] = useState<TrackDto[]>([]);
  const [isLoadingAlbum, setIsLoadingAlbum] = useState(false);
  const [menuSong, setMenuSong] = useState<DiscoverySongDto | null>(null);
  const [menuAlbumTrack, setMenuAlbumTrack] = useState<TrackDto | null>(null);

  const handleSongAction = async (
    song: DiscoverySongDto,
    mode: 'play' | 'next' | 'queue',
  ) => {
    if (view.isPreview) {
      addToast({ type: 'info', message: `Preview action: ${mode} "${song.title}"` });
      return;
    }

    if (!song.isPlayable || unavailableIds[song.id]) {
      addToast({ type: 'info', message: `"${song.title}" is currently unavailable.` });
      return;
    }

    const selectionIntent = mode === 'play' ? playbackService.beginSelectionIntent() : null;
    setResolvingId(song.id);
    try {
      const resolvedTrack = await discoveryApi.resolveTrack({
        trackId: song.trackId,
        artistName: song.artistName,
        trackName: song.title,
      });

      if (mode === 'play') {
        if (selectionIntent !== null && !playbackService.isSelectionIntentCurrent(selectionIntent)) {
          return;
        }
        const isCurrent =
          activeTrack &&
          (activeTrack.id === resolvedTrack.id ||
            activeTrack.trackId === resolvedTrack.id);
        if (isCurrent) {
          playbackService.togglePlayPause();
        } else {
          await playbackService.playTrack(resolvedTrack, navigate);
        }
      } else {
        await playbackService.addToQueue(resolvedTrack, undefined, {
          position: mode === 'next' ? 'next' : 'end',
        });
      }
    } catch (err: unknown) {
      if (selectionIntent !== null && !playbackService.isSelectionIntentCurrent(selectionIntent)) {
        return;
      }
      setUnavailableIds((prev) => ({ ...prev, [song.id]: true }));
      addToast({
        type: 'error',
        message:
          (err instanceof Error && err.message) ||
          `No reliable playable recording found for "${song.title}".`,
      });
    } finally {
      if (selectionIntent === null || playbackService.isSelectionIntentCurrent(selectionIntent)) {
        setResolvingId(null);
      }
    }
  };

  const handleOpenAlbum = async (album: DiscoveryAlbumDto) => {
    setSelectedAlbum(album);
    setAlbumTracks([]);
    setIsLoadingAlbum(true);
    try {
      const res = await discoveryApi.getAlbumTracklist({
        customAlbumId: album.source === 'custom' ? album.id : undefined,
        albumTitle: album.title,
        artistName: album.artistName,
      });
      setAlbumTracks(res.tracks || []);
    } catch {
      setAlbumTracks([]);
    } finally {
      setIsLoadingAlbum(false);
    }
  };

  const handlePlayAlbum = async () => {
    if (view.isPreview) {
      addToast({ type: 'info', message: `Preview: Play "${selectedAlbum?.title}"` });
      return;
    }
    if (albumTracks.length === 0) return;
    await playbackService.playTrack(albumTracks[0], navigate, albumTracks);
  };

  const handleQueueAlbum = async () => {
    if (view.isPreview) {
      addToast({ type: 'info', message: `Preview: Queue "${selectedAlbum?.title}"` });
      return;
    }
    for (const track of albumTracks) {
      await playbackService.addToQueue(track);
    }
    addToast({ type: 'success', message: `Queued ${albumTracks.length} tracks.` });
  };

  return (
    <div data-testid="discovery-view" className="space-y-7 pb-8 min-w-0">
      {view.warnings.length > 0 && (
        <div
          className="rounded-xl p-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          {view.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}

      {/* A. Featured Songs (Compact Horizontal Editorial List) */}
      <section data-testid="discovery-trending-songs" className="space-y-2.5 min-w-0">
        <div className="flex items-baseline justify-between gap-2 px-0.5">
          <h2
            className="text-base sm:text-lg font-sans font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Featured Songs
          </h2>
          {view.trendingSongs.length > 0 && (
            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {view.trendingSongs.length}
            </span>
          )}
        </div>

        {view.trendingSongs.length === 0 ? (
          <div
            data-testid="discovery-songs-empty"
            className="py-6 text-center space-y-1.5"
          >
            <Music2 className="w-5 h-5 mx-auto" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
              No featured songs published
            </p>
          </div>
        ) : (
          <div className="-mx-2 sm:mx-0 min-w-0">
            {view.trendingSongs.map((song) => {
              const isUnavailable = !song.isPlayable || Boolean(unavailableIds[song.id]);
              const isResolving = resolvingId === song.id;
              const isCurrent =
                Boolean(song.trackId) &&
                Boolean(activeTrack) &&
                (activeTrack?.id === song.trackId ||
                  activeTrack?.trackId === song.trackId);
              const isPlayingCurrent = isCurrent && playbackState === 'playing';
              const listenersText = formatListeners(song.listeners);
              const durationText = formatOptionalDuration(song.durationMs);
              const subtitle = [song.description, listenersText].filter(Boolean).join(' · ') || null;

              return (
                <TrackRow
                  key={song.id}
                  id={song.trackId || song.id}
                  title={song.title}
                  artist={song.artistName}
                  subtitle={subtitle}
                  artworkUrl={song.artworkUrl}
                  durationText={durationText}
                  isCurrent={isCurrent}
                  isPlaying={isPlayingCurrent}
                  isLoading={isResolving}
                  isUnavailable={isUnavailable}
                  rank={song.rank}
                  onPlay={() => void handleSongAction(song, 'play')}
                  onOpenMenu={() => setMenuSong(song)}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* B. Featured Albums */}
      <section data-testid="discovery-trending-albums" className="space-y-2.5 min-w-0">
        <div className="flex items-baseline justify-between gap-2 px-0.5">
          <h2
            className="text-base sm:text-lg font-sans font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            Featured Albums
          </h2>
          {view.trendingAlbums.length > 0 && (
            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {view.trendingAlbums.length}
            </span>
          )}
        </div>

        {view.trendingAlbums.length === 0 ? (
          <div
            data-testid="discovery-albums-empty"
            className="theme-card-soft p-5 text-center space-y-1.5"
          >
            <Disc3 className="w-5 h-5 mx-auto" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
              No featured albums published
            </p>
          </div>
        ) : (
          <div
            className={
              isPreviewMobile
                ? 'grid grid-cols-2 gap-3 min-w-0'
                : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 min-w-0'
            }
          >
            {view.trendingAlbums.map((album) => (
              <button
                key={album.id}
                type="button"
                data-testid="discovery-album-card"
                onClick={() => void handleOpenAlbum(album)}
                className={`group flex flex-col gap-2 text-left min-w-0 w-full cursor-pointer ${
                  !album.isPlayable ? 'opacity-75' : ''
                }`}
              >
                <div
                  className="aspect-square w-full rounded-xl overflow-hidden flex items-center justify-center relative shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {album.artworkUrl ? (
                    <img
                      src={album.artworkUrl}
                      alt={album.title}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <Disc3 className="w-8 h-8" style={{ color: 'var(--accent)' }} />
                  )}
                  <span
                    className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono"
                    style={{
                      backgroundColor: 'var(--bg-overlay)',
                      color: '#FFFFFF',
                    }}
                  >
                    #{album.rank}
                  </span>
                </div>

                <div className="min-w-0 w-full space-y-0.5">
                  <h4
                    className="text-sm font-medium font-sans truncate leading-snug"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {album.title}
                  </h4>
                  <p
                    className="text-xs truncate leading-snug"
                    style={{ color: album.isPlayable ? 'var(--text-secondary)' : 'var(--danger)' }}
                  >
                    {album.artistName} ·{' '}
                    {album.isPlayable
                      ? `${album.playableTrackCount} ${album.playableTrackCount === 1 ? 'track' : 'tracks'}`
                      : 'No playable tracks'}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Album Detail Sheet / Modal */}
      {selectedAlbum && (
        <OverlayPortal isOpen={Boolean(selectedAlbum)} onClose={() => setSelectedAlbum(null)}>
          <div
            className="w-full h-full flex items-end sm:items-center justify-center p-0 sm:p-4"
            style={{ backgroundColor: 'var(--bg-overlay)' }}
            onClick={() => setSelectedAlbum(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="discovery-album-sheet-title"
              data-testid="discovery-album-modal"
              onClick={(e) => e.stopPropagation()}
              className="theme-card w-full sm:max-w-lg max-h-[88dvh] rounded-t-[24px] sm:rounded-[24px] flex flex-col gap-4 p-4 sm:p-5 overflow-y-auto overflow-x-hidden min-w-0"
              style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))' }}
            >
              <div className="flex items-start justify-between gap-3 min-w-0">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div
                    className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-default)',
                    }}
                  >
                    {selectedAlbum.artworkUrl ? (
                      <img
                        src={selectedAlbum.artworkUrl}
                        alt={selectedAlbum.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Disc3 className="w-7 h-7" style={{ color: 'var(--accent)' }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <h3
                      id="discovery-album-sheet-title"
                      className="text-base sm:text-lg font-sans font-bold leading-snug break-words"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {selectedAlbum.title}
                    </h3>
                    <p
                      className="text-xs sm:text-sm break-words"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {selectedAlbum.artistName}
                    </p>
                    <p
                      className="text-[11px] tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {selectedAlbum.playableTrackCount} playable of {selectedAlbum.trackCount}{' '}
                      {selectedAlbum.trackCount === 1 ? 'track' : 'tracks'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedAlbum(null)}
                  className="min-w-[44px] min-h-[44px] -mr-1.5 -mt-1.5 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)] shrink-0"
                  style={{ color: 'var(--text-secondary)' }}
                  aria-label="Close album tracklist"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {selectedAlbum.description && (
                <p
                  className="text-xs leading-relaxed break-words"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {selectedAlbum.description}
                </p>
              )}

              {isLoadingAlbum ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading tracklist...</span>
                </div>
              ) : albumTracks.length === 0 ? (
                <div className="py-6 text-center space-y-1.5">
                  <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
                    No playable catalog tracks linked to this album yet
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="discovery-album-play-btn"
                      onClick={() => void handlePlayAlbum()}
                      className="theme-btn-primary min-h-[44px] px-5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Play Album</span>
                    </button>
                    <button
                      type="button"
                      data-testid="discovery-album-queue-btn"
                      onClick={() => void handleQueueAlbum()}
                      className="min-h-[44px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add All to Queue</span>
                    </button>
                  </div>

                  <div className="min-w-0">
                    {albumTracks.map((t, idx) => {
                      const durationText = formatOptionalDuration(t.durationMs);
                      return (
                        <div
                          key={t.id}
                          data-testid={`discovery-album-track-${idx}`}
                          onClick={() =>
                            !view.isPreview &&
                            void playbackService.playTrack(t, navigate, albumTracks)
                          }
                          className="flex items-center justify-between gap-2 py-2.5 px-2 border-b hover:bg-[var(--bg-elevated)] cursor-pointer min-w-0 transition-colors"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span
                              className="w-5 text-xs font-mono text-right shrink-0 tabular-nums"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {idx + 1}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p
                                className="text-[14px] font-medium font-sans truncate leading-snug"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {t.title}
                              </p>
                              <p className="text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                                {t.artistName || t.artist?.name || selectedAlbum.artistName}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {durationText && (
                              <span
                                className="text-[11px] font-mono tabular-nums shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {durationText}
                              </span>
                            )}
                            <button
                              type="button"
                              data-testid="track-menu-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMenuAlbumTrack(t);
                              }}
                              className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
                              style={{ color: 'var(--text-secondary)' }}
                              title="Track options"
                              aria-label={`More actions for ${t.title}`}
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </OverlayPortal>
      )}

      <TrackActionSheet
        track={
          menuSong
            ? ({
                id: menuSong.trackId || menuSong.id,
                title: menuSong.title,
                artistName: menuSong.artistName,
                artworkUrl: menuSong.artworkUrl || undefined,
                durationMs: menuSong.durationMs || undefined,
                isPlayable: menuSong.isPlayable,
              } as PlayableTrack)
            : menuAlbumTrack
              ? (menuAlbumTrack as PlayableTrack)
              : null
        }
        onClose={() => {
          setMenuSong(null);
          setMenuAlbumTrack(null);
        }}
        onResolveCanonicalTrack={
          menuSong
            ? async () => {
                const resolved = await discoveryApi.resolveTrack({
                  trackId: menuSong.trackId,
                  artistName: menuSong.artistName,
                  trackName: menuSong.title,
                });
                return resolved as PlayableTrack;
              }
            : undefined
        }
      />
    </div>
  );
};
