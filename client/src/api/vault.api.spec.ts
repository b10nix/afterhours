import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiClient } from './client';
import { vaultApi } from './vault.api';

describe('vaultApi endpoints', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls M6.9A/M6.9B admin vault status, summary, inventory query, and scan control endpoints', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as any);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as any);

    await vaultApi.getStatus();
    expect(getSpy).toHaveBeenCalledWith('/admin/vault/status');

    await vaultApi.getInventorySummary();
    expect(getSpy).toHaveBeenCalledWith('/admin/vault/inventory/summary');

    await vaultApi.listInventory({
      page: 2,
      limit: 25,
      search: 'nocturne',
      format: 'flac',
      status: 'discovered',
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/vault/inventory?page=2&limit=25&search=nocturne&format=flac&status=discovered',
    );

    await vaultApi.listInventory({ format: 'all', status: 'all' });
    expect(getSpy).toHaveBeenCalledWith('/admin/vault/inventory');

    await vaultApi.getScanProgress();
    expect(getSpy).toHaveBeenCalledWith('/admin/vault/scan/progress');

    await vaultApi.startScan({ batchSize: 50 });
    expect(postSpy).toHaveBeenCalledWith('/admin/vault/scan/start', { batchSize: 50 });

    await vaultApi.pauseScan();
    expect(postSpy).toHaveBeenCalledWith('/admin/vault/scan/pause', {});

    await vaultApi.resumeScan();
    expect(postSpy).toHaveBeenCalledWith('/admin/vault/scan/resume', {});
  });
});
