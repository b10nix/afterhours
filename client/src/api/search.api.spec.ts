import { describe, it, expect, vi, beforeEach } from 'vitest';
import { searchApi } from './search.api';
import { apiClient } from './client';

vi.mock('./client', () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

describe('searchApi (M8.2.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards AbortSignal to apiClient.get for cancellable search requests', async () => {
    (apiClient.get as any).mockResolvedValue({ tracks: [], externalTracks: [] });
    const controller = new AbortController();
    await searchApi.search('treat you better', 20, undefined, 'all', 1, controller.signal);
    expect(apiClient.get).toHaveBeenCalledWith(
      '/search?q=treat%20you%20better&limit=20',
      { signal: controller.signal },
    );
  });
});
