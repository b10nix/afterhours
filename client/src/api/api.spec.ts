import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiClient } from './client';
import { authApi } from './auth.api';
import { roomsApi } from './rooms.api';
import { searchApi } from './search.api';

describe('Frontend API Client & Modules', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('authApi', () => {
    it('loginWithTelegram calls /auth/telegram with initData', async () => {
      const mockRes = {
        accessToken: 'jwt-token-123',
        expiresInSec: 3600,
        user: { id: 'u1', globalRole: 'user', status: 'active', profile: {}, createdAt: '' },
      };
      vi.spyOn(apiClient, 'post').mockResolvedValue(mockRes);

      const res = await authApi.loginWithTelegram('query_id=123');
      expect(apiClient.post).toHaveBeenCalledWith('/auth/telegram', { initData: 'query_id=123' });
      expect(res.accessToken).toBe('jwt-token-123');
      expect(apiClient.getToken()).toBe('jwt-token-123');
    });

    it('loginWithDev calls /auth/dev with username', async () => {
      const mockRes = {
        accessToken: 'dev-token-456',
        expiresInSec: 3600,
        user: { id: 'dev-1', globalRole: 'user', status: 'active', profile: {}, createdAt: '' },
      };
      vi.spyOn(apiClient, 'post').mockResolvedValue(mockRes);

      const res = await authApi.loginWithDev('AliceHost');
      expect(apiClient.post).toHaveBeenCalledWith('/auth/dev', { username: 'AliceHost', role: 'user' });
      expect(res.accessToken).toBe('dev-token-456');
    });

    it('createWsTicket calls /auth/ws-ticket', async () => {
      const mockTicket = {
        ticket: 'a'.repeat(64),
        expiresInSec: 60,
        expiresAt: new Date().toISOString(),
      };
      vi.spyOn(apiClient, 'post').mockResolvedValue(mockTicket);

      const res = await authApi.createWsTicket();
      expect(apiClient.post).toHaveBeenCalledWith('/auth/ws-ticket');
      expect(res.ticket).toHaveLength(64);
    });
  });

  describe('roomsApi', () => {
    it('startPlayback calls POST /rooms/:id/playback/play with server sourceId', async () => {
      const mockPlayback = {
        roomId: 'room-1',
        trackId: null,
        isPlaying: true,
        basePositionMs: 0,
        startedAt: new Date().toISOString(),
        playbackRate: 1.0,
        streamGeneration: 2,
        version: 2,
        updatedAt: new Date().toISOString(),
      };
      vi.spyOn(apiClient, 'post').mockResolvedValue(mockPlayback);

      const res = await roomsApi.startPlayback('room-1', { sourceId: 'development-sine' });
      expect(apiClient.post).toHaveBeenCalledWith('/rooms/room-1/playback/play', {
        sourceId: 'development-sine',
      });
      expect(res.isPlaying).toBe(true);
      expect(res.streamGeneration).toBe(2);
    });

    it('stopPlayback calls POST /rooms/:id/playback/stop', async () => {
      const mockPlayback = {
        roomId: 'room-1',
        trackId: null,
        isPlaying: false,
        basePositionMs: 0,
        startedAt: null,
        playbackRate: 1.0,
        streamGeneration: 2,
        version: 3,
        updatedAt: new Date().toISOString(),
      };
      vi.spyOn(apiClient, 'post').mockResolvedValue(mockPlayback);

      const res = await roomsApi.stopPlayback('room-1');
      expect(apiClient.post).toHaveBeenCalledWith('/rooms/room-1/playback/stop');
      expect(res.isPlaying).toBe(false);
    });

    it('joinByInvite, regenerateInvite, and removeMember call private Jam endpoints', async () => {
      vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ id: 'jam-1' } as any);
      await roomsApi.joinByInvite('secretCode12');
      expect(apiClient.post).toHaveBeenCalledWith('/rooms/join', { inviteCode: 'secretCode12' });

      vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ id: 'jam-1', inviteCode: 'freshCode99' } as any);
      await roomsApi.regenerateInvite('jam-1');
      expect(apiClient.post).toHaveBeenCalledWith('/rooms/jam-1/invite/regenerate', {});

      vi.spyOn(apiClient, 'delete').mockResolvedValueOnce({ id: 'jam-1' } as any);
      await roomsApi.removeMember('jam-1', 'guest-1');
      expect(apiClient.delete).toHaveBeenCalledWith('/rooms/jam-1/members/guest-1');
    });
  });

  describe('searchApi', () => {
    it('passes continuation token on paginated discovery searches and calls /search/related', async () => {
      vi.spyOn(apiClient, 'get').mockResolvedValueOnce({
        query: 'Taylor Swift',
        tracks: [],
        externalTracks: [],
        externalPlaylists: [],
        continuation: 'NEXT_PAGE',
        artists: [],
        albums: [],
        rooms: [],
        playlists: [],
      } as any);

      await searchApi.search('Taylor Swift', 20, 'CONT_1');
      expect(apiClient.get).toHaveBeenCalledWith(
        '/search?q=Taylor%20Swift&limit=20&continuation=CONT_1',
      );

      vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ tracks: [] } as any);
      await searchApi.getRelated('dQw4w9WgXcQ', 8);
      expect(apiClient.get).toHaveBeenCalledWith('/search/related?videoId=dQw4w9WgXcQ&limit=8');
    });
  });
});
