import { apiClient } from './client';
import { TrackDto, VaultTrackItemDto } from '../types/api.types';

export interface TelegramVaultStatusDto {
  localVault: {
    vaultDirExists: boolean;
    importedTrackSourceCount: number;
  };
  telegramVault: {
    isConfigured: boolean;
    sessionMode: 'user_mtproto';
    connectionState:
      | 'unconfigured'
      | 'disconnected'
      | 'connecting'
      | 'connected'
      | 'unauthorized'
      | 'error';
    hasApiId: boolean;
    hasApiHash: boolean;
    hasChatId: boolean;
    hasDedicatedUserSession: boolean;
    chatId: string | null;
    account: {
      isBot: false;
      userId: string;
      username: string | null;
    } | null;
    lastError: string | null;
    lastConnectedAt: string | null;
    channelInfo: {
      chatId: string;
      title: string | null;
      username: string | null;
      participantCount: number | null;
      accessConfirmed: boolean;
    } | null;
    checkpoint: {
      lastScannedMessageId: number;
      highestSeenMessageId: number;
      totalMessagesScanned: number;
      totalAudioFound: number;
      scanDirection: string;
      lastScanStatus: string;
      lastScanStartedAt: string | null;
      lastScanCompletedAt: string | null;
    } | null;
    inventorySummary: {
      total: number;
      byStatus: Record<string, number>;
    };
  };
  benchmarkGate: {
    largeFlacStabilityPassed: boolean;
    requiredBeforeMilestone: 'M6.9B';
  };
}

export interface VaultScanProgressDto {
  chatId: string | null;
  isConfigured: boolean;
  isConnected: boolean;
  isScanning: boolean;
  pauseRequested: boolean;
  status: 'unconfigured' | 'idle' | 'scanning' | 'paused' | 'completed' | 'failed';
  lastScannedMessageId: number;
  highestSeenMessageId: number;
  channelTotalMessages: number | null;
  totalMessagesScanned: number;
  totalAudioFound: number;
  lastScanError: string | null;
  floodWaitSeconds: number | null;
  floodWaitUntil: string | null;
  lastScanStartedAt: string | null;
  lastScanCompletedAt: string | null;
  lastBatchAt: string | null;
}

export interface VaultInventorySummaryDto {
  chatId: string | null;
  totalDiscovered: number;
  totalSizeBytes: string;
  formatBreakdown: {
    mp3: number;
    flac: number;
    m4a: number;
    other: number;
    byFormat: Record<string, number>;
  };
  statusBreakdown: Record<string, number>;
  checkpoint: VaultScanProgressDto;
}

export type VaultInventoryFormatFilter =
  | 'all'
  | 'mp3'
  | 'flac'
  | 'm4a'
  | 'other'
  | 'aac'
  | 'ogg'
  | 'opus'
  | 'wav'
  | 'aiff';

export type VaultInventoryStatusFilter =
  | 'all'
  | 'discovered'
  | 'downloading'
  | 'downloaded'
  | 'verified'
  | 'imported'
  | 'failed'
  | 'skipped';

export interface VaultInventoryItemDto {
  id: string;
  chatId: string;
  messageId: number;
  telegramDocumentId: string | null;
  fileUniqueId: string | null;
  filename: string | null;
  format: string | null;
  mimeType: string | null;
  fileSizeBytes: string | null;
  durationSec: number | null;
  title: string | null;
  artistName: string | null;
  albumName: string | null;
  messageDate: string | null;
  scanStatus: Exclude<VaultInventoryStatusFilter, 'all'>;
  importStatus:
    | 'not_imported'
    | 'queued'
    | 'downloading'
    | 'verifying'
    | 'ready'
    | 'pending'
    | 'importing'
    | 'imported'
    | 'failed'
    | null;
  importProgressPct?: number;
  sampleRateHz?: number | null;
  channels?: number | null;
  trackId: string | null;
  scannedAt: string;
  errorMessage: string | null;
  artworkStatus?: string | null;
  artworkUrl?: string | null;
  artworkMimeType?: string | null;
  artworkSizeBytes?: number | null;
  liveMetrics?: {
    downloadedBytes: number;
    totalBytes: number | null;
    progressPercent: number;
    speedBytesPerSecond: number | null;
    speedMBps: number | null;
    etaSeconds: number | null;
    speedStatus: 'calculating' | 'measuring' | 'stopped';
    etaStatus: 'calculating' | 'available' | 'unavailable' | 'stopped';
    startedAt: string | null;
    lastProgressAt: string | null;
  } | null;
}

export interface VaultInventoryPageDto {
  items: VaultInventoryItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export const vaultApi = {
  async getStatus(): Promise<TelegramVaultStatusDto> {
    return apiClient.get('/admin/vault/status');
  },

  async getInventorySummary(): Promise<VaultInventorySummaryDto> {
    return apiClient.get('/admin/vault/inventory/summary');
  },

  async listInventory(params?: {
    page?: number;
    limit?: number;
    search?: string;
    format?: VaultInventoryFormatFilter;
    status?: VaultInventoryStatusFilter;
  }): Promise<VaultInventoryPageDto> {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.format && params.format !== 'all') qs.set('format', params.format);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    const queryStr = qs.toString();
    return apiClient.get(`/admin/vault/inventory${queryStr ? `?${queryStr}` : ''}`);
  },

  async getScanProgress(): Promise<VaultScanProgressDto> {
    return apiClient.get('/admin/vault/scan/progress');
  },

  async startScan(options?: {
    batchSize?: number;
    maxMessages?: number;
  }): Promise<VaultScanProgressDto> {
    return apiClient.post('/admin/vault/scan/start', options ?? {});
  },

  async pauseScan(): Promise<VaultScanProgressDto> {
    return apiClient.post('/admin/vault/scan/pause', {});
  },

  async resumeScan(options?: {
    batchSize?: number;
    maxMessages?: number;
  }): Promise<VaultScanProgressDto> {
    return apiClient.post('/admin/vault/scan/resume', options ?? {});
  },

  async listVaultTracks(): Promise<VaultTrackItemDto[]> {
    return apiClient.get('/admin/vault/tracks');
  },

  async importVaultTracks(files: string[]): Promise<TrackDto[]> {
    return apiClient.post('/admin/vault/import', { files });
  },

  async queueInventoryImports(
    inventoryIds: string[],
  ): Promise<{ queuedIds: string[]; skippedIds: string[] }> {
    return apiClient.post('/admin/vault/inventory/import', { inventoryIds });
  },

  async retryInventoryImport(
    id: string,
  ): Promise<{ queuedIds: string[]; skippedIds: string[] }> {
    return apiClient.post(`/admin/vault/inventory/${id}/retry`, {});
  },

  async cancelInventoryImport(
    id: string,
  ): Promise<{ cancelled: boolean; status: string }> {
    return apiClient.post(`/admin/vault/inventory/${id}/cancel`, {});
  },

  async deleteImportedFile(
    id: string,
  ): Promise<{ deleted: boolean; inventoryId: string }> {
    return apiClient.delete(`/admin/vault/inventory/${id}`);
  },

  async uploadInventoryArtwork(
    id: string,
    payload: { dataBase64: string; mimeType?: string; filename?: string },
  ): Promise<{ artworkUrl: string; artworkStatus: string }> {
    return apiClient.post(`/admin/vault/inventory/${id}/artwork`, payload);
  },

  async retryInventoryArtwork(
    id: string,
  ): Promise<{ artworkStatus: string | null; artworkUrl: string | null }> {
    return apiClient.post(`/admin/vault/inventory/${id}/artwork/retry`, {});
  },
};
