import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { EventEmitter } from 'events';
import * as childProcess from 'child_process';
import { AudioService } from '../audio/audio.service';
import { TrackSourceStatus, TrackSourceType } from '../database/entities';
import { RoomsPlaybackService } from '../rooms/services/rooms-playback.service';
import { VpsSettingsService } from '../vps-settings/vps-settings.service';

describe('M6.9B-3 R2 Vault Playback Integration', () => {
  describe('Storage Resolution', () => {
    it('resolves cloudflare_r2 Vault MediaAsset via Vault R2 provider without touching Hot Cache or local_disk', async () => {
      const mockR2VaultProvider = {
        getReadableInput: jest.fn().mockResolvedValue({
          type: 'url',
          target: 'https://test.r2.cloudflarestorage.com/afterhours-vault/vault/imported/song.flac?X-Amz-Signature=sig1',
          expiresAtMs: Date.now() + 900_000,
          providerBackend: 'cloudflare_r2',
          storageKey: 'vault/imported/song.flac',
        }),
      };

      const mockStorageService = {
        getProvider: jest.fn((backend: string, purpose: string) => {
          expect(backend).toBe('cloudflare_r2');
          expect(purpose).toBe('vault');
          return mockR2VaultProvider;
        }),
        getLocalDiskProvider: jest.fn(),
        getR2HotCacheProvider: jest.fn(),
      };

      const track = {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Vault R2 Song',
        sources: [
          {
            status: TrackSourceStatus.Active,
            sourceType: TrackSourceType.LocalFlac,
            mediaAsset: {
              storageBackend: 'cloudflare_r2',
              storageKey: 'vault/imported/song.flac',
            },
          },
        ],
      };

      const service = new RoomsPlaybackService(
        { findOne: jest.fn() } as any,
        { findOne: jest.fn() } as any,
        { findOne: jest.fn().mockResolvedValue(track) } as any,
        { findOne: jest.fn() } as any,
        {} as any,
        {} as any,
        { getProvider: jest.fn() } as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockStorageService as any,
      );

      const resolved = await service.resolveTrackAudioSource({
        trackId: track.id,
        seekPositionMs: 12_500,
      });

      expect(mockStorageService.getProvider).toHaveBeenCalledWith('cloudflare_r2', 'vault');
      expect(mockStorageService.getR2HotCacheProvider).not.toHaveBeenCalled();
      expect(mockStorageService.getLocalDiskProvider).not.toHaveBeenCalled();
      expect(resolved.source.sourceType).toBe('url');
      expect(resolved.source.storageBackend).toBe('cloudflare_r2');
      expect(resolved.source.storageKey).toBe('vault/imported/song.flac');
      expect(resolved.source.seekPositionMs).toBe(12_500);
      expect(typeof resolved.source.expiresAtMs).toBe('number');
    });

    it('returns controlled error when R2 object is missing and never falls back to local_disk', async () => {
      const mockStorageService = {
        getProvider: jest.fn(() => ({
          getReadableInput: jest.fn().mockRejectedValue(new NotFoundException('Object not found in R2')),
        })),
        getLocalDiskProvider: jest.fn(),
      };

      const track = {
        id: '22222222-2222-4222-8222-222222222222',
        title: 'Missing R2 Song',
        sources: [
          {
            status: TrackSourceStatus.Active,
            sourceType: TrackSourceType.LocalFlac,
            mediaAsset: {
              storageBackend: 'cloudflare_r2',
              storageKey: 'vault/imported/missing.flac',
            },
          },
        ],
      };

      const service = new RoomsPlaybackService(
        { findOne: jest.fn() } as any,
        { findOne: jest.fn() } as any,
        { findOne: jest.fn().mockResolvedValue(track) } as any,
        { findOne: jest.fn() } as any,
        {} as any,
        {} as any,
        { getProvider: jest.fn() } as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockStorageService as any,
      );

      await expect(service.resolveTrackAudioSource({ trackId: track.id })).rejects.toThrow(
        NotFoundException,
      );
      expect(mockStorageService.getLocalDiskProvider).not.toHaveBeenCalled();
    });
  });

  describe('FFmpeg Args & Log Redaction', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('sanitizes presigned URLs from FFmpeg stderr', () => {
      const audioService = new AudioService(new VpsSettingsService());
      const raw =
        '[https @ 0x123] HTTP error 403 Forbidden for https://acct.r2.cloudflarestorage.com/afterhours-vault/song.flac?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=SECRET&X-Amz-Signature=deadbeef';
      const sanitized = audioService.sanitizeStderr(raw);
      expect(sanitized).not.toContain('X-Amz-Signature');
      expect(sanitized).not.toContain('SECRET');
      expect(sanitized).toContain('https://acct.r2.cloudflarestorage.com/afterhours-vault/song.flac?[REDACTED]');
    });

    it('passes HTTP reconnect + seekable flags without reconnect_at_eof for R2 inputs, and leaves LocalDisk args clean', () => {
      const audioService = new AudioService(new VpsSettingsService());

      const r2Args = audioService.buildFfmpegArgs(
        {
          sourceType: 'url',
          uri: 'https://acct.r2.cloudflarestorage.com/afterhours-vault/track.flac?X-Amz-Signature=abc',
          storageBackend: 'cloudflare_r2',
          seekPositionMs: 15_000,
        },
        160,
      );

      const r2InputIdx = r2Args.indexOf('-i');
      expect(r2Args.slice(0, r2InputIdx)).toContain('-reconnect');
      expect(r2Args.slice(0, r2InputIdx)).toContain('-seekable');
      expect(r2Args.slice(0, r2InputIdx)).toContain('-ss');
      expect(r2Args).not.toContain('-reconnect_at_eof');

      const localArgs = audioService.buildFfmpegArgs(
        {
          sourceType: 'file',
          uri: '/app/data/vault/imported/track.flac',
          storageBackend: 'local_disk',
        },
        160,
      );

      expect(localArgs).not.toContain('-reconnect');
      expect(localArgs).not.toContain('-seekable');
    });
  });

  describe('Bounded Expired-URL Recovery', () => {
    it('allows 1 recovery only for near/past-expiry R2 HTTP 403 and blocks non-expired 403 or retries >= 1', () => {
      const service = new RoomsPlaybackService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const expiredSource = {
        sourceType: 'url' as const,
        uri: 'https://r2.example/track.flac?sig=old',
        storageBackend: 'cloudflare_r2',
        storageKey: 'vault/imported/track.flac',
        expiresAtMs: Date.now() - 1000,
      };
      const freshSource = {
        ...expiredSource,
        expiresAtMs: Date.now() + 600_000,
      };

      const err403 = Object.assign(new Error('FFmpeg exited with code 1 (HTTP 403)'), {
        httpStatus: 403,
      });
      const err404 = Object.assign(new Error('FFmpeg exited with code 1 (HTTP 404)'), {
        httpStatus: 404,
      });

      expect(service.canRecoverExpiredR2Url(err403, expiredSource, 0)).toBe(true);
      expect(service.canRecoverExpiredR2Url(err403, expiredSource, 1)).toBe(false);
      expect(service.canRecoverExpiredR2Url(err403, freshSource, 0)).toBe(false);
      expect(service.canRecoverExpiredR2Url(err404, expiredSource, 0)).toBe(false);
      expect(
        service.canRecoverExpiredR2Url(err403, { ...expiredSource, storageBackend: 'local_disk' }, 0),
      ).toBe(false);
    });
  });
});
