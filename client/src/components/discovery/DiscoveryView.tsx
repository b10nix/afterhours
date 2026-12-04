import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Disc3,
  ExternalLink,
  Loader2,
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
import { OverlayPortal } from '../common/OverlayPortal';
import { TrackActionSheet } from '../common/TrackActionSheet';
import { TrackRow } from '../common/TrackRow';

function formatDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return '';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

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
    } catch (err: any) {
      if (selectionIntent !== null && !playbackService.isSelectionIntentCurrent(selectionIntent)) {
        return;
      }
      setUnavailableIds((prev) => ({ ...prev, [song.id]: true }));
      addToast({
        type: 'error',
        message:
          err?.message ||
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
  };

  return (
    <div
      data-testid="discovery-view"
      className="space-y-8 pb-8 min-w-0"
    >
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

      {/* A. Trending Songs */}
      <section data-testid="discovery-trending-songs" className="space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              className="text-lg sm:text-xl font-bold font-editorial-display tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              {view.songsSource === 'lastfm' ? 'Trending Songs' : 'Featured Songs'}
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {view.songsSource === 'lastfm'
                ? 'Chart tracks via Last.fm'
                : 'Selected by Afterhours'}
            </p>
          </div>
        </div>

        {view.trendingSongs.length === 0 ? (
          <div
            data-testid="discovery-songs-empty"
            className="theme-card-soft p-6 text-center space-y-1.5"
          >
            <Music2 className="w-6 h-6 mx-auto" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
              No trending songs configured yet
            </p>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              An administrator can publish Trending Songs from Admin Discovery.
            </p>
          </div>
        ) : (
          <div>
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
              const durationText = formatDuration(song.durationMs);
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

      {/* B. Trending Albums */}
      <section data-testid="discovery-trending-albums" className="space-y-3 min-w-0">
        <div>
          <h2
            className="text-lg sm:text-xl font-bold font-editorial-display tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            {view.albumsSource === 'lastfm_tags' ? 'Trending Albums' : 'Featured Albums'}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {view.albumsSource === 'lastfm_tags'
              ? 'Popular albums across configured Last.fm tags'
              : 'Selected by Afterhours'}
          </p>
        </div>

        {view.trendingAlbums.length === 0 ? (
          <div
            data-testid="discovery-albums-empty"
            className="theme-card-soft p-6 text-center space-y-1.5"
          >
            <Disc3 className="w-6 h-6 mx-auto" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
              No trending albums configured yet
            </p>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              An administrator can configure Trending Albums from Admin Discovery.
            </p>
          </div>
        ) : (
          <div
            className={
              isPreviewMobile
                ? 'grid grid-cols-2 gap-3'
                : 'grid grid-cols-2 sm:grid-cols-4 gap-3'
            }
          >
            {view.trendingAlbums.map((album) => (
              <div
                key={album.id}
                data-testid="discovery-album-card"
                onClick={() => void handleOpenAlbum(album)}
                className="group theme-card-soft p-3 transition-transform hover:-translate-y-0.5 flex flex-col gap-2.5 cursor-pointer"
              >
                <div
                  className="aspect-square w-full rounded-xl overflow-hidden flex items-center justify-center relative"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-default)',
                  }}
                >
                  {album.artworkUrl ? (
                    <img
                      src={album.artworkUrl}
                      alt={album.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <Disc3 className="w-9 h-9" style={{ color: 'var(--accent)' }} />
                  )}
                  <span
                    className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono"
                    style={{
                      backgroundColor: 'var(--bg-overlay)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    #{album.rank}
                  </span>
                </div>

                <div className="min-w-0 space-y-0.5">
                  <h4
                    className="text-xs sm:text-sm font-semibold truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {album.title}
                  </h4>
                  <p className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                    {album.artistName}
                  </p>
                  <div className="flex items-center justify-between gap-1 pt-0.5">
                    <span
                      className="text-[10px] truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {album.tagLabel
                        ? album.tagLabel
                        : album.isPlayable
                          ? `${album.playableTrackCount} playable`
                          : 'Tracklist view'}
                    </span>
                    {album.lastfmUrl && (
                      <a
                        href={album.lastfmUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        style={{ color: 'var(--text-muted)' }}
                        title="View on Last.fm"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Last.fm Attribution */}
      {view.attribution.usesLastFm && (
        <footer
          data-testid="discovery-lastfm-attribution"
          className="pt-3 border-t flex items-center justify-between gap-2 text-xs"
          style={{
            borderColor: 'var(--border-default)',
            color: 'var(--text-muted)',
          }}
        >
          <span>{view.attribution.text || 'Data provided by Last.fm'}</span>
          <a
            href={view.attribution.url || 'https://www.last.fm'}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 underline"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>Last.fm</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </footer>
      )}

      {/* Album Tracklist Modal */}
      {selectedAlbum && (
        <OverlayPortal isOpen={Boolean(selectedAlbum)} onClose={() => setSelectedAlbum(null)}>
          <div
            className="w-full h-full flex items-center justify-center p-4"
            style={{ backgroundColor: 'var(--bg-overlay)' }}
            onClick={() => setSelectedAlbum(null)}
          >
            <div
              data-testid="discovery-album-modal"
              onClick={(e) => e.stopPropagation()}
              className="theme-card w-full max-w-lg max-h-[85dvh] flex flex-col gap-4 p-5 overflow-y-auto"
              style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))' }}
            >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3
                  className="text-lg font-bold font-editorial-display truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {selectedAlbum.title}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {selectedAlbum.artistName}
                  {selectedAlbum.tagLabel ? ` · ${selectedAlbum.tagLabel}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAlbum(null)}
                className="p-1.5 rounded-full hover:bg-[var(--bg-active)]"
                style={{ color: 'var(--text-muted)' }}
                aria-label="Close album tracklist"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isLoadingAlbum ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading tracklist...</span>
              </div>
            ) : albumTracks.length === 0 ? (
              <div className="py-6 text-center space-y-2">
                <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No playable catalog tracks linked to this album yet
                </p>
                {selectedAlbum.lastfmUrl && (
                  <a
                    href={selectedAlbum.lastfmUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    <span>View album on Last.fm</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePlayAlbum()}
                    className="theme-btn-primary px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Play Album</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleQueueAlbum()}
                    className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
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

                <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {albumTracks.map((t, idx) => (
                    <div
                      key={t.id}
                      onClick={() =>
                        !view.isPreview &&
                        void playbackService.playTrack(t, navigate, albumTracks)
                      }
                      className="flex items-center justify-between gap-2 py-2 px-1.5 rounded-lg hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-4 text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            {t.title}
                          </p>
                          <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                            {t.artistName || t.artist?.name || selectedAlbum.artistName}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!view.isPreview) void playbackService.addToQueue(t);
                        }}
                        className="p-1.5 rounded-full hover:bg-[var(--bg-active)]"
                        style={{ color: 'var(--text-secondary)' }}
                        title="Add to queue"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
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
            : null
        }
        onClose={() => setMenuSong(null)}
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
