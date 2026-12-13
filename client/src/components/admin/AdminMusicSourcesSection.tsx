import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  adminMusicSourcesApi,
  DeezerVerificationResultDto,
  MusicSourcesOverviewDto,
  MusicSourcesPolicyDto,
  YouTubeSourceMode,
} from '../../api/admin-music-sources.api';
import {
  adminOpsApi,
  CookieDetailsViewDto,
  CookieHealthStatus,
  CookieProviderId,
  CookieStatusViewDto,
  PotHealthResponseDto,
  ProviderHealthCheckResultDto,
} from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import type { AdminHealthStatus, AdminSectionProps } from './admin-navigation';

export interface AdminMusicSourcesSectionProps extends AdminSectionProps {
  onNavigateSection?: (section: string) => void;
}

function isConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { statusCode?: number; status?: number; message?: string };
  if (e.statusCode === 409 || e.status === 409) return true;
  return typeof e.message === 'string' && /(conflict|version)/i.test(e.message);
}

function formatDateTime(iso?: string | number | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString();
}

function CookieStatusBadge({ status }: { status: CookieHealthStatus }) {
  if (status === 'healthy') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
        <CheckCircle2 className="w-3 h-3" /> Healthy
      </span>
    );
  }
  if (status === 'rate_limited') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
        <AlertTriangle className="w-3 h-3" /> Rate-Limited
      </span>
    );
  }
  if (status === 'expired' || status === 'invalid') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border"
        style={{
          backgroundColor: 'var(--danger-soft)',
          borderColor: 'var(--danger)',
          color: 'var(--danger)',
        }}
      >
        <XCircle className="w-3 h-3" /> {status === 'expired' ? 'Expired' : 'Invalid'}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
        color: 'var(--text-secondary)',
      }}
    >
      {status === 'missing' ? 'Missing' : 'Unknown'}
    </span>
  );
}

