import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminApi } from './admin.api';
import { apiClient } from './client';

describe('adminApi endpoints', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('calls the expected /admin endpoints for overview, catalog, validation, upload, edit, refresh, delete, and audit', async () => {
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({} as any);
    const postSpy = vi.spyOn(apiClient, 'post').mockResolvedValue({} as any);
    const putSpy = vi.spyOn(apiClient, 'put').mockResolvedValue({} as any);
    const delSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);

    await adminApi.getOverview();
    expect(getSpy).toHaveBeenCalledWith('/admin/overview');

    await adminApi.listLyricsCatalog({ search: 'rain', format: 'enhanced', page: 2, limit: 12 });
    expect(getSpy).toHaveBeenCalledWith('/admin/lyrics?search=rain&format=enhanced&page=2&limit=12');

    await adminApi.getTrackLyricsDetail('track-123');
    expect(getSpy).toHaveBeenCalledWith('/admin/lyrics/track-123');

    await adminApi.validateLyrics({ content: '[00:01.00]<00:01.00>Hi', expectedMode: 'enhanced' });
    expect(postSpy).toHaveBeenCalledWith('/admin/lyrics/validate', {
      content: '[00:01.00]<00:01.00>Hi',
      expectedMode: 'enhanced',
    });

    await adminApi.uploadLyrics('track-123', { content: 'abc', filename: 'test.elrc' });
    expect(postSpy).toHaveBeenCalledWith('/admin/lyrics/track-123/upload', {
      content: 'abc',
      filename: 'test.elrc',
    });

    await adminApi.replaceLyrics('track-123', { content: 'edited' });
    expect(putSpy).toHaveBeenCalledWith('/admin/lyrics/track-123', { content: 'edited' });

    await adminApi.refreshExternalLyrics('track-123');
    expect(postSpy).toHaveBeenCalledWith('/admin/lyrics/track-123/refresh', {});

    await adminApi.deleteAdminOverride('track-123');
    expect(delSpy).toHaveBeenCalledWith('/admin/lyrics/track-123');

    await adminApi.getAuditHistory({ trackId: 'track-123', limit: 10 });
    expect(getSpy).toHaveBeenCalledWith('/admin/lyrics/audit?trackId=track-123&limit=10');
  });
});
