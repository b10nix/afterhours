/**
 * Search Page
 * Fast, flat theme-aware music search across Songs, Albums, Artists, and Playlists.
 * Strictly preserves M4.2.1 fix: ZERO autofocus on mount, keyboard appears ONLY on explicit user tap.
 */

import { useState, useEffect, useRef, FC } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search,
  X,
  ListMusic,
  Disc3,
  Music,
  Play,
  Pause,
  Loader2,
  Sparkles,
  BadgeCheck,
  Info,
  MoreHorizontal,
  AlertTriangle,
} from 'lucide-react';
import {
  EnrichedCanonicalSnapshotDto,
  searchApi,
  SearchCategoryParam,
  SearchProviderFilter,
} from '../api/search.api';
import { catalogApi } from '../api/catalog.api';
import { playbackService, PlayableTrack } from '../services/playback.service';
import { usePlayerStore } from '../stores/player.store';
import {
  AlbumDto,
  ArtistDto,
  CatalogSearchResultDto,
  ExternalPlaylistDto,
  ExternalTrackDto,
  TrackDto,
} from '../types/api.types';
import { useUiStore } from '../stores/ui.store';
import { formatOptionalDuration, normalizeTrackMetadata } from '../utils/title-cleaner';
import {
  evaluateClientTrackMatch,
  isPreviewOnlyClientTrack,
  normalizeClientSearchText,
  rankClientMergedExternalTracks,
} from '../utils/search-relevance';
import { LyricsAvailabilityBadge } from '../components/common/LyricsAvailabilityBadge';
import { TrackActionSheet } from '../components/common/TrackActionSheet';
import { CatalogArtwork } from '../components/common/CatalogArtwork';

export type SearchTab = 'all' | 'songs' | 'albums' | 'artists';

const SEARCH_TABS: Array<{ id: SearchTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
];

function formatAlbumTypeLabel(albumType?: string | null): string | null {
  if (!albumType || albumType === 'unknown') return null;
  if (albumType === 'ep') return 'EP';
  return albumType.charAt(0).toUpperCase() + albumType.slice(1);
}

export interface SearchPageProps {
  initialQuery?: string;
  initialTab?: SearchTab;
  initialResults?: CatalogSearchResultDto;
  initialLoading?: boolean;
  initialError?: string | null;
}

function normalizeTrackSignature(title?: string | null, artist?: string | null): string {
  const cleanTitle = normalizeClientSearchText(title);
  const cleanArtist = normalizeClientSearchText(artist);
  return `${cleanTitle}|${cleanArtist}`;
}

const PINNED_TOP_RESULTS = 2;

function formatProviderLabel(providerId: string): string {
  const lower = (providerId || '').toLowerCase();
  if (lower === 'soundcloud') return 'SoundCloud';
  if (lower === 'deezer') return 'Deezer';
  if (lower === 'youtube') return 'YouTube';
  return providerId;
}

