import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  Play,
  Pause,
  Shuffle,
  ArrowLeft,
  Disc3,
  MoreHorizontal,
  BadgeCheck,
  Music,
  AlertTriangle,
} from 'lucide-react';
import { catalogApi, type FullTrackResolutionStatus } from '../api/catalog.api';
import {
  playbackService,
  toPlayableTrackFromCatalog,
} from '../services/playback.service';
import { isPreviewOnlyClientTrack } from '../utils/search-relevance';
import { formatOptionalDuration } from '../utils/title-cleaner';
import { AlbumDto, ArtistDto, TrackDto } from '../types/api.types';
import { usePlayerStore } from '../stores/player.store';
import { useUiStore } from '../stores/ui.store';
import { Button } from '../components/common/Button';
import { CatalogArtwork } from '../components/common/CatalogArtwork';
import { TrackActionSheet } from '../components/common/TrackActionSheet';

export interface ArtistPageProps {
  initialArtist?: ArtistDto | null;
  initialLoading?: boolean;
  initialError?: string | null;
}

export const ArtistPage: React.FC<ArtistPageProps> = ({
  initialArtist = null,
  initialLoading,
  initialError = null,
}) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { addToast } = useUiStore();
  const activeTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const [menuTrack, setMenuTrack] = useState<TrackDto | null>(null);

  const [artist, setArtist] = useState<ArtistDto | null>(initialArtist);
  const [isLoading, setIsLoading] = useState(
    initialLoading !== undefined ? initialLoading : !initialArtist && !initialError,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [reloadTick, setReloadTick] = useState(0);
  const [extraTopTracks, setExtraTopTracks] = useState<TrackDto[]>([]);
  const [topTracksPage, setTopTracksPage] = useState(1);
  const [topTracksHasMoreOverride, setTopTracksHasMoreOverride] = useState<boolean | null>(null);
  const [isLoadingMoreTopTracks, setIsLoadingMoreTopTracks] = useState(false);
  const [expandedSection, setExpandedSection] = useState<Record<string, boolean>>({});
  const [extraSectionAlbums, setExtraSectionAlbums] = useState<Record<string, AlbumDto[]>>({});
  const [sectionLoading, setSectionLoading] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!id) return;
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    setExtraTopTracks([]);
    setTopTracksPage(1);
    setTopTracksHasMoreOverride(null);
    setExpandedSection({});
    setExtraSectionAlbums({});

    catalogApi
      .getArtist(id)
      .then((data) => {
        if (isMounted) setArtist(data);
      })
      .catch((err) => {
        if (isMounted) setError(err?.message || 'Failed to load artist details');
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [id, reloadTick]);

  const baseTopTracks = (artist?.topTracks || artist?.tracks || []).filter(
    (t) => !isPreviewOnlyClientTrack(t),
  );
  const topTracks = [...baseTopTracks, ...extraTopTracks.filter((t) => !isPreviewOnlyClientTrack(t))];
  const topTracksHasMore =
    topTracksHasMoreOverride !== null
      ? topTracksHasMoreOverride
      : Boolean(artist?.topTracksHasMore);
  const albums = [...(artist?.albums || []), ...(extraSectionAlbums.album || [])];
  const singlesAndEps = [
    ...(artist?.singlesAndEps || []),
    ...(extraSectionAlbums.single || []),
  ];
  const compilations = [
    ...(artist?.compilations || []),
    ...(extraSectionAlbums.compilation || []),
  ];

  const handleLoadMoreTopTracks = async () => {
    if (!id || isLoadingMoreTopTracks) return;
    const nextPage = topTracksPage + 1;
    setIsLoadingMoreTopTracks(true);
    try {
      const res = await catalogApi.getArtistTopTracks(id, nextPage, 20);
      setTopTracksPage(nextPage);
      setTopTracksHasMoreOverride(res.hasMore);
      setExtraTopTracks((prev) => {
        const seen = new Set([...baseTopTracks, ...prev].map((t) => t.id));
        return [...prev, ...(res.items || []).filter((t) => !seen.has(t.id))];
      });
    } catch {
      addToast({ type: 'error', message: 'Could not load more top tracks.' });
    } finally {
      setIsLoadingMoreTopTracks(false);
    }
  };

  const handleViewAllSection = async (
    sectionKey: 'album' | 'single' | 'compilation',
  ) => {
    setExpandedSection((prev) => ({ ...prev, [sectionKey]: true }));
    if (!id || !artist?.albumsHasMore || sectionLoading[sectionKey]) return;
    setSectionLoading((prev) => ({ ...prev, [sectionKey]: true }));
    try {
      const res = await catalogApi.getArtistAlbums(id, 1, 50, sectionKey === 'single' ? undefined : sectionKey);
      const existingIds = new Set((artist.allAlbums || []).map((a) => a.id));
      const newItems = (res.items || []).filter((a) => {
        if (existingIds.has(a.id)) return false;
        if (sectionKey === 'single') {
          return a.albumType === 'single' || a.albumType === 'ep';
        }
        return a.albumType === sectionKey;
      });
      if (newItems.length > 0) {
        setExtraSectionAlbums((prev) => ({ ...prev, [sectionKey]: newItems }));
      }
    } catch {
      // Keep already-loaded releases visible
    } finally {
      setSectionLoading((prev) => ({ ...prev, [sectionKey]: false }));
    }
  };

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

    const queueCtx = topTracks
      .map((t) => toPlayableTrackFromCatalog(getEffectiveTrack(t)))
      .filter((t) => t.isPlayable !== false);
    await playbackService.playTrack(playable, navigate, queueCtx);
  };

  const handlePlayAllTopTracks = async () => {
    await playbackService.playTrackCollection(
      topTracks.map(getEffectiveTrack),
      navigate,
      { shuffle: false },
    );
  };

  const handleShuffleTopTracks = async () => {
    await playbackService.playTrackCollection(
      topTracks.map(getEffectiveTrack),
      navigate,
      { shuffle: true },
    );
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse p-2" data-testid="artist-loading">
        <div
          className="h-48 rounded-2xl"
          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
        />
        <div
          className="h-64 rounded-2xl"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)' }}
        />
      </div>
    );
  }

  if (error || !artist) {
    return (
      <div className="p-8 text-center space-y-4 theme-card-soft max-w-md mx-auto" data-testid="artist-error">
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {error || 'Artist not found'}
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

  const renderReleaseGrid = (
    title: string,
    list: AlbumDto[],
    testId: string,
    sectionKey: 'album' | 'single' | 'compilation',
  ) => {
    const isExpanded = Boolean(expandedSection[sectionKey]);
    const hasHiddenItems = list.length > 5 || Boolean(artist?.albumsHasMore);
    const visibleList = isExpanded ? list : list.slice(0, 5);

    return (
      <section className="space-y-3" data-testid={testId}>
        <div className="flex items-center justify-between gap-2">
          <h2
            className="text-lg sm:text-xl font-bold font-editorial-display flex items-center gap-2"
            style={{ color: 'var(--text-primary)' }}
          >
            <Disc3 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            <span>{title}</span>
          </h2>
          {!isExpanded && hasHiddenItems && (
            <button
              type="button"
              data-testid={`${testId}-view-all`}
              onClick={() => void handleViewAllSection(sectionKey)}
              className="text-xs font-semibold hover:underline underline-offset-2"
              style={{ color: 'var(--accent)' }}
            >
              {sectionLoading[sectionKey] ? 'Loading...' : `View All (${list.length})`}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
          {visibleList.map((album) => (
            <Link
              key={album.id}
              to={`/album/${album.id}`}
              data-testid={`artist-release-${album.id}`}
              className="group flex flex-col gap-2 min-w-0"
            >
              <CatalogArtwork
                src={album.coverUrl}
                alt={album.title}
                fallbackKind="album"
                rejectYoutubeThumbnails
                className="aspect-square w-full rounded-xl"
                imgClassName="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                iconClassName="w-10 h-10"
              />

              <div className="min-w-0 space-y-0.5">
                <h3 className="text-sm font-medium font-sans truncate leading-snug" style={{ color: 'var(--text-primary)' }}>
                  {album.title}
                </h3>
                <p className="text-xs truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                  {album.releaseDate || album.releaseYear || 'Release'}
                </p>
              </div>
            </Link>
          ))}
        </div>
      </section>
    );
  };

  return (
    <div className="space-y-7 animate-in fade-in duration-200 min-w-0 pb-12">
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
          Artist
        </span>
      </div>

      {/* Artist Hero Header */}
      <section className="theme-card-soft p-5 sm:p-8 flex flex-col sm:flex-row items-center sm:items-end gap-6">
        <CatalogArtwork
          src={artist.artworkUrl}
          alt={artist.name}
          fallbackKind="artist"
          fallbackText={artist.name}
          rejectYoutubeThumbnails
          className="relative w-32 h-32 sm:w-44 sm:h-44 rounded-full shadow-lg shrink-0 text-4xl"
        />

        <div className="space-y-3 text-center sm:text-left flex-1 min-w-0">
          {artist.verified && (
            <div className="flex items-center justify-center sm:justify-start">
              <span
                className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-wider uppercase flex items-center gap-1"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <BadgeCheck className="w-3 h-3" style={{ color: 'var(--accent)' }} />
                Verified Artist
              </span>
            </div>
          )}

          <h1
            className="text-3xl sm:text-5xl font-bold font-editorial-display tracking-tight truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {artist.name}
          </h1>

          {(artist.albumCount || artist.fanCount) && (
            <div
              className="flex flex-wrap items-center justify-center sm:justify-start gap-3 text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              {typeof artist.albumCount === 'number' && artist.albumCount > 0 && (
                <span>{artist.albumCount} releases</span>
              )}
              {typeof artist.fanCount === 'number' && artist.fanCount > 0 && (
                <span>{artist.fanCount.toLocaleString()} followers</span>
              )}
            </div>
          )}

          {artist.bio && (
            <p className="text-xs sm:text-sm line-clamp-3 max-w-xl" style={{ color: 'var(--text-secondary)' }}>
              {artist.bio}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 pt-2">
            {topTracks.length > 0 && (
              <>
                <Button
                  variant="primary"
                  size="md"
                  data-testid="artist-play-all-btn"
                  onClick={handlePlayAllTopTracks}
                  leftIcon={<Play className="w-4 h-4 fill-current mr-1" />}
                  className="font-bold"
                >
                  Play All
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  data-testid="artist-shuffle-btn"
                  onClick={handleShuffleTopTracks}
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
      {(artist.isCachedFallback || (artist.providerStatus && artist.providerStatus !== 'available')) && (
        <div
          data-testid="artist-provider-notice"
          className="theme-card-soft px-4 py-3 flex items-center justify-between gap-3 text-xs"
          style={{ color: 'var(--text-secondary)' }}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            <span>
              {artist.providerStatus === 'disabled'
                ? 'External catalog source is currently disabled by administrator policy. Showing cached catalog data.'
                : artist.isCachedFallback
                  ? `Showing cached catalog information — live provider unavailable (${artist.availabilityReason || 'provider unavailable'}).`
                  : `External artist catalog could not be refreshed (${artist.availabilityReason || 'provider unavailable'}).`}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            data-testid="artist-retry-btn"
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Top Tracks */}
      <section className="space-y-3" data-testid="artist-top-tracks">
        <div className="flex items-center justify-between">
          <h2
            className="text-lg sm:text-xl font-bold font-editorial-display flex items-center gap-2"
            style={{ color: 'var(--text-primary)' }}
          >
            <Music className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            <span>Top Tracks</span>
          </h2>
          <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
            {topTracks.length} tracks
          </span>
        </div>

        {topTracks.length === 0 ? (
          <div className="theme-card-soft p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No top tracks cataloged for this artist yet.
          </div>
        ) : (
          <div className="min-w-0">
            {topTracks.map((track, idx) => {
              const effectiveId = track.preferredTrackId || track.id;
              const isCurrent =
                activeTrack?.id === effectiveId ||
                activeTrack?.trackId === effectiveId ||
                activeTrack?.id === track.id;
              const isLoadingThis =
                isCurrent && (playbackState === 'loading' || playbackState === 'buffering');
              const isPlayingThis = isCurrent && playbackState === 'playing';
              const durationText = formatOptionalDuration(track.durationMs);

              return (
                <div
                  key={`${track.canonicalTrackId || track.id}-${idx}`}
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
                      className={`w-5 text-center text-xs font-mono ${
                        isCurrent ? 'font-bold' : 'group-hover:hidden'
                      }`}
                      style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-muted)' }}
                    >
                      {isLoadingThis ? (
                        <Pause className="w-3.5 h-3.5 mx-auto fill-current" style={{ color: 'var(--accent)' }} />
                      ) : isPlayingThis ? (
                        <span className="inline-block w-2.5 h-2.5 rounded-sm animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <div
                      className={`w-5 items-center justify-center ${
                        isCurrent ? 'hidden' : 'hidden group-hover:flex'
                      }`}
                      style={{ color: 'var(--accent)' }}
                    >
                      <Play className="w-4 h-4 fill-current" />
                    </div>

                    <CatalogArtwork
                      src={track.coverUrl || track.artworkUrl}
                      alt={track.title}
                      fallbackKind="track"
                      className="w-11 h-11 rounded-lg shrink-0"
                      iconClassName="w-4 h-4"
                    />

                    <div className="min-w-0 flex-1">
                      <h3
                        className="text-[14px] font-medium font-sans truncate leading-snug"
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </h3>
                      <p className="text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                        {track.albumTitle || 'Single'}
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
              );
            })}
          </div>
        )}

        {topTracksHasMore && (
          <div className="flex justify-center pt-1">
            <Button
              variant="secondary"
              size="sm"
              data-testid="artist-top-tracks-load-more"
              onClick={() => void handleLoadMoreTopTracks()}
              disabled={isLoadingMoreTopTracks}
            >
              {isLoadingMoreTopTracks ? 'Loading more...' : 'Show More Top Tracks'}
            </Button>
          </div>
        )}
      </section>

      {/* Discography Sections */}
      {albums.length > 0 && renderReleaseGrid('Albums', albums, 'artist-albums-section', 'album')}
      {singlesAndEps.length > 0 &&
        renderReleaseGrid('Singles & EPs', singlesAndEps, 'artist-singles-section', 'single')}
      {compilations.length > 0 &&
        renderReleaseGrid('Compilations', compilations, 'artist-compilations-section', 'compilation')}

      {albums.length === 0 && singlesAndEps.length === 0 && compilations.length === 0 && (
        <section className="space-y-3" data-testid="artist-empty-discography">
          <h2
            className="text-lg sm:text-xl font-bold font-editorial-display flex items-center gap-2"
            style={{ color: 'var(--text-primary)' }}
          >
            <Disc3 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            <span>Discography</span>
          </h2>
          <div className="theme-card-soft p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No album releases cataloged yet.
          </div>
        </section>
      )}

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

export default ArtistPage;