export const AdminMusicSourcesSection: React.FC<AdminMusicSourcesSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
  onNavigateSection,
}) => {
  const { addToast } = useUiStore();

  const [overview, setOverview] = useState<MusicSourcesOverviewDto | null>(null);
  const [draft, setDraft] = useState<MusicSourcesPolicyDto | null>(null);
  const [cookieStatuses, setCookieStatuses] = useState<CookieStatusViewDto[]>([]);
  const [potHealth, setPotHealth] = useState<PotHealthResponseDto | null>(null);

  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyConfirmOpen, setPolicyConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  // Deezer ARL state (draft is cleared immediately on submit/cancel and never stored in browser storage)
  const [arlInput, setArlInput] = useState('');
  const [showArl, setShowArl] = useState(false);
  const [arlEditorOpen, setArlEditorOpen] = useState(false);
  const [arlBusy, setArlBusy] = useState(false);
  const [arlError, setArlError] = useState<string | null>(null);
  const [deleteArlConfirm, setDeleteArlConfirm] = useState(false);
  const [deezerVerify, setDeezerVerify] = useState<DeezerVerificationResultDto | null>(null);

  // Cookie management & diagnostics state (SoundCloud & YouTube)
  const [cookieTarget, setCookieTarget] = useState<CookieProviderId | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [cookieBusy, setCookieBusy] = useState<CookieProviderId | null>(null);
  const [deleteCookieTarget, setDeleteCookieTarget] = useState<CookieProviderId | null>(null);
  const [rollbackCookieTarget, setRollbackCookieTarget] = useState<CookieProviderId | null>(null);
  const [cookieVerify, setCookieVerify] = useState<
    Partial<Record<CookieProviderId, ProviderHealthCheckResultDto>>
  >({});
  const [expandedDetails, setExpandedDetails] = useState<Partial<Record<CookieProviderId, boolean>>>({});
  const [cookieDetails, setCookieDetails] = useState<Partial<Record<CookieProviderId, CookieDetailsViewDto>>>({});
  const [detailsLoading, setDetailsLoading] = useState<Partial<Record<CookieProviderId, boolean>>>({});

  const reqRef = useRef(0);
  const inFlightRef = useRef(false);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const loadAll = useCallback(async (force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });

    try {
      const [sourcesRes, cookiesRes, potRes] = await Promise.all([
        adminMusicSourcesApi.getOverview(),
        adminOpsApi.getCookies(),
        adminOpsApi.getPotHealth(),
      ]);
      if (reqId !== reqRef.current) return;

      setOverview(sourcesRes);
      setDraft({ ...sourcesRes.policy });
      setCookieStatuses(cookiesRes.providers || []);
      setPotHealth(potRes);

      const dz = sourcesRes.sources?.find((s) => s.id === 'deezer');
      if (dz?.lastVerification) {
        setDeezerVerify(dz.lastVerification);
      }
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load music sources';
      setError(msg);
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      inFlightRef.current = false;
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, [onRefreshStateChange]);

  useEffect(() => {
    void loadAll(true);
    return () => {
      reqRef.current++;
    };
  }, [loadAll]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadAll();
    }
  }, [refreshToken, loadAll]);

  const derivedStatus: AdminHealthStatus = useMemo(() => {
    if (loading) return 'loading';
    if (error && !overview) return 'error';
    if (!overview) return 'unknown';

    const scCookie = cookieStatuses.find((c) => c.provider === 'soundcloud');
    const ytCookie = cookieStatuses.find((c) => c.provider === 'youtube');
    const dzCard = overview.sources?.find((s) => s.id === 'deezer');

    const hasDegradedEnabledSource =
      (overview.policy.soundcloudEnabled &&
        (scCookie?.status === 'expired' || scCookie?.status === 'invalid')) ||
      (overview.policy.youtubeMode !== 'off' &&
        ((potHealth && potHealth.isEnabled && !potHealth.isHealthy) ||
          ytCookie?.status === 'expired' ||
          ytCookie?.status === 'invalid')) ||
      (overview.policy.deezerEnabled &&
        (dzCard?.credentialStatus === 'invalid' ||
          dzCard?.credentialStatus === 'expired_or_unavailable'));

    if (error) return 'error';
    if (hasDegradedEnabledSource) return 'degraded';
    return 'healthy';
  }, [loading, error, overview, cookieStatuses, potHealth]);

  useEffect(() => {
    if (loading) return;
    onRefreshStateChange?.({
      loading: false,
      status: derivedStatus,
      statusLabel:
        derivedStatus === 'healthy'
          ? 'Healthy'
          : derivedStatus === 'degraded'
            ? 'Degraded'
            : derivedStatus === 'error'
              ? 'Error'
              : 'Pending',
    });
  }, [loading, derivedStatus, onRefreshStateChange]);

  const loadCookieDetails = useCallback(async (provider: CookieProviderId) => {
    setDetailsLoading((prev) => ({ ...prev, [provider]: true }));
    try {
      const detail = await adminOpsApi.getCookieDetails(provider);
      setCookieDetails((prev) => ({ ...prev, [provider]: detail }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to inspect ${provider} cookies`);
    } finally {
      setDetailsLoading((prev) => ({ ...prev, [provider]: false }));
    }
  }, []);

  const toggleDetails = (provider: CookieProviderId) => {
    const next = !expandedDetails[provider];
    setExpandedDetails((prev) => ({ ...prev, [provider]: next }));
    if (next) {
      void loadCookieDetails(provider);
    }
  };

  const hasPolicyChanges =
    !!overview &&
    !!draft &&
    (draft.vaultEnabled !== overview.policy.vaultEnabled ||
      draft.deezerEnabled !== overview.policy.deezerEnabled ||
      draft.soundcloudEnabled !== overview.policy.soundcloudEnabled ||
      draft.youtubeMode !== overview.policy.youtubeMode);

  const handleSavePolicy = async () => {
    if (!overview || !draft || !hasPolicyChanges || savingPolicy) return;
    setSavingPolicy(true);
    setError(null);
    setConflictNotice(null);
    try {
      const updated = await adminMusicSourcesApi.updatePolicy({
        ...draft,
        expectedVersion: overview.version,
      });
      setPolicyConfirmOpen(false);
      addToast({
        type: 'success',
        message: `Music source policy updated (v${updated.version})`,
      });
      await loadAll(true);
    } catch (err: unknown) {
      setPolicyConfirmOpen(false);
      if (isConflictError(err)) {
        const msg =
          'Source policy was updated concurrently by another admin. Reloaded the latest policy before applying changes.';
        setConflictNotice(msg);
        addToast({ type: 'error', message: 'Policy version conflict — reloaded latest settings.' });
        await loadAll(true);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to update source policy');
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleSaveArl = async () => {
    if (arlBusy) return;
    const val = arlInput.trim();
    if (!val) {
      setArlError('Deezer ARL must not be empty.');
      return;
    }
    setArlBusy(true);
    setError(null);
    setArlError(null);
    // Clear sensitive secret draft immediately on submission
    setArlInput('');
    setShowArl(false);
    try {
      await adminMusicSourcesApi.saveDeezerArl(val);
      setArlEditorOpen(false);
      addToast({ type: 'success', message: 'Deezer ARL encrypted and stored securely' });
      await loadAll(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save Deezer ARL';
      setArlError(msg);
      setError(msg);
    } finally {
      setArlBusy(false);
    }
  };

  const handleDeleteArl = async () => {
    if (arlBusy) return;
    setArlBusy(true);
    setError(null);
    setArlError(null);
    setArlInput('');
    setShowArl(false);
    try {
      await adminMusicSourcesApi.deleteDeezerArl();
      setDeleteArlConfirm(false);
      setDeezerVerify(null);
      addToast({
        type: 'success',
        message: 'Deezer ARL deleted (public catalog search remains active)',
      });
      await loadAll(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete Deezer ARL');
      setDeleteArlConfirm(false);
    } finally {
      setArlBusy(false);
    }
  };

  const handleVerifyDeezer = async () => {
    if (arlBusy) return;
    setArlBusy(true);
    setError(null);
    setArlError(null);
    try {
      const res = await adminMusicSourcesApi.verifyDeezer();
      setDeezerVerify(res);
      await loadAll(true);
      addToast({
        type: res.providerReachable ? 'success' : 'error',
        message: res.details,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Deezer verification failed');
    } finally {
      setArlBusy(false);
    }
  };

  const handleCookieFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size <= 0 || file.size > 512 * 1024) {
      setError('Cookie file must be between 1 byte and 512 KB.');
      return;
    }
    setCookieDraft(await file.text());
  };

  const handleUploadCookie = async () => {
    if (!cookieTarget || !cookieDraft.trim() || cookieBusy) return;
    const target = cookieTarget;
    const val = cookieDraft;
    setCookieBusy(target);
    setError(null);
    // Clear raw cookie secret immediately from React state upon submit
    setCookieDraft('');
    try {
      await adminOpsApi.uploadCookie(target, val);
      setCookieTarget(null);
      addToast({ type: 'success', message: `${target} cookies updated securely` });
      await loadAll(true);
      if (expandedDetails[target]) {
        await loadCookieDetails(target);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie upload failed');
    } finally {
      setCookieBusy(null);
    }
  };

  const handleVerifyCookie = async (provider: CookieProviderId) => {
    if (cookieBusy) return;
    setCookieBusy(provider);
    setError(null);
    try {
      const res = await adminOpsApi.verifyProviderHealth(provider);
      setCookieVerify((prev) => ({ ...prev, [provider]: res }));
      await loadAll(true);
      if (expandedDetails[provider]) {
        await loadCookieDetails(provider);
      }
      addToast({
        type: res.healthy ? 'success' : 'error',
        message: `${provider}: ${res.details}`,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setCookieBusy(null);
    }
  };

  const handleRollbackCookie = async () => {
    if (!rollbackCookieTarget || cookieBusy) return;
    const target = rollbackCookieTarget;
    setCookieBusy(target);
    setError(null);
    try {
      await adminOpsApi.rollbackCookie(target);
      setRollbackCookieTarget(null);
      addToast({ type: 'success', message: `Rolled back ${target} cookies to previous backup` });
      await loadAll(true);
      if (expandedDetails[target]) {
        await loadCookieDetails(target);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie rollback failed');
      setRollbackCookieTarget(null);
    } finally {
      setCookieBusy(null);
    }
  };

  const handleDeleteCookie = async () => {
    if (!deleteCookieTarget || cookieBusy) return;
    const target = deleteCookieTarget;
    setCookieBusy(target);
    setError(null);
    try {
      await adminOpsApi.deleteCookie(target);
      setDeleteCookieTarget(null);
      addToast({ type: 'success', message: `Deleted admin-managed ${target} cookies` });
      await loadAll(true);
      if (expandedDetails[target]) {
        await loadCookieDetails(target);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie deletion failed');
      setDeleteCookieTarget(null);
    } finally {
      setCookieBusy(null);
    }
  };

  const deezerCard = overview?.sources.find((s) => s.id === 'deezer');
  const scCard = overview?.sources.find((s) => s.id === 'soundcloud');
  const ytCard = overview?.sources.find((s) => s.id === 'youtube');
  const scCookie = cookieStatuses.find((c) => c.provider === 'soundcloud');
  const ytCookie = cookieStatuses.find((c) => c.provider === 'youtube');

  const renderCookieCardBody = (
    provId: CookieProviderId,
    title: string,
    subtitle: string,
    card: typeof scCard,
    cookieStatus: CookieStatusViewDto | undefined,
    controls: React.ReactNode,
    extraBlock?: React.ReactNode,
  ) => {
    const vRes = cookieVerify[provId];
    const busy = cookieBusy === provId;
    const statusValue: CookieHealthStatus =
      cookieStatus?.status ??
      ((card?.credentialStatus as CookieHealthStatus | undefined) || 'unknown');
    const isConfigured = cookieStatus?.isConfigured ?? card?.credentialConfigured ?? false;
    const sourceLabel = cookieStatus?.source ?? card?.credentialSource ?? 'none';
    const hasBackup = cookieStatus?.hasBackup ?? card?.hasBackup ?? false;
    const shaPrefix = cookieStatus?.sha256Prefix ?? card?.credentialSha256Prefix ?? null;
    const isUploadOpen = cookieTarget === provId;
    const isExpanded = !!expandedDetails[provId];
    const detailData = cookieDetails[provId];

    return (
      <section
        key={provId}
        data-testid={`source-card-${provId}`}
        className="rounded-2xl border p-4 space-y-3 min-w-0"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2.5 min-w-0">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                {title}
              </h3>
              <CookieStatusBadge status={statusValue} />
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {subtitle}
            </p>
          </div>
          <div className="shrink-0">{controls}</div>
        </div>

        {/* Flat metadata grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs pt-2.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="min-w-0">
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Cookies
            </span>
            <span className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {isConfigured
                ? cookieStatus?.validCookieLines
                  ? `Configured (${cookieStatus.validCookieLines} lines)`
                  : 'Configured'
                : 'Not Configured'}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Source
            </span>
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {sourceLabel === 'admin_managed'
                ? 'Admin Managed'
                : sourceLabel === 'mounted_secret'
                  ? 'Mounted Secret'
                  : 'None'}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Expiry / Updated
            </span>
            <span className="font-medium truncate block" style={{ color: 'var(--text-primary)' }}>
              {cookieStatus?.expiresAt
                ? formatDateTime(cookieStatus.expiresAt)
                : formatDateTime(cookieStatus?.updatedAt || card?.credentialUpdatedAt)}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Digest
            </span>
            <span className="font-mono text-[11px]" style={{ color: 'var(--text-primary)' }}>
              {shaPrefix || '—'}
            </span>
          </div>
        </div>

        {extraBlock}

        {(vRes || cookieStatus?.lastErrorCategory && cookieStatus.lastErrorCategory !== 'none') && (
          <div
            data-testid={`sources-verify-result-${provId}`}
            className="rounded-xl px-3 py-2 text-xs border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor:
                vRes && !vRes.healthy
                  ? 'var(--danger)'
                  : cookieStatus?.lastErrorCategory && cookieStatus.lastErrorCategory !== 'none' && !vRes?.healthy
                    ? 'var(--danger)'
                    : 'var(--border-default)',
              color:
                vRes && !vRes.healthy
                  ? 'var(--danger)'
                  : 'var(--text-primary)',
            }}
          >
            {vRes ? (
              <span>
                Probe ({vRes.latencyMs}ms): {vRes.details}
              </span>
            ) : (
              <span>
                Last Error ({cookieStatus?.lastErrorCategory}):{' '}
                {cookieStatus?.lastErrorMessage || 'Health check failed'}
              </span>
            )}
          </div>
        )}

        {/* Primary Provider Cookie Actions (~44px touch targets) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCookieDraft('');
              setCookieTarget(isUploadOpen ? null : provId);
            }}
            data-testid={`sources-cookie-upload-${provId}`}
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold theme-btn-primary inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{isConfigured ? 'Replace Cookies' : 'Upload Cookies'}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleVerifyCookie(provId)}
            data-testid={`sources-cookie-verify-${provId}`}
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            <span>Verify</span>
          </button>

          {hasBackup && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setRollbackCookieTarget(provId)}
              data-testid={`sources-cookie-rollback-${provId}`}
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Rollback</span>
            </button>
          )}

          {sourceLabel === 'admin_managed' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setDeleteCookieTarget(provId)}
              data-testid={`sources-cookie-delete-${provId}`}
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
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

          <button
            type="button"
            onClick={() => toggleDetails(provId)}
            data-testid={`cookie-details-toggle-${provId}`}
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 sm:ml-auto"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{isExpanded ? 'Hide Details' : 'Details'}</span>
          </button>
        </div>

        {/* Inline Cookie Upload Panel */}
        {isUploadOpen && (
          <div
            data-testid={`sources-cookie-upload-panel-${provId}`}
            className="pt-3 border-t space-y-2.5 min-w-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold capitalize" style={{ color: 'var(--text-primary)' }}>
                Upload Netscape cookies.txt for {provId}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Atomic 0600 write · Redacted from logs &amp; browser storage
              </span>
            </div>

            <input
              type="file"
              accept=".txt,text/plain"
              aria-label={`Upload ${provId} cookies file`}
              onChange={(e) => void handleCookieFile(e)}
              className="block w-full text-xs"
            />

            <textarea
              rows={4}
              value={cookieDraft}
              onChange={(e) => setCookieDraft(e.target.value)}
              placeholder="# Netscape HTTP Cookie File..."
              autoComplete="off"
              spellCheck={false}
              aria-label={`${provId} cookies content`}
              data-testid={`sources-cookie-textarea-${provId}`}
              className="w-full min-w-0 rounded-xl border p-3 font-mono text-[11px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCookieDraft('');
                  setCookieTarget(null);
                }}
                data-testid={`sources-cookie-cancel-${provId}`}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border"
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
                disabled={!cookieDraft.trim() || busy}
                onClick={() => void handleUploadCookie()}
                data-testid={`sources-cookie-submit-${provId}`}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save Cookie File'}
              </button>
            </div>
          </div>
        )}

        {/* Expandable 6-Stage Verification & Sanitized Cookie Metadata */}
        {isExpanded && (
          <div
            data-testid={`cookie-details-panel-${provId}`}
            className="pt-3 border-t space-y-3 text-xs min-w-0"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
          >
            {detailsLoading[provId] && !detailData ? (
              <div className="flex items-center gap-2 py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Inspecting sanitized cookie metadata...</span>
              </div>
            ) : detailData ? (
              <>
                {detailData.parseError && (
                  <div
                    data-testid={`cookie-parse-error-${provId}`}
                    className="rounded-xl border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    {detailData.parseError}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  <div>
                    Format:{' '}
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {detailData.format} ({detailData.parseStatus})
                    </span>
                  </div>
                  <div>
                    Size:{' '}
                    <span className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {detailData.fileSizeBytes !== null ? `${detailData.fileSizeBytes} B` : '—'}
                    </span>
                  </div>
                  <div>
                    Parsed Cookies:{' '}
                    <span className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {detailData.parsedCookieCount} ({detailData.uniqueDomainCount} domains)
                    </span>
                  </div>
                </div>

                {/* 6-Stage Verification Pills */}
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'File Exists', val: detailData.verificationStages.fileExists },
                    { label: 'Format Valid', val: detailData.verificationStages.formatValid },
                    { label: 'Not Expired', val: detailData.verificationStages.notExpired },
                    { label: 'Auth Verified', val: detailData.verificationStages.authVerified },
                    { label: 'Search Works', val: detailData.verificationStages.searchWorks },
                    { label: 'Playback Works', val: detailData.verificationStages.playbackWorks },
                  ].map((st) => (
                    <span
                      key={st.label}
                      className="px-2 py-0.5 rounded-full border text-[10px] font-semibold"
                      style={{
                        borderColor: st.val === false ? 'var(--danger)' : 'var(--border-default)',
                        color:
                          st.val === true
                            ? '#34d399'
                            : st.val === false
                              ? 'var(--danger)'
                              : 'var(--text-secondary)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      {st.label}: {st.val === true ? 'Pass' : st.val === false ? 'Fail' : 'Unchecked'}
                    </span>
                  ))}
                </div>

                {/* Sanitized Cookie Entries (never raw secret values) */}
                {detailData.cookies.length > 0 && (
                  <>
                    {/* Mobile stacked entries */}
                    <div className="space-y-1.5 md:hidden">
                      {detailData.cookies.map((entry, idx) => (
                        <div
                          key={`${entry.domain}-${entry.name}-${idx}`}
                          className="rounded-xl border px-3 py-2 text-[11px] space-y-1 min-w-0"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {entry.name}
                            </span>
                            <span
                              className="capitalize font-semibold shrink-0"
                              style={{
                                color:
                                  entry.status === 'expired'
                                    ? 'var(--danger)'
                                    : entry.status === 'valid'
                                      ? '#34d399'
                                      : 'var(--text-secondary)',
                              }}
                            >
                              {entry.status}
                            </span>
                          </div>
                          <div className="font-mono truncate">{entry.domain}</div>
                          <div className="flex flex-wrap gap-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            <span className="capitalize">{entry.persistence}</span>
                            <span>
                              {entry.expiresAt ? new Date(entry.expiresAt).toLocaleDateString() : 'Session'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop table */}
                    <div className="hidden md:block overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead>
                          <tr style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}>
                            <th className="px-2.5 py-1.5 font-semibold">Domain</th>
                            <th className="px-2.5 py-1.5 font-semibold">Name</th>
                            <th className="px-2.5 py-1.5 font-semibold">Type</th>
                            <th className="px-2.5 py-1.5 font-semibold">Flags</th>
                            <th className="px-2.5 py-1.5 font-semibold">Expiry</th>
                            <th className="px-2.5 py-1.5 font-semibold">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detailData.cookies.map((entry, idx) => (
                            <tr
                              key={`${entry.domain}-${entry.name}-${idx}`}
                              className="border-t"
                              style={{ borderColor: 'var(--border-default)' }}
                            >
                              <td className="px-2.5 py-1.5 font-mono truncate max-w-[160px]">{entry.domain}</td>
                              <td className="px-2.5 py-1.5 font-mono" style={{ color: 'var(--text-primary)' }}>
                                {entry.name}
                              </td>
                              <td className="px-2.5 py-1.5 capitalize">{entry.persistence}</td>
                              <td className="px-2.5 py-1.5">
                                {[
                                  entry.secure ? 'Secure' : null,
                                  entry.httpOnly ? 'HttpOnly' : null,
                                  entry.sameSite ? `SameSite=${entry.sameSite}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(', ') || '—'}
                              </td>
                              <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums">
                                {entry.expiresAt ? new Date(entry.expiresAt).toLocaleDateString() : 'Session'}
                              </td>
                              <td
                                className="px-2.5 py-1.5 capitalize"
                                style={{
                                  color:
                                    entry.status === 'expired'
                                      ? 'var(--danger)'
                                      : entry.status === 'valid'
                                        ? '#34d399'
                                        : 'var(--text-secondary)',
                                }}
                              >
                                {entry.status}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </>
            ) : null}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-music-sources-section">
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
              Unified Music Sources
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Policy version v{overview?.version ?? 0} · Provider credentials and health
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            data-testid="sources-refresh-btn"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {conflictNotice && (
        <div
          data-testid="sources-conflict-notice"
          className="rounded-xl border px-4 py-3 text-xs flex items-start gap-2"
          style={{
            backgroundColor: 'rgba(245, 158, 11, 0.1)',
            borderColor: 'rgba(245, 158, 11, 0.4)',
            color: '#fbbf24',
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{conflictNotice}</span>
        </div>
      )}

      {error && (
        <div
          data-testid="music-sources-error"
          className="rounded-xl border px-4 py-3 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--danger-soft)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Pending Policy Changes Action Bar */}
      {hasPolicyChanges && draft && overview && (
        <div
          data-testid="sources-policy-dirty-bar"
          className="theme-card p-3.5 flex flex-wrap items-center justify-between gap-3"
          style={{ borderColor: 'var(--accent)' }}
        >
          <div className="text-xs min-w-0">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              Unsaved source policy changes (v{overview.version})
            </span>
            <span className="block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              Apply to enforce runtime changes immediately without restarting.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDraft({ ...overview.policy })}
              data-testid="discard-sources-policy-btn"
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              Discard
            </button>
            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => setPolicyConfirmOpen(true)}
              data-testid="save-sources-policy-btn"
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold theme-btn-primary inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Apply Source Policy</span>
            </button>
          </div>
        </div>
      )}

      {/* Telegram Vault Source Card */}
      {draft && (
        <section
          data-testid="source-policy-vault-strip"
          className="rounded-2xl border px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 min-w-0"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Archive className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Telegram Vault
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Permanent Vault catalog resolution; files remain intact when disabled.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onNavigateSection && (
              <button
                type="button"
                onClick={() => onNavigateSection('vault')}
                className="min-h-[40px] px-3 rounded-xl text-xs font-medium border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                Vault Inventory
              </button>
            )}
            <button
              type="button"
              data-testid="toggle-source-vault"
              onClick={() =>
                setDraft((prev) => (prev ? { ...prev, vaultEnabled: !prev.vaultEnabled } : prev))
              }
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold border ${
                draft.vaultEnabled
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                  : 'border-red-500/40 bg-red-500/10 text-red-400'
              }`}
            >
              {draft.vaultEnabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>
        </section>
      )}

      {/* ONE PROVIDER = ONE CARD */}
      <div className="space-y-4 min-w-0">
        {/* 1. Deezer Card */}
        <section
          data-testid="source-card-deezer"
          className="rounded-2xl border p-4 space-y-3 min-w-0"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5 min-w-0">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-sans font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Deezer
                </h3>
                {(() => {
                  const state = deezerCard?.credentialStatus ?? 'not_configured';
                  const labelMap: Record<string, string> = {
                    not_configured: 'ARL Not Configured',
                    configured: 'ARL Configured',
                    auth_verified: 'ARL Auth Verified',
                    invalid: 'ARL Invalid',
                    expired_or_unavailable: 'ARL Expired / Unavailable',
                    unknown: 'Unknown',
                  };
                  const label = labelMap[state] ?? 'Unknown';
                  const isGood = state === 'auth_verified' || state === 'configured';
                  const isBad = state === 'invalid' || state === 'expired_or_unavailable';
                  return (
                    <span
                      data-testid="deezer-arl-state-badge"
                      className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border"
                      style={{
                        color: isGood ? 'var(--accent)' : isBad ? 'var(--danger)' : 'var(--text-secondary)',
                        borderColor: isBad ? 'var(--danger)' : 'var(--border-default)',
                        backgroundColor: isBad ? 'var(--danger-soft)' : 'var(--bg-surface)',
                      }}
                    >
                      {label}
                    </span>
                  );
                })()}
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Public catalog search works without ARL; encrypted ARL enables authenticated playback probes.
              </p>
            </div>
            {draft && (
              <button
                type="button"
                data-testid="toggle-source-deezer"
                onClick={() =>
                  setDraft((prev) => (prev ? { ...prev, deezerEnabled: !prev.deezerEnabled } : prev))
                }
                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border shrink-0 ${
                  draft.deezerEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                    : 'border-red-500/40 bg-red-500/10 text-red-400'
                }`}
              >
                {draft.deezerEnabled ? 'Enabled' : 'Disabled'}
              </button>
            )}
          </div>

          <div
            className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs pt-2.5 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div>
              <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                ARL Credential
              </span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {deezerCard?.credentialConfigured ? 'Configured' : 'Not Configured'}
              </span>
            </div>
            <div>
              <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Public Catalog
              </span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {deezerVerify
                  ? deezerVerify.searchFunctional
                    ? 'Healthy'
                    : deezerVerify.providerReachable
                      ? 'Region-Limited / Empty'
                      : 'Unavailable'
                  : 'Not Checked'}
              </span>
            </div>
            <div>
              <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                ARL Auth State
              </span>
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {!deezerCard?.credentialConfigured
                  ? 'Not Configured'
                  : deezerVerify?.authVerified
                    ? 'Verified'
                    : deezerVerify?.status === 'expired'
                      ? 'Expired'
                      : deezerVerify?.status === 'invalid'
                        ? 'Invalid'
                        : 'Unverified'}
              </span>
            </div>
            <div>
              <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Digest / Checked
              </span>
              <span className="font-mono text-[11px] block truncate" style={{ color: 'var(--text-primary)' }}>
                {deezerCard?.credentialSha256Prefix || '—'} ·{' '}
                {formatDateTime(deezerVerify?.checkedAt || deezerCard?.lastHealthCheckAt)}
              </span>
            </div>
          </div>

          {deezerVerify && (
            <div
              data-testid="deezer-verify-result"
              className="rounded-xl border px-3 py-2 text-xs space-y-0.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor:
                  deezerVerify.status === 'invalid' || deezerVerify.status === 'unavailable'
                    ? 'var(--danger)'
                    : 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <div className="font-semibold tabular-nums">
                Verification: {deezerVerify.status} ({deezerVerify.latencyMs}ms)
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>{deezerVerify.details}</div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setArlInput('');
                setArlError(null);
                setShowArl(false);
                setArlEditorOpen((v) => !v);
              }}
              data-testid="deezer-arl-edit-btn"
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold theme-btn-primary inline-flex items-center gap-1.5"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{deezerCard?.credentialConfigured ? 'Replace ARL' : 'Add ARL'}</span>
            </button>
            <button
              type="button"
              disabled={arlBusy}
              onClick={() => void handleVerifyDeezer()}
              data-testid="deezer-verify-btn"
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {arlBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              <span>Verify</span>
            </button>
            {deezerCard?.credentialConfigured && (
              <button
                type="button"
                disabled={arlBusy}
                onClick={() => setDeleteArlConfirm(true)}
                data-testid="deezer-arl-delete-btn"
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--danger-soft)',
                  borderColor: 'var(--danger)',
                  color: 'var(--danger)',
                }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete ARL</span>
              </button>
            )}
          </div>

          {arlEditorOpen && (
            <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="relative min-w-0">
                <input
                  type={showArl ? 'text' : 'password'}
                  value={arlInput}
                  onChange={(e) => {
                    setArlInput(e.target.value);
                    if (arlError) setArlError(null);
                  }}
                  placeholder="Enter Deezer ARL (encrypted at rest)"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Deezer ARL credential"
                  data-testid="deezer-arl-input"
                  className="w-full min-w-0 rounded-xl border px-3 py-2.5 min-h-[44px] pr-11 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: arlError ? 'var(--danger)' : 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowArl((v) => !v)}
                  aria-label={showArl ? 'Hide ARL' : 'Show ARL'}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] flex items-center justify-center opacity-75"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {showArl ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {arlError && (
                <div className="text-xs" style={{ color: 'var(--danger)' }} data-testid="deezer-arl-error">
                  {arlError}
                </div>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setArlInput('');
                    setShowArl(false);
                    setArlError(null);
                    setArlEditorOpen(false);
                  }}
                  data-testid="deezer-arl-cancel-btn"
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border"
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
                  disabled={arlBusy}
                  onClick={() => void handleSaveArl()}
                  data-testid="deezer-arl-save-btn"
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
                >
                  Save Encrypted ARL
                </button>
              </div>
            </div>
          )}
        </section>

        {/* 2. SoundCloud Card */}
        {renderCookieCardBody(
          'soundcloud',
          'SoundCloud',
          'Primary search & progressive/HLS audio source with optional Go+ cookie auth.',
          scCard,
          scCookie,
          draft && (
            <button
              type="button"
              data-testid="toggle-source-soundcloud"
              onClick={() =>
                setDraft((prev) =>
                  prev ? { ...prev, soundcloudEnabled: !prev.soundcloudEnabled } : prev,
                )
              }
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border ${
                draft.soundcloudEnabled
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                  : 'border-red-500/40 bg-red-500/10 text-red-400'
              }`}
            >
              {draft.soundcloudEnabled ? 'Enabled' : 'Disabled'}
            </button>
          ),
        )}

        {/* 3. YouTube + bgutil-pot Card */}
        {renderCookieCardBody(
          'youtube',
          'YouTube & bgutil-pot',
          'Controls YouTube extraction mode, Netscape cookies, and PO Token sidecar health.',
          ytCard,
          ytCookie,
          draft && (
            <div
              role="radiogroup"
              aria-label="YouTube mode"
              data-testid="youtube-mode-selector"
              className="inline-flex flex-wrap items-center gap-1 rounded-xl p-1 border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              {(
                [
                  ['on', 'On'],
                  ['fallback_only', 'Fallback Only'],
                  ['off', 'Off'],
                ] as Array<[YouTubeSourceMode, string]>
              ).map(([modeVal, modeLabel]) => {
                const active = draft.youtubeMode === modeVal;
                return (
                  <button
                    key={modeVal}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`youtube-mode-${modeVal}`}
                    onClick={() =>
                      setDraft((prev) => (prev ? { ...prev, youtubeMode: modeVal } : prev))
                    }
                    className="min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors"
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--button-primary-bg)',
                            color: 'var(--button-primary-text)',
                          }
                        : {
                            color: 'var(--text-secondary)',
                          }
                    }
                  >
                    {modeLabel}
                  </button>
                );
              })}
            </div>
          ),
          <div
            data-testid="pot-health-summary"
            className="pt-2.5 border-t text-xs space-y-1.5"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                bgutil-pot PO Token Sidecar
              </span>
              {potHealth?.isHealthy ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Healthy
                </span>
              ) : potHealth && !potHealth.isEnabled ? (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Disabled
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--danger)' }}>
                  <XCircle className="w-3.5 h-3.5" /> Unavailable
                </span>
              )}
            </div>
            {potHealth && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                <div>
                  Version: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{potHealth.version || 'Unknown'}</span>
                </div>
                <div>
                  Latency: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{potHealth.latencyMs} ms</span>
                </div>
                <div>
                  Checked: <span style={{ color: 'var(--text-primary)' }}>{potHealth.lastCheckedAt ? new Date(potHealth.lastCheckedAt).toLocaleTimeString() : 'Never'}</span>
                </div>
                <div>
                  Error: <span style={{ color: potHealth.errorCategory ? 'var(--danger)' : 'var(--text-primary)' }}>{potHealth.errorCategory || 'None'}</span>
                </div>
              </div>
            )}
          </div>,
        )}
      </div>

      <AdminConfirmDialog
        open={policyConfirmOpen}
        title="Confirm Music Source Policy Change"
        description="Apply these Music Source changes? Changes take effect immediately for search and playback resolution without restarting the server."
        details={
          draft
            ? `Vault: ${draft.vaultEnabled ? 'ON' : 'OFF'} | Deezer: ${draft.deezerEnabled ? 'ON' : 'OFF'} | SoundCloud: ${draft.soundcloudEnabled ? 'ON' : 'OFF'} | YouTube: ${draft.youtubeMode.toUpperCase()}`
            : undefined
        }
        confirmLabel="Apply Policy"
        isSubmitting={savingPolicy}
        onConfirm={() => void handleSavePolicy()}
        onCancel={() => setPolicyConfirmOpen(false)}
      />

      <AdminConfirmDialog
        open={deleteArlConfirm}
        title="Delete Deezer ARL Credential"
        description="Delete the encrypted Deezer ARL credential? Deezer public catalog search remains active."
        confirmLabel="Delete ARL"
        destructive
        isSubmitting={arlBusy}
        onConfirm={() => void handleDeleteArl()}
        onCancel={() => setDeleteArlConfirm(false)}
      />

      <AdminConfirmDialog
        open={!!rollbackCookieTarget}
        title="Confirm Cookie Rollback"
        description={`Restore the previous backup cookie file for ${rollbackCookieTarget}?`}
        confirmLabel="Rollback Cookies"
        destructive
        isSubmitting={!!cookieBusy}
        onConfirm={() => void handleRollbackCookie()}
        onCancel={() => setRollbackCookieTarget(null)}
      />

      <AdminConfirmDialog
        open={!!deleteCookieTarget}
        title="Delete Admin-Managed Cookie File"
        description={`Delete the admin-managed cookie file for ${deleteCookieTarget}? Mounted read-only secrets (if any) remain untouched.`}
        confirmLabel="Delete Cookie"
        destructive
        isSubmitting={!!cookieBusy}
        onConfirm={() => void handleDeleteCookie()}
        onCancel={() => setDeleteCookieTarget(null)}
      />
    </div>
  );
};
