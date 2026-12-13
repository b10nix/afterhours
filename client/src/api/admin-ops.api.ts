import { apiClient } from './client';

export type CookieProviderId = 'youtube' | 'soundcloud';
export type CookieHealthStatus =
  | 'healthy'
  | 'rate_limited'
  | 'expired'
  | 'missing'
  | 'invalid'
  | 'unknown';
export type CookieSourceType = 'admin_managed' | 'mounted_secret' | 'none';
export type ProviderHealthFailureCategory =
  | 'none'
  | 'expired_cookie'
  | 'invalid_cookie'
  | 'auth_failure'
  | 'rate_limited'
  | 'geo_restricted'
  | 'network_dns'
  | 'timeout'
  | 'unknown';

export interface CookieStatusViewDto {
  provider: CookieProviderId;
  status: CookieHealthStatus;
  source: CookieSourceType;
  isConfigured: boolean;
  hasBackup: boolean;
  validCookieLines: number;
  expiresAt: string | null;
  updatedAt: string | null;
  sha256Prefix: string | null;
  lastHealthCheckAt: string | null;
  lastErrorCategory: ProviderHealthFailureCategory;
  lastErrorMessage: string | null;
}

export interface ProviderHealthCheckResultDto {
  provider: CookieProviderId;
  healthy: boolean;
  status: CookieHealthStatus;
  errorCategory: ProviderHealthFailureCategory;
  latencyMs: number;
  checkedAt: string;
  details: string;
  authVerified?: boolean | null;
  searchWorks?: boolean | null;
  playbackWorks?: boolean | null;
}

export interface SanitizedCookieEntryDto {
  domain: string;
  name: string;
  expiresAt: string | null;
  persistence: 'session' | 'persistent';
  secure: boolean;
  httpOnly: boolean;
  sameSite: 'Strict' | 'Lax' | 'None' | null;
  status: 'valid' | 'expired' | 'unknown';
}

export interface CookieVerificationStagesDto {
  fileExists: boolean;
  formatValid: boolean;
  notExpired: boolean;
  authVerified: boolean | null;
  searchWorks: boolean | null;
  playbackWorks: boolean | null;
}

export interface CookieDetailsViewDto {
  provider: CookieProviderId;
  configured: boolean;
  source: CookieSourceType;
  status: CookieHealthStatus;
  format: 'netscape' | 'unknown';
  parseStatus: 'valid' | 'invalid' | 'missing' | 'unreadable';
  parseError: string | null;
  fileSizeBytes: number | null;
  totalLines: number;
  parsedCookieCount: number;
  uniqueDomainCount: number;
  sha256Prefix: string | null;
  lastModifiedAt: string | null;
  readOnlyMount: boolean;
  lastHealthCheckAt: string | null;
  lastVerificationResult: ProviderHealthCheckResultDto | null;
  verificationStages: CookieVerificationStagesDto;
  cookies: SanitizedCookieEntryDto[];
}

export interface PotHealthResponseDto {
  isEnabled: boolean;
  isHealthy: boolean;
  providerUrl: string;
  version?: string;
  serverUptime?: number;
  lastCheckedAt: number;
  latencyMs: number;
  error?: string;
  errorCategory: string | null;
}

export interface ActiveStreamMonitorItemDto {
  roomId: string;
  sessionType: 'personal' | 'jam';
  pid: number | null;
  streamGeneration: number;
  bitrateKbps: number;
  isPlaying: boolean;
  isPaused: boolean;
  isStuck: boolean;
  stuckReason: string | null;
  startedAt: number | null;
  uptimeMs: number;
  lastActivityAt: number | null;
  initSegmentAtMs: number | null;
  firstMediaFragmentAtMs: number | null;
  hotCacheEntryId: string | null;
  listenerCount: number;
  commandSummary: string | null;
}

export interface ActiveStreamsResponseDto {
  activeCount: number;
  stuckCount: number;
  streams: ActiveStreamMonitorItemDto[];
  collectedAt: string;
}

