import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminMusicSourcesApi } from './admin-music-sources.api';
import { adminOpsApi } from './admin-ops.api';
import { apiClient } from './client';

describe('adminMusicSourcesApi & cookie delete', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls /admin/sources, /admin/sources/deezer/*, and DELETE /admin/ops/cookies/:provider', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);
    const delSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as never);

    await adminMusicSourcesApi.getOverview();
    expect(getSpy).toHaveBeenCalledWith('/admin/sources');

    await adminMusicSourcesApi.updatePolicy({
      vaultEnabled: false,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'fallback_only',
      expectedVersion: 2,
    });
    expect(putSpy).toHaveBeenCalledWith('/admin/sources', {
      vaultEnabled: false,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'fallback_only',
      expectedVersion: 2,
    });

    await adminMusicSourcesApi.getDeezerArlStatus();
    expect(getSpy).toHaveBeenCalledWith('/admin/sources/deezer/arl');

    await adminMusicSourcesApi.saveDeezerArl('arl-test-value-123456789012');
    expect(putSpy).toHaveBeenCalledWith('/admin/sources/deezer/arl', {
      arl: 'arl-test-value-123456789012',
    });

    await adminMusicSourcesApi.verifyDeezer();
    expect(postSpy).toHaveBeenCalledWith('/admin/sources/deezer/verify', {});

    await adminMusicSourcesApi.deleteDeezerArl();
    expect(delSpy).toHaveBeenCalledWith('/admin/sources/deezer/arl');

    await adminOpsApi.deleteCookie('youtube');
    expect(delSpy).toHaveBeenCalledWith('/admin/ops/cookies/youtube');
  });
});
