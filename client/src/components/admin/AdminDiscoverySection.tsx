import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Compass,
  Eye,
  Loader2,
  Monitor,
  RotateCcw,
  Save,
  Search,
  Smartphone,
  Trash2,
} from 'lucide-react';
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
import { DiscoveryView } from '../discovery/DiscoveryView';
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
  const [previewView, setPreviewView] = useState<DiscoveryViewDto | null>(null);
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [actionError, setActionError] = useState<string | null>(null);

  const [trackQuery, setTrackQuery] = useState('');
  const [catalogTracks, setCatalogTracks] = useState<TrackDto[]>([]);
  const [knownTracksById, setKnownTracksById] = useState<Record<string, TrackDto>>({});
  const [isSearchingTracks, setIsSearchingTracks] = useState(false);

  const registerTracks = useCallback((tracks: TrackDto[]) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    setKnownTracksById((prev) => {
      const next = { ...prev };
      for (const track of tracks) {
        if (track?.id) {
          next[track.id] = track;
        }
      }
      return next;
    });
  }, []);

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(draft) !== savedBaselineJson,
    [draft, savedBaselineJson],
  );

  const playableSongPickerResults = useMemo(
    () => catalogTracks.filter((t) => !isPreviewOnlyClientTrack(t)),
    [catalogTracks],
  );

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    setActionError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const res = await adminDiscoveryApi.getConfig();
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      setIsPublished(res.isPublished);
      setPublishedAt(res.publishedAt);
      setHasPublished(Boolean(res.published));
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to load Discovery configuration.');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      setIsLoading(false);
    }
  }, [onRefreshStateChange]);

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
    setIsSaving(true);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.saveDraft(draft);
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      addToast({ type: 'success', message: 'Discovery draft saved.' });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to save draft.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreview = async (bypassCache = false) => {
    setIsPreviewing(true);
    setActionError(null);
    try {
      const view = bypassCache
        ? await adminDiscoveryApi.refreshCache(draft)
        : await adminDiscoveryApi.previewDraft(draft);
      setPreviewView(view);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handlePublish = async () => {
    setIsPublishing(true);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.publish(draft);
      setDraft(res.published);
      setSavedBaselineJson(JSON.stringify(res.published));
      setIsPublished(true);
      setHasPublished(true);
      setPublishedAt(res.publishedAt);
      setPreviewView(res.view);
      addToast({ type: 'success', message: 'Discovery configuration published.' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to publish Discovery configuration.';
      setActionError(msg);
      addToast({ type: 'error', message: msg });
    } finally {
      setIsPublishing(false);
    }
  };

  const handleUnpublish = async () => {
    setActionError(null);
    try {
      await adminDiscoveryApi.unpublish();
      setIsPublished(false);
      addToast({ type: 'info', message: 'Public Discovery unpublished. Draft preserved.' });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to unpublish.');
    }
  };

  const handleRestore = async () => {
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.restore();
      setDraft(res.draft);
      setSavedBaselineJson(JSON.stringify(res.draft));
      addToast({ type: 'info', message: 'Draft restored from last published configuration.' });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to restore published configuration.');
    }
  };

  const handleAddCustomSong = (track: TrackDto) => {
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

  const handleAlbumsChange = useCallback((nextAlbums: CustomDiscoveryAlbumItem[]) => {
    setDraft((prev) => ({
      ...prev,
      trendingAlbums: {
        ...prev.trendingAlbums,
        customItems: nextAlbums,
      },
    }));
  }, []);

  if (isLoading) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Loading Discovery management...</span>
      </div>
    );
  }

  return (
    <div data-testid="admin-discovery-section" className="space-y-5 min-w-0">
      {/* Header & Publishing Controls */}
      <div className="theme-card p-4 sm:p-5 space-y-4 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Compass className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                Discovery Sources &amp; Publishing
              </h2>
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                style={
                  isPublished
                    ? { backgroundColor: 'var(--bg-active)', color: 'var(--accent)' }
                    : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }
                }
              >
                {isPublished ? 'Published' : 'Unpublished'}
              </span>
              {hasUnsavedChanges && (
                <span
                  data-testid="discovery-unsaved-badge"
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent)',
                    color: 'var(--accent)',
                  }}
                >
                  Unsaved draft
                </span>
              )}
            </div>
            {publishedAt && (
              <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                Last published: {new Date(publishedAt).toLocaleString()}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="discovery-save-draft-btn"
              onClick={() => void handleSaveDraft()}
              disabled={isSaving}
              className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving...' : 'Save Draft'}</span>
            </button>
            <button
              type="button"
              data-testid="discovery-preview-btn"
              onClick={() => void handlePreview(false)}
              disabled={isPreviewing}
              className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{isPreviewing ? 'Loading...' : 'Preview Draft'}</span>
            </button>
            <button
              type="button"
              data-testid="discovery-publish-btn"
              onClick={() => void handlePublish()}
              disabled={isPublishing}
              className="theme-btn-primary min-h-[44px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isPublishing ? 'Publishing...' : 'Publish'}</span>
            </button>
            {isPublished && (
              <button
                type="button"
                data-testid="discovery-unpublish-btn"
                onClick={() => void handleUnpublish()}
                className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold border"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                Unpublish
              </button>
            )}
            {hasPublished && (
              <button
                type="button"
                data-testid="discovery-restore-btn"
                onClick={() => void handleRestore()}
                className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Published</span>
              </button>
            )}
          </div>
        </div>

        {actionError && (
          <div
            data-testid="discovery-admin-error"
            className="rounded-xl p-3 text-xs flex items-start gap-2"
            style={{
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
              border: '1px solid var(--danger)',
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Live Status Summary */}
        <div
          data-testid="discovery-onboarding-status"
          className="rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Public Status
            </span>
            <span className="font-semibold" style={{ color: isPublished ? 'var(--accent)' : 'var(--text-primary)' }}>
              {isPublished ? 'Published' : 'Unpublished'}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Featured Songs
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {`Custom (${draft.trendingSongs.customItems.filter((i) => i.enabled).length})`}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Custom Albums
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {`Custom (${draft.trendingAlbums.customItems.filter((i) => i.enabled).length})`}
            </span>
          </div>
        </div>
      </div>

      {/* Custom Album Builder */}
      <CustomAlbumBuilder
        albums={draft.trendingAlbums.customItems}
        onChange={handleAlbumsChange}
        catalogTracks={catalogTracks}
        trackQuery={trackQuery}
        onTrackQueryChange={setTrackQuery}
        onSearchCatalogTracks={(q) => void loadCatalogTracks(q)}
        isSearchingTracks={isSearchingTracks}
        knownTracksById={knownTracksById}
        onRegisterTracks={registerTracks}
      />

      {/* Custom Featured Songs */}
      <div className="theme-card p-4 sm:p-5 space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
            Featured Songs ({draft.trendingSongs.customItems.length})
          </h3>
        </div>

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
              placeholder="Search playable catalog tracks..."
              className="w-full min-w-0 min-h-[44px] rounded-xl pl-8 pr-3 py-2 text-xs border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => void loadCatalogTracks(trackQuery)}
            className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border shrink-0"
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
          className="max-h-44 overflow-y-auto divide-y rounded-xl border"
          style={{ borderColor: 'var(--border-default)' }}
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
                    className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold theme-btn-primary shrink-0 disabled:opacity-50"
                  >
                    {alreadyAdded ? 'Added' : '+ Add'}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-2">
          {draft.trendingSongs.customItems.map((item, idx) => {
            const track = knownTracksById[item.trackId];
            return (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border text-xs min-w-0"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                }}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    #{idx + 1} {track ? `${track.title} — ${track.artistName || track.artist?.name || ''}` : item.trackId}
                  </p>
                  <input
                    type="text"
                    value={item.description || ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        trendingSongs: {
                          ...prev.trendingSongs,
                          customItems: prev.trendingSongs.customItems.map((c) =>
                            c.id === item.id ? { ...c, description: e.target.value } : c,
                          ),
                        },
                      }))
                    }
                    placeholder="Optional featured note..."
                    className="w-full min-w-0 min-h-[44px] rounded-xl px-2.5 py-1.5 text-xs border"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  />
                </div>
                <div className="flex items-center gap-1 shrink-0 self-end sm:self-center">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMoveCustomSong(idx, -1)}
                    aria-label={`Move featured song ${idx + 1} up`}
                    className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center disabled:opacity-35"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === draft.trendingSongs.customItems.length - 1}
                    onClick={() => handleMoveCustomSong(idx, 1)}
                    aria-label={`Move featured song ${idx + 1} down`}
                    className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center disabled:opacity-35"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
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
                    className="min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Draft Preview (Desktop & Mobile) */}
      <div className="theme-card p-4 sm:p-5 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-default)' }}>
          <div>
            <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Live Draft Preview
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Renders the exact public Discovery layout with your current draft configuration.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="discovery-preview-desktop-btn"
              onClick={() => setPreviewViewport('desktop')}
              className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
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
              className="min-h-[44px] px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
              style={
                previewViewport === 'mobile'
                  ? { backgroundColor: 'var(--button-primary-bg)', color: 'var(--button-primary-text)', borderColor: 'var(--button-primary-bg)' }
                  : { borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }
              }
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Mobile (390px)</span>
            </button>
          </div>
        </div>

        {!previewView ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            Click <strong>Preview Draft</strong> above to render your unsaved Discovery layout.
          </div>
        ) : (
          <div
            data-testid="discovery-preview-frame"
            className={
              previewViewport === 'mobile'
                ? 'mx-auto w-[390px] max-w-full rounded-2xl border p-4 overflow-hidden'
                : 'w-full rounded-2xl border p-4'
            }
            style={{
              backgroundColor: 'var(--bg-primary)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <DiscoveryView
              view={previewView}
              isPreviewMobile={previewViewport === 'mobile'}
            />
          </div>
        )}
      </div>
    </div>
  );
};