export interface ForceStopFfmpegResponseDto {
  stopped: true;
  pid: number;
  roomId: string;
  sessionType: 'personal' | 'jam';
  reason: string | null;
}

export type TelemetryCpuSource = 'cgroup_v2' | 'process_fallback' | 'unavailable';

export interface TelemetryUtilizationSummaryDto {
  cpuPercent: number | null;
  cpuSource: TelemetryCpuSource;
  effectiveCpuCores: number | null;
  eventLoopUtilizationPercent: number | null;
  eventLoopLagP95Ms: number | null;
  lagWindowMs: number;
  sampleIntervalMs: number;
  sampledAt: string | null;
  activeStreamCount: number | null;
  stuckStreamCount: number | null;
}

export interface TelemetryHistorySampleDto {
  timestamp: string;
  cpuPercent: number | null;
  eventLoopUtilizationPercent: number | null;
  eventLoopLagP95Ms: number | null;
  processRssBytes: number;
  heapUsedBytes: number;
  containerMemoryBytes: number | null;
  containerMemoryLimitBytes: number | null;
  activeStreamCount: number | null;
  stuckStreamCount: number | null;
}

export interface OperationsTelemetryHistoryDto {
  sampleIntervalMs: number;
  maxSamples: number;
  windowSeconds: number;
  cpuSource: TelemetryCpuSource;
  effectiveCpuCores: number | null;
  scopeNote: string;
  samples: TelemetryHistorySampleDto[];
}

export interface OperationsTelemetryDto {
  scopeNote: string;
  collectedAt: string;
  process: {
    pid: number;
    nodeVersion: string;
    uptimeSeconds: number;
    memoryBytes: {
      rss: number;
      heapTotal: number;
      heapUsed: number;
      external: number;
      arrayBuffers: number;
    };
    cpuMicros: {
      user: number;
      system: number;
    };
  };
  host: {
    platform: string;
    arch: string;
    cpuCount: number;
    loadAvg1m: number;
    loadAvg5m: number;
    loadAvg15m: number;
    totalMemoryBytes: number;
    freeMemoryBytes: number;
  };
  containerCgroup: {
    available: boolean;
    version: 'v2' | 'v1' | 'unavailable';
    memoryCurrentBytes: number | null;
    memoryLimitBytes: number | null;
    cpuUsageMicros: number | null;
    limitation: string | null;
  };
  utilization?: TelemetryUtilizationSummaryDto;
  eventLoop?: {
    lagMinMs: number;
    lagMeanMs: number;
    lagP95Ms: number;
    lagMaxMs: number;
    utilization: number | null;
  };
}

export interface SwitchStateDto {
  enabled: boolean;
  reason: string | null;
  updatedAt: string | null;
}

export interface OperationalSwitchesSnapshotDto {
  vaultOnlyMode: SwitchStateDto;
  maintenanceMode: SwitchStateDto;
}

