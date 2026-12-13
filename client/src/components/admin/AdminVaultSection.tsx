import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  FileAudio,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  Trash2,
  Download,
  WifiOff,
  ImagePlus,
} from 'lucide-react';
import {
  TelegramVaultStatusDto,
  vaultApi,
  VaultInventoryFormatFilter,
  VaultInventoryPageDto,
  VaultInventoryStatusFilter,
  VaultInventorySummaryDto,
} from '../../api/vault.api';
import { useUiStore } from '../../stores/ui.store';
import type { AdminSectionProps } from './admin-navigation';

function formatBytesString(raw?: string | null): string {
  const num = Number(raw || '0');
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDurationSec(sec?: number | null): string {
  if (sec === null || sec === undefined || sec < 0) return '--:--';
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString();
}

function formatEta(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const s = Math.round(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
}

function formatBytesNumber(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  return formatBytesString(String(bytes));
}

function getTransferTelemetryText(item: {
  importStatus?: string | null;
  importProgressPct?: number;
  fileSizeBytes?: string | null;
  liveMetrics?: {
    downloadedBytes: number;
    totalBytes: number | null;
    progressPercent: number;
    speedBytesPerSecond: number | null;
    speedMBps: number | null;
    etaSeconds: number | null;
    speedStatus: 'calculating' | 'measuring' | 'stopped';
    etaStatus: 'calculating' | 'available' | 'unavailable' | 'stopped';
  } | null;
}) {
  const impStatus = item.importStatus || 'not_imported';
  if (impStatus === 'verifying' || impStatus === 'importing') {
    return {
      isDownloading: false,
      isVerifying: true,
      pct: 100,
      primaryText: 'Verifying file integrity...',
      speedText: null,
      etaText: null,
    };
  }
  if (impStatus === 'queued') {
    return {
      isDownloading: false,
      isVerifying: false,
      pct: 0,
      primaryText: 'Queued for download...',
      speedText: null,
      etaText: null,
    };
  }
  if (impStatus === 'downloading') {
    const lm = item.liveMetrics;
    const downloaded = lm?.downloadedBytes ?? 0;
    const total = lm?.totalBytes ?? (item.fileSizeBytes ? Number(item.fileSizeBytes) : null);
    const pct = lm?.progressPercent ?? item.importProgressPct ?? 0;
    const sizeText = total && total > 0
      ? `${formatBytesNumber(downloaded)} / ${formatBytesNumber(total)}`
      : `${formatBytesNumber(downloaded)} / Unknown size`;

    const speedText =
      lm?.speedStatus === 'measuring' && lm.speedMBps !== null
        ? `${lm.speedMBps.toFixed(1)} MB/s`
        : 'Calculating speed...';

    const etaText =
      lm?.etaStatus === 'available' && lm.etaSeconds !== null
        ? `ETA ${formatEta(lm.etaSeconds)}`
        : lm?.etaStatus === 'unavailable'
          ? 'ETA unavailable'
          : 'ETA calculating...';

    return {
      isDownloading: true,
      isVerifying: false,
      pct,
      primaryText: sizeText,
      speedText,
      etaText,
    };
  }
  return null;
}

function isItemEligibleForImport(item: {
  scanStatus?: string | null;
  importStatus?: string | null;
}): boolean {
  if (item.scanStatus === 'skipped') return false;
  const imp = item.importStatus || 'not_imported';
  return imp === 'not_imported' || imp === 'discovered';
}

function formatImportStatusLabel(impStatus?: string | null): string {
  switch (impStatus || 'not_imported') {
    case 'not_imported':
    case 'discovered':
      return 'Not Imported';
    case 'queued':
      return 'Queued';
    case 'downloading':
      return 'Downloading';
    case 'verifying':
    case 'importing':
      return 'Verifying';
    case 'ready':
    case 'imported':
      return 'Ready';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return String(impStatus);
  }
}

export const AdminVaultSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const [status, setStatus] = useState<TelegramVaultStatusDto | null>(null);
  const [summary, setSummary] = useState<VaultInventorySummaryDto | null>(null);
  const [pageData, setPageData] = useState<VaultInventoryPageDto | null>(null);

  const [initialLoading, setInitialLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<'start' | 'pause' | 'resume' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [formatFilter, setFormatFilter] = useState<VaultInventoryFormatFilter>('all');
  const [statusFilter, setStatusFilter] = useState<VaultInventoryStatusFilter>('all');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [importingAction, setImportingAction] = useState(false);
  const [uploadingArtworkId, setUploadingArtworkId] = useState<string | null>(null);

  const handleArtworkFileUpload = async (itemId: string, file: File) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      addToast({ type: 'error', message: 'Artwork must be JPEG, PNG, or WebP.' });
      return;
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
      addToast({ type: 'error', message: 'Artwork file must be under 5 MB.' });
      return;
    }
    setUploadingArtworkId(itemId);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      await vaultApi.uploadInventoryArtwork(itemId, {
        dataBase64: dataUrl,
        mimeType: file.type,
        filename: file.name,
      });
      addToast({ type: 'success', message: 'Cover artwork updated.' });
      await loadInventoryPage(page);
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || 'Failed to upload artwork.' });
    } finally {
      setUploadingArtworkId(null);
    }
  };

  const loadSummaryAndStatus = useCallback(async () => {
    const [statusRes, summaryRes] = await Promise.all([
      vaultApi.getStatus(),
      vaultApi.getInventorySummary(),
    ]);
    setStatus(statusRes);
    setSummary(summaryRes);
    return summaryRes;
  }, []);

  const loadInventoryPage = useCallback(
    async (targetPage = page) => {
      setListLoading(true);
      try {
        const res = await vaultApi.listInventory({
          page: targetPage,
          limit: 15,
          search: search.trim() || undefined,
          format: formatFilter,
          status: statusFilter,
        });
        setPageData(res);
      } catch (err: any) {
        addToast({ type: 'error', message: err?.message || 'Failed to load Vault inventory.' });
      } finally {
        setListLoading(false);
      }
    },
    [page, search, formatFilter, statusFilter, addToast],
  );

  const refreshAll = useCallback(async () => {
    setLoadError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      await Promise.all([loadSummaryAndStatus(), loadInventoryPage(page)]);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load Telegram Vault status.');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      setInitialLoading(false);
    }
  }, [loadSummaryAndStatus, loadInventoryPage, page, onRefreshStateChange]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void refreshAll();
    }
  }, [refreshToken, refreshAll]);

  // Poll scan progress and inventory summary while a scan is active
  const isScanning = Boolean(summary?.checkpoint.isScanning);
  useEffect(() => {
    if (!isScanning) return;
    const timer = setInterval(() => {
      void loadSummaryAndStatus()
        .then((nextSummary) => {
          if (!nextSummary.checkpoint.isScanning) {
            void loadInventoryPage(page);
          }
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [isScanning, loadSummaryAndStatus, loadInventoryPage, page]);

  // Poll inventory page while any item on this page is actively importing
  const hasActiveImports = Boolean(
    pageData?.items.some((item) => {
      const st = item.importStatus || 'not_imported';
      return st === 'queued' || st === 'downloading' || st === 'verifying' || st === 'importing';
    }),
  );
  useEffect(() => {
    if (!hasActiveImports) return;
    const timer = setInterval(() => {
      void loadInventoryPage(page);
      void loadSummaryAndStatus().catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [hasActiveImports, loadInventoryPage, loadSummaryAndStatus, page]);

  const handleScanControl = async (action: 'start' | 'pause' | 'resume') => {
    setActionLoading(action);
    try {
      if (action === 'start') {
        await vaultApi.startScan();
        addToast({ type: 'success', message: 'Historical Vault scan started.' });
      } else if (action === 'pause') {
        await vaultApi.pauseScan();
        addToast({ type: 'info', message: 'Historical Vault scan paused safely at checkpoint.' });
      } else {
        await vaultApi.resumeScan();
        addToast({ type: 'success', message: 'Historical Vault scan resumed from checkpoint.' });
      }
      await refreshAll();
    } catch (err: any) {
      addToast({ type: 'error', message: err?.message || `Failed to ${action} Vault scan.` });
    } finally {
      setActionLoading(null);
    }
  };

  const checkpoint = summary?.checkpoint;
  const tg = status?.telegramVault;
  const connectionState = tg?.connectionState || 'unconfigured';
  const isConnected = connectionState === 'connected' && Boolean(tg?.channelInfo?.accessConfirmed);

  useEffect(() => {
    if (initialLoading || listLoading) return;
    if (loadError) {
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
      return;
    }
    onRefreshStateChange?.({
      loading: false,
      status: isConnected ? 'healthy' : 'degraded',
      statusLabel: isConnected ? 'Healthy' : 'Disconnected',
    });
  }, [initialLoading, listLoading, loadError, isConnected, onRefreshStateChange]);
  const canResume =
    checkpoint?.status === 'paused' ||
    checkpoint?.status === 'failed';

  const progressPct =
    checkpoint?.channelTotalMessages && checkpoint.channelTotalMessages > 0
      ? Math.min(
          100,
          Math.round((checkpoint.totalMessagesScanned / checkpoint.channelTotalMessages) * 100),
        )
      : null;

  if (initialLoading) {
    return (
      <div
        data-testid="admin-vault-loading"
        className="theme-card p-8 flex items-center justify-center gap-2 text-xs"
        style={{ color: 'var(--text-secondary)' }}
      >
        <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
        <span>Loading Telegram Vault inventory &amp; checkpoint status...</span>
      </div>
    );
  }

  if (loadError && !status && !summary) {
    return (
      <div data-testid="admin-vault-error" className="theme-card p-5 space-y-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" style={{ color: 'var(--danger)' }} />
          <p className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>
            {loadError}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshAll()}
          className="px-4 py-1.5 rounded-full text-xs font-semibold theme-btn-primary"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div data-testid="admin-vault-section" className="space-y-5 min-w-0">
      {/* Header & Refresh */}
      {!hideSectionHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2
              className="text-base font-bold font-editorial-display"
              style={{ color: 'var(--text-primary)' }}
            >
              Telegram Vault Historical Inventory
            </h2>
            <p className="text-xs font-editorial-serif" style={{ color: 'var(--text-secondary)' }}>
              Historical channel index &amp; manual audio import. Only Ready tracks are visible in the user catalog.
            </p>
          </div>
          <button
            type="button"
            data-testid="vault-refresh-btn"
            onClick={() => void refreshAll()}
            disabled={listLoading || actionLoading !== null}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {/* Disconnected / Unauthorized Warning */}
      {!isConnected && (
        <div
          data-testid="vault-disconnected-banner"
          className="theme-card p-4 flex items-start gap-3"
          style={{
            borderColor: 'var(--danger)',
            backgroundColor: 'var(--danger-soft)',
          }}
        >
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
          <div className="min-w-0 space-y-1 text-xs">
            <p className="font-bold" style={{ color: 'var(--danger)' }}>
              Telegram Vault MTProto is {connectionState}
            </p>
            <p style={{ color: 'var(--text-primary)' }}>
              {tg?.lastError ||
                'Configure a dedicated User MTProto session (TELEGRAM_VAULT_STRING_SESSION) and confirm access to the Vault channel before starting a scan.'}
            </p>
          </div>
        </div>
      )}

      {/* Connection + Channel Summary Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 min-w-0">
        <div data-testid="vault-connection-card" className="theme-card p-4 space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Radio className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>User MTProto Session</span>
            </span>
            <span
              data-testid="vault-connection-badge"
              className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border"
              style={{
                backgroundColor: isConnected ? 'var(--bg-active)' : 'var(--danger-soft)',
                borderColor: isConnected ? 'var(--border-default)' : 'var(--danger)',
                color: isConnected ? 'var(--accent)' : 'var(--danger)',
              }}
            >
              {connectionState}
            </span>
          </div>
          <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <p className="truncate">
              Account:{' '}
              <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                {tg?.account
                  ? `${tg.account.username ? `@${tg.account.username}` : tg.account.userId} (User)`
                  : 'Not connected'}
              </span>
            </p>
            <p className="truncate">
              Last Connected:{' '}
              <span className="font-mono">{formatTimestamp(tg?.lastConnectedAt)}</span>
            </p>
          </div>
        </div>

        <div data-testid="vault-channel-card" className="theme-card p-4 space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Archive className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>Vault Channel</span>
            </span>
            {tg?.channelInfo?.accessConfirmed && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-active)',
                  color: 'var(--accent)',
                }}
              >
                <CheckCircle2 className="w-3 h-3" />
                Access Confirmed
              </span>
            )}
          </div>
          <div className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
            <p className="truncate">
              Channel:{' '}
              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {tg?.channelInfo?.title || 'Unavailable'}
              </span>
              {tg?.channelInfo?.username ? ` (@${tg.channelInfo.username})` : ''}
            </p>
            <p className="truncate">
              Chat ID:{' '}
              <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                {tg?.chatId || 'Unconfigured'}
              </span>
            </p>
          </div>
        </div>
      </div>

      {/* Inventory Metrics + Format Breakdown */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="theme-card-soft p-3.5 space-y-1 min-w-0">
          <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            Discovered Audio
          </span>
          <span
            data-testid="vault-total-discovered"
            className="block text-xl font-bold font-mono tabular-nums"
            style={{ color: 'var(--text-primary)' }}
          >
            {summary?.totalDiscovered ?? 0}
          </span>
        </div>

        <div className="theme-card-soft p-3.5 space-y-1 min-w-0">
          <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            Total Size (Metadata)
          </span>
          <span
            data-testid="vault-total-size"
            className="block text-xl font-bold font-mono tabular-nums"
            style={{ color: 'var(--text-primary)' }}
          >
            {formatBytesString(summary?.totalSizeBytes)}
          </span>
        </div>

        <div className="theme-card-soft p-3.5 space-y-1 min-w-0">
          <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            Last Checkpoint ID
          </span>
          <span
            data-testid="vault-checkpoint-id"
            className="block text-xl font-bold font-mono tabular-nums"
            style={{ color: 'var(--text-primary)' }}
          >
            #{checkpoint?.lastScannedMessageId ?? 0}
          </span>
        </div>

        <div className="theme-card-soft p-3.5 space-y-1 min-w-0">
          <span className="block text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            Messages Scanned
          </span>
          <span
            data-testid="vault-messages-scanned"
            className="block text-xl font-bold font-mono tabular-nums"
            style={{ color: 'var(--text-primary)' }}
          >
            {checkpoint?.totalMessagesScanned ?? 0}
          </span>
        </div>
      </div>

      {/* Format Breakdown Strip */}
      <div
        data-testid="vault-format-breakdown"
        className="theme-card-soft p-3.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
          <Database className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span>Format Breakdown</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          {[
            { label: 'FLAC', count: summary?.formatBreakdown.flac ?? 0 },
            { label: 'MP3', count: summary?.formatBreakdown.mp3 ?? 0 },
            { label: 'M4A/AAC', count: summary?.formatBreakdown.m4a ?? 0 },
            { label: 'Other', count: summary?.formatBreakdown.other ?? 0 },
          ].map((b) => (
            <span
              key={b.label}
              className="px-2.5 py-1 rounded-full border text-[11px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {b.label}: <strong>{b.count}</strong>
            </span>
          ))}
        </div>
      </div>

      {/* Scan Controls & Checkpoint Card */}
      <div data-testid="vault-scan-controls" className="theme-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                Historical Scan Control
              </h3>
              <span
                data-testid="vault-scan-status-badge"
                className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border"
                style={{
                  backgroundColor:
                    checkpoint?.status === 'failed'
                      ? 'var(--danger-soft)'
                      : 'var(--bg-elevated)',
                  borderColor:
                    checkpoint?.status === 'failed' ? 'var(--danger)' : 'var(--border-default)',
                  color:
                    checkpoint?.status === 'failed'
                      ? 'var(--danger)'
                      : checkpoint?.status === 'scanning'
                        ? 'var(--accent)'
                        : 'var(--text-primary)',
                }}
              >
                {checkpoint?.status || 'idle'}
              </span>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Last started: {formatTimestamp(checkpoint?.lastScanStartedAt)} · Last completed:{' '}
              {formatTimestamp(checkpoint?.lastScanCompletedAt)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isScanning && !canResume && (
              <button
                type="button"
                data-testid="vault-scan-start-btn"
                onClick={() => void handleScanControl('start')}
                disabled={!tg?.isConfigured || actionLoading !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-50"
              >
                {actionLoading === 'start' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>Start Scan</span>
              </button>
            )}

            {isScanning && (
              <button
                type="button"
                data-testid="vault-scan-pause-btn"
                onClick={() => void handleScanControl('pause')}
                disabled={actionLoading !== null || Boolean(checkpoint?.pauseRequested)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {actionLoading === 'pause' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Pause className="w-3.5 h-3.5" />
                )}
                <span>{checkpoint?.pauseRequested ? 'Pausing...' : 'Pause Scan'}</span>
              </button>
            )}

            {!isScanning && canResume && (
              <button
                type="button"
                data-testid="vault-scan-resume-btn"
                onClick={() => void handleScanControl('resume')}
                disabled={!tg?.isConfigured || actionLoading !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold theme-btn-primary disabled:opacity-50"
              >
                {actionLoading === 'resume' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCw className="w-3.5 h-3.5" />
                )}
                <span>Resume Scan</span>
              </button>
            )}
          </div>
        </div>

        {(isScanning || progressPct !== null) && (
          <div className="space-y-1.5">
            <div
              className="w-full h-2 rounded-full overflow-hidden border"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div
                className="h-full transition-all duration-300"
                style={{
                  width: `${progressPct ?? (isScanning ? 35 : 0)}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
            <div className="flex justify-between text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              <span>
                Scanned {checkpoint?.totalMessagesScanned ?? 0}
                {checkpoint?.channelTotalMessages
                  ? ` / ${checkpoint.channelTotalMessages} channel msgs`
                  : ' msgs'}
              </span>
              <span>Highest seen ID: #{checkpoint?.highestSeenMessageId ?? 0}</span>
            </div>
          </div>
        )}

        {(checkpoint?.floodWaitSeconds || checkpoint?.lastScanError) && (
          <div
            data-testid="vault-scan-error-banner"
            className="p-3 rounded-xl border text-xs flex items-start gap-2"
            style={{
              backgroundColor: 'var(--danger-soft)',
              borderColor: 'var(--danger)',
              color: 'var(--danger)',
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              {checkpoint.floodWaitSeconds && (
                <p className="font-semibold">
                  Telegram FloodWait active ({checkpoint.floodWaitSeconds}s) — automatic retry scheduled.
                </p>
              )}
              {checkpoint.lastScanError && <p className="break-words">{checkpoint.lastScanError}</p>}
            </div>
          </div>
        )}
      </div>

      {/* Filter Toolbar */}
      <div className="theme-card p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              data-testid="vault-inventory-search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search inventory by filename..."
              className="w-full h-9 pl-9 pr-3 rounded-full text-xs theme-input"
            />
          </div>

          <select
            data-testid="vault-format-filter"
            value={formatFilter}
            onChange={(e) => {
              setFormatFilter(e.target.value as VaultInventoryFormatFilter);
              setPage(1);
            }}
            className="h-9 px-3 rounded-full text-xs theme-input"
          >
            <option value="all">All Formats</option>
            <option value="flac">FLAC</option>
            <option value="mp3">MP3</option>
            <option value="m4a">M4A / AAC</option>
            <option value="other">Other Audio</option>
          </select>

          <select
            data-testid="vault-status-filter"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as VaultInventoryStatusFilter);
              setPage(1);
            }}
            className="h-9 px-3 rounded-full text-xs theme-input"
          >
            <option value="all">All Statuses</option>
            <option value="discovered">Not Imported</option>
            <option value="imported">Ready / Imported</option>
            <option value="failed">Failed</option>
            <option value="skipped">Skipped</option>
          </select>
        </div>

        {/* Always-visible Import Selection Toolbar (Desktop & Mobile) */}
        {pageData && pageData.items.length > 0 && (() => {
          const eligibleItems = pageData.items.filter(isItemEligibleForImport);
          const allEligibleSelected =
            eligibleItems.length > 0 && eligibleItems.every((i) => selectedIds.includes(i.id));
          return (
            <div
              data-testid="vault-import-toolbar"
              className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {eligibleItems.length > 0 ? (
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="vault-select-all-eligible"
                      checked={allEligibleSelected}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(eligibleItems.map((i) => i.id));
                        } else {
                          setSelectedIds([]);
                        }
                      }}
                    />
                    <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      Select eligible ({eligibleItems.length})
                    </span>
                  </label>
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>
                    No eligible unimported tracks on this page.
                  </span>
                )}
                {selectedIds.length > 0 && (
                  <span
                    data-testid="vault-selected-count"
                    className="px-2 py-0.5 rounded-full text-[11px] font-mono"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--accent)',
                    }}
                  >
                    {selectedIds.length} selected
                  </span>
                )}
                {(() => {
                  const activeDownloading = pageData.items.filter(
                    (i) => i.importStatus === 'downloading' && i.liveMetrics?.speedStatus === 'measuring',
                  );
                  if (activeDownloading.length === 0) return null;
                  const aggMBps = activeDownloading.reduce(
                    (sum, i) => sum + (i.liveMetrics?.speedMBps || 0),
                    0,
                  );
                  return (
                    <span
                      data-testid="vault-aggregate-speed"
                      className="px-2 py-0.5 rounded-full text-[11px] font-mono"
                      style={{
                        backgroundColor: 'var(--jam-soft)',
                        color: 'var(--jam-indicator)',
                      }}
                    >
                      {activeDownloading.length} active · {aggMBps.toFixed(1)} MB/s
                    </span>
                  );
                })()}
              </div>

              {eligibleItems.length > 0 && (
                <button
                  type="button"
                  data-testid="vault-import-selected-btn"
                  disabled={selectedIds.length === 0 || importingAction}
                  onClick={async () => {
                    if (selectedIds.length === 0 || importingAction) return;
                    setImportingAction(true);
                    try {
                      const res = await vaultApi.queueInventoryImports(selectedIds);
                      addToast({
                        type: 'success',
                        message: `Queued ${res.queuedIds.length} import(s)${res.skippedIds.length ? ` (${res.skippedIds.length} skipped)` : ''}.`,
                      });
                      setSelectedIds([]);
                      await loadInventoryPage(page);
                    } catch (err: any) {
                      addToast({ type: 'error', message: err?.message || 'Failed to queue imports.' });
                    } finally {
                      setImportingAction(false);
                    }
                  }}
                  className="theme-btn-primary px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                >
                  {importingAction ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Import Selected ({selectedIds.length})</span>
                </button>
              )}
            </div>
          );
        })()}

        {/* Inventory List / Table */}
        {listLoading && !pageData ? (
          <div
            data-testid="vault-inventory-loading"
            className="py-10 flex items-center justify-center gap-2 text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
            <span>Loading inventory items...</span>
          </div>
        ) : !pageData || pageData.items.length === 0 ? (
          <div
            data-testid="vault-inventory-empty"
            className="py-10 text-center space-y-1.5 text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            <FileAudio className="w-6 h-6 mx-auto opacity-60" />
            <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              No Vault inventory items found
            </p>
            <p>
              {summary?.totalDiscovered === 0
                ? 'Start a historical scan to index audio messages from the Telegram Vault channel.'
                : 'Try adjusting your filename search or format/status filters.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr
                    className="border-b text-[11px]"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-muted)' }}
                  >
                    <th className="py-2 pr-2 w-7">
                      <input
                        type="checkbox"
                        aria-label="Select all eligible inventory items"
                        disabled={!pageData.items.some(isItemEligibleForImport)}
                        checked={
                          pageData.items.some(isItemEligibleForImport) &&
                          pageData.items
                            .filter(isItemEligibleForImport)
                            .every((i) => selectedIds.includes(i.id))
                        }
                        onChange={(e) => {
                          const eligible = pageData.items.filter(isItemEligibleForImport);
                          if (e.target.checked) {
                            setSelectedIds(eligible.map((i) => i.id));
                          } else {
                            setSelectedIds([]);
                          }
                        }}
                      />
                    </th>
                    <th className="py-2 pr-3 font-semibold">Filename</th>
                    <th className="py-2 px-2 font-semibold">Format</th>
                    <th className="py-2 px-2 font-semibold">Size</th>
                    <th className="py-2 px-2 font-semibold">Duration</th>
                    <th className="py-2 px-2 font-semibold">Scan / Import</th>
                    <th className="py-2 pl-2 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {pageData.items.map((item) => {
                    const impStatus = item.importStatus || 'not_imported';
                    const isEligible = isItemEligibleForImport(item);
                    const isReady = impStatus === 'ready' || impStatus === 'imported';
                    const isBusy =
                      impStatus === 'queued' ||
                      impStatus === 'downloading' ||
                      impStatus === 'verifying' ||
                      impStatus === 'importing';
                    const isFailed = impStatus === 'failed';
                    return (
                    <tr key={item.id} data-testid={`vault-item-${item.messageId}`}>
                      <td className="py-2.5 pr-2">
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.filename || item.messageId}`}
                          disabled={!isEligible}
                          checked={selectedIds.includes(item.id)}
                          onChange={(e) => {
                            setSelectedIds((prev) =>
                              e.target.checked
                                ? [...prev, item.id]
                                : prev.filter((x) => x !== item.id),
                            );
                          }}
                        />
                      </td>
                      <td className="py-2.5 pr-3 max-w-[260px]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-9 h-9 rounded-lg overflow-hidden shrink-0 flex items-center justify-center border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-default)',
                            }}
                          >
                            {item.artworkUrl ? (
                              <img
                                src={item.artworkUrl}
                                alt={item.filename || 'Cover'}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <FileAudio className="w-4 h-4 opacity-50" style={{ color: 'var(--text-muted)' }} />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {item.filename || item.title || `Audio message #${item.messageId}`}
                            </div>
                            <div className="text-[10px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                              msg #{item.messageId}
                              {!item.filename ? ' · no filename' : ''}
                              {item.artistName ? ` · ${item.artistName}` : ''}
                              {item.artworkStatus ? ` · art: ${item.artworkStatus}` : ''}
                            </div>
                            {item.errorMessage && (
                              <div className="text-[10px] truncate" style={{ color: 'var(--danger)' }}>
                                {item.errorMessage}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase border"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {item.format || 'audio'}
                        </span>
                      </td>
                      <td className="py-2.5 px-2 font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {formatBytesString(item.fileSizeBytes)}
                      </td>
                      <td className="py-2.5 px-2 font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {formatDurationSec(item.durationSec)}
                      </td>
                      <td className="py-2.5 px-2 min-w-[180px]">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {item.scanStatus}
                            </span>
                            <span
                              data-testid={`vault-import-status-${item.messageId}`}
                              className="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border"
                              style={{
                                backgroundColor: isFailed
                                  ? 'var(--danger-soft)'
                                  : isReady
                                    ? 'var(--jam-soft)'
                                    : 'var(--bg-elevated)',
                                borderColor: isFailed
                                  ? 'var(--danger)'
                                  : isReady
                                    ? 'var(--jam-indicator)'
                                    : 'var(--border-default)',
                                color: isFailed
                                  ? 'var(--danger)'
                                  : isReady
                                    ? 'var(--jam-indicator)'
                                    : 'var(--text-primary)',
                              }}
                            >
                              {formatImportStatusLabel(impStatus)}
                              {isBusy ? ` ${getTransferTelemetryText(item)?.pct ?? item.importProgressPct ?? 0}%` : ''}
                            </span>
                          </div>
                          {(() => {
                            const tel = getTransferTelemetryText(item);
                            if (!tel) return null;
                            return (
                              <div data-testid={`vault-telemetry-${item.messageId}`} className="space-y-1">
                                <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                                  <div
                                    className="h-full transition-all duration-300"
                                    style={{ width: `${tel.pct}%`, backgroundColor: 'var(--accent)' }}
                                  />
                                </div>
                                <div className="text-[10px] font-mono leading-tight" style={{ color: 'var(--text-secondary)' }}>
                                  <div>{tel.primaryText}</div>
                                  {tel.speedText && (
                                    <div className="flex items-center gap-2" style={{ color: 'var(--accent)' }}>
                                      <span>{tel.speedText}</span>
                                      {tel.etaText && <span style={{ color: 'var(--text-muted)' }}>· {tel.etaText}</span>}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="py-2.5 pl-2 text-right">
                        <div className="inline-flex items-center gap-1">
                          {isEligible && (
                            <button
                              type="button"
                              data-testid={`vault-import-btn-${item.messageId}`}
                              onClick={async () => {
                                try {
                                  await vaultApi.queueInventoryImports([item.id]);
                                  addToast({ type: 'success', message: 'Import queued.' });
                                  void loadInventoryPage(page);
                                } catch (err: any) {
                                  addToast({ type: 'error', message: err?.message || 'Failed to queue import.' });
                                }
                              }}
                              className="px-2.5 py-1 rounded-full text-[11px] font-semibold theme-btn-primary"
                            >
                              Import
                            </button>
                          )}
                          {isFailed && (
                            <button
                              type="button"
                              data-testid={`vault-retry-btn-${item.messageId}`}
                              onClick={async () => {
                                try {
                                  await vaultApi.retryInventoryImport(item.id);
                                  addToast({ type: 'info', message: 'Retry queued.' });
                                  void loadInventoryPage(page);
                                } catch (err: any) {
                                  addToast({ type: 'error', message: err?.message || 'Failed to retry import.' });
                                }
                              }}
                              className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
                              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                            >
                              Retry
                            </button>
                          )}
                          {isBusy && (
                            <button
                              type="button"
                              data-testid={`vault-cancel-btn-${item.messageId}`}
                              onClick={async () => {
                                try {
                                  await vaultApi.cancelInventoryImport(item.id);
                                  addToast({ type: 'info', message: 'Import cancelled.' });
                                  void loadInventoryPage(page);
                                } catch (err: any) {
                                  addToast({ type: 'error', message: err?.message || 'Failed to cancel import.' });
                                }
                              }}
                              className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
                              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                            >
                              Cancel
                            </button>
                          )}
                          {isReady && (
                            <>
                              <button
                                type="button"
                                data-testid={`vault-retry-art-btn-${item.messageId}`}
                                title="Retry artwork extraction (keeps verified audio)"
                                onClick={async () => {
                                  try {
                                    const res = await vaultApi.retryInventoryArtwork(item.id);
                                    addToast({
                                      type: res.artworkUrl ? 'success' : 'info',
                                      message: res.artworkUrl
                                        ? `Artwork extracted (${res.artworkStatus}).`
                                        : 'No embedded or Telegram cover found; you can upload one manually.',
                                    });
                                    void loadInventoryPage(page);
                                  } catch (err: any) {
                                    addToast({ type: 'error', message: err?.message || 'Artwork retry failed.' });
                                  }
                                }}
                                className="p-1.5 rounded-full hover:bg-[var(--bg-active)]"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <label
                                title={item.artworkUrl ? 'Replace cover artwork' : 'Upload cover artwork'}
                                className="p-1.5 rounded-full cursor-pointer hover:bg-[var(--bg-active)]"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {uploadingArtworkId === item.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <ImagePlus className="w-3.5 h-3.5" />
                                )}
                                <input
                                  type="file"
                                  accept="image/jpeg,image/png,image/webp"
                                  className="hidden"
                                  disabled={uploadingArtworkId === item.id}
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) void handleArtworkFileUpload(item.id, file);
                                  }}
                                />
                              </label>
                              <button
                                type="button"
                                data-testid={`vault-delete-btn-${item.messageId}`}
                                title="Delete imported local file (preserves Telegram metadata)"
                                onClick={async () => {
                                  try {
                                    await vaultApi.deleteImportedFile(item.id);
                                    addToast({ type: 'info', message: 'Local Vault file deleted.' });
                                    void loadInventoryPage(page);
                                  } catch (err: any) {
                                    addToast({ type: 'error', message: err?.message || 'Failed to delete local file.' });
                                  }
                                }}
                                className="p-1.5 rounded-full hover:bg-[var(--danger-soft)]"
                                style={{ color: 'var(--danger)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y" style={{ borderColor: 'var(--border-default)' }}>
              {pageData.items.map((item) => {
                const impStatus = item.importStatus || 'not_imported';
                const isEligible = isItemEligibleForImport(item);
                const isReady = impStatus === 'ready' || impStatus === 'imported';
                const isBusy =
                  impStatus === 'queued' ||
                  impStatus === 'downloading' ||
                  impStatus === 'verifying' ||
                  impStatus === 'importing';
                const isFailed = impStatus === 'failed';
                return (
                <div
                  key={item.id}
                  data-testid={`vault-item-mobile-${item.messageId}`}
                  className="py-3 space-y-2 text-xs min-w-0"
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        className="mt-1 shrink-0"
                        aria-label={`Select ${item.filename || item.messageId}`}
                        disabled={!isEligible}
                        checked={selectedIds.includes(item.id)}
                        onChange={(e) => {
                          setSelectedIds((prev) =>
                            e.target.checked
                              ? [...prev, item.id]
                              : prev.filter((x) => x !== item.id),
                          );
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {item.filename || item.title || `Audio message #${item.messageId}`}
                        </p>
                        <p className="text-[10px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                          msg #{item.messageId}
                          {!item.filename ? ' · no filename' : ''}
                          {item.artistName ? ` · ${item.artistName}` : ''}
                        </p>
                      </div>
                    </div>

                    <span
                      data-testid={`vault-import-status-mobile-${item.messageId}`}
                      className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase border shrink-0"
                      style={{
                        backgroundColor: isFailed
                          ? 'var(--danger-soft)'
                          : isReady
                            ? 'var(--jam-soft)'
                            : 'var(--bg-elevated)',
                        borderColor: isFailed
                          ? 'var(--danger)'
                          : isReady
                            ? 'var(--jam-indicator)'
                            : 'var(--border-default)',
                        color: isFailed
                          ? 'var(--danger)'
                          : isReady
                            ? 'var(--jam-indicator)'
                            : 'var(--text-primary)',
                      }}
                    >
                      {formatImportStatusLabel(impStatus)}
                      {isBusy && typeof item.importProgressPct === 'number'
                        ? ` ${item.importProgressPct}%`
                        : ''}
                    </span>
                  </div>

                  {item.errorMessage && (
                    <p className="text-[10px] break-words pl-6" style={{ color: 'var(--danger)' }}>
                      {item.errorMessage}
                    </p>
                  )}

                  {(() => {
                    const tel = getTransferTelemetryText(item);
                    if (!tel) return null;
                    return (
                      <div data-testid={`vault-telemetry-mobile-${item.messageId}`} className="pl-6 space-y-1">
                        <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                          <div
                            className="h-full transition-all duration-300"
                            style={{ width: `${tel.pct}%`, backgroundColor: 'var(--accent)' }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono" style={{ color: 'var(--text-secondary)' }}>
                          <span>{tel.primaryText}</span>
                          {tel.speedText && (
                            <span style={{ color: 'var(--accent)' }}>
                              {tel.speedText}
                              {tel.etaText ? ` · ${tel.etaText}` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <div className="flex flex-wrap items-center justify-between gap-2 pl-6">
                    <div
                      className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <span className="uppercase">{item.format || 'audio'}</span>
                      <span>·</span>
                      <span>{formatBytesString(item.fileSizeBytes)}</span>
                      <span>·</span>
                      <span>{formatDurationSec(item.durationSec)}</span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isEligible && (
                        <button
                          type="button"
                          data-testid={`vault-import-btn-mobile-${item.messageId}`}
                          onClick={async () => {
                            try {
                              await vaultApi.queueInventoryImports([item.id]);
                              addToast({ type: 'success', message: 'Import queued.' });
                              void loadInventoryPage(page);
                            } catch (err: any) {
                              addToast({ type: 'error', message: err?.message || 'Failed to queue import.' });
                            }
                          }}
                          className="px-3 py-1 rounded-full text-[11px] font-semibold theme-btn-primary inline-flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" />
                          <span>Import</span>
                        </button>
                      )}
                      {isFailed && (
                        <button
                          type="button"
                          data-testid={`vault-retry-btn-mobile-${item.messageId}`}
                          onClick={async () => {
                            try {
                              await vaultApi.retryInventoryImport(item.id);
                              addToast({ type: 'info', message: 'Retry queued.' });
                              void loadInventoryPage(page);
                            } catch (err: any) {
                              addToast({ type: 'error', message: err?.message || 'Failed to retry import.' });
                            }
                          }}
                          className="px-3 py-1 rounded-full text-[11px] font-semibold border"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                        >
                          Retry
                        </button>
                      )}
                      {isBusy && (
                        <button
                          type="button"
                          data-testid={`vault-cancel-btn-mobile-${item.messageId}`}
                          onClick={async () => {
                            try {
                              await vaultApi.cancelInventoryImport(item.id);
                              addToast({ type: 'info', message: 'Import cancelled.' });
                              void loadInventoryPage(page);
                            } catch (err: any) {
                              addToast({ type: 'error', message: err?.message || 'Failed to cancel import.' });
                            }
                          }}
                          className="px-3 py-1 rounded-full text-[11px] font-semibold border"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                        >
                          Cancel
                        </button>
                      )}
                      {isReady && (
                        <button
                          type="button"
                          data-testid={`vault-delete-btn-mobile-${item.messageId}`}
                          title="Delete imported local file (preserves Telegram metadata)"
                          onClick={async () => {
                            try {
                              await vaultApi.deleteImportedFile(item.id);
                              addToast({ type: 'info', message: 'Local Vault file deleted.' });
                              void loadInventoryPage(page);
                            } catch (err: any) {
                              addToast({ type: 'error', message: err?.message || 'Failed to delete local file.' });
                            }
                          }}
                          className="p-1.5 rounded-full hover:bg-[var(--danger-soft)]"
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                );
              })}
            </div>

            {/* Pagination Footer */}
            <div
              className="pt-3 border-t flex items-center justify-between gap-2 text-xs"
              style={{ borderColor: 'var(--border-default)' }}
            >
              <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Page {pageData.page} / {pageData.totalPages} · {pageData.total} items
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="vault-page-prev"
                  disabled={pageData.page <= 1 || listLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-full text-xs font-semibold border disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Prev
                </button>
                <button
                  type="button"
                  data-testid="vault-page-next"
                  disabled={pageData.page >= pageData.totalPages || listLoading}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1 rounded-full text-xs font-semibold border disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
