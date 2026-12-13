/**
 * AdminPage Component — Consolidated 5-Tab Mobile-First Admin Console
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlignLeft,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  History,
  Loader2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  adminApi,
  AdminAuditItemDto,
  AdminLyricsExpectedMode,
  AdminLyricsValidationDto,
  AdminTrackLyricsDetailDto,
  AdminTrackLyricsListItemDto,
} from '../api/admin.api';
import {
  ADMIN_CORE_TABS,
  AdminCoreTab,
  AdminHealthStatus,
  AdminSectionRefreshState,
  AdminSubTab,
  buildAdminSearchParams,
  getCoreTabConfig,
  resolveAdminRoute,
  resolveLegacySection,
} from '../components/admin/admin-navigation';
import { AdminAuditLogsSection } from '../components/admin/AdminAuditLogsSection';
import { AdminAuthSecuritySection } from '../components/admin/AdminAuthSecuritySection';
import { AdminDiscoverySection } from '../components/admin/AdminDiscoverySection';
import { AdminEmergencySection } from '../components/admin/AdminEmergencySection';
import { AdminEqPresetsSection } from '../components/admin/AdminEqPresetsSection';
import { AdminHotCacheSection } from '../components/admin/AdminHotCacheSection';
import { AdminLiveOpsSection } from '../components/admin/AdminLiveOpsSection';
import { AdminMigrationsSection } from '../components/admin/AdminMigrationsSection';
import { AdminMusicSourcesSection } from '../components/admin/AdminMusicSourcesSection';
import { AdminStorageConfigSection } from '../components/admin/AdminStorageConfigSection';
import { AdminStorageDashboardSection } from '../components/admin/AdminStorageDashboardSection';
import { AdminStorageInventorySection } from '../components/admin/AdminStorageInventorySection';
import { AdminUsersSection } from '../components/admin/AdminUsersSection';
import { AdminVaultSection } from '../components/admin/AdminVaultSection';
import { LyricsAvailabilityBadge } from '../components/common/LyricsAvailabilityBadge';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { useUiStore } from '../stores/ui.store';
import { LyricsDto } from '../types/api.types';

const MAX_UPLOAD_BYTES = 256 * 1024;
const ALLOWED_EXT_RE = /\.(lrc|elrc|txt)$/i;

function formatOptionalDurationMs(ms?: number | null): string | null {
  if (!ms || ms <= 0) return null;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec <= 0) return null;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

function formatSec(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function formatAuditAction(action: string): string {
  switch (action) {
    case 'admin_lyrics_create':
      return 'Created Override';
    case 'admin_lyrics_edit':
      return 'Edited Override';
    case 'admin_lyrics_replace':
      return 'Replaced Lyrics';
    case 'admin_lyrics_delete':
      return 'Deleted Override';
    case 'admin_lyrics_refresh':
      return 'External Refresh';
    default:
      return action;
  }
}

function formatStatusAppearance(status: AdminHealthStatus, label?: string): {
  text: string;
  dotColor: string;
  textColor: string;
  borderColor: string;
} {
  switch (status) {
    case 'healthy':
      return {
        text: label || 'Healthy',
        dotColor: 'var(--jam-indicator, #10b981)',
        textColor: 'var(--text-primary)',
        borderColor: 'var(--border-default)',
      };
    case 'degraded':
      return {
        text: label || 'Degraded',
        dotColor: '#f59e0b',
        textColor: '#fbbf24',
        borderColor: 'rgba(245, 158, 11, 0.35)',
      };
    case 'error':
      return {
        text: label || 'Error',
        dotColor: 'var(--danger, #ef4444)',
        textColor: 'var(--danger, #ef4444)',
        borderColor: 'rgba(239, 68, 68, 0.4)',
      };
    case 'loading':
      return {
        text: label || 'Syncing',
        dotColor: 'var(--accent)',
        textColor: 'var(--text-secondary)',
        borderColor: 'var(--border-default)',
      };
    default:
      return {
        text: label || 'Pending',
        dotColor: 'var(--text-muted)',
        textColor: 'var(--text-muted)',
        borderColor: 'var(--border-default)',
      };
  }
}

export const AdminPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useUiStore();

  const resolvedRoute = useMemo(() => resolveAdminRoute(searchParams), [searchParams]);
  const activeTab = resolvedRoute.tab;
  const activeSub = resolvedRoute.sub;
  const activeTabConfig = useMemo(() => getCoreTabConfig(activeTab), [activeTab]);
  const activeViewKey = `${activeTab}/${activeSub ?? 'index'}`;

  useEffect(() => {
    if (resolvedRoute.wasLegacyOrNormalized) {
      setSearchParams(buildAdminSearchParams(resolvedRoute.tab, resolvedRoute.sub), {
        replace: true,
      });
    }
  }, [resolvedRoute, setSearchParams]);

  const selectCoreTab = useCallback(
    (nextTab: AdminCoreTab) => {
      const cfg = getCoreTabConfig(nextTab);
      setSearchParams(buildAdminSearchParams(nextTab, cfg.defaultSub), { replace: true });
    },
    [setSearchParams],
  );

  const selectSubTab = useCallback(
    (nextSub: AdminSubTab) => {
      setSearchParams(buildAdminSearchParams(activeTab, nextSub), { replace: true });
    },
    [activeTab, setSearchParams],
  );

  const handleNavigateSection = useCallback(
    (target: string) => {
      const dest = resolveLegacySection(target);
      setSearchParams(buildAdminSearchParams(dest.tab, dest.sub), { replace: true });
    },
    [setSearchParams],
  );

  const [refreshToken, setRefreshToken] = useState(0);
  const [sectionState, setSectionState] = useState<AdminSectionRefreshState>({
    loading: false,
    status: 'unknown',
  });

  // Reset per-view derived status badge cleanly when switching views
  useEffect(() => {
    setSectionState({ loading: false, status: 'unknown' });
  }, [activeViewKey]);

  const handleSectionRefreshState = useCallback((next: AdminSectionRefreshState) => {
    setSectionState(next);
  }, []);

  // Lyrics catalog state
  const [search, setSearch] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | 'enhanced' | 'standard' | 'plain' | 'unavailable'>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'available' | 'missing' | 'admin_override'>('all');
  const [page, setPage] = useState(1);
  const [catalogItems, setCatalogItems] = useState<AdminTrackLyricsListItemDto[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogTotalPages, setCatalogTotalPages] = useState(1);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Selected track + editor state
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminTrackLyricsDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorText, setEditorText] = useState('');
  const [expectedMode, setExpectedMode] = useState<AdminLyricsExpectedMode>('auto');
  const [uploadedFilename, setUploadedFilename] = useState<string | undefined>(undefined);

  // Live validation + controlled preview state
  const [validation, setValidation] = useState<AdminLyricsValidationDto | null>(null);
  const [previewDto, setPreviewDto] = useState<LyricsDto | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Isolated preview playhead (never touches AudioEngine)
  const [previewPlayheadSec, setPreviewPlayheadSec] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(false);

  // Global lyrics audit history
  const [auditItems, setAuditItems] = useState<AdminAuditItemDto[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const validateSeqRef = useRef(0);
  const lyricsRefreshInFlightRef = useRef(false);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await adminApi.listLyricsCatalog({
        search: search.trim() || undefined,
        format: formatFilter,
        availability: availabilityFilter,
        page,
        limit: 12,
      });
      setCatalogItems(res.items);
      setCatalogTotal(res.total);
      setCatalogTotalPages(res.totalPages);
    } catch (err: any) {
      const message = err?.message || 'Failed to load catalog.';
      setCatalogError(message);
      addToast({ type: 'error', message });
    } finally {
      setCatalogLoading(false);
    }
  }, [search, formatFilter, availabilityFilter, page, addToast]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await adminApi.getAuditHistory({ limit: 15 });
      setAuditItems(res.items);
    } catch {
      // ignore quietly on minor refresh
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const loadTrackDetail = useCallback(
    async (trackId: string, openWorkbench = false) => {
      setSelectedTrackId(trackId);
      setDetailLoading(true);
      setConfirmDeleteOpen(false);
      setPreviewPlaying(false);
      setPreviewPlayheadSec(0);
      try {
        const res = await adminApi.getTrackLyricsDetail(trackId);
        setDetail(res);
        setEditorText(res.rawEditableContent || '');
        setUploadedFilename(undefined);
        setExpectedMode('auto');
        setValidation(res.validation || null);
        setPreviewDto(res.lyrics || null);
        if (openWorkbench) {
          setEditorOpen(true);
        }
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Failed to inspect track.' });
      } finally {
        setDetailLoading(false);
      }
    },
    [addToast],
  );

  const isLyricsView = activeTab === 'catalog' && activeSub === 'lyrics';

  useEffect(() => {
    if (isLyricsView) {
      void loadCatalog();
      void loadAudit();
    }
  }, [isLyricsView, loadCatalog, loadAudit]);

  // Controlled preview timer (strictly UI-local)
  const previewMaxSec = useMemo(() => {
    const durMs = detail?.track.durationMs;
    if (durMs && durMs > 0) return Math.max(30, Math.ceil(durMs / 1000));
    return 240;
  }, [detail?.track.durationMs]);

  useEffect(() => {
    if (!previewPlaying) return;
    const timer = setInterval(() => {
      setPreviewPlayheadSec((prev) => {
        const next = Number((prev + 0.1).toFixed(2));
        if (next >= previewMaxSec) {
          setPreviewPlaying(false);
          return previewMaxSec;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [previewPlaying, previewMaxSec]);

  const runValidation = useCallback(
    async (text: string, mode: AdminLyricsExpectedMode, filename?: string) => {
      if (!text.trim()) {
        setValidation({
          valid: false,
          detectedFormat: 'unavailable',
          lineCount: 0,
          syncedLineCount: 0,
          wordTimestampCount: 0,
          errors: ['Lyrics content cannot be empty.'],
          warnings: [],
          summaryLines: ['No content'],
          syncedLyrics: null,
          plainLyrics: null,
        });
        setPreviewDto(null);
        return;
      }

      const seq = ++validateSeqRef.current;
      setIsValidating(true);
      try {
        const res = await adminApi.validateLyrics({
          content: text,
          expectedMode: mode,
          trackId: detail?.track.id,
          durationMs: detail?.track.durationMs,
          filename,
        });
        if (seq !== validateSeqRef.current) return;
        setValidation(res.validation);
        setPreviewDto(res.previewDto);
      } catch (err: any) {
        if (seq !== validateSeqRef.current) return;
        setValidation({
          valid: false,
          detectedFormat: 'unavailable',
          lineCount: 0,
          syncedLineCount: 0,
          wordTimestampCount: 0,
          errors: [err?.message || 'Validation failed.'],
          warnings: [],
          summaryLines: ['Validation error'],
          syncedLyrics: null,
          plainLyrics: null,
        });
        setPreviewDto(null);
      } finally {
        if (seq === validateSeqRef.current) {
          setIsValidating(false);
        }
      }
    },
    [detail?.track.id, detail?.track.durationMs],
  );

  // Debounced live validation when editing
  useEffect(() => {
    if (!editorOpen || !detail) return;
    const timer = setTimeout(() => {
      void runValidation(editorText, expectedMode, uploadedFilename);
    }, 300);
    return () => clearTimeout(timer);
  }, [editorOpen, editorText, expectedMode, uploadedFilename, detail, runValidation]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_EXT_RE.test(file.name)) {
      addToast({
        type: 'error',
        message: 'Unsupported file type. Upload .lrc, .elrc, or .txt files only.',
      });
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      addToast({
        type: 'error',
        message: `File too large (${Math.round(file.size / 1024)}KB). Max allowed size is 256KB.`,
      });
      return;
    }

    try {
      const raw = await file.text();
      const cleaned = raw.replace(/^\uFEFF/, '');
      setEditorText(cleaned);
      setUploadedFilename(file.name);
      setEditorOpen(true);
      setPreviewPlayheadSec(0);
      setPreviewPlaying(false);
      addToast({ type: 'success', message: `Loaded "${file.name}" into validator.` });
    } catch {
      addToast({ type: 'error', message: 'Failed to read selected UTF-8 file.' });
    }
  };

  const handleSaveLyrics = async () => {
    if (!detail) return;
    setIsSaving(true);
    try {
      const payload = {
        content: editorText,
        expectedMode,
        filename: uploadedFilename,
      };
      const res = detail.isAdminOverride
        ? await adminApi.replaceLyrics(detail.track.id, payload)
        : await adminApi.uploadLyrics(detail.track.id, payload);

      addToast({
        type: 'success',
        message: `Saved ${res.validation.detectedFormat} lyrics (${res.action}). Cache invalidated.`,
      });
      setEditorOpen(false);
      setUploadedFilename(undefined);
      await Promise.all([
        loadTrackDetail(detail.track.id),
        loadCatalog(),
        loadAudit(),
      ]);
    } catch (err: any) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to save lyrics.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRefreshExternal = async () => {
    if (!detail) return;
    setIsRefreshing(true);
    try {
      const res = await adminApi.refreshExternalLyrics(detail.track.id);
      addToast({
        type: res.preservedAdminOverride ? 'info' : 'success',
        message: res.message,
      });
      await Promise.all([
        loadTrackDetail(detail.track.id),
        loadCatalog(),
        loadAudit(),
      ]);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'External refresh failed.' });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleDeleteOverride = async () => {
    if (!detail) return;
    setIsDeleting(true);
    try {
      await adminApi.deleteAdminOverride(detail.track.id);
      setConfirmDeleteOpen(false);
      setEditorOpen(false);
      addToast({
        type: 'success',
        message: 'Admin lyrics override deleted. External fallback restored.',
      });
      await Promise.all([
        loadTrackDetail(detail.track.id),
        loadCatalog(),
        loadAudit(),
      ]);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Delete failed.' });
    } finally {
      setIsDeleting(false);
    }
  };

  const effectiveLoading = isLyricsView
    ? catalogLoading || auditLoading || detailLoading
    : sectionState.loading;

  const effectiveStatus: AdminHealthStatus = useMemo(() => {
    if (effectiveLoading) return 'loading';
    if (isLyricsView) {
      if (catalogError) return 'error';
      if (catalogItems.length > 0 || catalogTotal >= 0) return 'healthy';
      return 'unknown';
    }
    return sectionState.status ?? 'unknown';
  }, [effectiveLoading, isLyricsView, catalogError, catalogItems.length, catalogTotal, sectionState.status]);

  const statusAppearance = useMemo(
    () => formatStatusAppearance(effectiveStatus, isLyricsView ? undefined : sectionState.statusLabel),
    [effectiveStatus, isLyricsView, sectionState.statusLabel],
  );

  const handleHeaderRefresh = useCallback(async () => {
    if (effectiveLoading) return;
    if (isLyricsView) {
      if (lyricsRefreshInFlightRef.current) return;
      lyricsRefreshInFlightRef.current = true;
      try {
        const tasks: Array<Promise<unknown>> = [loadCatalog(), loadAudit()];
        if (selectedTrackId) {
          tasks.push(loadTrackDetail(selectedTrackId));
        }
        await Promise.all(tasks);
      } finally {
        lyricsRefreshInFlightRef.current = false;
      }
      return;
    }
    setRefreshToken((prev) => prev + 1);
  }, [effectiveLoading, isLyricsView, loadCatalog, loadAudit, loadTrackDetail, selectedTrackId]);

  return (
    <div
      data-testid="admin-page"
      className="max-w-6xl w-full mx-auto space-y-4 min-w-0 overflow-x-hidden animate-in fade-in duration-200"
      style={{ paddingBottom: 'calc(5rem + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Single Sticky Admin Header + 5 Core Tabs + Contextual Sub-Tabs */}
      <header
        data-testid="admin-header"
        className="sticky top-0 z-20 pt-0.5 pb-2.5 space-y-2.5 backdrop-blur-md border-b min-w-0 max-w-full"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-primary) 92%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              data-testid="admin-back-btn"
              onClick={() => navigate('/')}
              className="min-h-[44px] px-3 rounded-xl border inline-flex items-center gap-1.5 text-xs font-medium shrink-0 transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              aria-label="Back to App"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span className="hidden xs:inline">Back to App</span>
            </button>
            <h1
              className="text-base sm:text-lg font-sans font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              Admin Console
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="admin-header-status"
              data-status={effectiveStatus}
              className="min-h-[36px] px-2.5 py-1 rounded-full border inline-flex items-center gap-1.5 text-[11px] font-medium tabular-nums"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: statusAppearance.borderColor,
                color: statusAppearance.textColor,
              }}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${effectiveStatus === 'loading' ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: statusAppearance.dotColor }}
                aria-hidden="true"
              />
              <span>{statusAppearance.text}</span>
            </span>

            <button
              type="button"
              data-testid="admin-header-refresh"
              disabled={effectiveLoading}
              onClick={() => void handleHeaderRefresh()}
              aria-label="Refresh active section"
              className="min-h-[44px] px-3 rounded-xl border inline-flex items-center gap-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${effectiveLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Five Core Tabs — Single Horizontal Row */}
        <nav
          role="tablist"
          aria-label="Admin sections"
          data-testid="admin-core-tabs"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            const idx = ADMIN_CORE_TABS.findIndex((c) => c.id === activeTab);
            if (idx === -1) return;
            const nextIdx =
              e.key === 'ArrowRight'
                ? (idx + 1) % ADMIN_CORE_TABS.length
                : (idx - 1 + ADMIN_CORE_TABS.length) % ADMIN_CORE_TABS.length;
            selectCoreTab(ADMIN_CORE_TABS[nextIdx].id);
          }}
          className="flex flex-nowrap items-center gap-1.5 pb-0.5 max-w-full min-w-0 overflow-x-auto no-scrollbar"
        >
          {ADMIN_CORE_TABS.map((core) => {
            const isSelected = activeTab === core.id;
            return (
              <button
                key={core.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`admin-core-tab-${core.id}`}
                onClick={() => selectCoreTab(core.id)}
                className="min-h-[40px] px-3 sm:px-3.5 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors"
                style={
                  isSelected
                    ? {
                        backgroundColor: 'var(--button-primary-bg)',
                        color: 'var(--button-primary-text)',
                        borderColor: 'var(--button-primary-bg)',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-secondary)',
                        borderColor: 'var(--border-default)',
                      }
                }
              >
                {core.label}
              </button>
            );
          })}
        </nav>

        {/* Contextual Sub-Tabs (Omitted on Sources) */}
        {activeTabConfig.subTabs.length > 0 && (
          <nav
            role="tablist"
            aria-label={`${activeTabConfig.label} views`}
            data-testid="admin-sub-tabs"
            className="flex flex-nowrap items-center gap-1.5 pt-0.5 max-w-full min-w-0 overflow-x-auto no-scrollbar"
          >
            {activeTabConfig.subTabs.map((subItem) => {
              const isSelected = activeSub === subItem.id;
              return (
                <button
                  key={subItem.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`admin-sub-tab-${subItem.id}`}
                  onClick={() => selectSubTab(subItem.id)}
                  className="min-h-[36px] px-2.5 sm:px-3 rounded-lg text-[11px] font-medium border whitespace-nowrap shrink-0 transition-colors"
                  style={
                    isSelected
                      ? {
                          backgroundColor: 'var(--bg-active)',
                          color: 'var(--text-primary)',
                          borderColor: 'var(--accent)',
                        }
                      : {
                          backgroundColor: 'transparent',
                          color: 'var(--text-secondary)',
                          borderColor: 'var(--border-default)',
                        }
                  }
                >
                  {subItem.label}
                </button>
              );
            })}
          </nav>
        )}
      </header>

      {/* Active Section Content */}
      <div className="w-full min-w-0 space-y-4">
        {activeTab === 'overview' && activeSub === 'summary' && (
          <AdminStorageDashboardSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
            onNavigateSection={handleNavigateSection}
          />
        )}
        {activeTab === 'overview' && activeSub === 'live-ops' && (
          <AdminLiveOpsSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}

        {activeTab === 'catalog' && activeSub === 'vault' && (
          <AdminVaultSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'catalog' && activeSub === 'discovery' && (
          <AdminDiscoverySection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'catalog' && activeSub === 'eq-presets' && (
          <AdminEqPresetsSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}

        {activeTab === 'storage' && activeSub === 'config' && (
          <AdminStorageConfigSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'storage' && activeSub === 'hot-cache' && (
          <AdminHotCacheSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'storage' && activeSub === 'migrations' && (
          <AdminMigrationsSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'storage' && activeSub === 'inventory' && (
          <AdminStorageInventorySection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}

        {activeTab === 'sources' && (
          <AdminMusicSourcesSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
            onNavigateSection={handleNavigateSection}
          />
        )}

        {activeTab === 'system' && activeSub === 'emergency' && (
          <AdminEmergencySection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'system' && activeSub === 'audit' && (
          <AdminAuditLogsSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'system' && activeSub === 'security' && (
          <AdminAuthSecuritySection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}
        {activeTab === 'system' && activeSub === 'users' && (
          <AdminUsersSection
            refreshToken={refreshToken}
            hideSectionHeader
            onRefreshStateChange={handleSectionRefreshState}
          />
        )}

        {isLyricsView && (
            <div data-testid="admin-lyrics-section" className="space-y-4 min-w-0">
              {/* Compact Filter & Pagination Toolbar */}
              <div
                className="rounded-2xl p-3 sm:p-4 space-y-2.5 border min-w-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                }}
              >
                <div className="flex flex-col sm:flex-row gap-2 min-w-0">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      data-testid="admin-lyrics-search"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Search tracks or artists..."
                      className="w-full min-w-0 pl-9 pr-3 py-2 min-h-[40px] rounded-xl text-xs sm:text-sm theme-input"
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:flex gap-2 shrink-0">
                    <select
                      aria-label="Filter by lyrics format"
                      value={formatFilter}
                      onChange={(e) => {
                        setFormatFilter(e.target.value as any);
                        setPage(1);
                      }}
                      className="w-full sm:w-auto px-3 py-2 min-h-[40px] rounded-xl text-xs theme-input"
                    >
                      <option value="all">All Formats</option>
                      <option value="enhanced">Enhanced LRC</option>
                      <option value="standard">Standard LRC</option>
                      <option value="plain">Plain Lyrics</option>
                      <option value="unavailable">Unavailable</option>
                    </select>

                    <select
                      aria-label="Filter by availability"
                      value={availabilityFilter}
                      onChange={(e) => {
                        setAvailabilityFilter(e.target.value as any);
                        setPage(1);
                      }}
                      className="w-full sm:w-auto px-3 py-2 min-h-[40px] rounded-xl text-xs theme-input"
                    >
                      <option value="all">All Sources</option>
                      <option value="admin_override">Admin Curated</option>
                      <option value="available">Has Lyrics</option>
                      <option value="missing">Missing</option>
                    </select>
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t text-[11px]"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  <span className="tabular-nums">{catalogTotal} track{catalogTotal === 1 ? '' : 's'}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1 || catalogLoading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)' }}
                    >
                      Prev
                    </button>
                    <span className="tabular-nums">{page} / {catalogTotalPages}</span>
                    <button
                      type="button"
                      disabled={page >= catalogTotalPages || catalogLoading}
                      onClick={() => setPage((p) => p + 1)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)' }}
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>

              {/* Main Workspace Grid: Catalog List + Track Inspector/Editor */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
                {/* Catalog List */}
                <div
                  className="lg:col-span-5 rounded-2xl border overflow-hidden min-w-0"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                  }}
                >
                  {catalogLoading ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                      <span>Loading catalog...</span>
                    </div>
                  ) : catalogItems.length === 0 ? (
                    <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                      No tracks match your filters.
                    </div>
                  ) : (
                    <div>
                      {catalogItems.map((item) => {
                        const isSelected = selectedTrackId === item.trackId;
                        const itemDuration = formatOptionalDurationMs(item.durationMs);
                        return (
                          <button
                            key={item.trackId}
                            type="button"
                            data-testid={`admin-track-row-${item.trackId}`}
                            onClick={() => void loadTrackDetail(item.trackId)}
                            className="w-full text-left flex items-center justify-between gap-2.5 px-3.5 py-2.5 transition-colors border-b"
                            style={{
                              backgroundColor: isSelected ? 'var(--bg-active)' : 'transparent',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <div
                                className="w-10 h-10 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                                style={{ backgroundColor: 'var(--bg-elevated)' }}
                              >
                                {item.coverUrl ? (
                                  <img src={item.coverUrl} alt={item.title} className="w-full h-full object-cover" />
                                ) : (
                                  <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                                    {item.title}
                                  </span>
                                  {item.isAdminOverride && (
                                    <span
                                      className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase shrink-0"
                                      style={{
                                        backgroundColor: 'var(--accent-soft)',
                                        color: 'var(--accent)',
                                      }}
                                    >
                                      Curated
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                                  {item.artistName}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <LyricsAvailabilityBadge format={item.format} compact />
                              {itemDuration && (
                                <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                  {itemDuration}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Selected Track Inspector & Editor */}
                <div className="lg:col-span-7 space-y-4 min-w-0">
                  {detailLoading ? (
                    <div
                      className="rounded-2xl border p-8 flex items-center justify-center gap-2 text-xs"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                    >
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                      <span>Loading track lyrics...</span>
                    </div>
                  ) : !detail ? (
                    <div
                      className="rounded-2xl border p-6 text-center space-y-1.5"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                    >
                      <FileText className="w-6 h-6 mx-auto opacity-50" style={{ color: 'var(--text-muted)' }} />
                      <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                        Select a track to manage lyrics
                      </p>
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                        Inspect cached lyrics, upload LRC/ELRC, preview sync, or manage overrides.
                      </p>
                    </div>
                  ) : (
                    <div
                      data-testid="admin-track-detail"
                      className="rounded-2xl border p-4 space-y-4 min-w-0"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                    >
                      {/* Track Header */}
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="w-11 h-11 rounded-lg overflow-hidden shrink-0 flex items-center justify-center"
                            style={{ backgroundColor: 'var(--bg-elevated)' }}
                          >
                            {detail.track.coverUrl ? (
                              <img src={detail.track.coverUrl} alt={detail.track.title} className="w-full h-full object-cover" />
                            ) : (
                              <Music2 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {detail.track.title}
                            </h3>
                            <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                              {detail.track.artistName}
                              {detail.track.albumTitle ? ` · ${detail.track.albumTitle}` : ''}
                              {formatOptionalDurationMs(detail.track.durationMs)
                                ? ` · ${formatOptionalDurationMs(detail.track.durationMs)}`
                                : ''}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                              <LyricsAvailabilityBadge format={detail.format} compact />
                              <span
                                data-testid="admin-detail-source"
                                className="px-2 py-0.5 rounded-full text-[10px] font-medium border"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  borderColor: 'var(--border-default)',
                                  color: detail.isAdminOverride ? 'var(--accent)' : 'var(--text-secondary)',
                                }}
                              >
                                {detail.sourceLabel}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid="admin-open-editor-btn"
                            onClick={() => setEditorOpen((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-semibold theme-btn-primary"
                          >
                            <AlignLeft className="w-3.5 h-3.5" />
                            <span>
                              {editorOpen
                                ? 'Close Editor'
                                : detail.isAdminOverride
                                  ? 'Edit Override'
                                  : detail.format !== 'unavailable'
                                    ? 'Replace Lyrics'
                                    : 'Add Lyrics'}
                            </span>
                          </button>

                          <button
                            type="button"
                            data-testid="admin-refresh-external-btn"
                            disabled={isRefreshing}
                            onClick={() => void handleRefreshExternal()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-medium border disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                            <span>Refresh</span>
                          </button>

                          {detail.isAdminOverride && (
                            <button
                              type="button"
                              data-testid="admin-delete-override-btn"
                              onClick={() => setConfirmDeleteOpen(true)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-medium border"
                              style={{
                                backgroundColor: 'var(--danger-soft)',
                                borderColor: 'var(--danger)',
                                color: 'var(--danger)',
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Destructive Confirmation Banner */}
                      {confirmDeleteOpen && (
                        <div
                          data-testid="admin-delete-confirm"
                          className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3"
                          style={{
                            backgroundColor: 'var(--danger-soft)',
                            borderColor: 'var(--danger)',
                          }}
                        >
                          <p className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                            Delete only the Admin lyrics override? The track stays intact and falls back to LRCLIB.
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOpen(false)}
                              className="px-3 py-1 rounded-full text-xs font-medium border"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              data-testid="admin-confirm-delete-btn"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteOverride()}
                              className="px-3 py-1 rounded-full text-xs font-semibold text-white disabled:opacity-50"
                              style={{ backgroundColor: 'var(--danger)' }}
                            >
                              {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Upload & Paste Editor */}
                      {editorOpen && (
                        <div className="space-y-3 pt-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <select
                              aria-label="Expected lyrics format"
                              value={expectedMode}
                              onChange={(e) => setExpectedMode(e.target.value as AdminLyricsExpectedMode)}
                              className="px-2.5 py-1.5 rounded-lg text-xs theme-input"
                            >
                              <option value="auto">Auto Detect</option>
                              <option value="enhanced">Enhanced LRC (&lt;mm:ss.xx&gt;)</option>
                              <option value="standard">Standard LRC ([mm:ss.xx])</option>
                              <option value="plain">Plain Lyrics (.txt)</option>
                            </select>

                            <div>
                              <input
                                ref={fileInputRef}
                                type="file"
                                accept=".lrc,.elrc,.txt,text/plain"
                                className="hidden"
                                onChange={handleFileUpload}
                              />
                              <button
                                type="button"
                                data-testid="admin-upload-file-btn"
                                onClick={() => fileInputRef.current?.click()}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--text-primary)',
                                }}
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>Upload .lrc / .elrc / .txt</span>
                              </button>
                            </div>
                          </div>

                          {uploadedFilename && (
                            <p className="text-[11px]" style={{ color: 'var(--accent)' }}>
                              Loaded: <span className="font-mono">{uploadedFilename}</span>
                            </p>
                          )}

                          <textarea
                            data-testid="admin-lyrics-textarea"
                            value={editorText}
                            onChange={(e) => setEditorText(e.target.value)}
                            rows={8}
                            spellCheck={false}
                            placeholder="[00:12.00]<00:12.00>First <00:12.50>word <00:13.00>here..."
                            className="w-full p-3 rounded-xl text-xs font-mono leading-relaxed theme-input overflow-y-auto resize-y"
                          />

                          {/* Validation Report */}
                          {validation && (
                            <div
                              data-testid="admin-validation-report"
                              className="p-3 rounded-xl border space-y-1.5 text-xs"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: validation.errors.length > 0 ? 'var(--danger)' : 'var(--border-default)',
                              }}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {isValidating ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
                                  ) : validation.valid ? (
                                    <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--jam-indicator)' }} />
                                  ) : (
                                    <XCircle className="w-3.5 h-3.5" style={{ color: 'var(--danger)' }} />
                                  )}
                                  <span>{validation.summaryLines.join(' · ')}</span>
                                </div>
                                <LyricsAvailabilityBadge format={validation.detectedFormat} compact />
                              </div>

                              {validation.errors.map((errMsg, idx) => (
                                <p key={`err-${idx}`} className="flex items-start gap-1.5 text-[11px]" style={{ color: 'var(--danger)' }}>
                                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{errMsg}</span>
                                </p>
                              ))}

                              {validation.warnings.map((warnMsg, idx) => (
                                <p key={`warn-${idx}`} className="flex items-start gap-1.5 text-[11px]" style={{ color: 'var(--accent)' }}>
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{warnMsg}</span>
                                </p>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void runValidation(editorText, expectedMode, uploadedFilename)}
                              className="px-3 py-1.5 rounded-full text-xs font-medium border"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Re-validate
                            </button>
                            <button
                              type="button"
                              data-testid="admin-save-lyrics-btn"
                              disabled={isSaving || isValidating || !validation?.valid}
                              onClick={() => void handleSaveLyrics()}
                              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-45"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>{isSaving ? 'Saving...' : 'Save Curated Lyrics'}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Controlled Lyrics Preview */}
                      <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                            Synchronized Preview
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              data-testid="admin-preview-toggle-btn"
                              onClick={() => setPreviewPlaying((p) => !p)}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-medium border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {previewPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                              <span>{previewPlaying ? 'Pause' : 'Play'}</span>
                            </button>
                            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {formatSec(previewPlayheadSec)} / {formatSec(previewMaxSec)}
                            </span>
                          </div>
                        </div>

                        <input
                          type="range"
                          aria-label="Preview timeline scrub"
                          data-testid="admin-preview-slider"
                          min={0}
                          max={previewMaxSec}
                          step={0.1}
                          value={previewPlayheadSec}
                          onChange={(e) => {
                            setPreviewPlaying(false);
                            setPreviewPlayheadSec(parseFloat(e.target.value));
                          }}
                          className="w-full accent-[var(--accent)]"
                        />

                        <LyricsViewer
                          trackId={detail.track.id}
                          trackTitle={detail.track.title}
                          artist={detail.track.artistName}
                          currentPlayheadSec={previewPlayheadSec}
                          previewDto={previewDto}
                          previewPlaying={previewPlaying}
                          disableSeek
                          onLineSelect={(sec) => {
                            setPreviewPlaying(false);
                            setPreviewPlayheadSec(sec);
                          }}
                          heightClassName="h-52 sm:h-60"
                        />
                      </div>
                    </div>
                  )}

                  {/* Recent Lyrics Audit Log */}
                  <div
                    data-testid="admin-audit-section"
                    className="rounded-2xl border p-4 space-y-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <History className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                        <h3 className="text-xs font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                          Recent Lyrics Audit Log
                        </h3>
                      </div>
                      {auditLoading && (
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Syncing...
                        </span>
                      )}
                    </div>

                    {auditItems.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        No administrative lyrics changes recorded yet.
                      </p>
                    ) : (
                      <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                        {auditItems.slice(0, 8).map((entry) => (
                          <div
                            key={entry.id}
                            className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                {formatAuditAction(entry.action)}
                              </span>
                              <span className="ml-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                                by {entry.actorLabel}
                              </span>
                              {typeof entry.metadata?.format === 'string' && (
                                <span
                                  className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase"
                                  style={{
                                    backgroundColor: 'var(--bg-elevated)',
                                    color: 'var(--text-muted)',
                                  }}
                                >
                                  {entry.metadata.format}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                              {new Date(entry.createdAt).toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
        )}
      </div>
    </div>
  );
};

export default AdminPage;