function mergeProgressiveSearchResults(
  prev: CatalogSearchResultDto,
  incoming: CatalogSearchResultDto,
  queryStr: string,
): CatalogSearchResultDto {
  const mergedExternal = [...(prev.externalTracks || [])];
  const seenIds = new Set(mergedExternal.map((t) => t.id));
  const rebuildSigIndex = () => {
    const map = new Map<string, number>();
    mergedExternal.forEach((t, idx) => {
      const sig = normalizeTrackSignature(t.title, t.artistName);
      if (sig !== '|') map.set(sig, idx);
    });
    return map;
  };
  let sigIndex = rebuildSigIndex();

  const distinctSoundCloud: ExternalTrackDto[] = [];
  const distinctOthers: ExternalTrackDto[] = [];

  for (const item of incoming.externalTracks || []) {
    if (isPreviewOnlyClientTrack(item)) continue;
    if (seenIds.has(item.id)) continue;
    const sig = normalizeTrackSignature(item.title, item.artistName);
    const existingIdx = sig !== '|' ? sigIndex.get(sig) : undefined;
    if (existingIdx !== undefined) {
      const existing = mergedExternal[existingIdx];
      const existingProviders = existing.sourceProviders ?? [existing.provider];
      const incomingProviders = item.sourceProviders ?? [item.provider];
      const combined = Array.from(new Set([...existingProviders, ...incomingProviders]));
      const incomingEval = queryStr ? evaluateClientTrackMatch(item, queryStr) : null;
      const existingEval = queryStr ? evaluateClientTrackMatch(existing, queryStr) : null;
      if (incomingEval?.isVerifiedExactYouTube && !existingEval?.isVerifiedExactYouTube) {
        mergedExternal[existingIdx] = {
          ...item,
          isOfficialArtist: Boolean(item.isOfficialArtist || existing.isOfficialArtist),
          isVerified: Boolean(item.isVerified || existing.isVerified),
          sourceProviders: combined,
        };
      } else {
        mergedExternal[existingIdx] = {
          ...existing,
          isOfficialArtist: Boolean(existing.isOfficialArtist || item.isOfficialArtist),
          isVerified: Boolean(existing.isVerified || item.isVerified),
          sourceProviders: combined,
        };
      }
      continue;
    }
    seenIds.add(item.id);
    const normalizedItem: ExternalTrackDto = {
      ...item,
      sourceProviders: item.sourceProviders?.length ? item.sourceProviders : [item.provider],
    };
    if (normalizedItem.provider === 'soundcloud') {
      distinctSoundCloud.push(normalizedItem);
    } else {
      distinctOthers.push(normalizedItem);
    }
  }

  // Preserve Top-2 pinned rows, while surfacing late-arriving distinct SoundCloud tracks
  // directly beneath Top-2 (ahead of long-tail / YouTube results) rather than burying at bottom.
  if (distinctSoundCloud.length > 0) {
    let insertAt = Math.min(PINNED_TOP_RESULTS, mergedExternal.length);
    while (insertAt < mergedExternal.length && mergedExternal[insertAt]?.provider === 'soundcloud') {
      insertAt += 1;
    }
    mergedExternal.splice(insertAt, 0, ...distinctSoundCloud);
    sigIndex = rebuildSigIndex();
  }

  for (const item of distinctOthers) {
    const sig = normalizeTrackSignature(item.title, item.artistName);
    if (sig !== '|') sigIndex.set(sig, mergedExternal.length);
    mergedExternal.push(item);
  }

  const rankedExternal = rankClientMergedExternalTracks(mergedExternal, queryStr);

  const mergedPlaylists = [...(prev.externalPlaylists || [])];
  const seenPl = new Set(mergedPlaylists.map((p) => p.id));
  for (const pl of incoming.externalPlaylists || []) {
    if (!seenPl.has(pl.id)) {
      seenPl.add(pl.id);
      mergedPlaylists.push(pl);
    }
  }

  const telemetryMap = new Map(
    (prev.providerTelemetry || []).map((t) => [t.provider, t] as const),
  );
  for (const t of incoming.providerTelemetry || []) {
    telemetryMap.set(t.provider, t);
  }

  return {
    query: queryStr,
    tracks: incoming.tracks?.length ? incoming.tracks : prev.tracks,
    externalTracks: rankedExternal,
    externalPlaylists: mergedPlaylists,
    continuation: incoming.continuation ?? prev.continuation,
    artists: incoming.artists?.length ? incoming.artists : prev.artists,
    albums: incoming.albums?.length ? incoming.albums : prev.albums,
    artistsMeta: incoming.artistsMeta ?? prev.artistsMeta,
    albumsMeta: incoming.albumsMeta ?? prev.albumsMeta,
    rooms: incoming.rooms?.length ? incoming.rooms : prev.rooms,
    playlists: incoming.playlists?.length ? incoming.playlists : prev.playlists,
    providerTelemetry: Array.from(telemetryMap.values()),
  };
}

function mergeEnrichedSnapshotsInPlace(
  prev: CatalogSearchResultDto,
  snapshots: EnrichedCanonicalSnapshotDto[],
): CatalogSearchResultDto {
  if (!snapshots.length || !prev.externalTracks?.length) return prev;
  const byCanonicalId = new Map(snapshots.map((s) => [s.canonicalTrackId, s] as const));
  let changed = false;

  const updatedExternal = prev.externalTracks.map((track) => {
    if (!track.canonicalTrackId) return track;
    const snap = byCanonicalId.get(track.canonicalTrackId);
    if (!snap) return track;

    const isVerifiedUpgrade = snap.metadataSource === 'deezer';
    const nextTitle = isVerifiedUpgrade && snap.title ? snap.title : track.title;
    const nextArtist = isVerifiedUpgrade && snap.artistName ? snap.artistName : track.artistName;
    const nextAlbum =
      (isVerifiedUpgrade ? snap.albumTitle : track.albumTitle || snap.albumTitle) ??
      track.albumTitle;
    const nextArtwork =
      (isVerifiedUpgrade && snap.artworkUrl
        ? snap.artworkUrl
        : track.artworkUrl || snap.artworkUrl) ?? track.artworkUrl;
    const nextRelease = snap.releaseDate || track.releaseDate;
    const nextSource = snap.metadataSource ?? track.metadataSource;
    const nextConfidence = snap.metadataConfidence ?? track.metadataConfidence;

    if (
      nextTitle === track.title &&
      nextArtist === track.artistName &&
      nextAlbum === track.albumTitle &&
      nextArtwork === track.artworkUrl &&
      nextRelease === track.releaseDate &&
      nextSource === track.metadataSource
    ) {
      return track;
    }

    changed = true;
    return {
      ...track,
      title: nextTitle,
      artistName: nextArtist,
      albumTitle: nextAlbum,
      artworkUrl: nextArtwork,
      releaseDate: nextRelease,
      metadataSource: nextSource,
      metadataConfidence: nextConfidence,
    };
  });

  if (!changed) return prev;
  return {
    ...prev,
    externalTracks: updatedExternal,
  };
}

