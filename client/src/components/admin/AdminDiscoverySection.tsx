import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Eye,
  Loader2,
  Monitor,
  MoreHorizontal,
  Music2,
  Pencil,
  RotateCcw,
  Save,
  Search,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { catalogApi } from '../../api/catalog.api';
import {
  adminDiscoveryApi,
  CustomDiscoveryAlbumItem,
  CustomDiscoverySongItem,
  DiscoveryConfig,
  DiscoveryViewDto,
} from '../../api/discovery.api';
import { useUiStore } from '../../stores/ui.store';
import type { TrackDto } from '../../types/api.types';
import { isPreviewOnlyClientTrack } from '../../utils/search-relevance';
import { formatOptionalDuration } from '../../utils/title-cleaner';
import { DiscoveryView } from '../discovery/DiscoveryView';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { CustomAlbumBuilder } from './CustomAlbumBuilder';
import type { AdminSectionProps } from './admin-navigation';

function createEmptyConfig(): DiscoveryConfig {
  return {
    trendingSongs: {
      source: 'custom',
      limit: 12,
      customItems: [],
    },
    trendingAlbums: {
      source: 'custom',
      limit: 12,
      customItems: [],
    },
  };
}

export const AdminDiscoverySection: React.FC<AdminSectionProps> = ({
  refreshToken,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);
  const albumMutationLockRef = useRef(false);

  const [draft, setDraft] = useState<DiscoveryConfig>(createEmptyConfig());
  const [savedBaselineJson, setSavedBaselineJson] = useState<string>(() =>
    JSON.stringify(createEmptyConfig()),
  );
  const [isPublished, setIsPublished] = useState(false);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [hasPublished, setHasPublished] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isReorderingAlbums, setIsReorderingAlbums] = useState(false);
  const [publishMenuOpen, setPublishMenuOpen] = useState(false);
  const [confirmUnpublishOpen, setConfirmUnpublishOpen] = useState(false);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);

  const [previewView, setPreviewView] = useState<DiscoveryViewDto | null>(null);
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [actionError, setActionError] = useState<string | null>(null);

  const [trackQuery, setTrackQuery] = useState('');
  const [catalogTracks, setCatalogTracks] = useState<TrackDto[]>([]);
  const [knownTracksById, setKnownTracksById] = useState<Record<string, TrackDto>>({});
  const knownTracksRef = useRef<Record<string, TrackDto>>({});
  const [isSearchingTracks, setIsSearchingTracks] = useState(false);

  // Featured Song Note inline editing state
  const [editingNoteSongId, setEditingNoteSongId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const registerTracks = useCallback((tracks: TrackDto[]) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    setKnownTracksById((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const track of tracks) {
        if (track?.id) {
          next[track.id] = track;
          changed = true;
        }
      }
      if (changed) {
        knownTracksRef.current = next;
      }
      return changed ? next : prev;
    });
  }, []);

  const hydrateMissingTrackMetadata = useCallback(
    async (cfg: DiscoveryConfig) => {
      const ids = new Set<string>();
      for (const s of cfg.trendingSongs.customItems) {
        if (s.trackId && !knownTracksRef.current[s.trackId]) ids.add(s.trackId);
      }
      for (const a of cfg.trendingAlbums.customItems) {
        for (const tid of a.trackIds) {
          if (tid && !knownTracksRef.current[tid]) ids.add(tid);
        }
      }
      if (ids.size === 0) return;
      const settled = await Promise.allSettled(
        Array.from(ids).map((id) => catalogApi.getTrack(id)),
      );
      const found: TrackDto[] = [];
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value?.id) {
          found.push(res.value);
        }
      }
      if (found.length > 0) {
        registerTracks(found);
      }
    },
    [registerTracks],
  );

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(draft) !== savedBaselineJson,
    [draft, savedBaselineJson],
  );

  const playableSongPickerResults = useMemo(
    () => catalogTracks.filter((t) => !isPreviewOnlyClientTrack(t)),
    [catalogTracks],
  );

  // Close publishing menu on outside click / Escape
  useEffect(() => {
    if (!publishMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPublishMenuOpen(false);
    };
    const onDocClick = () => setPublishMenuOpen(false);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocClick);
    };
  }, [publishMenuOpen]);

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    setActionError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const res = await adminDiscoveryApi.getConfig();
      if (res.resolvedTracks && typeof res.resolvedTracks === 'object') {
        registerTracks(Object.values(res.resolvedTracks));
      }
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      setIsPublished(res.isPublished);
      setPublishedAt(res.publishedAt);
      setHasPublished(Boolean(res.published));
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
      void hydrateMissingTrackMetadata(res.draft);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to load Discovery configuration.');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      setIsLoading(false);
    }
  }, [onRefreshStateChange, registerTracks, hydrateMissingTrackMetadata]);

  const loadCatalogTracks = useCallback(
    async (q = '') => {
      setIsSearchingTracks(true);
      try {
        const tracks = await adminDiscoveryApi.searchCatalogTracks(q, 20);
        const safeTracks = Array.isArray(tracks) ? tracks : [];
        setCatalogTracks(safeTracks);
        registerTracks(safeTracks);
      } catch {
        setCatalogTracks([]);
      } finally {
        setIsSearchingTracks(false);
      }
    },
    [registerTracks],
  );

  useEffect(() => {
    void loadConfig();
    void loadCatalogTracks('');
  }, [loadConfig, loadCatalogTracks]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadConfig();
      void loadCatalogTracks(trackQuery);
    }
  }, [refreshToken, loadConfig, loadCatalogTracks, trackQuery]);

  const handleSaveDraft = async () => {
    setPublishMenuOpen(false);
    setIsSaving(true);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.saveDraft(draft);
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      addToast({ type: 'success', message: 'Discovery draft saved.' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save draft.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreview = async (bypassCache = false, focusConfig?: DiscoveryConfig) => {
    setPublishMenuOpen(false);
    setIsPreviewing(true);
    setActionError(null);
    try {
      const targetCfg = focusConfig ?? draft;
      const view = bypassCache
        ? await adminDiscoveryApi.refreshCache(targetCfg)
        : await adminDiscoveryApi.previewDraft(targetCfg);
      setPreviewView(view);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Preview failed.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      setIsPreviewing(false);
    }
  };

  const handlePublish = async (configOverride?: DiscoveryConfig) => {
    setPublishMenuOpen(false);
    setIsPublishing(true);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.publish(configOverride ?? draft);
      setDraft(res.published);
      setSavedBaselineJson(JSON.stringify(res.published));
      setIsPublished(true);
      setHasPublished(true);
      setPublishedAt(res.publishedAt);
      setPreviewView(res.view);
      addToast({ type: 'success', message: 'Discovery published.' });
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to publish Discovery.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
      return false;
    } finally {
      setIsPublishing(false);
    }
  };

  const handleUnpublish = async () => {
    setConfirmUnpublishOpen(false);
    setPublishMenuOpen(false);
    setActionError(null);
    try {
      await adminDiscoveryApi.unpublish();
      setIsPublished(false);
      addToast({ type: 'info', message: 'Public Discovery unpublished. Draft preserved.' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to unpublish.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    }
  };

  const handleRestore = async () => {
    setConfirmRestoreOpen(false);
    setPublishMenuOpen(false);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.restore();
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      addToast({ type: 'info', message: 'Draft restored from published version.' });
      void hydrateMissingTrackMetadata(res.draft);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to restore published configuration.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    }
  };

  // Single-click Save Album -> immediately persists & publishes to Live Discovery
  const handleSaveAndPublishAlbum = async (
    nextAlbums: CustomDiscoveryAlbumItem[],
    _mode: 'create' | 'edit',
    title: string,
  ): Promise<boolean> => {
    if (albumMutationLockRef.current) return false;
    albumMutationLockRef.current = true;
    setActionError(null);
    const nextConfig: DiscoveryConfig = {
      ...draft,
      trendingAlbums: {
        ...draft.trendingAlbums,
        customItems: nextAlbums,
      },
    };
    try {
      const res = await adminDiscoveryApi.publish(nextConfig);
      setDraft(res.published);
      setSavedBaselineJson(JSON.stringify(res.published));
      setIsPublished(true);
      setHasPublished(true);
      setPublishedAt(res.publishedAt);
      addToast({ type: 'success', message: `Saved and published "${title}" to Live Discovery.` });
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to publish "${title}".`;
      setActionError(msg);
      addToast({ type: 'error', message: msg });
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      albumMutationLockRef.current = false;
    }
  };

  const handleReorderAlbums = async (nextAlbums: CustomDiscoveryAlbumItem[]) => {
    if (albumMutationLockRef.current) return;
    albumMutationLockRef.current = true;
    setIsReorderingAlbums(true);
    setActionError(null);
    const prevDraft = draft;
    const nextConfig: DiscoveryConfig = {
      ...draft,
      trendingAlbums: {
        ...draft.trendingAlbums,
        customItems: nextAlbums,
      },
    };
    setDraft(nextConfig);
    try {
      if (isPublished && !hasUnsavedChanges) {
        const res = await adminDiscoveryApi.publish(nextConfig);
        setDraft(res.published);
        setSavedBaselineJson(JSON.stringify(res.published));
        setPublishedAt(res.publishedAt);
      } else {
        const res = await adminDiscoveryApi.saveDraft(nextConfig);
        setDraft(res.draft);
        setSavedBaselineJson(JSON.stringify(res.draft));
      }
    } catch (err: unknown) {
      setDraft(prevDraft);
      const msg = err instanceof Error ? err.message : 'Failed to save album order.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      albumMutationLockRef.current = false;
      setIsReorderingAlbums(false);
    }
  };

  const handleDeleteAlbum = async (nextAlbums: CustomDiscoveryAlbumItem[], deletedTitle: string) => {
    if (albumMutationLockRef.current) return;
    albumMutationLockRef.current = true;
    setActionError(null);
    const nextConfig: DiscoveryConfig = {
      ...draft,
      trendingAlbums: {
        ...draft.trendingAlbums,
        customItems: nextAlbums,
      },
    };
    try {
      if (isPublished && !hasUnsavedChanges) {
        const res = await adminDiscoveryApi.publish(nextConfig);
        setDraft(res.published);
        setSavedBaselineJson(JSON.stringify(res.published));
        setPublishedAt(res.publishedAt);
        addToast({ type: 'info', message: `Deleted "${deletedTitle}" from Live Discovery.` });
      } else {
        const res = await adminDiscoveryApi.saveDraft(nextConfig);
        setDraft(res.draft);
        setSavedBaselineJson(JSON.stringify(res.draft));
        addToast({ type: 'info', message: `Removed "${deletedTitle}" from Discovery draft.` });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to delete "${deletedTitle}".`;
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      albumMutationLockRef.current = false;
    }
  };

  const handlePreviewAlbum = (album: CustomDiscoveryAlbumItem) => {
    const previewConfig: DiscoveryConfig = {
      ...draft,
      trendingAlbums: {
        ...draft.trendingAlbums,
        customItems: [album],
      },
    };
    void handlePreview(false, previewConfig);
  };

  const handleAddCustomSong = (track: TrackDto) => {
    registerTracks([track]);
    if (draft.trendingSongs.customItems.some((i) => i.trackId === track.id)) {
      addToast({ type: 'info', message: `"${track.title}" is already in Featured Songs.` });
      return;
    }
    const item: CustomDiscoverySongItem = {
      id: `song-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      trackId: track.id,
      order: draft.trendingSongs.customItems.length,
      enabled: true,
      description: null,
      artworkUrl: null,
    };
    setDraft((prev) => ({
      ...prev,
      trendingSongs: {
        ...prev.trendingSongs,
        customItems: [...prev.trendingSongs.customItems, item],
      },
    }));
  };

  const handleMoveCustomSong = (idx: number, dir: -1 | 1) => {
    const items = [...draft.trendingSongs.customItems];
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    const [moved] = items.splice(idx, 1);
    items.splice(target, 0, moved);
    setDraft((prev) => ({
      ...prev,
      trendingSongs: {
        ...prev.trendingSongs,
        customItems: items.map((it, i) => ({ ...it, order: i })),
      },
    }));
  };

  const handleOpenNoteEditor = (item: CustomDiscoverySongItem) => {
    setEditingNoteSongId(item.id);
    setNoteDrafts((prev) => ({
      ...prev,
      [item.id]: prev[item.id] !== undefined ? prev[item.id] : (item.description || ''),
    }));
  };

  const handleSaveNote = (itemId: string) => {
    const nextDesc = (noteDrafts[itemId] ?? '').trim() || null;
    setDraft((prev) => ({
      ...prev,
      trendingSongs: {
        ...prev.trendingSongs,
        customItems: prev.trendingSongs.customItems.map((c) =>
          c.id === itemId ? { ...c, description: nextDesc } : c,
        ),
      },
    }));
    setEditingNoteSongId(null);
  };

  const handleCancelNote = (item: CustomDiscoverySongItem) => {
    setNoteDrafts((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setEditingNoteSongId(null);
  };

  if (isLoading) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Loading Discovery...</span>
      </div>
    );
  }

  return (
    <div data-testid="admin-discovery-section" className="space-y-6 min-w-0">
      {/* Compact Publishing Status Bar */}
      <div className="space-y-2 min-w-0">
        <div
          data-testid="discovery-status-bar"
          className="rounded-xl border px-3.5 py-2 flex items-center justify-between gap-2 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap text-xs">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor: isPublished ? 'var(--jam-indicator, #10b981)' : 'var(--text-muted)',
              }}
              aria-hidden="true"
            />
            <span
              data-testid="discovery-status-label"
              className="font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {isPublished ? 'Live' : 'Draft'}
            </span>
            {hasUnsavedChanges && (
              <span
                data-testid="discovery-unsaved-badge"
                className="text-[11px] font-medium"
                style={{ color: 'var(--accent)' }}
              >
                · Unsaved changes
              </span>
            )}
            {publishedAt && isPublished && (
              <span className="text-[11px] hidden sm:inline truncate" style={{ color: 'var(--text-muted)' }}>
                · Published {new Date(publishedAt).toLocaleString()}
              </span>
            )}
          </div>

          <div
            className="relative shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              data-testid="discovery-publish-menu-btn"
              onClick={() => setPublishMenuOpen((open) => !open)}
              aria-label="Publishing actions"
              aria-haspopup="menu"
              aria-expanded={publishMenuOpen}
              className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center hover:bg-[var(--bg-active)] transition-colors"
              style={{ color: 'var(--text-primary)' }}
            >
              {isPublishing || isSaving || isPreviewing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <MoreHorizontal className="w-4 h-4" />
              )}
            </button>

            {publishMenuOpen && (
              <div
                role="menu"
                data-testid="discovery-publish-menu"
                className="absolute right-0 top-full mt-1 z-30 w-48 rounded-xl py-1 border shadow-lg"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                }}
              >
                {(hasUnsavedChanges || !isPublished) && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="discovery-save-draft-btn"
                    disabled={isSaving}
                    onClick={() => void handleSaveDraft()}
                    className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)] disabled:opacity-50"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSaving ? 'Saving...' : 'Save Draft'}</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  data-testid="discovery-preview-btn"
                  disabled={isPreviewing}
                  onClick={() => void handlePreview(false)}
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)] disabled:opacity-50"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>{isPreviewing ? 'Loading Preview...' : 'Preview Draft'}</span>
                </button>

                {(!isPublished || hasUnsavedChanges) && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="discovery-publish-btn"
                    disabled={isPublishing}
                    onClick={() => void handlePublish()}
                    className="w-full px-3 py-2 text-left text-xs font-semibold flex items-center gap-2 hover:bg-[var(--bg-active)] disabled:opacity-50"
                    style={{ color: 'var(--accent)' }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{isPublishing ? 'Publishing...' : 'Publish'}</span>
                  </button>
                )}

                {hasPublished && (hasUnsavedChanges || !isPublished) && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="discovery-restore-btn"
                    onClick={() => {
                      setPublishMenuOpen(false);
                      if (hasUnsavedChanges) {
                        setConfirmRestoreOpen(true);
                      } else {
                        void handleRestore();
                      }
                    }}
                    className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--bg-active)]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore Published</span>
                  </button>
                )}

                {isPublished && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="discovery-unpublish-btn"
                    onClick={() => {
                      setPublishMenuOpen(false);
                      setConfirmUnpublishOpen(true);
                    }}
                    className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 hover:bg-[var(--danger-soft)]"
                    style={{ color: 'var(--danger)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Unpublish</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {actionError && (
          <div
            data-testid="discovery-admin-error"
            className="rounded-xl p-3 text-xs flex items-start gap-2 border"
            style={{
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
              borderColor: 'var(--danger)',
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
        )}
      </div>

      {/* Custom Albums */}
      <CustomAlbumBuilder
        albums={draft.trendingAlbums.customItems}
        onSaveAlbum={handleSaveAndPublishAlbum}
        onReorderAlbums={handleReorderAlbums}
        onDeleteAlbum={handleDeleteAlbum}
        onPreviewAlbum={handlePreviewAlbum}
        isReorderingAlbums={isReorderingAlbums}
        catalogTracks={catalogTracks}
        trackQuery={trackQuery}
        onTrackQueryChange={setTrackQuery}
        onSearchCatalogTracks={(q) => void loadCatalogTracks(q)}
        isSearchingTracks={isSearchingTracks}
        knownTracksById={knownTracksById}
        onRegisterTracks={registerTracks}
      />

      {/* Featured Songs */}
      <section className="space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
            Featured Songs ({draft.trendingSongs.customItems.length})
          </h3>
        </div>

        {/* Search & Add Song */}
        <div className="flex gap-2 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              data-testid="discovery-songs-search-input"
              value={trackQuery}
              onChange={(e) => setTrackQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void loadCatalogTracks(trackQuery)}
              placeholder="Search catalog tracks to feature..."
              className="w-full min-w-0 min-h-[40px] rounded-xl pl-8 pr-3 py-1.5 text-xs theme-input"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadCatalogTracks(trackQuery)}
            className="min-h-[40px] px-3.5 rounded-xl text-xs font-medium border shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {isSearchingTracks ? '...' : 'Search'}
          </button>
        </div>

        <div
          className="max-h-40 overflow-y-auto divide-y rounded-xl border"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {playableSongPickerResults.length === 0 ? (
            <p className="p-3 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
              No matching playable catalog tracks.
            </p>
          ) : (
            playableSongPickerResults.map((t) => {
              const alreadyAdded = draft.trendingSongs.customItems.some((i) => i.trackId === t.id);
              return (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-2 text-xs px-3 py-1.5 min-w-0"
                >
                  <span className="truncate min-w-0 flex-1" style={{ color: 'var(--text-primary)' }}>
                    {t.title} — {t.artistName || t.artist?.name || 'Artist'}
                  </span>
                  <button
                    type="button"
                    disabled={alreadyAdded}
                    onClick={() => handleAddCustomSong(t)}
                    className="min-h-[34px] px-3 rounded-full text-xs font-semibold theme-btn-primary shrink-0 disabled:opacity-50"
                  >
                    {alreadyAdded ? 'Added' : '+ Add'}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Selected Featured Song Rows (44x44 rounded-lg artwork, clean metadata, on-demand note editor) */}
        {draft.trendingSongs.customItems.length > 0 && (
          <div
            data-testid="featured-songs-list"
            className="rounded-xl border overflow-hidden min-w-0"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            {draft.trendingSongs.customItems.map((item, idx) => {
              const track = knownTracksById[item.trackId];
              const isEditingNote = editingNoteSongId === item.id;
              const coverSrc = track?.coverUrl || track?.artworkUrl || item.artworkUrl;
              const songTitle = track ? track.title : 'Unavailable track';
              const songArtist = track
                ? track.artistName || track.artist?.name || 'Unknown Artist'
                : 'Track unavailable in catalog';
              const durLabel = track ? formatOptionalDuration(track.durationMs) : null;

              return (
                <div
                  key={item.id}
                  data-testid={`featured-song-row-${idx}`}
                  className="px-3.5 py-2.5 border-b last:border-b-0 space-y-2 min-w-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span
                        className="w-5 text-[11px] font-mono text-right shrink-0 tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        #{idx + 1}
                      </span>

                      <div
                        className="w-11 h-11 aspect-square rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        {coverSrc ? (
                          <img
                            src={coverSrc}
                            alt={songTitle}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className="text-sm font-medium font-sans truncate leading-snug"
                          style={{ color: track ? 'var(--text-primary)' : 'var(--text-muted)' }}
                        >
                          {songTitle}
                        </p>
                        <p
                          className="text-xs truncate leading-snug"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {songArtist}
                          {durLabel ? ` · ${durLabel}` : ''}
                        </p>
                        {!isEditingNote && item.description && (
                          <p
                            data-testid={`featured-song-note-text-${item.id}`}
                            className="text-[11px] truncate mt-0.5"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {item.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        data-testid={`featured-song-note-edit-${item.id}`}
                        onClick={() =>
                          isEditingNote ? handleCancelNote(item) : handleOpenNoteEditor(item)
                        }
                        aria-label={item.description ? `Edit note for ${songTitle}` : `Add note for ${songTitle}`}
                        title={item.description ? 'Edit note' : 'Add note'}
                        className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)]"
                        style={{ color: item.description ? 'var(--accent)' : 'var(--text-secondary)' }}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveCustomSong(idx, -1)}
                        aria-label={`Move featured song ${idx + 1} up`}
                        className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)] disabled:opacity-30"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === draft.trendingSongs.customItems.length - 1}
                        onClick={() => handleMoveCustomSong(idx, 1)}
                        aria-label={`Move featured song ${idx + 1} down`}
                        className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--bg-active)] disabled:opacity-30"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove featured song ${idx + 1}`}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            trendingSongs: {
                              ...prev.trendingSongs,
                              customItems: prev.trendingSongs.customItems
                                .filter((c) => c.id !== item.id)
                                .map((c, i) => ({ ...c, order: i })),
                            },
                          }))
                        }
                        className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[var(--danger-soft)]"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isEditingNote && (
                    <div className="flex items-center gap-1.5 pl-8 min-w-0">
                      <input
                        type="text"
                        data-testid={`featured-song-note-input-${item.id}`}
                        value={noteDrafts[item.id] ?? ''}
                        onChange={(e) =>
                          setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveNote(item.id);
                          } else if (e.key === 'Escape') {
                            handleCancelNote(item);
                          }
                        }}
                        placeholder="Optional featured note..."
                        className="flex-1 min-w-0 min-h-[36px] rounded-lg px-2.5 py-1 text-xs theme-input"
                      />
                      <button
                        type="button"
                        data-testid={`featured-song-note-save-${item.id}`}
                        onClick={() => handleSaveNote(item.id)}
                        aria-label="Save note"
                        className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center theme-btn-primary shrink-0"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid={`featured-song-note-cancel-${item.id}`}
                        onClick={() => handleCancelNote(item)}
                        aria-label="Cancel note edit"
                        className="min-w-[36px] min-h-[36px] rounded-lg border flex items-center justify-center shrink-0"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Draft Preview Drawer / Panel (Rendered ONLY on explicit preview trigger) */}
      {previewView && (
        <div
          data-testid="discovery-preview-panel"
          className="rounded-2xl border p-4 space-y-3 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Draft Preview
            </h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="discovery-preview-desktop-btn"
                onClick={() => setPreviewViewport('desktop')}
                className="min-h-[36px] px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border"
                style={
                  previewViewport === 'desktop'
                    ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)', borderColor: 'var(--button-primary-bg)' }
                    : { borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }
                }
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>Desktop</span>
              </button>
              <button
                type="button"
                data-testid="discovery-preview-mobile-btn"
                onClick={() => setPreviewViewport('mobile')}
                className="min-h-[36px] px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border"
                style={
                  previewViewport === 'mobile'
                    ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)', borderColor: 'var(--button-primary-bg)' }
                    : { borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }
                }
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>Mobile</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewView(null)}
                aria-label="Close preview"
                className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center hover:bg-[var(--bg-active)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            data-testid="discovery-preview-frame"
            className={
              previewViewport === 'mobile'
                ? 'mx-auto w-[390px] max-w-full rounded-xl border p-3.5 overflow-hidden'
                : 'w-full rounded-xl border p-3.5'
            }
            style={{
              backgroundColor: 'var(--bg-primary)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <DiscoveryView
              view={previewView}
              isPreviewMobile={previewViewport === 'mobile'}
            />
          </div>
        </div>
      )}

      <AdminConfirmDialog
        open={confirmUnpublishOpen}
        title="Unpublish Discovery"
        description="Remove public Discovery from the Home page? Your draft configuration will be preserved."
        confirmLabel="Unpublish"
        destructive
        onConfirm={() => void handleUnpublish()}
        onCancel={() => setConfirmUnpublishOpen(false)}
      />

      <AdminConfirmDialog
        open={confirmRestoreOpen}
        title="Discard Unsaved Draft Changes?"
        description="Restore the draft to match the last published Discovery configuration? Unsaved edits will be lost."
        confirmLabel="Restore Published"
        destructive
        onConfirm={() => void handleRestore()}
        onCancel={() => setConfirmRestoreOpen(false)}
      />
    </div>
  );
};
