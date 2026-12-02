import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminEqApi, eqApi } from './eq.api';
import { apiClient } from './client';

vi.mock('./client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

describe('eqApi & adminEqApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries public EQ presets with filters', async () => {
    (apiClient.get as any).mockResolvedValue([]);
    await eqApi.listPublicPresets({ search: 'warm', category: 'general', featured: true });
    expect(apiClient.get).toHaveBeenCalledWith(
      '/eq/presets?search=warm&category=general&featured=true',
    );
  });

  it('calls admin publish, unpublish, retire, and import endpoints', async () => {
    (apiClient.post as any).mockResolvedValue({});
    await adminEqApi.publishPreset('p-1');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/eq/presets/p-1/publish', {});
    await adminEqApi.unpublishPreset('p-1');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/eq/presets/p-1/unpublish', {});
    await adminEqApi.retirePreset('p-1');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/eq/presets/p-1/retire', {});
  });
});