export const SearchPage: FC<SearchPageProps> = ({
  initialQuery,
  initialTab,
  initialResults,
  initialLoading,
  initialError,
}) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useUiStore();
  const [menuTrack, setMenuTrack] = useState<PlayableTrack | null>(null);
  const activeTrack = usePlayerStore((s) => s.currentTrack);
  const playbackState = usePlayerStore((s) => s.playbackState);

  const urlQuery = searchParams.get('q') || '';
  const initialTabParam = searchParams.get('tab') as SearchTab | null;
  const [query, setQuery] = useState(initialQuery ?? urlQuery);
  const [activeTab, setActiveTab] = useState<SearchTab>(
    initialTab ??
      (initialTabParam && SEARCH_TABS.some((t) => t.id === initialTabParam)
        ? initialTabParam
        : 'all'),
  );
  const [results, setResults] = useState<CatalogSearchResultDto>(
    initialResults ?? {
      query: '',
      tracks: [],
      externalTracks: [],
      externalPlaylists: [],
      continuation: undefined,
      artists: [],
      albums: [],
      rooms: [],
      playlists: [],
    },
  );
  const [isLoading, setIsLoading] = useState(initialLoading ?? false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(initialError ?? null);
  const [albumsPage, setAlbumsPage] = useState(1);
  const [artistsPage, setArtistsPage] = useState(1);
  const [initialTracks, setInitialTracks] = useState<TrackDto[]>([]);
  const [initialArtists, setInitialArtists] = useState<ArtistDto[]>([]);
  const [initialAlbums, setInitialAlbums] = useState<AlbumDto[]>([]);
  const [retryCounter, setRetryCounter] = useState(0);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (urlQuery && urlQuery !== query) {
      setQuery(urlQuery);
    }
  }, [urlQuery]);

  useEffect(() => {
    let isMounted = true;
    catalogApi.getTracks(1, 8).then((res) => {
      if (isMounted) setInitialTracks(res.data || []);
    }).catch(() => {});

    catalogApi.getArtists(1, 8).then((res) => {
      if (isMounted) setInitialArtists(res.data || []);
    }).catch(() => {});

    catalogApi.getAlbums(1, 8).then((res) => {
      if (isMounted) setInitialAlbums(res.data || []);
    }).catch(() => {});

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    setAlbumsPage(1);
    setArtistsPage(1);
    setSearchError(null);

    if (!trimmed || trimmed.length < 2) {
      searchSeqRef.current += 1;
      setResults({
        query: '',
        tracks: [],
        externalTracks: [],
        externalPlaylists: [],
        continuation: undefined,
        artists: [],
        albums: [],
        artistsMeta: undefined,
        albumsMeta: undefined,
        rooms: [],
        playlists: [],
      });
      setIsLoading(false);
      setIsLoadingMore(false);
      return;
    }

    const requestId = ++searchSeqRef.current;
    const categoryParam: SearchCategoryParam = activeTab === 'songs' ? 'songs' : activeTab;
    const controller = new AbortController();
    const hydrationTimers: Array<ReturnType<typeof setTimeout>> = [];

    const timer = setTimeout(() => {
      setIsLoading(true);

      if (categoryParam === 'all' || categoryParam === 'songs') {
        setResults({
          query: trimmed,
          tracks: [],
          externalTracks: [],
          externalPlaylists: [],
          continuation: undefined,
          artists: [],
          albums: [],
          artistsMeta: undefined,
          albumsMeta: undefined,
          rooms: [],
          playlists: [],
          providerTelemetry: [],
        });

        const slices: SearchProviderFilter[] = ['local', 'youtube', 'soundcloud'];
        let remaining = slices.length;
        let successCount = 0;
        let firstErrorMsg: string | null = null;
        const pendingHydrationIds = new Set<string>();
        let hydrationScheduled = false;

        const scheduleEnrichmentHydration = (delayMs: number, pass: number) => {
          if (typeof searchApi.getEnrichment !== 'function') return;
          const hTimer = setTimeout(() => {
            if (requestId !== searchSeqRef.current || controller.signal.aborted) return;
            const targetIds = Array.from(pendingHydrationIds);
            if (targetIds.length === 0) return;

            searchApi
              .getEnrichment(targetIds, controller.signal)
              .then((res) => {
                if (requestId !== searchSeqRef.current || controller.signal.aborted) return;
                const snaps = res?.tracks || [];
                if (snaps.length > 0) {
                  setResults((prev) => mergeEnrichedSnapshotsInPlace(prev, snaps));
                  for (const snap of snaps) {
                    if (snap.metadataSource === 'deezer') {
                      pendingHydrationIds.delete(snap.canonicalTrackId);
                    }
                  }
                }
                if (pass === 1 && pendingHydrationIds.size > 0) {
                  scheduleEnrichmentHydration(1300, 2);
                }
              })
              .catch(() => {
                // Non-fatal background hydration miss
              });
          }, delayMs);
          hydrationTimers.push(hTimer);
        };

        slices.forEach((providerSlice) => {
          searchApi
            .search(
              trimmed,
              20,
              undefined,
              categoryParam,
              1,
              controller.signal,
              'fast',
              providerSlice,
            )
            .then((sliceRes) => {
              if (requestId !== searchSeqRef.current) return;
              successCount += 1;
              setResults((prev) => mergeProgressiveSearchResults(prev, sliceRes, trimmed));
              for (const ext of sliceRes.externalTracks || []) {
                if (ext.canonicalTrackId && ext.metadataSource !== 'deezer') {
                  pendingHydrationIds.add(ext.canonicalTrackId);
                }
              }
              if (pendingHydrationIds.size > 0 && !hydrationScheduled) {
                hydrationScheduled = true;
                scheduleEnrichmentHydration(900, 1);
              }
              const hasSliceItems =
                (sliceRes.tracks?.length || 0) +
                  (sliceRes.externalTracks?.length || 0) +
                  (sliceRes.artists?.length || 0) +
                  (sliceRes.albums?.length || 0) >
                0;
              if (hasSliceItems) {
                setIsLoading(false);
              }
            })
            .catch((err: unknown) => {
              if (err instanceof DOMException && err.name === 'AbortError') return;
              if (!firstErrorMsg) {
                firstErrorMsg = err instanceof Error ? err.message : 'Search request failed.';
              }
            })
            .finally(() => {
              remaining -= 1;
              if (requestId === searchSeqRef.current && remaining <= 0) {
                setIsLoading(false);
                if (successCount === 0 && firstErrorMsg) {
                  setSearchError(firstErrorMsg);
                }
              }
            });
        });
        return;
      }

      searchApi
        .search(trimmed, 20, undefined, categoryParam, 1, controller.signal)
        .then((res) => {
          if (requestId === searchSeqRef.current) {
            setResults(res);
          }
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (requestId === searchSeqRef.current) {
            const msg = err instanceof Error ? err.message : 'Search request failed.';
            setSearchError(msg);
          }
        })
        .finally(() => {
          if (requestId === searchSeqRef.current) {
            setIsLoading(false);
          }
        });
    }, 450);

    return () => {
      clearTimeout(timer);
      hydrationTimers.forEach((id) => clearTimeout(id));
      controller.abort();
    };
  }, [query, activeTab, retryCounter]);

  const handleSelectTab = (tab: SearchTab) => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams);
    if (query.trim()) {
      next.set('q', query.trim());
    } else {
      next.delete('q');
    }
    if (tab === 'all') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  const handleQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    const next = new URLSearchParams(searchParams);
    if (nextQuery.trim()) {
      next.set('q', nextQuery.trim());
    } else {
      next.delete('q');
    }
    if (activeTab !== 'all') {
      next.set('tab', activeTab);
    }
    setSearchParams(next, { replace: true });
  };

  const handleLoadMoreSongs = async () => {
    if (!results.continuation || isLoadingMore || !query.trim()) return;
    const requestId = searchSeqRef.current;
    setIsLoadingMore(true);
    try {
      const nextPage = await searchApi.search(query.trim(), 20, results.continuation, 'songs');
      if (requestId !== searchSeqRef.current) return;
      setResults((prev) => {
        const existingIds = new Set((prev.externalTracks || []).map((t) => t.id));
        const merged = [...(prev.externalTracks || [])].filter(
          (t) => !isPreviewOnlyClientTrack(t),
        );
        for (const item of nextPage.externalTracks || []) {
          if (!isPreviewOnlyClientTrack(item) && !existingIds.has(item.id)) {
            existingIds.add(item.id);
            const evalRes = evaluateClientTrackMatch(item, query.trim());
            const sanitized =
              item.provider?.toLowerCase() === 'youtube' &&
              !evalRes.shouldShowOfficialCheckmark &&
              (item.isOfficialArtist || item.isVerified)
                ? { ...item, isOfficialArtist: false, isVerified: false }
                : item;
            merged.push(sanitized);
          }
        }
        return {
          ...prev,
          externalTracks: merged,
          continuation: nextPage.continuation,
        };
      });
    } catch (err) {
      console.warn('[SearchPage] Load more songs failed:', err);
    } finally {
      if (requestId === searchSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  };

  const handleLoadMoreAlbums = async () => {
    if (!results.albumsMeta?.hasMore || isLoadingMore || !query.trim()) return;
    const requestId = searchSeqRef.current;
    const nextPageNum = albumsPage + 1;
    setIsLoadingMore(true);
    try {
      const nextPage = await searchApi.search(query.trim(), 20, undefined, 'albums', nextPageNum);
      if (requestId !== searchSeqRef.current) return;
      setAlbumsPage(nextPageNum);
      setResults((prev) => {
        const existing = new Set((prev.albums || []).map((a) => a.id));
        const merged = [...(prev.albums || [])];
        for (const item of nextPage.albums || []) {
          if (!existing.has(item.id)) {
            existing.add(item.id);
            merged.push(item);
          }
        }
        return {
          ...prev,
          albums: merged,
          albumsMeta: nextPage.albumsMeta,
        };
      });
    } catch (err) {
      console.warn('[SearchPage] Load more albums failed:', err);
    } finally {
      if (requestId === searchSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  };

  const handleLoadMoreArtists = async () => {
    if (!results.artistsMeta?.hasMore || isLoadingMore || !query.trim()) return;
    const requestId = searchSeqRef.current;
    const nextPageNum = artistsPage + 1;
    setIsLoadingMore(true);
    try {
      const nextPage = await searchApi.search(query.trim(), 20, undefined, 'artists', nextPageNum);
      if (requestId !== searchSeqRef.current) return;
      setArtistsPage(nextPageNum);
      setResults((prev) => {
        const existing = new Set((prev.artists || []).map((a) => a.id));
        const merged = [...(prev.artists || [])];
        for (const item of nextPage.artists || []) {
          if (!existing.has(item.id)) {
            existing.add(item.id);
            merged.push(item);
          }
        }
        return {
          ...prev,
          artists: merged,
          artistsMeta: nextPage.artistsMeta,
        };
      });
    } catch (err) {
      console.warn('[SearchPage] Load more artists failed:', err);
    } finally {
      if (requestId === searchSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  };

  const hasQuery = Boolean(query.trim());
  const tracks = hasQuery ? results.tracks : initialTracks;
  const externalTracks = (results.externalTracks || []).filter(
    (t) => !isPreviewOnlyClientTrack(t),
  );
  const artists = hasQuery ? results.artists : initialArtists;
  const albums = hasQuery ? results.albums : initialAlbums;
  const playlists = results.playlists;
  const externalPlaylists: ExternalPlaylistDto[] = results.externalPlaylists || [];

  const handlePlayTrack = async (track: TrackDto) => {
    const isCurrent =
      activeTrack && (activeTrack.id === track.id || activeTrack.trackId === track.id);
    if (isCurrent && playbackState !== 'error' && playbackState !== 'idle') {
      playbackService.togglePlayPause();
      return;
    }
    await playbackService.playTrack(track, navigate, tracks);
  };

  const handlePlayExternalTrack = async (ext: ExternalTrackDto) => {
    if (!ext.isPlayable) {
      addToast({
        type: 'info',
        message: 'This track is metadata-only and cannot be streamed.',
      });
      return;
    }

    const isCurrent =
      activeTrack &&
      (activeTrack.id === ext.id ||
        activeTrack.trackId === ext.id ||
        (activeTrack.provider === ext.provider && activeTrack.externalId === ext.externalId));
    if (isCurrent && playbackState !== 'error' && playbackState !== 'idle') {
      playbackService.togglePlayPause();
      return;
    }

    const singleTrack: PlayableTrack = {
      id: ext.id,
      canonicalTrackId: (ext as ExternalTrackDto & { canonicalTrackId?: string }).canonicalTrackId,
      title: ext.title,
      artistName: ext.artistName,
      albumTitle: ext.albumTitle,
      artworkUrl: ext.artworkUrl,
      durationMs: ext.durationMs,
      provider: ext.provider,
      externalId: ext.externalId,
      isPlayable: ext.isPlayable,
    };

    const externalQueue = externalTracks.filter((t) => t.isPlayable);
    await playbackService.playTrack(
      singleTrack,
      navigate,
      externalQueue.length > 0 ? externalQueue : [singleTrack],
    );
  };

  const showSongsTab = activeTab === 'all' || activeTab === 'songs';
  const showAlbumsTab = activeTab === 'all' || activeTab === 'albums';
  const showArtistsTab = activeTab === 'all' || activeTab === 'artists';

  const showSongs = showSongsTab && tracks.length > 0;
  const showExternal = showSongsTab && externalTracks.length > 0;
  const showArtists = showArtistsTab && artists.length > 0;
  const showAlbums = showAlbumsTab && albums.length > 0;
  const showPlaylists = activeTab === 'all' && (playlists.length > 0 || externalPlaylists.length > 0);

  const activeCatalogMeta =
    activeTab === 'albums'
      ? results.albumsMeta
      : activeTab === 'artists'
        ? results.artistsMeta
        : undefined;

  const showProviderNotice =
    hasQuery &&
    !isLoading &&
    activeCatalogMeta &&
    (activeCatalogMeta.providerStatus === 'unavailable' ||
      activeCatalogMeta.providerStatus === 'disabled');

  const noResults =
    hasQuery &&
    !isLoading &&
    !searchError &&
    !showSongs &&
    !showExternal &&
    !showArtists &&
    !showAlbums &&
    !showPlaylists;

  return (
    <div className="space-y-5 animate-in fade-in duration-200 min-w-0 pb-8">
      {/* Search Header */}
      <div className="space-y-3 min-w-0">
        <h1
          className="text-2xl sm:text-3xl font-bold font-editorial-display tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          Search
        </h1>

        {/* Clean Rounded Search Input (Strictly NO autoFocus for mobile ergonomics) */}
        <div className="relative min-w-0">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Search className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
          </div>
          <input
            type="text"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="Search songs, albums, artists..."
            aria-label="Search songs, albums, and artists"
            className="w-full h-11 pl-10 pr-11 rounded-full text-sm font-medium theme-input min-w-0"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search input"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleQueryChange('')}
              className="absolute inset-y-0 right-1.5 my-auto w-8 h-8 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--bg-active)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Category Filter Tabs */}
        <div
          role="tablist"
          aria-label="Search categories"
          className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar"
        >
          {SEARCH_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`search-tab-${tab.id}`}
                onClick={() => handleSelectTab(tab.id)}
                className="px-4 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-colors"
                style={
                  isActive
                    ? {
                        backgroundColor: 'var(--button-primary-bg)',
                        color: 'var(--button-primary-text)',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-default)',
                      }
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading Indicator */}
      {isLoading && (
        <div className="space-y-3 py-4" data-testid="search-loading">
          <div className="flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
            <span>Searching catalog...</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 animate-pulse">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-36 rounded-2xl"
                style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}
              />
            ))}
          </div>
        </div>
      )}

      {/* Search Request Error */}
      {searchError && !isLoading && (
        <div
          data-testid="search-error"
          className="theme-card-soft p-5 flex items-center justify-between gap-3"
          style={{ borderColor: 'rgba(239, 68, 68, 0.35)' }}
        >
          <div className="space-y-1">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Could not complete search
            </p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {searchError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setRetryCounter((c) => c + 1)}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0"
            style={{
              backgroundColor: 'var(--button-primary-bg)',
              color: 'var(--button-primary-text)',
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Provider Unavailable / Disabled Banner */}
      {showProviderNotice && activeCatalogMeta && (
        <div
          data-testid="catalog-provider-notice"
          className="theme-card-soft px-4 py-3 flex items-start gap-2.5 text-xs"
          style={{ color: 'var(--text-secondary)' }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
          <div>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {activeCatalogMeta.providerStatus === 'disabled'
                ? 'External catalog disabled'
                : 'External catalog temporarily unavailable'}
            </span>
            {' — '}
            {activeCatalogMeta.availabilityReason ||
              'Showing any matching local catalog items only.'}
          </div>
        </div>
      )}

      {/* Empty / No Results Message */}
      {noResults && (
        <div data-testid="search-empty" className="theme-card-soft p-8 text-center max-w-md mx-auto space-y-2">
          <Search className="w-8 h-8 mx-auto opacity-60" style={{ color: 'var(--text-muted)' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            No {activeTab === 'all' ? 'results' : activeTab} found for &ldquo;{query}&rdquo;
          </h3>
          <p className="text-xs font-editorial-serif leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Try checking spelling or searching for a different track, artist, or album.
          </p>
        </div>
      )}

      {/* Top Tracks / Songs Section */}
      {showSongs && (
        <section className="space-y-2.5 min-w-0">
          <h2
            className="text-base sm:text-lg font-bold font-editorial-display flex items-center gap-2"
            style={{ color: 'var(--text-primary)' }}
          >
            <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span>{hasQuery ? 'Library Songs' : 'Featured Tracks'}</span>
          </h2>

          <div className="min-w-0">
            {tracks.map((track) => {
              const isCurrent = activeTrack?.id === track.id || activeTrack?.trackId === track.id;
              const isLoadingThis = isCurrent && (playbackState === 'loading' || playbackState === 'buffering');
              const isPlayingThis = isCurrent && playbackState === 'playing';
              const durationText = formatOptionalDuration(track.durationMs);

              return (
                <div
                  key={track.id}
                  onClick={() => handlePlayTrack(track)}
                  className="group flex items-center justify-between px-4 py-2.5 border-b transition-colors gap-3 cursor-pointer hover:bg-[var(--bg-elevated)]"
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
                          width={44}
                          height={44}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                      )}
                      {(isCurrent || isLoadingThis) && (
                        <div
                          className="absolute inset-0 flex items-center justify-center text-white"
                          style={{ backgroundColor: 'var(--bg-overlay)' }}
                        >
                          {isLoadingThis || isPlayingThis ? (
                            <Pause className="w-4 h-4 fill-current" />
                          ) : (
                            <Play className="w-4 h-4 fill-current ml-0.5" />
                          )}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <h4
                        className="text-[14px] font-medium font-sans truncate leading-snug"
                        style={{ color: isCurrent ? 'var(--accent)' : 'var(--text-primary)' }}
                      >
                        {track.title}
                      </h4>
                      <p className="text-[12px] truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                        {track.artistId ? (
                          <Link
                            to={`/artist/${track.artistId}`}
                            className="hover:underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {track.artistName || track.artist?.name || 'Artist'}
                          </Link>
                        ) : (
                          track.artistName || 'Artist'
                        )}
                        {track.albumTitle && (
                          track.albumId ? (
                            <>
                              {' · '}
                              <Link
                                to={`/album/${track.albumId}`}
                                className="hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {track.albumTitle}
                              </Link>
                            </>
                          ) : (
                            ` · ${track.albumTitle}`
                          )
                        )}
                      </p>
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
        </section>
      )}

      {/* External Discovery Section */}
      {showExternal && (
        <section className="space-y-2.5 min-w-0">
          <h2
            className="text-base sm:text-lg font-bold font-editorial-display"
            style={{ color: 'var(--text-primary)' }}
          >
            Songs
          </h2>

          <div className="min-w-0">
            {externalTracks.map((ext) => {
              const normalized = normalizeTrackMetadata(ext.title, ext.artistName);
              const isCurrentExt =
                activeTrack?.id === ext.id ||
                activeTrack?.trackId === ext.id ||
                activeTrack?.externalId === ext.externalId ||
                (activeTrack?.title === ext.title && activeTrack?.artist === ext.artistName);
              const isLoadingExt = isCurrentExt && (playbackState === 'loading' || playbackState === 'buffering');
              const isPlayingExt = isCurrentExt && playbackState === 'playing';
              const durationText = formatOptionalDuration(ext.durationMs);

              return (
                <div
                  key={ext.id}
                  onClick={() => ext.isPlayable && handlePlayExternalTrack(ext)}
                  className={`group flex items-center justify-between px-4 py-2.5 border-b transition-colors gap-3 ${
                    ext.isPlayable ? 'cursor-pointer hover:bg-[var(--bg-elevated)]' : 'opacity-60'
                  }`}
                  style={{
                    backgroundColor: isCurrentExt ? 'var(--bg-active)' : undefined,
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
                      {ext.artworkUrl ? (
                        <img
                          src={ext.artworkUrl}
                          alt={normalized.title}
                          width={44}
                          height={44}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                      )}
                      {ext.isPlayable && (isCurrentExt || isLoadingExt) && (
                        <div
                          className="absolute inset-0 flex items-center justify-center text-white"
                          style={{ backgroundColor: 'var(--bg-overlay)' }}
                        >
                          {isLoadingExt || isPlayingExt ? (
                            <Pause className="w-4 h-4 fill-current" />
                          ) : (
                            <Play className="w-4 h-4 fill-current ml-0.5" />
                          )}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <h4
                          className="text-[14px] font-medium font-sans truncate leading-snug"
                          style={{ color: isCurrentExt ? 'var(--accent)' : 'var(--text-primary)' }}
                        >
                          {normalized.title}
                        </h4>
                        {ext.isOfficialArtist && (
                          <BadgeCheck
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--accent)' }}
                            aria-label="Official Artist"
                          />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 min-w-0 mt-0.5">
                        <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                          {normalized.artist}
                          {ext.albumTitle && ` · ${ext.albumTitle}`}
                        </p>
                        <span
                          className="text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-default)',
                          }}
                        >
                          {ext.sourceProviders && ext.sourceProviders.length > 1
                            ? ext.sourceProviders.map(formatProviderLabel).join(' · ')
                            : ext.sourceAttribution || formatProviderLabel(ext.provider)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {ext.isPlayable ? (
                      <>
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
                            setMenuTrack({
                              id: ext.id,
                              title: ext.title,
                              artistName: ext.artistName,
                              albumTitle: ext.albumTitle,
                              artworkUrl: ext.artworkUrl,
                              durationMs: ext.durationMs,
                              provider: ext.provider,
                              externalId: ext.externalId,
                              isPlayable: ext.isPlayable,
                            });
                          }}
                          className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--bg-active)]"
                          style={{ color: 'var(--text-secondary)' }}
                          title="Track options"
                          aria-label={`More actions for ${normalized.title}`}
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <div
                        className="flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-full"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          border: '1px solid var(--border-default)',
                          color: 'var(--text-muted)',
                        }}
                        title="Metadata only — stream unavailable from source"
                      >
                        <Info className="w-3.5 h-3.5 opacity-60" />
                        <span>Metadata only</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {results.continuation && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={handleLoadMoreSongs}
                disabled={isLoadingMore}
                className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: 'var(--border-width) solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent)' }} />}
                <span>{isLoadingMore ? 'Loading more...' : 'Load More Songs'}</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Albums Section */}
      {showAlbums && (
        <section className="space-y-3 min-w-0">
          <div className="flex items-center justify-between">
            <h2
              className="text-base sm:text-lg font-bold font-editorial-display flex items-center gap-2"
              style={{ color: 'var(--text-primary)' }}
            >
              <Disc3 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span>Albums</span>
            </h2>
            {hasQuery && results.albumsMeta && (
              <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                {results.albumsMeta.total} found
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {albums.map((album) => {
              const typeLabel = formatAlbumTypeLabel(album.albumType);
              return (
                <Link
                  key={album.id}
                  to={`/album/${album.id}`}
                  data-testid={`album-card-${album.id}`}
                  className="group flex flex-col gap-2 min-w-0"
                >
                  <CatalogArtwork
                    src={album.coverUrl}
                    alt={album.title}
                    fallbackKind="album"
                    rejectYoutubeThumbnails
                    className="aspect-square w-full rounded-xl"
                    imgClassName="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    iconClassName="w-9 h-9"
                  />

                  <div className="min-w-0 space-y-0.5">
                    <h4 className="text-sm font-medium font-sans truncate leading-snug" style={{ color: 'var(--text-primary)' }}>
                      {album.title}
                    </h4>
                    <p className="text-xs truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                      {[
                        album.artist?.name || 'Artist',
                        typeLabel,
                        album.releaseYear ? String(album.releaseYear) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>

          {activeTab === 'albums' && results.albumsMeta?.hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={handleLoadMoreAlbums}
                disabled={isLoadingMore}
                className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: 'var(--border-width) solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent)' }} />}
                <span>{isLoadingMore ? 'Loading more...' : 'Load More Albums'}</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Artists Section */}
      {showArtists && (
        <section className="space-y-3 min-w-0">
          <div className="flex items-center justify-between">
            <h2
              className="text-base sm:text-lg font-bold font-editorial-display flex items-center gap-2"
              style={{ color: 'var(--text-primary)' }}
            >
              <Sparkles className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
              <span>Artists</span>
            </h2>
            {hasQuery && results.artistsMeta && (
              <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                {results.artistsMeta.total} found
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {artists.map((artist) => (
              <Link
                key={artist.id}
                to={`/artist/${artist.id}`}
                data-testid={`artist-card-${artist.id}`}
                className="group flex flex-col items-center text-center gap-2 min-w-0"
              >
                <CatalogArtwork
                  src={artist.artworkUrl}
                  alt={artist.name}
                  fallbackKind="artist"
                  fallbackText={artist.name}
                  rejectYoutubeThumbnails
                  className="w-20 h-20 rounded-full text-lg"
                  imgClassName="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />

                <div className="min-w-0 w-full">
                  <div className="flex items-center justify-center gap-1 min-w-0">
                    <h4 className="text-xs sm:text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {artist.name}
                    </h4>
                    {artist.verified && (
                      <BadgeCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                    )}
                  </div>
                  <span className="text-[10px] uppercase tracking-wider block truncate" style={{ color: 'var(--text-muted)' }}>
                    {typeof artist.fanCount === 'number' && artist.fanCount > 0
                      ? `${artist.fanCount >= 1_000_000 ? `${(artist.fanCount / 1_000_000).toFixed(1)}M` : artist.fanCount >= 1_000 ? `${Math.round(artist.fanCount / 1_000)}K` : artist.fanCount} followers`
                      : typeof artist.albumCount === 'number' && artist.albumCount > 0
                        ? `${artist.albumCount} releases`
                        : 'Artist'}
                  </span>
                </div>
              </Link>
            ))}
          </div>

          {activeTab === 'artists' && results.artistsMeta?.hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={handleLoadMoreArtists}
                disabled={isLoadingMore}
                className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: 'var(--border-width) solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent)' }} />}
                <span>{isLoadingMore ? 'Loading more...' : 'Load More Artists'}</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Playlists Section */}
      {showPlaylists && (
        <section className="space-y-3 min-w-0">
          <h2
            className="text-base sm:text-lg font-bold font-editorial-display flex items-center gap-2"
            style={{ color: 'var(--text-primary)' }}
          >
            <ListMusic className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span>Playlists</span>
          </h2>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
            {playlists.map((pl) => (
              <Link
                key={pl.id}
                to={`/playlist/${pl.id}`}
                className="flex flex-col gap-2 group min-w-0"
              >
                <div
                  className="aspect-square w-full rounded-xl flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--accent)',
                  }}
                >
                  <ListMusic className="w-8 h-8 opacity-75" />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <h4 className="text-sm font-medium font-sans truncate leading-snug" style={{ color: 'var(--text-primary)' }}>
                    {pl.title}
                  </h4>
                  <p className="text-xs truncate leading-snug" style={{ color: 'var(--text-secondary)' }}>
                    By {pl.user?.profile?.displayName || 'User'}
                  </p>
                </div>
              </Link>
            ))}
            {externalPlaylists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => setQuery(pl.title)}
                className="text-left flex flex-col gap-2 group min-w-0"
              >
                <div
                  className="aspect-square w-full rounded-xl overflow-hidden flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--accent)',
                  }}
                >
                  {pl.artworkUrl ? (
                    <img
                      src={pl.artworkUrl}
                      alt={pl.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <ListMusic className="w-8 h-8 opacity-75" />
                  )}
                </div>
                <div className="min-w-0 space-y-0.5 w-full">
                  <h4 className="text-sm font-medium font-sans truncate leading-snug w-full" style={{ color: 'var(--text-primary)' }}>
                    {pl.title}
                  </h4>
                  <p className="text-xs truncate leading-snug w-full" style={{ color: 'var(--text-secondary)' }}>
                    {pl.channelName}
                    {pl.trackCount ? ` · ${pl.trackCount} tracks` : ''}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      <TrackActionSheet
        track={menuTrack}
        onClose={() => setMenuTrack(null)}
      />
    </div>
  );
};

export default SearchPage;
