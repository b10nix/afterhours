import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminUsersApi } from './admin-users.api';
import { apiClient } from './client';

vi.mock('./client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe('adminUsersApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches paginated user directory with filters', async () => {
    (apiClient.get as any).mockResolvedValue({ items: [], total: 0, page: 1, limit: 25, totalPages: 1 });
    await adminUsersApi.listUsers({ search: 'alice', status: 'active', role: 'user', page: 2, limit: 20 });
    expect(apiClient.get).toHaveBeenCalledWith(
      '/admin/users?search=alice&status=active&role=user&page=2&limit=20',
    );
  });

  it('calls suspend, reactivate, and revoke-sessions endpoints', async () => {
    (apiClient.post as any).mockResolvedValue({ id: 'u-1' });
    await adminUsersApi.suspendUser('u-1', 'Abuse policy violation');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/users/u-1/suspend', {
      reason: 'Abuse policy violation',
    });

    await adminUsersApi.reactivateUser('u-1', 'Cleared');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/users/u-1/reactivate', {
      reason: 'Cleared',
    });

    await adminUsersApi.revokeSessions('u-1');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/users/u-1/revoke-sessions', {});
  });
});