export interface OperationsAuditLogItemDto {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  actorUserId: string | null;
  actorLabel: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface OperationsAuditLogPageDto {
  items: OperationsAuditLogItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export const adminOpsApi = {
  async getCookies(): Promise<{ providers: CookieStatusViewDto[]; checkedAt: string }> {
    return apiClient.get('/admin/ops/cookies');
  },

  async getCookieDetails(provider: CookieProviderId): Promise<CookieDetailsViewDto> {
    return apiClient.get(`/admin/ops/cookies/${encodeURIComponent(provider)}/details`);
  },

  async uploadCookie(
    provider: CookieProviderId,
    content: string,
  ): Promise<CookieStatusViewDto> {
    return apiClient.put(`/admin/ops/cookies/${encodeURIComponent(provider)}`, {
      content,
    });
  },

  async rollbackCookie(provider: CookieProviderId): Promise<CookieStatusViewDto> {
    return apiClient.post(
      `/admin/ops/cookies/${encodeURIComponent(provider)}/rollback`,
      {},
    );
  },

  async deleteCookie(provider: CookieProviderId): Promise<CookieStatusViewDto> {
    return apiClient.delete(`/admin/ops/cookies/${encodeURIComponent(provider)}`);
  },

  async verifyProviderHealth(
    provider: CookieProviderId,
  ): Promise<ProviderHealthCheckResultDto> {
    return apiClient.post(
      `/admin/ops/cookies/${encodeURIComponent(provider)}/verify`,
      {},
    );
  },

  async getPotHealth(): Promise<PotHealthResponseDto> {
    return apiClient.get('/admin/ops/pot-health');
  },

  async getStreams(): Promise<ActiveStreamsResponseDto> {
    return apiClient.get('/admin/ops/streams');
  },

  async forceStopFfmpeg(
    pid: number,
    reason?: string,
  ): Promise<ForceStopFfmpegResponseDto> {
    return apiClient.post(
      `/admin/ops/streams/ffmpeg/${encodeURIComponent(String(pid))}/force-stop`,
      { ...(reason ? { reason } : {}) },
    );
  },

  async getTelemetry(): Promise<OperationsTelemetryDto> {
    return apiClient.get('/admin/ops/telemetry');
  },

  async getTelemetryHistory(windowSec?: number): Promise<OperationsTelemetryHistoryDto> {
    const suffix =
      typeof windowSec === 'number' && Number.isFinite(windowSec)
        ? `?windowSec=${encodeURIComponent(String(Math.floor(windowSec)))}`
        : '';
    return apiClient.get(`/admin/ops/telemetry/history${suffix}`);
  },

  async getSwitches(): Promise<OperationalSwitchesSnapshotDto> {
    return apiClient.get('/admin/ops/switches');
  },

  async setVaultOnlyMode(
    enabled: boolean,
    reason?: string,
  ): Promise<SwitchStateDto> {
    return apiClient.put('/admin/ops/switches/vault-only', {
      enabled,
      ...(reason ? { reason } : {}),
    });
  },

  async setMaintenanceMode(
    enabled: boolean,
    reason?: string,
  ): Promise<SwitchStateDto> {
    return apiClient.put('/admin/ops/switches/maintenance', {
      enabled,
      ...(reason ? { reason } : {}),
    });
  },

  async getAuditLogs(params: {
    page?: number;
    limit?: number;
    targetType?: string;
    action?: string;
  } = {}): Promise<OperationsAuditLogPageDto> {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.targetType) qs.set('targetType', params.targetType);
    if (params.action) qs.set('action', params.action);
    const suffix = qs.toString();
    return apiClient.get(`/admin/ops/audit${suffix ? `?${suffix}` : ''}`);
  },

  async getMonitoring(): Promise<any> {
    return apiClient.get('/admin/ops/monitoring');
  },

  async getBackups(): Promise<{ backups: any[]; summary: any; retention: any }> {
    return apiClient.get('/admin/ops/backups');
  },

  async createBackup(retentionTier: 'daily' | 'weekly' | 'manual' = 'manual'): Promise<any> {
    return apiClient.post('/admin/ops/backups', { retentionTier });
  },

  async verifyBackup(id: string): Promise<any> {
    return apiClient.post(`/admin/ops/backups/${encodeURIComponent(id)}/verify`, {});
  },

  async getRateLimits(): Promise<any> {
    return apiClient.get('/admin/ops/rate-limits');
  },

  async updateRateLimits(policy: Record<string, unknown>): Promise<any> {
    return apiClient.put('/admin/ops/rate-limits', policy);
  },

  async getAlerts(): Promise<any> {
    return apiClient.get('/admin/ops/alerts');
  },

  async updateAlerts(config: Record<string, unknown>): Promise<any> {
    return apiClient.put('/admin/ops/alerts', config);
  },
};
