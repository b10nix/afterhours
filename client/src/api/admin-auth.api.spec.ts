import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminAuthApi } from './admin-auth.api';
import { apiClient } from './client';
import { extractInviteCode, isAdminLoginTrigger } from '../pages/RoomsListPage';

describe('M6.9B-7C Admin Web Auth & BENTENNYSON Trigger', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes BENTENNYSON trigger case-insensitively without affecting normal Jam invite codes', () => {
    expect(isAdminLoginTrigger('BENTENNYSON')).toBe(true);
    expect(isAdminLoginTrigger('  bentennyson  ')).toBe(true);
    expect(isAdminLoginTrigger('CODE123')).toBe(false);
    expect(isAdminLoginTrigger('jam_abc123')).toBe(false);
    expect(extractInviteCode('CODE123')).toBe('CODE123');
  });

  it('calls all /admin/auth endpoints cleanly', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as never);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);

    await adminAuthApi.getStatus();
    expect(getSpy).toHaveBeenCalledWith('/admin/auth/status');

    await adminAuthApi.getMe();
    expect(getSpy).toHaveBeenCalledWith('/admin/auth/me');

    await adminAuthApi.login('test-password');
    expect(postSpy).toHaveBeenCalledWith('/admin/auth/login', {
      password: 'test-password',
    });

    await adminAuthApi.bootstrap('new-pw-123456', 'new-pw-123456');
    expect(postSpy).toHaveBeenCalledWith('/admin/auth/bootstrap', {
      password: 'new-pw-123456',
      confirmPassword: 'new-pw-123456',
    });

    await adminAuthApi.changePassword('old-pw', 'new-pw-123456', 'new-pw-123456');
    expect(postSpy).toHaveBeenCalledWith('/admin/auth/change-password', {
      currentPassword: 'old-pw',
      newPassword: 'new-pw-123456',
      confirmPassword: 'new-pw-123456',
    });

    await adminAuthApi.logout();
    expect(postSpy).toHaveBeenCalledWith('/admin/auth/logout', {});

    await adminAuthApi.listSessions();
    expect(getSpy).toHaveBeenCalledWith('/admin/auth/sessions');

    await adminAuthApi.revokeOtherSessions();
    expect(postSpy).toHaveBeenCalledWith('/admin/auth/sessions/revoke-others', {});
  });
});
