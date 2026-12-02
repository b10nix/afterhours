import { apiClient } from './client';

export type StorageTarget = 'local_disk' | 'cloudflare_r2';

export interface StorageConfigResponseDto {
  policy: {
    vaultTarget: StorageTarget;
    hotCacheTarget: StorageTarget;
  };
  version: number;
  updatedAt: string | null;
  availability: {
    localDisk: {
      available: boolean;
      freeBytes: number | null;
      totalBytes: number | null;
    };
    r2Vault: {
      configured: boolean;
      available: boolean;
      bucket: string | null;
      error: string | null;
    };
    r2HotCache: {
      configured: boolean;
      available: boolean;
      bucket: string | null;
      error: string | null;
    };
  };
}

export interface StoragePolicyUpdateResponseDto {
  policy: {
    vaultTarget: StorageTarget;
    hotCacheTarget: StorageTarget;
  };
  version: number;
  updatedAt: string;
}

export interface StorageHealthResponseDto {
  localDisk: {
    backend: 'local_disk';
    accessible: boolean;
    latencyMs: number;
    totalBytes?: number;
    freeBytes?: number;
    availableGb?: number;
    error?: string;
  };
  r2Vault: {
    configured: boolean;
    ok: boolean;
    status: 'unconfigured' | 'healthy' | 'unavailable';
    bucket: string | null;
    latencyMs: number | null;
    error: string | null;
  };
  r2HotCache: {
    configured: boolean;
    ok: boolean;
    status: 'unconfigured' | 'healthy' | 'unavailable';
    bucket: string | null;
    latencyMs: number | null;
    error: string | null;
  };
  checkedAt: string;
}

export type StorageMigrationCategory = 'vault' | 'hot_cache';
export type StorageMigrationJobStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed'
  | 'cancelled';
export type StorageMigrationItemStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface StorageMigrationJobDto {
  id: string;
  category: StorageMigrationCategory;
  sourceBackend: StorageTarget;
  destinationBackend: StorageTarget;
  status: StorageMigrationJobStatus;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  skippedItems: number;
  totalBytes: string | number;
  bytesTransferred: string | number;
  concurrency: number;
  currentOperation: string | null;
  lastError: string | null;
  initiatedBy: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progressPercent?: number;
}

export type MigrationItemVerificationStatus =
  | 'pending'
  | 'verified'
  | 'failed'
  | 'not_available';

export interface StorageMigrationItemDto {
  id: string;
  jobId: string;
  category: StorageMigrationCategory;
  assetId: string;
  provider: string | null;
  sourceBackend: string;
  sourceKey: string;
  destinationBackend: string;
  destinationKey: string;
  storageKey: string;
  status: StorageMigrationItemStatus;
  attempts: number;
  expectedSizeBytes: string | number;
  verifiedSizeBytes: string | number | null;
  bytesSize: number;
  expectedSha256: string | null;
  verifiedSha256: string | null;
  verificationStatus: MigrationItemVerificationStatus;
  verifiedAt: string | null;
  verificationError: string | null;
  checksumVerified: boolean;
  sourcePreserved: boolean;
  errorMessage: string | null;
  skipReason: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type InventoryReconciliationState =
  | 'active'
  | 'retained_source'
  | 'missing'
  | 'orphan';

export interface StorageInventoryItemDto {
  id: string;
  category: 'vault' | 'hot_cache';
  provider: string;
  title: string | null;
  artistName: string | null;
  filename: string;
  storageKey: string;
  storageLocation: StorageTarget;
  physicalExists: boolean;
  activeDbBackend: StorageTarget | null;
  reconciliationState: InventoryReconciliationState;
  fileSizeBytes: number;
  format: string | null;
  lastModifiedAt: string | null;
  checksum: string | null;
  verificationStatus: string | null;
  relatedMigrationJobId: string | null;
}

export interface StorageInventoryResponseDto extends PaginatedResponseDto<StorageInventoryItemDto> {
  summary: {
    totalObjects: number;
    localCount: number;
    r2Count: number;
    activeCount: number;
    retainedSourceCount: number;
    missingCount: number;
    orphanCount: number;
  };
  r2Available: boolean;
  r2Error: string | null;
  collectedAt: string;
}

export interface PaginatedResponseDto<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export type HotCacheEntryStatus = 'downloading' | 'ready' | 'failed' | 'evicting';

export interface HotCacheEntryDto {
  id: string;
  provider: 'youtube' | 'soundcloud' | string;
  externalId: string;
  title: string | null;
  artistName: string | null;
  durationMs: number | null;
  bitrateKbps: number | null;
  format: string | null;
  storageBackend: StorageTarget;
  storageKey: string;
  fileSizeBytes: string | number;
  status: HotCacheEntryStatus;
  pinned: boolean;
  hitCount: number;
  lastError: string | null;
  lastAccessedAt: string;
  createdAt: string;
  updatedAt: string;
  isActivelyPlaying?: boolean;
}

export interface HotCacheListResponseDto extends PaginatedResponseDto<HotCacheEntryDto> {
  summary?: {
    totalEntries: number;
    totalBytes: number;
    pinnedCount: number;
    activeStreamCount: number;
  };
}

export interface EnforceHotCacheQuotaResultDto {
  evictedCount: number;
  freedBytes: number;
}

export const adminStorageApi = {
  async getConfig(): Promise<StorageConfigResponseDto> {
    return apiClient.get('/admin/storage/config');
  },

  async updateConfig(payload: {
    vaultTarget?: StorageTarget;
    hotCacheTarget?: StorageTarget;
    expectedVersion?: number;
  }): Promise<StoragePolicyUpdateResponseDto> {
    return apiClient.put('/admin/storage/config', payload);
  },

  async getHealth(): Promise<StorageHealthResponseDto> {
    return apiClient.get('/admin/storage/health');
  },

  async listMigrations(params: {
    category?: StorageMigrationCategory;
    status?: StorageMigrationJobStatus;
    page?: number;
    limit?: number;
  } = {}): Promise<PaginatedResponseDto<StorageMigrationJobDto>> {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.status) qs.set('status', params.status);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString();
    return apiClient.get(`/admin/storage/migrations${suffix ? `?${suffix}` : ''}`);
  },

