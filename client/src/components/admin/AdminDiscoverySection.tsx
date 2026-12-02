import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Compass,
  Eye,
  Globe,
  Loader2,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  adminDiscoveryApi,
  CustomDiscoveryAlbumItem,
  CustomDiscoverySongItem,
  DiscoveryAlbumSource,
  DiscoveryConfig,
  DiscoverySongSource,
  DiscoveryViewDto,
  LastFmStatusDto,
} from '../../api/discovery.api';
import { useUiStore } from '../../stores/ui.store';
import type { TrackDto } from '../../types/api.types';
import { DiscoveryView } from '../discovery/DiscoveryView';

function createEmptyConfig(): DiscoveryConfig {
  return {
    trendingSongs: {
      source: 'custom',
      lastfmMode: 'global',
      country: 'United States',
      limit: 12,
      customItems: [],
    },
    trendingAlbums: {
      source: 'custom',
      tags: ['indie', 'electronic', 'alternative', 'pop'],
      limit: 12,
      customItems: [],
    },
    lastfm: {
      enabled: true,
      refreshIntervalMinutes: 60,
      publicApprovalConfirmed: false,
      attributionText: 'Data provided by Last.fm',
    },
  };
}

export const AdminDiscoverySection: React.FC = () => {
  const { addToast } = useUiStore();

  const [draft, setDraft] = useState<DiscoveryConfig>(createEmptyConfig());
  const [isPublished, setIsPublished] = useState(false);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [hasPublished, setHasPublished] = useState(false);
  const [lastfmStatus, setLastfmStatus] = useState<LastFmStatusDto | null>(null);
  const [tagsInput, setTagsInput] = useState('indie, electronic, alternative, pop');

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [previewView, setPreviewView] = useState<DiscoveryViewDto | null>(null);
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [actionError, setActionError] = useState<string | null>(null);

  // Catalog search for Custom Songs & Custom Albums
  const [trackQuery, setTrackQuery] = useState('');
  const [catalogTracks, setCatalogTracks] = useState<TrackDto[]>([]);
  const [isSearchingTracks, setIsSearchingTracks] = useState(false);

  // New Custom Album form
  const [newAlbumTitle, setNewAlbumTitle] = useState('');
  const [newAlbumArtist, setNewAlbumArtist] = useState('');
  const [newAlbumArtwork, setNewAlbumArtwork] = useState('');
  const [newAlbumDesc, setNewAlbumDesc] = useState('');

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.getConfig();
      setDraft(res.draft);
      setTagsInput(res.draft.trendingAlbums.tags.join(', '));
      setIsPublished(res.isPublished);
      setPublishedAt(res.publishedAt);
      setHasPublished(Boolean(res.published));
      setLastfmStatus(res.lastfmStatus);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to load Discovery configuration.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadCatalogTracks = useCallback(async (q = '') => {
    setIsSearchingTracks(true);
    try {
      const tracks = await adminDiscoveryApi.searchCatalogTracks(q, 20);
      setCatalogTracks(tracks);
    } catch {
      setCatalogTracks([]);
    } finally {
      setIsSearchingTracks(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void loadCatalogTracks('');
  }, [loadConfig, loadCatalogTracks]);

  const parsedDraftWithTags = (): DiscoveryConfig => ({
    ...draft,
    trendingAlbums: {
      ...draft.trendingAlbums,
      tags: tagsInput
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    },
  });

  const handleSaveDraft = async () => {
    setIsSaving(true);
    setActionError(null);
    try {
      const next = parsedDraftWithTags();
      const res = await adminDiscoveryApi.saveDraft(next);
      setDraft(res.draft);
      setLastfmStatus(res.lastfmStatus);
      addToast({ type: 'success', message: 'Discovery draft saved.' });
    } catch (err: any) {
      setActionError(err?.message || 'Failed to save draft.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreview = async (bypassCache = false) => {
    setIsPreviewing(true);
    setActionError(null);
    try {
      const next = parsedDraftWithTags();
      const view = bypassCache
        ? await adminDiscoveryApi.refreshCache(next)
        : await adminDiscoveryApi.previewDraft(next);
      setPreviewView(view);
    } catch (err: any) {
      setActionError(err?.message || 'Preview failed.');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handlePublish = async () => {
    setIsPublishing(true);
    setActionError(null);
    try {
      const next = parsedDraftWithTags();
      const res = await adminDiscoveryApi.publish(next);
      setDraft(res.published);
      setIsPublished(true);
      setHasPublished(true);
      setPublishedAt(res.publishedAt);
      setPreviewView(res.view);
      addToast({ type: 'success', message: 'Discovery configuration published.' });
    } catch (err: any) {
      const msg = err?.message || 'Failed to publish Discovery configuration.';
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
    } catch (err: any) {
      setActionError(err?.message || 'Failed to unpublish.');
    }
  };

  const handleRestore = async () => {
    setActionError(null);
    try {
      const res = await adminDiscoveryApi.restore();
      setDraft(res.draft);
      setTagsInput(res.draft.trendingAlbums.tags.join(', '));
      addToast({ type: 'info', message: 'Draft restored from last published configuration.' });
    } catch (err: any) {
      setActionError(err?.message || 'Failed to restore published configuration.');
    }
  };

  const handleAddCustomSong = (track: TrackDto) => {
    if (draft.trendingSongs.customItems.some((i) => i.trackId === track.id)) {
      addToast({ type: 'info', message: `"${track.title}" is already in Custom Songs.` });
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

  const handleAddCustomAlbum = () => {
    if (!newAlbumTitle.trim() || !newAlbumArtist.trim()) {
      addToast({ type: 'error', message: 'Album title and artist name are required.' });
      return;
    }
    const album: CustomDiscoveryAlbumItem = {
      id: `alb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: newAlbumTitle.trim(),
      artistName: newAlbumArtist.trim(),
      artworkUrl: newAlbumArtwork.trim() || null,
      trackIds: [],
      order: draft.trendingAlbums.customItems.length,
      enabled: true,
      description: newAlbumDesc.trim() || null,
    };
    setDraft((prev) => ({
      ...prev,
      trendingAlbums: {
        ...prev.trendingAlbums,
        customItems: [...prev.trendingAlbums.customItems, album],
      },
    }));
    setNewAlbumTitle('');
    setNewAlbumArtist('');
    setNewAlbumArtwork('');
    setNewAlbumDesc('');
  };

  const handleArtworkFileUpload = async (
    file: File,
    onSuccess: (url: string) => void,
  ) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const res = await adminDiscoveryApi.uploadArtwork(dataUrl);
        onSuccess(res.artworkUrl);
        addToast({ type: 'success', message: 'Authorized artwork uploaded.' });
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Artwork upload failed.' });
      }
    };
    reader.readAsDataURL(file);
  };

  const usesLastFm =
    draft.trendingSongs.source === 'lastfm' ||
    draft.trendingAlbums.source === 'lastfm_tags';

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
      {/* Header & Action Bar */}
      <div className="theme-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h2 className="text-base font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
                Discovery Sources &amp; Publishing
              </h2>
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                style={
                  isPublished
                    ? { backgroundColor: 'var(--bg-active)', color: 'var(--accent)' }
                    : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }
                }
              >
                {isPublished ? 'Published' : 'Unpublished'}
              </span>
            </div>
            {publishedAt && (
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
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
              className="px-3 py-1.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5"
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
              className="px-3 py-1.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5"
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
              className="theme-btn-primary px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isPublishing ? 'Publishing...' : 'Publish'}</span>
            </button>
            {isPublished && (
              <button
                type="button"
                data-testid="discovery-unpublish-btn"
                onClick={() => void handleUnpublish()}
                className="px-3 py-1.5 rounded-full text-xs font-semibold border"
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
                className="px-3 py-1.5 rounded-full text-xs font-semibold border inline-flex items-center gap-1"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RotateCcw className="w-3 h-3" />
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

        {/* Onboarding & Live Status Summary */}
        <div
          data-testid="discovery-onboarding-status"
          className="rounded-xl p-3.5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs"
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
              Songs Source
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {draft.trendingSongs.source === 'lastfm'
                ? 'Last.fm'
                : `Custom (${draft.trendingSongs.customItems.filter((i) => i.enabled).length})`}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Albums Source
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {draft.trendingAlbums.source === 'lastfm_tags'
                ? 'Last.fm Tags'
                : `Custom (${draft.trendingAlbums.customItems.filter((i) => i.enabled).length})`}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Last.fm API
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {lastfmStatus?.configured ? 'Configured' : 'Missing Key'}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Last.fm Public Gate
            </span>
            <span
              className="font-semibold"
              style={{
                color: lastfmStatus?.publicApprovalConfirmed
                  ? 'var(--accent)'
                  : 'var(--text-secondary)',
              }}
            >
              {lastfmStatus?.publicApprovalConfirmed ? 'Approved' : 'Gated (false)'}
            </span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Last Refresh
            </span>
            <span className="font-semibold truncate block" style={{ color: 'var(--text-primary)' }}>
              {lastfmStatus?.lastSuccessfulRefreshAt
                ? new Date(lastfmStatus.lastSuccessfulRefreshAt).toLocaleTimeString()
                : 'Never'}
            </span>
          </div>
        </div>

        {/* Independent Source Selectors */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div
            className="rounded-xl p-3.5 space-y-2.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
            }}
          >
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Trending Songs Source
            </label>
            <select
              data-testid="discovery-songs-source-select"
              value={draft.trendingSongs.source}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  trendingSongs: {
                    ...prev.trendingSongs,
                    source: e.target.value as DiscoverySongSource,
                  },
                }))
              }
              className="w-full rounded-lg px-3 py-1.5 text-xs border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="custom">Custom Catalog Songs</option>
              <option value="lastfm">Last.fm Charts</option>
            </select>

            {draft.trendingSongs.source === 'lastfm' && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <select
                  value={draft.trendingSongs.lastfmMode}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      trendingSongs: {
                        ...prev.trendingSongs,
                        lastfmMode: e.target.value as 'global' | 'country',
                      },
                    }))
                  }
                  className="rounded-lg px-2.5 py-1.5 text-xs border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="global">Global Top Tracks</option>
                  <option value="country">Country Top Tracks</option>
                </select>
                {draft.trendingSongs.lastfmMode === 'country' ? (
                  <input
                    type="text"
                    value={draft.trendingSongs.country}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        trendingSongs: { ...prev.trendingSongs, country: e.target.value },
                      }))
                    }
                    placeholder="Country (e.g. United States)"
                    className="rounded-lg px-2.5 py-1.5 text-xs border"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                ) : (
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={draft.trendingSongs.limit}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        trendingSongs: { ...prev.trendingSongs, limit: Number(e.target.value) || 12 },
                      }))
                    }
                    placeholder="Track limit"
                    className="rounded-lg px-2.5 py-1.5 text-xs border"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}
              </div>
            )}
          </div>

          <div
            className="rounded-xl p-3.5 space-y-2.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-default)',
            }}
          >
            <label className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Trending Albums Source
            </label>
            <select
              data-testid="discovery-albums-source-select"
              value={draft.trendingAlbums.source}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  trendingAlbums: {
                    ...prev.trendingAlbums,
                    source: e.target.value as DiscoveryAlbumSource,
                  },
                }))
              }
              className="w-full rounded-lg px-3 py-1.5 text-xs border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="custom">Custom Album Collections</option>
              <option value="lastfm_tags">Last.fm Tag Charts</option>
            </select>

            {draft.trendingAlbums.source === 'lastfm_tags' && (
              <div className="space-y-1.5 pt-1">
                <input
                  type="text"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="Tags (comma-separated, e.g. indie, pop, electronic)"
                  className="w-full rounded-lg px-2.5 py-1.5 text-xs border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Last.fm provides tag-based album charts (`tag.getTopAlbums`), labeled accurately per tag.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Last.fm Status & Compliance Gate */}
        <div
          className="rounded-xl p-3.5 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-default)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              <Globe className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>Last.fm Integration &amp; Terms Compliance</span>
            </div>
            <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>API Key: {lastfmStatus?.configured ? 'Configured' : 'Missing'}</span>
              <span>·</span>
              <span>Cache: {lastfmStatus?.cacheStatus ?? 'idle'}</span>
              <button
                type="button"
                onClick={() => void handlePreview(true)}
                className="inline-flex items-center gap-1 underline"
                style={{ color: 'var(--accent)' }}
              >
                <RefreshCw className="w-3 h-3" />
                <span>Refresh Cache</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.lastfm.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    lastfm: { ...prev.lastfm, enabled: e.target.checked },
                  }))
                }
              />
              <span>Enable Last.fm provider</span>
            </label>

            <span
              data-testid="lastfm-approval-gate-status"
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: lastfmStatus?.publicApprovalConfirmed
                  ? 'var(--accent)'
                  : 'var(--text-secondary)',
              }}
            >
              Server Gate (LASTFM_PUBLIC_USE_APPROVED):{' '}
              {lastfmStatus?.publicApprovalConfirmed ? 'true (Approved)' : 'false (Gated)'}
            </span>
          </div>

          {usesLastFm && !lastfmStatus?.publicApprovalConfirmed && (
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Approval gate active: Last.fm images are never used, and public publishing of Last.fm sections is blocked until operator sets <code>LASTFM_PUBLIC_USE_APPROVED=true</code> on the server. Draft Preview remains available, and Custom Discovery can be published anytime.
            </p>
          )}
        </div>
      </div>

      {/* Custom Content Management */}
      {(draft.trendingSongs.source === 'custom' || draft.trendingAlbums.source === 'custom') && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Custom Songs */}
          <div className="theme-card p-4 space-y-3">
            <h3 className="text-sm font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Custom Trending Songs ({draft.trendingSongs.customItems.length})
            </h3>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5" style={{ color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  value={trackQuery}
                  onChange={(e) => setTrackQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void loadCatalogTracks(trackQuery)}
                  placeholder="Search playable catalog tracks..."
                  className="w-full rounded-lg pl-8 pr-3 py-1.5 text-xs border"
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
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                {isSearchingTracks ? '...' : 'Search'}
              </button>
            </div>

            <div className="max-h-36 overflow-y-auto space-y-1 border rounded-lg p-2" style={{ borderColor: 'var(--border-default)' }}>
              {catalogTracks.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 text-xs py-1">
                  <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                    {t.title} — {t.artistName || t.artist?.name || 'Artist'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleAddCustomSong(t)}
                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold theme-btn-primary shrink-0"
                  >
                    + Add
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-1.5">
              {draft.trendingSongs.customItems.map((item, idx) => {
                const track = catalogTracks.find((t) => t.id === item.trackId);
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 p-2 rounded-lg text-xs"
                    style={{ backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        #{idx + 1} {track ? `${track.title} — ${track.artistName || ''}` : item.trackId}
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
                        className="mt-1 w-full rounded px-2 py-0.5 text-[11px] border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                      />
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => handleMoveCustomSong(idx, -1)} className="p-1">
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button type="button" onClick={() => handleMoveCustomSong(idx, 1)} className="p-1">
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            trendingSongs: {
                              ...prev.trendingSongs,
                              customItems: prev.trendingSongs.customItems.filter((c) => c.id !== item.id),
                            },
                          }))
                        }
                        className="p-1"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Custom Albums */}
          <div className="theme-card p-4 space-y-3">
            <h3 className="text-sm font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Custom Trending Albums ({draft.trendingAlbums.customItems.length})
            </h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <input
                type="text"
                value={newAlbumTitle}
                onChange={(e) => setNewAlbumTitle(e.target.value)}
                placeholder="Album title"
                className="rounded-lg px-2.5 py-1.5 border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              />
              <input
                type="text"
                value={newAlbumArtist}
                onChange={(e) => setNewAlbumArtist(e.target.value)}
                placeholder="Artist name"
                className="rounded-lg px-2.5 py-1.5 border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              />
              <input
                type="text"
                value={newAlbumDesc}
                onChange={(e) => setNewAlbumDesc(e.target.value)}
                placeholder="Description (optional)"
                className="rounded-lg px-2.5 py-1.5 border"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              />
              <label
                className="rounded-lg px-2.5 py-1.5 border inline-flex items-center justify-center gap-1 cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                <Upload className="w-3 h-3" />
                <span>{newAlbumArtwork ? 'Artwork Ready' : 'Upload Artwork'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleArtworkFileUpload(file, setNewAlbumArtwork);
                  }}
                />
              </label>
            </div>
            <button
              type="button"
              onClick={handleAddCustomAlbum}
              className="theme-btn-primary px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Custom Album</span>
            </button>

            <div className="space-y-2">
              {draft.trendingAlbums.customItems.map((alb) => (
                <div
                  key={alb.id}
                  className="p-2.5 rounded-lg text-xs space-y-1.5"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {alb.title} — {alb.artistName} ({alb.trackIds.length} tracks)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          trendingAlbums: {
                            ...prev.trendingAlbums,
                            customItems: prev.trendingAlbums.customItems.filter((a) => a.id !== alb.id),
                          },
                        }))
                      }
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <select
                    value=""
                    onChange={(e) => {
                      const tid = e.target.value;
                      if (!tid || alb.trackIds.includes(tid)) return;
                      setDraft((prev) => ({
                        ...prev,
                        trendingAlbums: {
                          ...prev.trendingAlbums,
                          customItems: prev.trendingAlbums.customItems.map((a) =>
                            a.id === alb.id ? { ...a, trackIds: [...a.trackIds, tid] } : a,
                          ),
                        },
                      }));
                    }}
                    className="w-full rounded px-2 py-1 text-[11px] border"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                  >
                    <option value="">+ Add catalog track to album tracklist...</option>
                    {catalogTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title} — {t.artistName || 'Artist'}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Mandatory Draft Preview (Desktop & Mobile) */}
      <div className="theme-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border-default)' }}>
          <div>
            <h3 className="text-sm font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
              Live Draft Preview
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Uses the exact public Discovery component with your unsaved draft settings.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="discovery-preview-desktop-btn"
              onClick={() => setPreviewViewport('desktop')}
              className="px-2.5 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1 border"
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
              className="px-2.5 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1 border"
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
