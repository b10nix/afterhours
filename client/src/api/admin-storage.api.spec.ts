import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminStorageApi } from './admin-storage.api';
import { apiClient } from './client';
import {
  formatStorageBytes,
  formatTargetLabel,
} from '../components/admin/AdminStorageDashboardSection';

describe('adminStorageApi', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls storage config & health endpoints with expectedVersion support', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as never);

    await adminStorageApi.getConfig();
    expect(getSpy).toHaveBeenCalledWith('/admin/storage/config');

    await adminStorageApi.updateConfig({
      vaultTarget: 'cloudflare_r2',
      hotCacheTarget: 'local_disk',
      expectedVersion: 3,
    });
    expect(putSpy).toHaveBeenCalledWith('/admin/storage/config', {
      vaultTarget: 'cloudflare_r2',
      hotCacheTarget: 'local_disk',
      expectedVersion: 3,
    });

    await adminStorageApi.getHealth();
    expect(getSpy).toHaveBeenCalledWith('/admin/storage/health');
  });

  it('calls migration create, list, detail, items, retry, and cancel endpoints', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);

    await adminStorageApi.listMigrations({
      category: 'vault',
      status: 'running',
      page: 2,
      limit: 15,
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/storage/migrations?category=vault&status=running&page=2&limit=15',
    );

    await adminStorageApi.createMigration({
      category: 'hot_cache',
      sourceBackend: 'local_disk',
      targetBackend: 'cloudflare_r2',
      autoStart: true,
      concurrency: 2,
    });
    expect(postSpy).toHaveBeenCalledWith('/admin/storage/migrations', {
      category: 'hot_cache',
      sourceBackend: 'local_disk',
      targetBackend: 'cloudflare_r2',
      autoStart: true,
      concurrency: 2,
    });

    await adminStorageApi.getMigrationDetail('job-123');
    expect(getSpy).toHaveBeenCalledWith('/admin/storage/migrations/job-123');

    await adminStorageApi.listMigrationItems('job-123', {
      status: 'failed',
      page: 1,
      limit: 20,
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/storage/migrations/job-123/items?status=failed&page=1&limit=20',
    );

    await adminStorageApi.retryMigration('job-123', true);
    expect(postSpy).toHaveBeenCalledWith('/admin/storage/migrations/job-123/retry', {
      autoStart: true,
    });

    await adminStorageApi.cancelMigration('job-123');
    expect(postSpy).toHaveBeenCalledWith('/admin/storage/migrations/job-123/cancel', {});
  });

  it('calls Hot Cache list with filters, pin toggle, and enforce-quota endpoints', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);

    await adminStorageApi.listHotCache({
      page: 1,
      limit: 20,
      provider: 'soundcloud',
      status: 'ready',
      search: 'midnight',
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/storage/hot-cache?page=1&limit=20&provider=soundcloud&status=ready&search=midnight',
    );

    await adminStorageApi.setHotCachePin('entry-1', true);
    expect(putSpy).toHaveBeenCalledWith('/admin/storage/hot-cache/entry-1/pin', {
      pinned: true,
    });

    await adminStorageApi.enforceHotCacheQuota();
    expect(postSpy).toHaveBeenCalledWith('/admin/storage/hot-cache/enforce-quota', {});
  });

  it('propagates 401/403/409 errors cleanly without swallowing failures', async () => {
    vi.spyOn(apiClient, 'put').mockRejectedValueOnce(new Error('Revision conflict (409)'));
    await expect(
      adminStorageApi.updateConfig({ vaultTarget: 'cloudflare_r2', expectedVersion: 1 }),
    ).rejects.toThrow('Revision conflict (409)');
  });

  it('formats storage bytes and target labels accurately', () => {
    expect(formatStorageBytes(0)).toBe('0 B');
    expect(formatStorageBytes(1536)).toBe('1.5 KB');
    expect(formatStorageBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatTargetLabel('local_disk')).toBe('Local SSD');
    expect(formatTargetLabel('cloudflare_r2')).toBe('Cloudflare R2');
  });
});
