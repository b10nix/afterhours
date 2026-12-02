import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Music,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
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
  CookieProviderId,
  ProviderHealthCheckResultDto,
} from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';

export const AdminMusicSourcesSection: React.FC = () => {
  const { addToast } = useUiStore();
  const [overview, setOverview] = useState<MusicSourcesOverviewDto | null>(null);
  const [draft, setDraft] = useState<MusicSourcesPolicyDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyConfirmOpen, setPolicyConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Deezer ARL state (never persisted in storage)
  const [arlInput, setArlInput] = useState('');
  const [showArl, setShowArl] = useState(false);
  const [arlEditorOpen, setArlEditorOpen] = useState(false);
  const [arlBusy, setArlBusy] = useState(false);
  const [arlError, setArlError] = useState<string | null>(null);
  const [deleteArlConfirm, setDeleteArlConfirm] = useState(false);
  const [deezerVerify, setDeezerVerify] = useState<DeezerVerificationResultDto | null>(null);
  const deezerCardRef = useRef<HTMLDivElement | null>(null);

  // Cookie management state
  const [cookieTarget, setCookieTarget] = useState<CookieProviderId | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [cookieBusy, setCookieBusy] = useState<CookieProviderId | null>(null);
  const [deleteCookieTarget, setDeleteCookieTarget] = useState<CookieProviderId | null>(null);
  const [cookieVerify, setCookieVerify] = useState<
    Partial<Record<CookieProviderId, ProviderHealthCheckResultDto>>
  >({});

  const reqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await adminMusicSourcesApi.getOverview();
      if (reqId !== reqRef.current) return;
      setOverview(res);
      setDraft({ ...res.policy });
      const dz = res.sources?.find((s) => s.id === 'deezer');
      if (dz?.lastVerification !== undefined) {
        setDeezerVerify(dz.lastVerification);
      }
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load music sources');
    } finally {
      if (reqId === reqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      reqRef.current++;
    };
  }, [loadAll]);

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
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update source policy');
      setPolicyConfirmOpen(false);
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
    try {
      await adminMusicSourcesApi.saveDeezerArl(val);
      setArlInput('');
      setShowArl(false);
      setArlEditorOpen(false);
      addToast({ type: 'success', message: 'Deezer ARL encrypted and stored securely' });
      await loadAll();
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
    try {
      await adminMusicSourcesApi.deleteDeezerArl();
      setDeleteArlConfirm(false);
      setDeezerVerify(null);
      setArlInput('');
      setShowArl(false);
      addToast({
        type: 'success',
        message: 'Deezer ARL deleted (Deezer source & public catalog search remain intact)',
      });
      await loadAll();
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
      await loadAll();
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
    if (!file) return;
    setCookieDraft(await file.text());
    e.target.value = '';
  };

  const handleUploadCookie = async () => {
    if (!cookieTarget || !cookieDraft.trim() || cookieBusy) return;
    const target = cookieTarget;
    const val = cookieDraft;
    setCookieBusy(target);
    setError(null);
    try {
      await adminOpsApi.uploadCookie(target, val);
      setCookieDraft('');
      setCookieTarget(null);
      addToast({ type: 'success', message: `${target} cookies rotated securely` });
      await loadAll();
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
      await loadAll();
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

  const handleDeleteCookie = async () => {
    if (!deleteCookieTarget || cookieBusy) return;
    const target = deleteCookieTarget;
    setCookieBusy(target);
    setError(null);
    try {
      await adminOpsApi.deleteCookie(target);
      setDeleteCookieTarget(null);
      addToast({ type: 'success', message: `Deleted admin-managed ${target} cookie` });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie deletion failed');
      setDeleteCookieTarget(null);
    } finally {
      setCookieBusy(null);
    }
  };

  const handleRollbackCookie = async (provider: CookieProviderId) => {
    if (cookieBusy) return;
    setCookieBusy(provider);
    setError(null);
    try {
      await adminOpsApi.rollbackCookie(provider);
      addToast({ type: 'success', message: `Rolled back ${provider} cookie` });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cookie rollback failed');
    } finally {
      setCookieBusy(null);
    }
  };

  const deezerCard = overview?.sources.find((s) => s.id === 'deezer');
  const scCard = overview?.sources.find((s) => s.id === 'soundcloud');
  const ytCard = overview?.sources.find((s) => s.id === 'youtube');

  return (
    <div className="space-y-5" data-testid="admin-music-sources-section">
      {/* Header */}
      <div className="theme-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <Music className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Music Sources &amp; Credential Management
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Server-enforced runtime source controls (v{overview?.version ?? 0}). Disabling a source
            never deletes existing Vault or Hot Cache data.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          data-testid="sources-refresh-btn"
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

      {/* Source Enablement Controls */}
      {draft && (
        <div className="theme-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
              Runtime Source Toggles
            </h3>
            <button
              type="button"
              disabled={!hasPolicyChanges || savingPolicy}
              onClick={() => setPolicyConfirmOpen(true)}
              data-testid="save-sources-policy-btn"
              className="px-4 py-2 rounded-xl text-xs font-semibold theme-btn-primary flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Apply Source Policy
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Telegram Vault */}
            <div className="rounded-xl border p-4 space-y-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Telegram Vault
                </span>
                <button
                  type="button"
                  data-testid="toggle-source-vault"
                  onClick={() => setDraft({ ...draft, vaultEnabled: !draft.vaultEnabled })}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                    draft.vaultEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      : 'border-red-500/40 bg-red-500/10 text-red-400'
                  }`}
                >
                  {draft.vaultEnabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                When disabled, Vault assets are excluded from playback resolution without deleting files or metadata.
              </p>
            </div>

            {/* Deezer */}
            <div className="rounded-xl border p-4 space-y-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Deezer
                </span>
                <button
                  type="button"
                  data-testid="toggle-source-deezer"
                  onClick={() => setDraft({ ...draft, deezerEnabled: !draft.deezerEnabled })}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                    draft.deezerEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      : 'border-red-500/40 bg-red-500/10 text-red-400'
                  }`}
                >
                  {draft.deezerEnabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Public catalog search works without ARL. Optional ARL supports authenticated audio checks.
              </p>
              <div className="flex items-center justify-between pt-1 text-[11px]">
                <span style={{ color: 'var(--text-secondary)' }}>
                  ARL: <strong style={{ color: 'var(--text-primary)' }}>{deezerCard?.credentialConfigured ? 'Configured' : 'Not Configured'}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setArlEditorOpen(true);
                    deezerCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  className="text-[11px] font-semibold underline"
                  style={{ color: 'var(--accent)' }}
                >
                  {deezerCard?.credentialConfigured ? 'Manage ARL' : 'Add ARL'}
                </button>
              </div>
            </div>

            {/* SoundCloud */}
            <div className="rounded-xl border p-4 space-y-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  SoundCloud (Primary Search)
                </span>
                <button
                  type="button"
                  data-testid="toggle-source-soundcloud"
                  onClick={() =>
                    setDraft({ ...draft, soundcloudEnabled: !draft.soundcloudEnabled })
                  }
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                    draft.soundcloudEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                      : 'border-red-500/40 bg-red-500/10 text-red-400'
                  }`}
                >
                  {draft.soundcloudEnabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Primary search and playback provider. Supports Go+ cookie authentication.
              </p>
            </div>

            {/* YouTube 3-Mode Selector */}
            <div className="rounded-xl border p-4 space-y-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  YouTube Mode
                </span>
                <select
                  value={draft.youtubeMode}
                  onChange={(e) =>
                    setDraft({ ...draft, youtubeMode: e.target.value as YouTubeSourceMode })
                  }
                  data-testid="select-youtube-mode"
                  className="rounded-xl border px-2.5 py-1 text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="on">ON (Search + Fallback)</option>
                  <option value="fallback_only">FALLBACK_ONLY</option>
                  <option value="off">OFF</option>
                </select>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                <code>OFF</code> blocks all yt-dlp/search; <code>FALLBACK_ONLY</code> skips search
                and resolves only when preferred sources fail.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Credential Management Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Deezer ARL */}
        <div ref={deezerCardRef} className="theme-card p-5 space-y-3" data-testid="cred-card-deezer">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <KeyRound className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              Deezer ARL
            </h3>
            {(() => {
              const state = deezerCard?.credentialStatus ?? 'not_configured';
              const labelMap: Record<string, string> = {
                not_configured: 'Not Configured',
                configured: 'Configured',
                auth_verified: 'Authentication Verified',
                invalid: 'Invalid',
                expired_or_unavailable: 'Expired or Unavailable',
                unknown: 'Unknown',
              };
              const label = labelMap[state] ?? 'Unknown';
              const isGood = state === 'auth_verified' || state === 'configured';
              const isBad = state === 'invalid' || state === 'expired_or_unavailable';
              return (
                <span
                  data-testid="deezer-arl-state-badge"
                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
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
          <div className="text-[11px] space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex justify-between">
              <span>Deezer Source</span>
              <span style={{ color: 'var(--text-primary)' }}>
                {overview?.policy.deezerEnabled ? 'Enabled' : 'Disabled'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Digest</span>
              <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                {deezerCard?.credentialSha256Prefix || '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Public Catalog Search</span>
              <span style={{ color: 'var(--text-primary)' }}>
                {deezerVerify
                  ? deezerVerify.searchFunctional
                    ? 'Healthy'
                    : deezerVerify.providerReachable
                      ? 'Reachable (0 results / region-limited)'
                      : 'Unavailable'
                  : 'Not checked'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Premium Audio Auth</span>
              <span style={{ color: 'var(--text-primary)' }}>
                {!deezerCard?.credentialConfigured
                  ? 'Not Configured'
                  : deezerVerify?.authVerified
                    ? 'Authentication Verified'
                    : deezerVerify?.status === 'expired'
                      ? 'Expired'
                      : deezerVerify?.status === 'invalid'
                        ? 'Invalid'
                        : 'Unverified'}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Last Checked</span>
              <span>
                {deezerVerify?.checkedAt
                  ? new Date(deezerVerify.checkedAt).toLocaleString()
                  : deezerCard?.lastHealthCheckAt
                    ? new Date(deezerCard.lastHealthCheckAt).toLocaleString()
                    : 'Never'}
              </span>
            </div>
            {deezerVerify && (
              <div
                data-testid="deezer-verify-result"
                className="rounded-lg border p-2 mt-1 space-y-0.5"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Check: {deezerVerify.status} ({deezerVerify.latencyMs}ms)
                </div>
                <div>{deezerVerify.details}</div>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setArlInput('');
                setArlEditorOpen((v) => !v);
              }}
              data-testid="deezer-arl-edit-btn"
              className="px-3 py-1.5 rounded-xl text-xs font-semibold theme-btn-primary"
            >
              {deezerCard?.credentialConfigured ? 'Replace ARL' : 'Add ARL'}
            </button>
            <button
              type="button"
              disabled={arlBusy}
              onClick={() => void handleVerifyDeezer()}
              data-testid="deezer-verify-btn"
              className="px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {arlBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
              Verify
            </button>
            {deezerCard?.credentialConfigured && (
              <button
                type="button"
                disabled={arlBusy}
                onClick={() => setDeleteArlConfirm(true)}
                data-testid="deezer-arl-delete-btn"
                className="px-3 py-1.5 rounded-xl text-xs font-semibold border"
                style={{
                  backgroundColor: 'var(--danger-soft)',
                  borderColor: 'var(--danger)',
                  color: 'var(--danger)',
                }}
              >
                <Trash2 className="w-3 h-3 inline mr-1" /> Delete
              </button>
            )}
          </div>
          {arlEditorOpen && (
            <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-default)' }}>
              <div className="relative">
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
                  className="w-full rounded-xl border px-3 py-2 pr-9 text-xs"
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
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 opacity-70"
                >
                  {showArl ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              {arlError && (
                <div className="text-[11px]" style={{ color: 'var(--danger)' }} data-testid="deezer-arl-error">
                  {arlError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setArlInput('');
                    setShowArl(false);
                    setArlError(null);
                    setArlEditorOpen(false);
                  }}
                  data-testid="deezer-arl-cancel-btn"
                  className="px-3 py-1.5 rounded-lg text-xs border"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={arlBusy}
                  onClick={() => void handleSaveArl()}
                  data-testid="deezer-arl-save-btn"
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold theme-btn-primary disabled:opacity-50"
                >
                  Save Encrypted ARL
                </button>
              </div>
            </div>
          )}
        </div>

        {/* SoundCloud & YouTube Cookie Cards */}
        {(
          [
            ['soundcloud', 'SoundCloud Go+ Cookies', scCard],
            ['youtube', 'YouTube Cookies', ytCard],
          ] as const
        ).map(([provId, title, card]) => {
          const vRes = cookieVerify[provId];
          const busy = cookieBusy === provId;
          return (
            <div key={provId} className="theme-card p-5 space-y-3" data-testid={`cred-card-${provId}`}>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                  <KeyRound className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  {title}
                </h3>
                <span className="text-[11px] font-semibold capitalize" style={{ color: 'var(--text-primary)' }}>
                  {card?.credentialStatus || 'unknown'}
                </span>
              </div>
              <div className="text-[11px] space-y-1" style={{ color: 'var(--text-secondary)' }}>
                <div>Source: {card?.credentialSource || 'none'}</div>
                {provId === 'youtube' && (
                  <div>bgutil-pot: {card?.potHealthy ? 'Healthy' : 'Unavailable'}</div>
                )}
                {vRes && (
                  <div className="rounded-lg border p-2 mt-1" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
                    <CheckCircle2 className="w-3 h-3 inline mr-1" />
                    {vRes.details} ({vRes.latencyMs}ms)
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCookieDraft('');
                    setCookieTarget(provId);
                  }}
                  data-testid={`sources-cookie-upload-${provId}`}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold theme-btn-primary"
                >
                  <Upload className="w-3 h-3 inline mr-1" />
                  {card?.credentialConfigured ? 'Replace' : 'Upload'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleVerifyCookie(provId)}
                  data-testid={`sources-cookie-verify-${provId}`}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold border"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                >
                  Verify
                </button>
                {card?.hasBackup && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRollbackCookie(provId)}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold border"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                  >
                    <RotateCcw className="w-3 h-3 inline mr-1" /> Rollback
                  </button>
                )}
                {card?.credentialSource === 'admin_managed' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDeleteCookieTarget(provId)}
                    data-testid={`sources-cookie-delete-${provId}`}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold border"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger)',
                      color: 'var(--danger)',
                    }}
                  >
                    <Trash2 className="w-3 h-3 inline mr-1" /> Delete
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Cookie Upload Panel */}
      {cookieTarget && (
        <div className="theme-card p-5 space-y-3" data-testid="sources-cookie-upload-panel">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold capitalize" style={{ color: 'var(--text-primary)' }}>
              Upload Netscape cookies.txt for {cookieTarget}
            </h3>
            <button
              type="button"
              onClick={() => {
                setCookieDraft('');
                setCookieTarget(null);
              }}
              className="text-xs underline"
              style={{ color: 'var(--text-secondary)' }}
            >
              Cancel
            </button>
          </div>
          <input type="file" accept=".txt,text/plain" onChange={(e) => void handleCookieFile(e)} className="text-xs" />
          <textarea
            rows={4}
            value={cookieDraft}
            onChange={(e) => setCookieDraft(e.target.value)}
            placeholder="# Netscape HTTP Cookie File..."
            data-testid="sources-cookie-textarea"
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
              disabled={!cookieDraft.trim() || !!cookieBusy}
              onClick={() => void handleUploadCookie()}
              data-testid="sources-cookie-submit"
              className="px-4 py-2 rounded-xl text-xs font-semibold theme-btn-primary disabled:opacity-50"
            >
              Save Cookie File
            </button>
          </div>
        </div>
      )}

      <AdminConfirmDialog
        open={policyConfirmOpen}
        title="Confirm Music Source Policy Change"
        description="Apply these Music Source changes? Changes take effect immediately for all search and playback requests without restarting the server."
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
        description="Delete the encrypted Deezer ARL credential? Deezer public catalog search will remain usable."
        confirmLabel="Delete ARL"
        destructive
        isSubmitting={arlBusy}
        onConfirm={() => void handleDeleteArl()}
        onCancel={() => setDeleteArlConfirm(false)}
      />

      <AdminConfirmDialog
        open={!!deleteCookieTarget}
        title="Delete Admin-Managed Cookie File"
        description={`Delete the admin-managed cookie file for ${deleteCookieTarget}? This does not disable the provider; mounted read-only secrets (if any) remain untouched.`}
        confirmLabel="Delete Cookie"
        destructive
        isSubmitting={!!cookieBusy}
        onConfirm={() => void handleDeleteCookie()}
        onCancel={() => setDeleteCookieTarget(null)}
      />
    </div>
  );
};
