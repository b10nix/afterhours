import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminOpsApi } from './admin-ops.api';
import { adminStorageApi } from './admin-storage.api';
import { apiClient } from './client';

describe('adminOpsApi & Storage Inventory API', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls cookie management, pot-health, streams, telemetry, switches, and audit endpoints', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as never);

    await adminOpsApi.getCookies();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/cookies');

    await adminOpsApi.uploadCookie('youtube', '# Netscape\n...');
    expect(putSpy).toHaveBeenCalledWith('/admin/ops/cookies/youtube', {
      content: '# Netscape\n...',
    });

    await adminOpsApi.rollbackCookie('soundcloud');
    expect(postSpy).toHaveBeenCalledWith('/admin/ops/cookies/soundcloud/rollback', {});

    await adminOpsApi.verifyProviderHealth('youtube');
    expect(postSpy).toHaveBeenCalledWith('/admin/ops/cookies/youtube/verify', {});

    await adminOpsApi.getPotHealth();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/pot-health');

    await adminOpsApi.getStreams();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/streams');

    await adminOpsApi.forceStopFfmpeg(4242, 'stuck stream');
    expect(postSpy).toHaveBeenCalledWith('/admin/ops/streams/ffmpeg/4242/force-stop', {
      reason: 'stuck stream',
    });

    await adminOpsApi.getTelemetry();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/telemetry');

    await adminOpsApi.getTelemetryHistory();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/telemetry/history');

    await adminOpsApi.getTelemetryHistory(300);
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/telemetry/history?windowSec=300');

    await adminOpsApi.getSwitches();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/switches');

    await adminOpsApi.setVaultOnlyMode(true, 'incident');
    expect(putSpy).toHaveBeenCalledWith('/admin/ops/switches/vault-only', {
      enabled: true,
      reason: 'incident',
    });

    await adminOpsApi.setMaintenanceMode(false);
    expect(putSpy).toHaveBeenCalledWith('/admin/ops/switches/maintenance', {
      enabled: false,
    });

    await adminOpsApi.getAuditLogs({
      page: 2,
      limit: 25,
      targetType: 'provider_cookie',
      action: 'ops.cookie.rotated',
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/ops/audit?page=2&limit=25&targetType=provider_cookie&action=ops.cookie.rotated',
    );
  });

  it('calls Storage Inventory API with location, category, state, search, pagination, and refresh', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);

    await adminStorageApi.getInventory({
      location: 'cloudflare_r2',
      category: 'vault',
      state: 'retained_source',
      search: 'midnight',
      page: 1,
      limit: 25,
      refresh: true,
    });

    expect(getSpy).toHaveBeenCalledWith(
      '/admin/storage/inventory?location=cloudflare_r2&category=vault&state=retained_source&search=midnight&page=1&limit=25&refresh=true',
    );
  });

  it('calls M7 monitoring, backup, rate-limit, and alert config endpoints', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as never);

    await adminOpsApi.getMonitoring();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/monitoring');

    await adminOpsApi.getBackups();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/backups');

    await adminOpsApi.createBackup('daily');
    expect(postSpy).toHaveBeenCalledWith('/admin/ops/backups', { retentionTier: 'daily' });

    await adminOpsApi.verifyBackup('bak-1');
    expect(postSpy).toHaveBeenCalledWith('/admin/ops/backups/bak-1/verify', {});

    await adminOpsApi.getRateLimits();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/rate-limits');

    await adminOpsApi.updateRateLimits({ enabled: true });
    expect(putSpy).toHaveBeenCalledWith('/admin/ops/rate-limits', { enabled: true });

    await adminOpsApi.getAlerts();
    expect(getSpy).toHaveBeenCalledWith('/admin/ops/alerts');

    await adminOpsApi.updateAlerts({ enabled: false });
    expect(putSpy).toHaveBeenCalledWith('/admin/ops/alerts', { enabled: false });
  });
});
