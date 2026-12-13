import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  Play,
  Pause,
  Shuffle,
  ArrowLeft,
  Clock,
  MoreHorizontal,
  AlertTriangle,
} from 'lucide-react';
import { catalogApi, type FullTrackResolutionStatus } from '../api/catalog.api';
import {
  playbackService,
  toPlayableTrackFromCatalog,
} from '../services/playback.service';
import { isPreviewOnlyClientTrack } from '../utils/search-relevance';
import { AlbumDto, TrackDto } from '../types/api.types';
import { usePlayerStore } from '../stores/player.store';
import { useUiStore } from '../stores/ui.store';
import { Button } from '../components/common/Button';
import { CatalogArtwork } from '../components/common/CatalogArtwork';
import { TrackActionSheet } from '../components/common/TrackActionSheet';

import { formatOptionalDuration } from '../utils/title-cleaner';

function formatAlbumType(albumType?: string | null): string | null {
  if (!albumType || albumType === 'unknown') return null;
  if (albumType === 'ep') return 'EP';
  return albumType.charAt(0).toUpperCase() + albumType.slice(1);
}

export interface AlbumPageProps {
  initialAlbum?: AlbumDto | null;
  initialLoading?: boolean;
  initialError?: string | null;
}

export const AlbumPage: React.FC<AlbumPageProps> = ({
  initialAlbum = null,
  initialLoading,
  initialError = null,
}) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const activeTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const [menuTrack, setMenuTrack] = useState<TrackDto | null>(null);

  const [album, setAlbum] = useState<AlbumDto | null>(initialAlbum);
  const [isLoading, setIsLoading] = useState(
    initialLoading !== undefined ? initialLoading : !initialAlbum && !initialError,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!id) return;
    let isMounted = true;
    setIsLoading(true);
    setError(null);

    catalogApi
      .getAlbum(id)
      .then((data) => {
        if (isMounted) setAlbum(data);
      })
      .catch((err) => {
        if (isMounted) setError(err?.message || 'Failed to load album details');
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [id, reloadTick]);

  const orderedTracks = useMemo(() => {
    const raw = (album?.tracks || []).filter((t) => !isPreviewOnlyClientTrack(t));
    return [...raw].sort((a, b) => {
      const discDiff = (a.discNumber ?? 1) - (b.discNumber ?? 1);
      if (discDiff !== 0) return discDiff;
      const posA = a.trackPosition ?? a.trackNumber ?? 0;
      const posB = b.trackPosition ?? b.trackNumber ?? 0;
      return posA - posB;
    });
  }, [album]);

  const discCount = useMemo(() => {
    return orderedTracks.reduce((max, t) => Math.max(max, t.discNumber ?? 1), 1);
  }, [orderedTracks]);

  const [resolvingTrackIds, setResolvingTrackIds] = useState<Record<string, boolean>>({});
  const [resolvedTrackMap, setResolvedTrackMap] = useState<
    Record<
      string,
      Partial<TrackDto> & { resolutionStatus?: FullTrackResolutionStatus; resolutionReason?: string }
    >
  >({});

  const getEffectiveTrack = (track: TrackDto): TrackDto & { resolutionStatus?: FullTrackResolutionStatus; resolutionReason?: string } => {
    const key = track.canonicalTrackId || track.id;
    const override = resolvedTrackMap[key];
    return override ? { ...track, ...override } : track;
  };

  const formatResolutionBadge = (
    track: TrackDto & { resolutionStatus?: string },
    isResolving: boolean,
  ): string | null => {
    if (isResolving) return 'Finding full version...';
    if (track.isPlayable !== false) return null;
    switch (track.resolutionStatus) {
      case 'unavailable':
        return 'Unavailable';
      case 'temporarily_unavailable':
        return 'Temporarily unavailable';
      case 'provider_restricted':
        return 'Provider restricted';
      case 'provider_disabled':
        return 'Provider disabled';
      case 'preview_only':
        return 'Preview only';
      case 'metadata_only':
        return 'Metadata only';
      default:
        return track.isPreviewOnly ? 'Preview only' : 'Metadata only';
    }
  };

  const handlePlayTrack = async (rawTrack: TrackDto) => {
    const selectionIntent = playbackService.beginSelectionIntent();
    const track = getEffectiveTrack(rawTrack);
    const key = track.canonicalTrackId || track.id;
    let playable = toPlayableTrackFromCatalog(track);

    if (playable.isPlayable === false && playable.canonicalTrackId) {
      setResolvingTrackIds((prev) => ({ ...prev, [key]: true }));
      try {
        playable = await playbackService.resolveCatalogTrackForPlayback(playable);
        setResolvedTrackMap((prev) => ({
          ...prev,
          [key]: {
            id: playable.id,
            provider: playable.provider ?? track.provider,
            externalId: playable.externalId ?? track.externalId,
            preferredTrackId: playable.preferredTrackId,
            preferredProvider: playable.preferredProvider,
            preferredExternalId: playable.preferredExternalId,
            isPlayable: playable.isPlayable,
            isPreviewOnly: playable.isPreviewOnly,
            resolutionStatus: playable.resolutionStatus,
            resolutionReason: playable.resolutionReason,
          },
        }));
      } finally {
        setResolvingTrackIds((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }

    if (!playbackService.isSelectionIntentCurrent(selectionIntent)) {
      return;
    }

    if (playable.isPlayable === false) {
      addToast({
        type: 'info',
        message: playable.resolutionReason || 'No full-track stream is available for this track yet.',
      });
      return;
    }

    const queueCtx = orderedTracks
      .map((t) => toPlayableTrackFromCatalog(getEffectiveTrack(t)))
      .filter((t) => t.isPlayable !== false);
    await playbackService.playTrack(playable, navigate, queueCtx);
  };

  const handlePlayAlbum = async () => {
    await playbackService.playTrackCollection(
      orderedTracks.map(getEffectiveTrack),
      navigate,
      { shuffle: false },
    );
  };

  const handleShuffleAlbum = async () => {
    await playbackService.playTrackCollection(
      orderedTracks.map(getEffectiveTrack),
      navigate,
      { shuffle: true },
    );
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse p-2" data-testid="album-loading">
        <div
          className="h-56 rounded-2xl"
          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
        />
        <div
          className="h-64 rounded-2xl"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)' }}
        />
      </div>
    );
  }

  if (error || !album) {
    return (
      <div className="p-8 text-center space-y-4 theme-card-soft max-w-md mx-auto" data-testid="album-error">
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {error || 'Album not found'}
        </p>
        <div className="flex items-center justify-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => navigate(-1)}>
            Go Back
          </Button>
          <Button variant="primary" size="sm" onClick={() => setReloadTick((t) => t + 1)}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const totalDurationMs = orderedTracks.reduce((acc, t) => acc + (t.durationMs || 0), 0);
  const albumTypeLabel = formatAlbumType(album.albumType);
  const primaryArtistId = album.artist?.id || album.artistId;
  const primaryArtistName = album.artist?.name || album.artists?.[0]?.name || null;
  const releaseLabel = album.releaseDate || (album.releaseYear ? String(album.releaseYear) : null);

  return (
    <div className="space-y-6 animate-in fade-in duration-200 min-w-0 pb-12">
      {/* Top Navigation */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="p-2 rounded-xl transition-colors hover:bg-[var(--bg-active)]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            color: 'var(--text-secondary)',
          }}
          title="Back"
          aria-label="Back"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <span className="text-xs uppercase tracking-wider font-medium" style={{ color: 'var(--text-muted)' }}>
          {albumTypeLabel || 'Album'}
        </span>
      </div>

      {/* Album Hero Header */}
      <section
        className="theme-card-soft p-5 sm:p-8 flex flex-col sm:flex-row items-center sm:items-end gap-6"
      >
        <CatalogArtwork
          src={album.coverUrl}
          alt={album.title}
          fallbackKind="album"
          rejectYoutubeThumbnails
          className="relative w-40 h-40 sm:w-52 sm:h-52 rounded-2xl shadow-lg shrink-0"
          iconClassName="w-16 h-16"
        />

        <div className="space-y-3 text-center sm:text-left flex-1 min-w-0">
          {albumTypeLabel && (
            <span
              className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-wider uppercase"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-default)',
              }}
            >
              {albumTypeLabel}
            </span>
          )}

          <h1
            className="text-2xl sm:text-4xl font-bold font-editorial-display tracking-tight truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {album.title}
          </h1>

          <div
            className="flex flex-wrap items-center justify-center sm:justify-start gap-2 text-xs sm:text-sm"
            style={{ color: 'var(--text-secondary)' }}
          >
            {primaryArtistName && (
              primaryArtistId ? (
                <Link
                  to={`/artist/${primaryArtistId}`}
                  data-testid="album-artist-link"
                  className="font-semibold hover:underline underline-offset-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {primaryArtistName}
                </Link>
              ) : (
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {primaryArtistName}
                </span>
              )
            )}
            {releaseLabel && (
              <>
                <span>•</span>
                <span>{releaseLabel}</span>
              </>
            )}
            <span>•</span>
            <span>{album.trackCount || orderedTracks.length} tracks</span>
            {formatOptionalDuration(totalDurationMs) && (
              <>
                <span>•</span>
                <span className="font-mono">{formatOptionalDuration(totalDurationMs)}</span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 pt-2">
            {orderedTracks.length > 0 && (
              <>
                <Button
                  variant="primary"
                  size="md"
                  data-testid="album-play-all-btn"
                  onClick={handlePlayAlbum}
                  leftIcon={<Play className="w-4 h-4 fill-current mr-1" />}
                  className="font-bold"
                >
                  Play All
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  data-testid="album-shuffle-btn"
                  onClick={handleShuffleAlbum}
                  leftIcon={<Shuffle className="w-4 h-4 mr-1" />}
                >
                  Shuffle
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Unavailable Provider / Cached Fallback Notice */}
      {(album.isCachedFallback || (album.providerStatus && album.providerStatus !== 'available')) && (
        <div
          data-testid="album-provider-notice"
          className="theme-card-soft px-4 py-3 flex items-center justify-between gap-3 text-xs"
          style={{ color: 'var(--text-secondary)' }}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            <span>
              {album.providerStatus === 'disabled'
                ? 'External catalog source is currently disabled by administrator policy. Showing cached catalog data.'
                : album.isCachedFallback
                  ? `Showing cached catalog information — live provider unavailable (${album.availabilityReason || 'provider unavailable'}).`
                  : `External catalog metadata could not be refreshed (${album.availabilityReason || 'provider unavailable'}).`}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            data-testid="album-retry-btn"
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Tracklist */}
      <section className="space-y-3">
        <div
          className="flex items-center justify-between px-3 text-xs uppercase tracking-wider font-medium"
          style={{ color: 'var(--text-muted)' }}
        >
          <div className="flex items-center gap-4">
            <span className="w-6 text-center">#</span>
            <span>Title</span>
          </div>
          <Clock className="w-4 h-4" />
        </div>

        {orderedTracks.length === 0 ? (
          <div className="theme-card-soft p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No tracks available for this release yet.
          </div>
        ) : (
          <div className="min-w-0">
            {orderedTracks.map((track, idx) => {
              const effectiveId = track.preferredTrackId || track.id;
              const isCurrent =
                activeTrack?.id === effectiveId ||
                activeTrack?.trackId === effectiveId ||
                activeTrack?.id === track.id;
              const isLoadingThis =
                isCurrent && (playbackState === 'loading' || playbackState === 'buffering');
              const isPlayingThis = isCurrent && playbackState === 'playing';
              const trackPos = track.trackPosition ?? track.trackNumber ?? idx + 1;
              const prevDisc = idx > 0 ? orderedTracks[idx - 1].discNumber ?? 1 : null;
              const currDisc = track.discNumber ?? 1;
              const showDiscHeading = discCount > 1 && currDisc !== prevDisc;

              const durationText = formatOptionalDuration(track.durationMs);

              return (
                <React.Fragment key={`${track.canonicalTrackId || track.id}-${currDisc}-${trackPos}`}>
                  {showDiscHeading && (
                    <div
                      className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--text-muted)', backgroundColor: 'var(--bg-elevated)' }}
                    >
                      Disc {currDisc}
                    </div>
                  )}
                  <div
                    data-testid={`album-track-row-${trackPos}`}
                    onClick={() => handlePlayTrack(track)}
                    className={`group flex items-center justify-between px-3 sm:px-4 py-2.5 border-b transition-colors gap-3 ${
                      track.isPlayable === false ? 'opacity-70' : 'cursor-pointer hover:bg-[var(--bg-elevated)]'
                    }`}
                    style={{
                      backgroundColor: isCurrent ? 'var(--bg-active)' : undefined,
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span
                        className={`w-6 text-center text-xs font-mono ${
                          isCurrent ? 'font-bold' : 'group-hover:hidden'
                        }`}
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-muted)' }}
                      >
                        {isLoadingThis ? (
                          <Pause className="w-3.5 h-3.5 mx-auto fill-current" style={{ color: 'var(--accent)' }} />
                        ) : isPlayingThis ? (
                          <span className="inline-block w-2.5 h-2.5 rounded-sm animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
                        ) : (
                          trackPos
                        )}
                      </span>
                      <div
                        className={`w-6 items-center justify-center ${
                          isCurrent ? 'hidden' : 'hidden group-hover:flex'
                        }`}
                        style={{ color: 'var(--accent)' }}
                      >
                        <Play className="w-4 h-4 fill-current" />
                      </div>

                      <div className="min-w-0 flex-1">
                        <h3
                          className="text-[14px] font-medium font-sans truncate leading-snug"
                          style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                        >
                          {track.title}
                        </h3>
                        <p className="text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                          {track.artistCredits && track.artistCredits.length > 0
                            ? track.artistCredits.map((c) => c.name).join(', ')
                            : track.artistName || primaryArtistName || 'Artist'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {(() => {
                        const eff = getEffectiveTrack(track);
                        const badge = formatResolutionBadge(
                          eff,
                          Boolean(resolvingTrackIds[track.canonicalTrackId || track.id]),
                        );
                        if (!badge) return null;
                        return (
                          <span
                            className="text-[10px] px-2 py-0.5 rounded-full"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--text-muted)',
                              border: '1px solid var(--border-default)',
                            }}
                          >
                            {badge}
                          </span>
                        );
                      })()}

                      {durationText && (
                        <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          {durationText}
                        </span>
                      )}

                      <button
                        type="button"
                        data-testid="track-menu-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuTrack(track);
                        }}
                        className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--bg-active)]"
                        style={{ color: 'var(--text-secondary)' }}
                        title="Track options"
                        aria-label={`More actions for ${track.title}`}
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </section>

      <TrackActionSheet
        track={menuTrack ? toPlayableTrackFromCatalog(getEffectiveTrack(menuTrack)) : null}
        onClose={() => setMenuTrack(null)}
        onResolveCanonicalTrack={
          menuTrack
            ? async () =>
                playbackService.resolveCatalogTrackForPlayback(
                  toPlayableTrackFromCatalog(getEffectiveTrack(menuTrack)),
                )
            : undefined
        }
      />
    </div>
  );
};

export default AlbumPage;