  async createMigration(payload: {
    category: StorageMigrationCategory;
    sourceBackend: StorageTarget;
    targetBackend: StorageTarget;
    autoStart?: boolean;
    concurrency?: number;
    notes?: string;
  }): Promise<StorageMigrationJobDto> {
    return apiClient.post('/admin/storage/migrations', payload);
  },

  async getMigrationDetail(jobId: string): Promise<StorageMigrationJobDto> {
    return apiClient.get(`/admin/storage/migrations/${encodeURIComponent(jobId)}`);
  },

  async listMigrationItems(
    jobId: string,
    params: {
      status?: StorageMigrationItemStatus;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<PaginatedResponseDto<StorageMigrationItemDto>> {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString();
    return apiClient.get(
      `/admin/storage/migrations/${encodeURIComponent(jobId)}/items${suffix ? `?${suffix}` : ''}`,
    );
  },

  async retryMigration(
    jobId: string,
    autoStart = true,
  ): Promise<StorageMigrationJobDto> {
    return apiClient.post(
      `/admin/storage/migrations/${encodeURIComponent(jobId)}/retry`,
      { autoStart },
    );
  },

  async cancelMigration(jobId: string): Promise<StorageMigrationJobDto> {
    return apiClient.post(
      `/admin/storage/migrations/${encodeURIComponent(jobId)}/cancel`,
      {},
    );
  },

  async listHotCache(params: {
    page?: number;
    limit?: number;
    provider?: 'youtube' | 'soundcloud';
    status?: HotCacheEntryStatus;
    search?: string;
  } = {}): Promise<HotCacheListResponseDto> {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.provider) qs.set('provider', params.provider);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    const suffix = qs.toString();
    return apiClient.get(`/admin/storage/hot-cache${suffix ? `?${suffix}` : ''}`);
  },

  async setHotCachePin(
    entryId: string,
    pinned: boolean,
  ): Promise<HotCacheEntryDto> {
    return apiClient.put(
      `/admin/storage/hot-cache/${encodeURIComponent(entryId)}/pin`,
      { pinned },
    );
  },

  async enforceHotCacheQuota(): Promise<EnforceHotCacheQuotaResultDto> {
    return apiClient.post('/admin/storage/hot-cache/enforce-quota', {});
  },

  async getInventory(params: {
    location?: 'all' | StorageTarget;
    category?: 'all' | 'vault' | 'hot_cache';
    provider?: 'all' | 'vault' | 'youtube' | 'soundcloud';
    state?: 'all' | InventoryReconciliationState;
    search?: string;
    page?: number;
    limit?: number;
    refresh?: boolean;
  } = {}): Promise<StorageInventoryResponseDto> {
    const qs = new URLSearchParams();
    if (params.location) qs.set('location', params.location);
    if (params.category) qs.set('category', params.category);
    if (params.provider) qs.set('provider', params.provider);
    if (params.state) qs.set('state', params.state);
    if (params.search) qs.set('search', params.search);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.refresh) qs.set('refresh', 'true');
    const suffix = qs.toString();
    return apiClient.get(`/admin/storage/inventory${suffix ? `?${suffix}` : ''}`);
  },
};
