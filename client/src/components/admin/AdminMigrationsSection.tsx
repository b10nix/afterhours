import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  adminStorageApi,
  PaginatedResponseDto,
  StorageMigrationCategory,
  StorageMigrationItemDto,
  StorageMigrationItemStatus,
  StorageMigrationJobDto,
  StorageMigrationJobStatus,
  StorageTarget,
} from '../../api/admin-storage.api';
import { useUiStore } from '../../stores/ui.store';
import { AdminConfirmDialog } from './AdminConfirmDialog';
import { formatStorageBytes, formatTargetLabel } from './AdminStorageDashboardSection';
import type { AdminSectionProps } from './admin-navigation';

function getJobProgressPercent(job: StorageMigrationJobDto): number {
  if (typeof job.progressPercent === 'number') return job.progressPercent;
  if (!job.totalItems || job.totalItems <= 0) return 100;
  return Math.min(
    100,
    Math.round(
      ((job.completedItems + job.skippedItems + job.failedItems) / job.totalItems) * 100,
    ),
  );
}

export const AdminMigrationsSection: React.FC<AdminSectionProps> = ({
  refreshToken,
  hideSectionHeader = false,
  onRefreshStateChange,
}) => {
  const { addToast } = useUiStore();
  const [jobsData, setJobsData] = useState<PaginatedResponseDto<StorageMigrationJobDto> | null>(null);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [categoryFilter, setCategoryFilter] = useState<'' | StorageMigrationCategory>('');
  const [statusFilter, setStatusFilter] = useState<'' | StorageMigrationJobStatus>('');

  // Create form state
  const [newCategory, setNewCategory] = useState<StorageMigrationCategory>('vault');
  const [newSource, setNewSource] = useState<StorageTarget>('local_disk');
  const [newConcurrency, setNewConcurrency] = useState(2);
  const [createConfirmOpen, setCreateConfirmOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  // Selected job detail
  const [selectedJob, setSelectedJob] = useState<StorageMigrationJobDto | null>(null);
  const [jobItems, setJobItems] = useState<PaginatedResponseDto<StorageMigrationItemDto> | null>(null);
  const [itemStatusFilter, setItemStatusFilter] = useState<'' | StorageMigrationItemStatus>('');
  const [itemsPage, setItemsPage] = useState(1);
  const [cancelConfirmJob, setCancelConfirmJob] = useState<StorageMigrationJobDto | null>(null);
  const [actingJobId, setActingJobId] = useState<string | null>(null);
  const reqRef = useRef(0);
  const lastRefreshTokenRef = useRef<number | undefined>(refreshToken);

  const destinationBackend: StorageTarget =
    newSource === 'local_disk' ? 'cloudflare_r2' : 'local_disk';

  const loadJobs = useCallback(async () => {
    const reqId = ++reqRef.current;
    setLoadingJobs(true);
    setError(null);
    onRefreshStateChange?.({ loading: true, status: 'loading' });
    try {
      const res = await adminStorageApi.listMigrations({
        page,
        limit: 15,
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      if (reqId !== reqRef.current) return;
      setJobsData(res);
      onRefreshStateChange?.({ loading: false, status: 'healthy', statusLabel: 'Healthy' });
    } catch (err: unknown) {
      if (reqId !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load migration jobs');
      onRefreshStateChange?.({ loading: false, status: 'error', statusLabel: 'Error' });
    } finally {
      if (reqId === reqRef.current) {
        setLoadingJobs(false);
      }
    }
  }, [page, categoryFilter, statusFilter, onRefreshStateChange]);

  const loadSelectedDetail = useCallback(
    async (jobId: string) => {
      try {
        const [detail, items] = await Promise.all([
          adminStorageApi.getMigrationDetail(jobId),
          adminStorageApi.listMigrationItems(jobId, {
            page: itemsPage,
            limit: 20,
            ...(itemStatusFilter ? { status: itemStatusFilter } : {}),
          }),
        ]);
        setSelectedJob(detail);
        setJobItems(items);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to load migration job details');
      }
    },
    [itemsPage, itemStatusFilter],
  );

  useEffect(() => {
    void loadJobs();
    return () => {
      reqRef.current++;
    };
  }, [loadJobs]);

  useEffect(() => {
    if (!selectedJob) return;
    void loadSelectedDetail(selectedJob.id);
  }, [selectedJob?.id, itemsPage, itemStatusFilter, loadSelectedDetail]);

  useEffect(() => {
    if (refreshToken !== undefined && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void loadJobs();
      if (selectedJob) {
        void loadSelectedDetail(selectedJob.id);
      }
    }
  }, [refreshToken, loadJobs, loadSelectedDetail, selectedJob]);

  // Smart polling only while a job is running/pending
  useEffect(() => {
    const hasActiveJob =
      (jobsData?.items || []).some((j) => j.status === 'running' || j.status === 'pending') ||
      selectedJob?.status === 'running' ||
      selectedJob?.status === 'pending';

    if (!hasActiveJob) return;

    const timer = window.setInterval(() => {
      void loadJobs();
      if (selectedJob) {
        void loadSelectedDetail(selectedJob.id);
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [jobsData, selectedJob, loadJobs, loadSelectedDetail]);

  const handleCreateMigration = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await adminStorageApi.createMigration({
        category: newCategory,
        sourceBackend: newSource,
        targetBackend: destinationBackend,
        autoStart: true,
        concurrency: newConcurrency,
      });
      setCreateConfirmOpen(false);
      addToast({ type: 'success', message: `Migration job ${created.id.slice(0, 8)} created` });
      setSelectedJob(created);
      await loadJobs();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create migration job');
      setCreateConfirmOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const handleRetry = async (job: StorageMigrationJobDto) => {
    if (actingJobId) return;
    setActingJobId(job.id);
    setError(null);
    try {
      const updated = await adminStorageApi.retryMigration(job.id, true);
      addToast({ type: 'success', message: `Retrying failed items for job ${job.id.slice(0, 8)}` });
      setSelectedJob(updated);
      await loadJobs();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to retry migration job');
    } finally {
      setActingJobId(null);
    }
  };

  const handleCancelConfirm = async () => {
    if (!cancelConfirmJob || actingJobId) return;
    setActingJobId(cancelConfirmJob.id);
    setError(null);
    try {
      const updated = await adminStorageApi.cancelMigration(cancelConfirmJob.id);
      setCancelConfirmJob(null);
      addToast({ type: 'success', message: `Migration job ${updated.id.slice(0, 8)} cancelled` });
      setSelectedJob(updated);
      await loadJobs();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel migration job');
      setCancelConfirmJob(null);
    } finally {
      setActingJobId(null);
    }
  };

  const jobs = jobsData?.items ?? [];

  return (
    <div className="space-y-4 min-w-0" data-testid="admin-migrations-section">
      {/* Persistent Source Preservation Warning */}
      <div
        data-testid="migration-source-preservation-warning"
        className="rounded-xl border px-4 py-3 text-xs flex items-start gap-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--accent)',
          color: 'var(--text-primary)',
        }}
      >
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
        <div>
          <strong>Source Preservation Guarantee:</strong> Migration does not automatically delete
          original source objects. Asset references are switched only after successful checksum/size
          verification, and original files remain in their source location until a separate
          authorized purge operation is performed.
        </div>
      </div>

      {error && (
        <div
          data-testid="migrations-error"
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

      {/* Create Migration Form */}
      <div className="theme-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
            <ArrowRightLeft className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            Create Storage Migration Job
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              Asset Category
            </label>
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as StorageMigrationCategory)}
              data-testid="migration-category-select"
              className="w-full rounded-xl border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="vault">Telegram Vault</option>
              <option value="hot_cache">Hot Cache</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              Source Backend
            </label>
            <select
              value={newSource}
              onChange={(e) => setNewSource(e.target.value as StorageTarget)}
              data-testid="migration-source-select"
              className="w-full rounded-xl border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="local_disk">Local SSD</option>
              <option value="cloudflare_r2">Cloudflare R2</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              Destination Backend
            </label>
            <div
              data-testid="migration-destination-display"
              className="w-full rounded-xl border px-3 py-2 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {formatTargetLabel(destinationBackend)}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              Concurrency (1–4)
            </label>
            <select
              value={newConcurrency}
              onChange={(e) => setNewConcurrency(Number(e.target.value))}
              className="w-full rounded-xl border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value={1}>1 worker</option>
              <option value={2}>2 workers</option>
              <option value={3}>3 workers</option>
              <option value={4}>4 workers</option>
            </select>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setCreateConfirmOpen(true)}
            data-testid="create-migration-btn"
            className="px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 theme-btn-primary"
          >
            <Play className="w-3.5 h-3.5" />
            Start Migration Job
          </button>
        </div>
      </div>

      {/* Job List */}
      <div className="theme-card overflow-hidden">
        <div className="p-4 border-b flex flex-wrap items-center justify-between gap-2.5 min-w-0" style={{ borderColor: 'var(--border-default)' }}>
          <h3 className="text-xs font-sans font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
            Migration Jobs ({jobsData?.total ?? 0})
          </h3>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <select
              value={categoryFilter}
              aria-label="Filter migration jobs by category"
              onChange={(e) => {
                setPage(1);
                setCategoryFilter(e.target.value as '' | StorageMigrationCategory);
              }}
              className="min-h-[40px] rounded-xl border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">All Categories</option>
              <option value="vault">Vault</option>
              <option value="hot_cache">Hot Cache</option>
            </select>
            <select
              value={statusFilter}
              aria-label="Filter migration jobs by status"
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value as '' | StorageMigrationJobStatus);
              }}
              className="min-h-[40px] rounded-xl border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">All Statuses</option>
              <option value="running">Running</option>
              <option value="completed">Completed</option>
              <option value="completed_with_errors">Completed with errors</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            {!hideSectionHeader && (
              <button
                type="button"
                onClick={() => void loadJobs()}
                className="min-h-[40px] px-2.5 rounded-xl border"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                aria-label="Refresh migrations"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingJobs ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {loadingJobs && jobs.length === 0 ? (
          <div className="p-6 text-xs flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading migration jobs...
          </div>
        ) : jobs.length === 0 ? (
          <div className="p-6 text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
            No storage migration jobs found.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Job Cards */}
            <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
              {jobs.map((job) => {
                const pct = getJobProgressPercent(job);
                const canRetry =
                  job.status === 'failed' || job.status === 'completed_with_errors';
                const canCancel = job.status === 'running' || job.status === 'pending';

                return (
                  <div
                    key={`card-${job.id}`}
                    data-testid={`migration-card-${job.id}`}
                    onClick={() => {
                      setItemsPage(1);
                      setSelectedJob(job);
                    }}
                    className="p-3.5 space-y-2 text-xs cursor-pointer min-w-0"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {job.category === 'vault' ? 'Vault' : 'Hot Cache'} · {job.id.slice(0, 8)}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {formatTargetLabel(job.sourceBackend)} → {formatTargetLabel(job.destinationBackend)}
                        </div>
                      </div>
                      <span className="text-[11px] capitalize font-semibold shrink-0" style={{ color: 'var(--text-primary)' }}>
                        {job.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="h-1.5 rounded-full overflow-hidden bg-white/10">
                        <div
                          className="h-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: 'var(--accent)' }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        <span>{job.completedItems}/{job.totalItems} ok · {job.failedItems} err</span>
                        <span>{formatStorageBytes(job.bytesTransferred)}</span>
                      </div>
                    </div>
                    {(canRetry || canCancel) && (
                      <div className="flex flex-wrap gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                        {canRetry && (
                          <button
                            type="button"
                            disabled={actingJobId === job.id}
                            onClick={() => void handleRetry(job)}
                            className="min-h-[40px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1"
                            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                          >
                            <RotateCcw className="w-3 h-3" /> Retry
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            disabled={actingJobId === job.id}
                            onClick={() => setCancelConfirmJob(job)}
                            className="min-h-[40px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1"
                            style={{
                              backgroundColor: 'var(--danger-soft)',
                              borderColor: 'var(--danger)',
                              color: 'var(--danger)',
                            }}
                          >
                            <XCircle className="w-3 h-3" /> Cancel
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Job</th>
                    <th className="px-3 py-2.5 font-semibold">Direction</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Progress</th>
                    <th className="px-3 py-2.5 font-semibold">Transferred</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                  {jobs.map((job) => {
                    const pct = getJobProgressPercent(job);
                    const canRetry =
                      job.status === 'failed' || job.status === 'completed_with_errors';
                    const canCancel = job.status === 'running' || job.status === 'pending';

                    return (
                      <tr
                        key={job.id}
                        data-testid={`migration-row-${job.id}`}
                        className="cursor-pointer hover:bg-white/[0.02]"
                        onClick={() => {
                          setItemsPage(1);
                          setSelectedJob(job);
                        }}
                      >
                        <td className="px-4 py-3">
                          <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {job.category === 'vault' ? 'Vault' : 'Hot Cache'} · {job.id.slice(0, 8)}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {new Date(job.createdAt).toLocaleString()}
                          </div>
                        </td>
                        <td className="px-3 py-3" style={{ color: 'var(--text-primary)' }}>
                          {formatTargetLabel(job.sourceBackend)} → {formatTargetLabel(job.destinationBackend)}
                        </td>
                        <td className="px-3 py-3 capitalize" style={{ color: 'var(--text-primary)' }}>
                          {job.status.replace(/_/g, ' ')}
                        </td>
                        <td className="px-3 py-3">
                          <div className="w-28 space-y-1">
                            <div className="h-1.5 rounded-full overflow-hidden bg-white/10">
                              <div
                                className="h-full transition-all"
                                style={{ width: `${pct}%`, backgroundColor: 'var(--accent)' }}
                              />
                            </div>
                            <div className="text-[10px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                              {job.completedItems}/{job.totalItems} ok · {job.failedItems} err · {job.skippedItems} skip
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                          {formatStorageBytes(job.bytesTransferred)}
                        </td>
                        <td
                          className="px-4 py-3 text-right space-x-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canRetry && (
                            <button
                              type="button"
                              disabled={actingJobId === job.id}
                              onClick={() => void handleRetry(job)}
                              data-testid={`retry-migration-${job.id}`}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1"
                              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                            >
                              <RotateCcw className="w-3 h-3" /> Retry
                            </button>
                          )}
                          {canCancel && (
                            <button
                              type="button"
                              disabled={actingJobId === job.id}
                              onClick={() => setCancelConfirmJob(job)}
                              data-testid={`cancel-migration-${job.id}`}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1"
                              style={{
                                backgroundColor: 'var(--danger-soft)',
                                borderColor: 'var(--danger)',
                                color: 'var(--danger)',
                              }}
                            >
                              <XCircle className="w-3 h-3" /> Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Selected Job Details */}
      {selectedJob && (
        <div className="theme-card p-4 space-y-3 min-w-0" data-testid="migration-detail-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-sans font-semibold break-all" style={{ color: 'var(--text-primary)' }}>
                Job Detail: {selectedJob.id}
              </h3>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Operation: {selectedJob.currentOperation || selectedJob.status.replace(/_/g, ' ')}
                {selectedJob.lastError && (
                  <span className="ml-2" style={{ color: 'var(--danger)' }}>
                    · Error: {selectedJob.lastError}
                  </span>
                )}
              </p>
            </div>
            <select
              value={itemStatusFilter}
              onChange={(e) => {
                setItemsPage(1);
                setItemStatusFilter(e.target.value as '' | StorageMigrationItemStatus);
              }}
              className="min-h-[40px] rounded-xl border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="">All Items</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="skipped">Skipped</option>
              <option value="pending">Pending</option>
            </select>
          </div>

          {/* Mobile Stacked Migration Items */}
          <div className="divide-y md:hidden" style={{ borderColor: 'var(--border-default)' }}>
            {(jobItems?.items || []).map((item) => {
              const displaySize =
                item.bytesSize ||
                Number(item.verifiedSizeBytes || item.expectedSizeBytes || 0);
              const verStatus =
                item.verificationStatus ||
                (item.checksumVerified ? 'verified' : 'not_available');
              return (
                <div key={`item-card-${item.id}`} className="py-2.5 space-y-1 text-xs min-w-0">
                  <div className="font-mono text-[11px] break-all" style={{ color: 'var(--text-primary)' }}>
                    {item.storageKey || item.destinationKey || item.sourceKey}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    <span className="capitalize">{item.status} ({item.attempts}x)</span>
                    <span>{verStatus}</span>
                    <span>{formatStorageBytes(displaySize)}</span>
                  </div>
                  {(item.verificationError || item.errorMessage) && (
                    <div className="text-[11px]" style={{ color: 'var(--danger)' }}>
                      {item.verificationError || item.errorMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}>
                <tr>
                  <th className="px-3 py-2 font-semibold">Storage Key</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Verified</th>
                  <th className="px-3 py-2 font-semibold">Size</th>
                  <th className="px-3 py-2 font-semibold">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
                {(jobItems?.items || []).map((item) => {
                  const displaySize =
                    item.bytesSize ||
                    Number(item.verifiedSizeBytes || item.expectedSizeBytes || 0);
                  const verStatus =
                    item.verificationStatus ||
                    (item.checksumVerified ? 'verified' : 'not_available');
                  const shaPrefix = item.verifiedSha256
                    ? item.verifiedSha256.slice(0, 10)
                    : null;

                  return (
                    <tr key={item.id} data-testid={`migration-item-row-${item.id}`}>
                      <td className="px-3 py-2 font-mono text-[11px] max-w-[260px] truncate" style={{ color: 'var(--text-primary)' }}>
                        {item.storageKey || item.destinationKey || item.sourceKey}
                      </td>
                      <td className="px-3 py-2 capitalize" style={{ color: 'var(--text-secondary)' }}>
                        {item.status} ({item.attempts}x)
                      </td>
                      <td className="px-3 py-2">
                        {verStatus === 'verified' ? (
                          <div className="flex items-center gap-1.5 text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Verified{shaPrefix ? ` (${shaPrefix})` : ''}</span>
                          </div>
                        ) : verStatus === 'failed' ? (
                          <span className="text-[11px] font-semibold" style={{ color: 'var(--danger)' }}>
                            Failed
                          </span>
                        ) : verStatus === 'pending' ? (
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            Pending
                          </span>
                        ) : (
                          <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            Not available
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        {formatStorageBytes(displaySize)}
                      </td>
                      <td className="px-3 py-2 text-[11px]" style={{ color: 'var(--danger)' }}>
                        {item.verificationError || item.errorMessage || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AdminConfirmDialog
        open={createConfirmOpen}
        title="Confirm Storage Migration Job"
        description="Start a non-destructive storage migration job? Asset references are updated only after verification, and original source files remain untouched."
        details={`Category: ${newCategory === 'vault' ? 'Telegram Vault' : 'Hot Cache'} | Direction: ${formatTargetLabel(newSource)} -> ${formatTargetLabel(destinationBackend)} | Concurrency: ${newConcurrency}`}
        confirmLabel="Create & Start"
        isSubmitting={creating}
        onConfirm={() => void handleCreateMigration()}
        onCancel={() => setCreateConfirmOpen(false)}
      />

      <AdminConfirmDialog
        open={!!cancelConfirmJob}
        title="Cancel Migration Job"
        description="Cancel this migration job? In-flight item copies will finish safely and no already-migrated objects or source files will be deleted."
        details={cancelConfirmJob ? `Job ID: ${cancelConfirmJob.id}` : undefined}
        confirmLabel="Cancel Job"
        destructive
        isSubmitting={!!actingJobId}
        onConfirm={() => void handleCancelConfirm()}
        onCancel={() => setCancelConfirmJob(null)}
      />
    </div>
  );
};
