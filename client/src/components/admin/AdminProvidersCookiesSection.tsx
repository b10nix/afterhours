import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Loader2,
  Music,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  adminOpsApi,
  CookieDetailsViewDto,
  CookieHealthStatus,
  CookieProviderId,
  CookieStatusViewDto,
  PotHealthResponseDto,
  ProviderHealthCheckResultDto,
} from '../../api/admin-ops.api';
import { adminMusicSourcesApi, MusicSourceCardDto } from '../../api/admin-music-sources.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';

function CookieStatusBadge({ status }: { status: CookieHealthStatus }) {
  if (status === 'healthy') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
        <CheckCircle2 className="w-3 h-3" /> Healthy
      </span>
    );
  }
  if (status === 'rate_limited') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30">
        <AlertTriangle className="w-3 h-3" /> Rate-Limited
      </span>
    );
  }
  if (status === 'expired' || status === 'invalid') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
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
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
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

export const AdminProvidersCookiesSection: React.FC = () => {
  const { addToast } = useUiStore();
  const [cookies, setCookies] = useState<CookieStatusViewDto[]>([]);
  const [potHealth, setPotHealth] = useState<PotHealthResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifyResults, setVerifyResults] = useState<
    Partial<Record<CookieProviderId, ProviderHealthCheckResultDto>>
  >({});
  const [busyProvider, setBusyProvider] = useState<CookieProviderId | null>(null);
  const [uploadTarget, setUploadTarget] = useState<CookieProviderId | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [rollbackTarget, setRollbackTarget] = useState<CookieProviderId | null>(null);
  const [expandedDetails, setExpandedDetails] = useState<Partial<Record<CookieProviderId, boolean>>>({});
  const [cookieDetails, setCookieDetails] = useState<Partial<Record<CookieProviderId, CookieDetailsViewDto>>>({});
  const [detailsLoading, setDetailsLoading] = useState<Partial<Record<CookieProviderId, boolean>>>({});
  const [deezerSummary, setDeezerSummary] = useState<MusicSourceCardDto | null>(null);
  const reqRef = useRef(0);

  const loadCookieDetails = useCallback(async (provider: CookieProviderId) => {
    setDetailsLoading((prev) => ({ ...prev, [provider]: true }));
    try {
      const detail = await adminOpsApi.getCookieDetails(provider);
      setCookieDetails((prev) => ({ ...prev, [provider]: detail }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to load ${provider} cookie details`);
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

  const loadAll = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [cookieRes, potRes, sourcesRes] = await Promise.all([
        adminOpsApi.getCookies(),
        adminOpsApi.getPotHealth(),
        adminMusicSourcesApi.getOverview().catch(() => null),
      ]);
      if (reqId !== reqRef.current) return;
      setCookies(cookieRes.providers || []);
      setPotHealth(potRes);
      setDeezerSummary(sourcesRes?.sources?.find((s) => s.id === 'deezer') ?? null);
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load provider health');
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      reqRef.current++;
    };
  }, [loadAll]);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCookieDraft(text);
    e.target.value = '';
  };

  const handleUploadSubmit = async () => {
    if (!uploadTarget || !cookieDraft.trim() || busyProvider) return;
    const target = uploadTarget;
    const payload = cookieDraft;
    setBusyProvider(target);
    setError(null);
    try {
      const updated = await adminOpsApi.uploadCookie(target, payload);
      // Clear sensitive draft immediately from component state
      setCookieDraft('');
      setUploadTarget(null);
      setCookies((prev) => prev.map((c) => (c.provider === target ? updated : c)));
      addToast({ type: 'success', message: `${target} cookies rotated securely` });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie upload failed');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleVerify = async (provider: CookieProviderId) => {
    if (busyProvider) return;
    setBusyProvider(provider);
    setError(null);
    try {
      const res = await adminOpsApi.verifyProviderHealth(provider);
      setVerifyResults((prev) => ({ ...prev, [provider]: res }));
      await loadAll();
      addToast({
        type: res.healthy ? 'success' : 'error',
        message: `${provider} verification: ${res.details}`,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Provider verification failed');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleRollbackConfirm = async () => {
    if (!rollbackTarget || busyProvider) return;
    const target = rollbackTarget;
    setBusyProvider(target);
    setError(null);
    try {
      const updated = await adminOpsApi.rollbackCookie(target);
      setRollbackTarget(null);
      setCookies((prev) => prev.map((c) => (c.provider === target ? updated : c)));
      addToast({ type: 'success', message: `Rolled back ${target} cookies to previous backup` });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie rollback failed');
      setRollbackTarget(null);
    } finally {
      setBusyProvider(null);
    }
  };

  return (
    <div className="space-y-5" data-testid="admin-providers-cookies-section">
      {/* Header */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <KeyRound className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Providers, Cookies &amp; bgutil-pot Health
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Rotate Netscape cookies atomically without exposing credential contents. Search priority:
            SoundCloud primary → YouTube secondary.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          data-testid="providers-refresh-btn"
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div
          data-testid="providers-error"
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

      {/* Cookie Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {cookies.map((c) => {
          const vRes = verifyResults[c.provider];
          const isBusy = busyProvider === c.provider;

          return (
            <div
              key={c.provider}
              data-testid={`cookie-card-${c.provider}`}
              className="theme-card p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold capitalize" style={{ color: 'var(--text-primary)' }}>
                  {c.provider === 'youtube' ? 'YouTube Cookies' : 'SoundCloud Go+ Cookies'}
                </h3>
                <CookieStatusBadge status={c.status} />
              </div>

              <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
                <div className="flex justify-between">
                  <span>Configured</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {c.isConfigured ? `Yes (${c.validCookieLines} lines)` : 'No'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Source</span>
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {c.source === 'admin_managed'
                      ? 'Admin Managed'
                      : c.source === 'mounted_secret'
                        ? 'Mounted Secret'
                        : 'None'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Version Digest</span>
                  <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                    {c.sha256Prefix || '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Last Check</span>
                  <span>
                    {c.lastHealthCheckAt
                      ? new Date(c.lastHealthCheckAt).toLocaleString()
                      : 'Never'}
                  </span>
                </div>
                {c.lastErrorCategory !== 'none' && (
                  <div className="flex justify-between" style={{ color: 'var(--danger)' }}>
                    <span>Last Error Category</span>
                    <span className="font-semibold">{c.lastErrorCategory}</span>
                  </div>
                )}
              </div>

              {vRes && (
                <div
                  className="rounded-xl border px-3 py-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: vRes.healthy ? 'var(--border-default)' : 'var(--danger)',
                    color: vRes.healthy ? 'var(--text-primary)' : 'var(--danger)',
                  }}
                >
                  Probe ({vRes.latencyMs}ms): {vRes.details}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setCookieDraft('');
                    setUploadTarget(c.provider);
                  }}
                  data-testid={`cookie-upload-open-${c.provider}`}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold theme-btn-primary flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {c.isConfigured ? 'Rotate' : 'Upload'}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleVerify(c.provider)}
                  data-testid={`cookie-verify-${c.provider}`}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {isBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  Verify
                </button>
                {c.hasBackup && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setRollbackTarget(c.provider)}
                    data-testid={`cookie-rollback-${c.provider}`}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Rollback
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleDetails(c.provider)}
                  data-testid={`cookie-details-toggle-${c.provider}`}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 ml-auto"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {expandedDetails[c.provider] ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" /> Hide Details
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" /> Cookie Details
                    </>
                  )}
                </button>
              </div>

              {expandedDetails[c.provider] && (
                <div
                  data-testid={`cookie-details-panel-${c.provider}`}
                  className="mt-3 pt-3 border-t space-y-3 text-[11px]"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                >
                  {detailsLoading[c.provider] && !cookieDetails[c.provider] ? (
                    <div className="flex items-center gap-2 py-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Inspecting Netscape metadata safely...</span>
                    </div>
                  ) : cookieDetails[c.provider] ? (
                    (() => {
                      const d = cookieDetails[c.provider]!;
                      const stages = [
                        { label: 'File Exists', val: d.verificationStages.fileExists },
                        { label: 'Format Valid', val: d.verificationStages.formatValid },
                        { label: 'Not Expired', val: d.verificationStages.notExpired },
                        { label: 'Auth Verified', val: d.verificationStages.authVerified },
                        { label: 'Search Works', val: d.verificationStages.searchWorks },
                        { label: 'Playback Works', val: d.verificationStages.playbackWorks },
                      ];
                      return (
                        <>
                          {d.parseError && (
                            <div
                              data-testid={`cookie-parse-error-${c.provider}`}
                              className="rounded-xl border px-3 py-2"
                              style={{
                                backgroundColor: 'var(--danger-soft)',
                                borderColor: 'var(--danger)',
                                color: 'var(--danger)',
                              }}
                            >
                              {d.parseError}
                            </div>
                          )}

                          {/* File-level metadata */}
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 rounded-xl border p-2.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
                            <div>Format: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.format} ({d.parseStatus})</span></div>
                            <div>Size: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.fileSizeBytes !== null ? `${d.fileSizeBytes} B (${(d.fileSizeBytes / 1024).toFixed(1)} KB)` : '—'}</span></div>
                            <div>Total Lines: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.totalLines}</span></div>
                            <div>Parsed Cookies: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.parsedCookieCount}</span></div>
                            <div>Unique Domains: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.uniqueDomainCount}</span></div>
                            <div>Read-Only Mount: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{d.readOnlyMount ? 'Yes' : 'No'}</span></div>
                            <div className="col-span-2 sm:col-span-3">Last Modified: <span style={{ color: 'var(--text-primary)' }}>{d.lastModifiedAt ? new Date(d.lastModifiedAt).toLocaleString() : '—'}</span></div>
                          </div>

                          {/* 6-Stage Verification Breakdown */}
                          <div className="flex flex-wrap gap-1.5">
                            {stages.map((st) => (
                              <span
                                key={st.label}
                                className="px-2 py-0.5 rounded-full border text-[10px] font-semibold"
                                style={{
                                  borderColor: st.val === false ? 'var(--danger)' : 'var(--border-default)',
                                  color: st.val === true ? '#34d399' : st.val === false ? 'var(--danger)' : 'var(--text-secondary)',
                                  backgroundColor: 'var(--bg-surface)',
                                }}
                              >
                                {st.label}: {st.val === true ? 'Pass' : st.val === false ? 'Fail' : 'Unchecked'}
                              </span>
                            ))}
                          </div>

                          {/* Cookie-level sanitized table (never values) */}
                          {d.cookies.length > 0 && (
                            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border-default)' }}>
                              <table className="w-full text-left border-collapse text-[11px]">
                                <thead>
                                  <tr style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}>
                                    <th className="px-2 py-1.5 font-semibold">Domain</th>
                                    <th className="px-2 py-1.5 font-semibold">Name</th>
                                    <th className="px-2 py-1.5 font-semibold">Type</th>
                                    <th className="px-2 py-1.5 font-semibold">Flags</th>
                                    <th className="px-2 py-1.5 font-semibold">Expiry</th>
                                    <th className="px-2 py-1.5 font-semibold">Status</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {d.cookies.map((entry, idx) => (
                                    <tr key={`${entry.domain}-${entry.name}-${idx}`} className="border-t" style={{ borderColor: 'var(--border-default)' }}>
                                      <td className="px-2 py-1 font-mono truncate max-w-[140px]">{entry.domain}</td>
                                      <td className="px-2 py-1 font-mono" style={{ color: 'var(--text-primary)' }}>{entry.name}</td>
                                      <td className="px-2 py-1 capitalize">{entry.persistence}</td>
                                      <td className="px-2 py-1">
                                        {[
                                          entry.secure ? 'Secure' : null,
                                          entry.httpOnly ? 'HttpOnly' : null,
                                          entry.sameSite ? `SameSite=${entry.sameSite}` : null,
                                        ]
                                          .filter(Boolean)
                                          .join(', ') || '—'}
                                      </td>
                                      <td className="px-2 py-1 whitespace-nowrap">
                                        {entry.expiresAt ? new Date(entry.expiresAt).toLocaleDateString() : 'Session'}
                                      </td>
                                      <td className="px-2 py-1 capitalize" style={{ color: entry.status === 'expired' ? 'var(--danger)' : entry.status === 'valid' ? '#34d399' : 'var(--text-secondary)' }}>
                                        {entry.status}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </>
                      );
                    })()
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Read-Only Deezer Health Summary (credentials managed in Music Sources tab) */}
      <div className="theme-card p-5 space-y-2" data-testid="providers-deezer-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Deezer Health Summary
            </span>
          </div>
          <span
            className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: deezerSummary?.enabled ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {deezerSummary ? (deezerSummary.enabled ? 'Enabled' : 'Disabled') : 'Unavailable'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
          <div>ARL Credential: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{deezerSummary?.credentialStatus || 'not_configured'}</span></div>
          <div>Public Search: <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{deezerSummary?.lastVerification ? (deezerSummary.lastVerification.searchFunctional ? 'Healthy' : deezerSummary.lastVerification.providerReachable ? 'Region-Limited / Empty' : 'Unavailable') : 'Not Checked'}</span></div>
          <div>Manage toggle &amp; encrypted ARL in <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>Music Sources</span> tab.</div>
        </div>
      </div>

      {/* Upload / Rotate Modal-like Inline Panel */}
      {uploadTarget && (
        <div className="theme-card p-5 space-y-3" data-testid="cookie-upload-panel">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold capitalize" style={{ color: 'var(--text-primary)' }}>
              Upload Netscape cookies.txt for {uploadTarget}
            </h3>
            <button
              type="button"
              onClick={() => {
                setCookieDraft('');
                setUploadTarget(null);
              }}
              className="text-xs underline"
              style={{ color: 'var(--text-secondary)' }}
            >
              Cancel
            </button>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Contents are validated, written atomically with 0600 permissions, and never logged or
            stored in browser storage.
          </p>
          <input
            type="file"
            accept=".txt,text/plain"
            onChange={(e) => void handleFileSelect(e)}
            className="text-xs"
          />
          <textarea
            rows={4}
            value={cookieDraft}
            onChange={(e) => setCookieDraft(e.target.value)}
            placeholder="# Netscape HTTP Cookie File..."
            data-testid="cookie-content-textarea"
            className="w-full rounded-xl border p-3 font-mono text-[11px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!cookieDraft.trim() || busyProvider === uploadTarget}
              onClick={() => void handleUploadSubmit()}
              data-testid="cookie-upload-submit"
              className="px-4 py-2 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
            >
              {busyProvider === uploadTarget ? 'Rotating...' : 'Confirm Rotation'}
            </button>
          </div>
        </div>
      )}

      {/* bgutil-pot Health Card */}
      <div className="theme-card p-5 space-y-3" data-testid="pot-health-card">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
            bgutil-pot PO Token Sidecar
          </h3>
          {potHealth?.isHealthy ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="w-3 h-3" /> Healthy
            </span>
          ) : potHealth && !potHealth.isEnabled ? (
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Disabled
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger)',
                color: 'var(--danger)',
              }}
            >
              <XCircle className="w-3 h-3" /> Unavailable
            </span>
          )}
        </div>
        {potHealth ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <div>
              <div>Version</div>
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {potHealth.version || 'Unknown'}
              </div>
            </div>
            <div>
              <div>Latency</div>
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {potHealth.latencyMs} ms
              </div>
            </div>
            <div>
              <div>Last Checked</div>
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {potHealth.lastCheckedAt
                  ? new Date(potHealth.lastCheckedAt).toLocaleTimeString()
                  : 'Never'}
              </div>
            </div>
            <div>
              <div>Error Category</div>
              <div
                className="font-semibold"
                style={{ color: potHealth.errorCategory ? 'var(--danger)' : 'var(--text-primary)' }}
              >
                {potHealth.errorCategory || 'None'}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Loading PO Token sidecar status...
          </div>
        )}
      </div>

      <AdminConfirmDialog
        open={!!rollbackTarget}
        title="Confirm Cookie Rollback"
        description={`Restore the previous backup cookie file for ${rollbackTarget}? The active provider will refresh immediately.`}
        confirmLabel="Rollback Cookies"
        destructive
        isSubmitting={!!busyProvider}
        onConfirm={() => void handleRollbackConfirm()}
        onCancel={() => setRollbackTarget(null)}
      />
    </div>
  );
};
