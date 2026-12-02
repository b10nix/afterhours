import { describe, expect, it, vi } from 'vitest';
import { adminDiscoveryApi, discoveryApi } from './discovery.api';
import { apiClient } from './client';

describe('Discovery API client (M6.11)', () => {
  it('calls public discovery and admin discovery endpoints cleanly', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ isPublished: true } as any);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({ id: 'track-1' } as any);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({ draft: {} } as any);

    await discoveryApi.getPublicDiscovery();
    expect(getSpy).toHaveBeenCalledWith('/discovery');

    await discoveryApi.resolveTrack({ artistName: 'The 1975', trackName: 'About You' });
    expect(postSpy).toHaveBeenCalledWith('/discovery/resolve-track', {
      artistName: 'The 1975',
      trackName: 'About You',
    });

    await adminDiscoveryApi.getConfig();
    expect(getSpy).toHaveBeenCalledWith('/admin/discovery/config');

    await adminDiscoveryApi.saveDraft({} as any);
    expect(putSpy).toHaveBeenCalledWith('/admin/discovery/draft', {});

    await adminDiscoveryApi.publish({} as any);
    expect(postSpy).toHaveBeenCalledWith('/admin/discovery/publish', {});
  });
});
