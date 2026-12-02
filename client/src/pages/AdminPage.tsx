/**
 * AdminPage Component — M6.8 Admin Foundation & Enhanced Lyrics Management
 *
 * Sections exposed for M6.8:
 * 1. Overview (real catalog, users, lyrics counts, active Jams)
 * 2. Lyrics Management (catalog search/filters, .lrc/.elrc/.txt upload or paste,
 *    M6.7 parser validation, controlled LyricsViewer preview, Edit/Replace/Delete/Refresh,
 *    and administrative audit trail).
 *
 * Vault & VPS Storage management remain intentionally deferred to M6.9.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlignLeft,
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRightLeft,
  CheckCircle2,
  Compass,
  Database,
  FileText,
  Flame,
  HardDrive,
  History,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Music,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import {
  adminApi,
  AdminAuditItemDto,
  AdminLyricsExpectedMode,
  AdminLyricsValidationDto,
  AdminOverviewDto,
  AdminTrackLyricsDetailDto,
  AdminTrackLyricsListItemDto,
} from '../api/admin.api';
import { AdminAuditLogsSection } from '../components/admin/AdminAuditLogsSection';
import { AdminAuthSecuritySection } from '../components/admin/AdminAuthSecuritySection';
import { AdminDiscoverySection } from '../components/admin/AdminDiscoverySection';
import { AdminEmergencySection } from '../components/admin/AdminEmergencySection';
import { AdminEqPresetsSection } from '../components/admin/AdminEqPresetsSection';
import { AdminHotCacheSection } from '../components/admin/AdminHotCacheSection';
import { AdminLiveOpsSection } from '../components/admin/AdminLiveOpsSection';
import { AdminMigrationsSection } from '../components/admin/AdminMigrationsSection';
import { AdminMusicSourcesSection } from '../components/admin/AdminMusicSourcesSection';
import { AdminProvidersCookiesSection } from '../components/admin/AdminProvidersCookiesSection';
import { AdminStorageConfigSection } from '../components/admin/AdminStorageConfigSection';
import { AdminStorageDashboardSection } from '../components/admin/AdminStorageDashboardSection';
import { AdminStorageInventorySection } from '../components/admin/AdminStorageInventorySection';
import { AdminSystemSettingsSection } from '../components/admin/AdminSystemSettingsSection';
import { AdminUsersSection } from '../components/admin/AdminUsersSection';
import { AdminVaultSection } from '../components/admin/AdminVaultSection';
import { LyricsAvailabilityBadge } from '../components/common/LyricsAvailabilityBadge';
import { LyricsViewer } from '../components/player/LyricsViewer';
import { useUiStore } from '../stores/ui.store';
import { LyricsDto } from '../types/api.types';

type AdminSection =
  | 'overview'
  | 'storage'
  | 'vault'
  | 'hot-cache'
  | 'migrations'
  | 'inventory'
  | 'sources'
  | 'providers'
  | 'live-ops'
  | 'emergency'
  | 'lyrics'
  | 'discovery'
  | 'audit'
  | 'settings'
  | 'security'
  | 'users'
  | 'eq-presets';

const MAX_UPLOAD_BYTES = 256 * 1024;
const ALLOWED_EXT_RE = /\.(lrc|elrc|txt)$/i;

function formatDurationMs(ms?: number | null): string {
  if (!ms || ms <= 0) return '03:00';
  const totalSec = Math.floor(ms / 1000);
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

export const AdminPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useUiStore();
  const initialTab = searchParams.get('tab');
  const [section, setSection] = useState<AdminSection>(
    initialTab === 'storage' ||
      initialTab === 'vault' ||
      initialTab === 'hot-cache' ||
      initialTab === 'migrations' ||
      initialTab === 'inventory' ||
      initialTab === 'sources' ||
      initialTab === 'providers' ||
      initialTab === 'live-ops' ||
      initialTab === 'emergency' ||
      initialTab === 'lyrics' ||
      initialTab === 'discovery' ||
      initialTab === 'audit' ||
      initialTab === 'settings' ||
      initialTab === 'security' ||
      initialTab === 'users' ||
      initialTab === 'eq-presets'
      ? initialTab
      : 'overview',
  );

  const selectSection = useCallback(
    (next: AdminSection) => {
      setSection(next);
      if (next === 'overview') {
        setSearchParams({}, { replace: true });
      } else {
        setSearchParams({ tab: next }, { replace: true });
      }
    },
    [setSearchParams],
  );

  // Overview state
  const [overview, setOverview] = useState<AdminOverviewDto | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Lyrics catalog state
  const [search, setSearch] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | 'enhanced' | 'standard' | 'plain' | 'unavailable'>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'available' | 'missing' | 'admin_override'>('all');
  const [page, setPage] = useState(1);
  const [catalogItems, setCatalogItems] = useState<AdminTrackLyricsListItemDto[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogTotalPages, setCatalogTotalPages] = useState(1);
  const [catalogLoading, setCatalogLoading] = useState(false);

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

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const data = await adminApi.getOverview();
      setOverview(data);
    } catch (err: any) {
      setOverviewError(err?.message || 'Failed to load admin overview.');
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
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
      addToast({ type: 'error', message: err?.message || 'Failed to load catalog.' });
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

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (section === 'lyrics') {
      void loadCatalog();
      void loadAudit();
    }
  }, [section, loadCatalog, loadAudit]);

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
        loadOverview(),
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
        loadOverview(),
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
        loadOverview(),
        loadAudit(),
      ]);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Delete failed.' });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      data-testid="admin-page"
      className="max-w-6xl mx-auto space-y-5 pb-32 sm:pb-24 min-w-0 animate-in fade-in duration-200"
      style={{ paddingBottom: 'calc(7.5rem + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Top Admin Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="p-2 rounded-full border shrink-0 transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            aria-label="Back to Profile"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
              <h1
                className="text-xl sm:text-2xl font-bold font-editorial-display tracking-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                Admin Console
              </h1>
            </div>
            <p className="text-xs font-editorial-serif truncate" style={{ color: 'var(--text-secondary)' }}>
              Catalog overview, Enhanced LRC curation &amp; Telegram Vault inventory
            </p>
          </div>
        </div>

        {/* Compact Mobile Navigation Tabs */}
        <div className="flex md:hidden flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="admin-nav-overview-mobile"
            onClick={() => selectSection('overview')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'overview'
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
            Overview
          </button>
          <button
            type="button"
            data-testid="admin-nav-lyrics-mobile"
            onClick={() => selectSection('lyrics')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'lyrics'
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
            Lyrics
          </button>
          <button
            type="button"
            data-testid="admin-nav-vault-mobile"
            onClick={() => selectSection('vault')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'vault'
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
            Vault
          </button>
          <button
            type="button"
            data-testid="admin-nav-storage-mobile"
            onClick={() => selectSection('storage')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'storage'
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
            Storage
          </button>
          <button
            type="button"
            data-testid="admin-nav-hot-cache-mobile"
            onClick={() => selectSection('hot-cache')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'hot-cache'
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
            Hot Cache
          </button>
          <button
            type="button"
            data-testid="admin-nav-migrations-mobile"
            onClick={() => selectSection('migrations')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'migrations'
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
            Migrations
          </button>
          {(
            [
              ['inventory', 'Inventory'],
              ['sources', 'Music Sources'],
              ['providers', 'Providers'],
              ['live-ops', 'Live Ops'],
              ['emergency', 'Emergency'],
              ['audit', 'Audit Logs'],
              ['settings', 'Settings'],
              ['security', 'Security'],
            ] as Array<[AdminSection, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              data-testid={`admin-nav-${key}-mobile`}
              onClick={() => selectSection(key)}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
              style={
                section === key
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
              {label}
            </button>
          ))}
          <button
            type="button"
            data-testid="admin-nav-discovery-mobile"
            onClick={() => selectSection('discovery')}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={
              section === 'discovery'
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
            Discovery
          </button>
        </div>
      </div>

      {/* Responsive Split: Dedicated Admin Sidebar (Desktop) + Content Area */}
      <div className="flex flex-col md:flex-row items-start gap-5 min-w-0">
        <aside className="hidden md:flex flex-col w-52 shrink-0 theme-card p-3 space-y-1">
          <button
            type="button"
            data-testid="admin-nav-overview"
            onClick={() => selectSection('overview')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'overview'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <LayoutDashboard className="w-4 h-4" style={{ color: section === 'overview' ? 'var(--accent)' : undefined }} />
            <span>Overview</span>
          </button>

          <button
            type="button"
            data-testid="admin-nav-lyrics"
            onClick={() => selectSection('lyrics')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'lyrics'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <AlignLeft className="w-4 h-4" style={{ color: section === 'lyrics' ? 'var(--accent)' : undefined }} />
            <span>Lyrics Management</span>
          </button>

          <button
            type="button"
            data-testid="admin-nav-vault"
            onClick={() => selectSection('vault')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'vault'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <Archive className="w-4 h-4" style={{ color: section === 'vault' ? 'var(--accent)' : undefined }} />
            <span>Telegram Vault</span>
          </button>

          <button
            type="button"
            data-testid="admin-nav-storage"
            onClick={() => selectSection('storage')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'storage'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <HardDrive className="w-4 h-4" style={{ color: section === 'storage' ? 'var(--accent)' : undefined }} />
            <span>Storage</span>
          </button>

          <button
            type="button"
            data-testid="admin-nav-hot-cache"
            onClick={() => selectSection('hot-cache')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'hot-cache'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <Flame className="w-4 h-4" style={{ color: section === 'hot-cache' ? 'var(--accent)' : undefined }} />
            <span>Hot Cache</span>
          </button>

          <button
            type="button"
            data-testid="admin-nav-migrations"
            onClick={() => selectSection('migrations')}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
            style={
              section === 'migrations'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <ArrowRightLeft className="w-4 h-4" style={{ color: section === 'migrations' ? 'var(--accent)' : undefined }} />
            <span>Migrations</span>
          </button>
          <button
            type="button"
            data-testid="admin-nav-discovery"
            onClick={() => selectSection('discovery')}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition-colors text-left"
            style={
              section === 'discovery'
                ? {
                    backgroundColor: 'var(--bg-active)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-default)',
                  }
                : {
                    color: 'var(--text-secondary)',
                    border: '1px solid transparent',
                  }
            }
          >
            <Compass className="w-4 h-4" style={{ color: section === 'discovery' ? 'var(--accent)' : undefined }} />
            <span>Discovery</span>
          </button>

          {(
            [
              ['inventory', 'Storage Inventory', Database],
              ['sources', 'Music Sources', Music],
              ['providers', 'Providers & Cookies', KeyRound],
              ['live-ops', 'Live Operations', Activity],
              ['emergency', 'Emergency Controls', ShieldAlert],
              ['audit', 'Audit Logs', History],
              ['settings', 'System Settings', Settings],
              ['security', 'Admin Security', ShieldCheck],
              ['users', 'Users', Users],
              ['eq-presets', 'EQ Presets', Sliders],
            ] as Array<[AdminSection, string, React.ElementType]>
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              data-testid={`admin-nav-${key}`}
              onClick={() => selectSection(key)}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors text-left"
              style={
                section === key
                  ? {
                      backgroundColor: 'var(--bg-active)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-default)',
                    }
                  : {
                      color: 'var(--text-secondary)',
                      border: '1px solid transparent',
                    }
              }
            >
              <Icon className="w-4 h-4" style={{ color: section === key ? 'var(--accent)' : undefined }} />
              <span>{label}</span>
            </button>
          ))}
        </aside>

        {/* Section Content */}
        <div className="flex-1 w-full min-w-0 space-y-5">
          {section === 'storage' && <AdminStorageConfigSection />}
          {section === 'hot-cache' && <AdminHotCacheSection />}
          {section === 'migrations' && <AdminMigrationsSection />}
          {section === 'inventory' && <AdminStorageInventorySection />}
          {section === 'sources' && <AdminMusicSourcesSection />}
          {section === 'providers' && <AdminProvidersCookiesSection />}
          {section === 'live-ops' && <AdminLiveOpsSection />}
          {section === 'emergency' && <AdminEmergencySection />}
          {section === 'audit' && <AdminAuditLogsSection />}
          {section === 'settings' && (
            <AdminSystemSettingsSection
              onNavigateSection={(target) => selectSection(target)}
            />
          )}
          {section === 'security' && <AdminAuthSecuritySection />}
          {section === 'users' && <AdminUsersSection />}
          {section === 'eq-presets' && <AdminEqPresetsSection />}

          {section === 'overview' && (
            <>
              <AdminStorageDashboardSection
                overview={overview}
                overviewLoading={overviewLoading}
                onNavigateSection={(target) => selectSection(target)}
              />
              <div data-testid="admin-overview-section" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold font-editorial-display" style={{ color: 'var(--text-primary)' }}>
                  Platform Summary
                </h2>
                <button
                  type="button"
                  onClick={() => void loadOverview()}
                  disabled={overviewLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${overviewLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {overviewError ? (
                <div className="theme-card p-5 space-y-2">
                  <p className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>
                    {overviewError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadOverview()}
                    className="px-3.5 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
                  >
                    Retry
                  </button>
                </div>
              ) : overviewLoading && !overview ? (
                <div className="theme-card p-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                  <span>Loading summary counts...</span>
                </div>
              ) : overview ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { label: 'Registered Users', value: overview.totalUsers },
                      { label: 'Catalog Tracks', value: overview.totalTracks },
                      { label: 'Stored Lyrics', value: overview.storedLyricsCount },
                      { label: 'Admin Overrides', value: overview.adminOverrideCount },
                      { label: 'Enhanced LRC', value: overview.enhancedCount },
                      { label: 'Standard LRC', value: overview.standardCount },
                      { label: 'Plain Lyrics', value: overview.plainCount },
                      { label: 'Active Jams', value: overview.activeJamCount },
                    ].map((stat) => (
                      <div
                        key={stat.label}
                        className="theme-card-soft p-3.5 space-y-1 min-w-0"
                      >
                        <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {stat.label}
                        </span>
                        <span
                          className="block text-xl font-bold font-mono tabular-nums"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {stat.value}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="theme-card-soft p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Enhanced LRC &amp; Lyrics Curation
                      </p>
                      <p className="text-xs font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        Upload, validate, preview, and prioritize authoritative track lyrics.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => selectSection('lyrics')}
                      className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary shrink-0"
                    >
                      Open Lyrics Management
                    </button>
                  </div>

                  <div className="theme-card-soft p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Telegram Vault Historical Inventory
                      </p>
                      <p className="text-xs font-editorial-serif mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        Inspect channel connection, checkpoint progress, and index Vault audio metadata.
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="admin-overview-open-vault-btn"
                      onClick={() => selectSection('vault')}
                      className="px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary shrink-0"
                    >
                      Open Telegram Vault
                    </button>
                  </div>
                </>
              ) : null}
            </div>
            </>
          )}

          {section === 'lyrics' && (
            <div data-testid="admin-lyrics-section" className="space-y-5 min-w-0">
              {/* Filter Bar */}
              <div className="theme-card p-3.5 sm:p-4 space-y-3">
                <div className="flex flex-col sm:flex-row gap-2.5">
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
                      placeholder="Search tracks by title, artist, or external ID..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl text-xs sm:text-sm theme-input"
                    />
                  </div>

                  <select
                    aria-label="Filter by lyrics format"
                    value={formatFilter}
                    onChange={(e) => {
                      setFormatFilter(e.target.value as any);
                      setPage(1);
                    }}
                    className="px-3 py-2 rounded-xl text-xs theme-input"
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
                    className="px-3 py-2 rounded-xl text-xs theme-input"
                  >
                    <option value="all">All Sources</option>
                    <option value="admin_override">Admin Curated</option>
                    <option value="available">Has Lyrics</option>
                    <option value="missing">Missing Lyrics</option>
                  </select>
                </div>

                <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{catalogTotal} matching track{catalogTotal === 1 ? '' : 's'}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1 || catalogLoading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-full border disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)' }}
                    >
                      Prev
                    </button>
                    <span>Page {page} / {catalogTotalPages}</span>
                    <button
                      type="button"
                      disabled={page >= catalogTotalPages || catalogLoading}
                      onClick={() => setPage((p) => p + 1)}
                      className="px-2.5 py-1 rounded-full border disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)' }}
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>

              {/* Main Workspace Grid: Catalog List + Track Inspector/Editor */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-w-0">
                {/* Catalog List */}
                <div className="lg:col-span-5 theme-card p-3 space-y-1.5 min-w-0">
                  {catalogLoading ? (
                    <div className="py-12 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                      <span>Loading catalog...</span>
                    </div>
                  ) : catalogItems.length === 0 ? (
                    <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                      No catalog tracks match your filters.
                    </div>
                  ) : (
                    catalogItems.map((item) => {
                      const isSelected = selectedTrackId === item.trackId;
                      return (
                        <button
                          key={item.trackId}
                          type="button"
                          data-testid={`admin-track-row-${item.trackId}`}
                          onClick={() => void loadTrackDetail(item.trackId)}
                          className="w-full text-left flex items-center justify-between gap-2.5 p-2.5 rounded-xl transition-colors border"
                          style={{
                            backgroundColor: isSelected ? 'var(--bg-active)' : 'transparent',
                            borderColor: isSelected ? 'var(--accent)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div
                              className="w-10 h-10 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-default)',
                              }}
                            >
                              {item.coverUrl ? (
                                <img src={item.coverUrl} alt={item.title} className="w-full h-full object-cover" />
                              ) : (
                                <Music2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                                  {item.title}
                                </span>
                                {item.isAdminOverride && (
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0"
                                    style={{
                                      backgroundColor: 'var(--accent-soft)',
                                      color: 'var(--accent)',
                                    }}
                                  >
                                    Admin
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
                            <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {formatDurationMs(item.durationMs)}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Selected Track Inspector & Editor */}
                <div className="lg:col-span-7 space-y-4 min-w-0">
                  {detailLoading ? (
                    <div className="theme-card p-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
                      <span>Loading track lyrics detail...</span>
                    </div>
                  ) : !detail ? (
                    <div className="theme-card p-10 text-center space-y-2">
                      <FileText className="w-8 h-8 mx-auto opacity-50" style={{ color: 'var(--text-muted)' }} />
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Select a track to manage lyrics
                      </p>
                      <p className="text-xs font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
                        Choose any catalog track to inspect cached lyrics, paste or upload Enhanced LRC, preview synchronization, or manage overrides.
                      </p>
                    </div>
                  ) : (
                    <div data-testid="admin-track-detail" className="theme-card p-4 sm:p-5 space-y-4 min-w-0">
                      {/* Track Header */}
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b" style={{ borderColor: 'var(--border-default)' }}>
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                            }}
                          >
                            {detail.track.coverUrl ? (
                              <img src={detail.track.coverUrl} alt={detail.track.title} className="w-full h-full object-cover" />
                            ) : (
                              <Music2 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-sm sm:text-base font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                              {detail.track.title}
                            </h3>
                            <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                              {detail.track.artistName}
                              {detail.track.albumTitle ? ` · ${detail.track.albumTitle}` : ''}
                              {` · ${formatDurationMs(detail.track.durationMs)}`}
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
                              {detail.updatedAt && (
                                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                  Updated {new Date(detail.updatedAt).toLocaleString()}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid="admin-open-editor-btn"
                            onClick={() => setEditorOpen((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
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
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                            <span>Refresh External</span>
                          </button>

                          {detail.isAdminOverride && (
                            <button
                              type="button"
                              data-testid="admin-delete-override-btn"
                              onClick={() => setConfirmDeleteOpen(true)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border"
                              style={{
                                backgroundColor: 'var(--danger-soft)',
                                borderColor: 'var(--danger)',
                                color: 'var(--danger)',
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete Override</span>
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
                            Delete only the Admin lyrics override? The catalog track stays intact and falls back to LRCLIB.
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOpen(false)}
                              className="px-3 py-1 rounded-full text-xs font-semibold border"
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
                        <div className="space-y-3.5 pt-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                                Target Check:
                              </label>
                              <select
                                aria-label="Expected lyrics format"
                                value={expectedMode}
                                onChange={(e) => setExpectedMode(e.target.value as AdminLyricsExpectedMode)}
                                className="px-2.5 py-1.5 rounded-lg text-xs theme-input"
                              >
                                <option value="auto">Auto Detect (Recommended)</option>
                                <option value="enhanced">Enhanced LRC (&lt;mm:ss.xx&gt;)</option>
                                <option value="standard">Standard LRC ([mm:ss.xx])</option>
                                <option value="plain">Plain Lyrics (.txt)</option>
                              </select>
                            </div>

                            <div className="flex items-center gap-2">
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
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border"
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
                              Loaded file: <span className="font-mono">{uploadedFilename}</span>
                            </p>
                          )}

                          <textarea
                            data-testid="admin-lyrics-textarea"
                            value={editorText}
                            onChange={(e) => setEditorText(e.target.value)}
                            rows={9}
                            spellCheck={false}
                            placeholder="[00:12.00]<00:12.00>First <00:12.50>word <00:13.00>here..."
                            className="w-full p-3 rounded-xl text-xs font-mono leading-relaxed theme-input overflow-y-auto resize-y"
                          />

                          {/* Validation Report Box */}
                          {validation && (
                            <div
                              data-testid="admin-validation-report"
                              className="p-3 rounded-xl border space-y-2 text-xs"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: validation.errors.length > 0 ? 'var(--danger)' : 'var(--border-default)',
                              }}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-primary)' }}>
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
                              className="px-3.5 py-2 rounded-full text-xs font-semibold border"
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
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-45"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>{isSaving ? 'Saving...' : 'Save Curated Lyrics'}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Controlled Lyrics Preview (uses canonical LyricsViewer) */}
                      <div className="space-y-2.5 pt-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                            Live Synchronized Preview (Isolated from Playback)
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              data-testid="admin-preview-toggle-btn"
                              onClick={() => setPreviewPlaying((p) => !p)}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-semibold border"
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
                          heightClassName="h-56 sm:h-64"
                        />
                      </div>
                    </div>
                  )}

                  {/* Recent Audit History */}
                  <div data-testid="admin-audit-section" className="theme-card p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <History className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                        <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                          Recent Lyrics Audit Log
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadAudit()}
                        className="text-[11px] font-medium hover:underline"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {auditLoading ? 'Loading...' : 'Refresh'}
                      </button>
                    </div>

                    {auditItems.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        No administrative lyrics changes recorded yet.
                      </p>
                    ) : (
                      <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                        {auditItems.slice(0, 8).map((entry) => (
                          <div
                            key={entry.id}
                            className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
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

          {section === 'vault' && <AdminVaultSection />}
          {section === 'discovery' && <AdminDiscoverySection />}
        </div>
      </div>
    </div>
  );
};

export default AdminPage;
