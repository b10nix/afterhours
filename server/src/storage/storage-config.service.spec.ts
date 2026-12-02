import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as os from 'os';
import * as path from 'path';
import { TrackSourceStatus, TrackSourceType } from '../database/entities';
import { RoomsPlaybackService } from '../rooms/services/rooms-playback.service';
import { LocalDiskProvider } from './local-disk.provider';
import {
  DEFAULT_STORAGE_POLICY,
  STORAGE_POLICY_SETTING_KEY,
  StorageConfigService,
} from './storage-config.service';
import { StorageService } from './storage.service';

describe('StorageConfigService & StorageService', () => {
  it('returns default local_disk policy when repository is omitted', async () => {
    const configService = new StorageConfigService();
    const policy = await configService.getPolicy();
    expect(policy).toEqual(DEFAULT_STORAGE_POLICY);
  });

  it('loads and updates storage.policy in system_settings and records revision', async () => {
    let storedSetting: any = null;
    const savedRevisions: any[] = [];

    const settingRepo = {
      findOne: jest.fn(async () => storedSetting),
      create: jest.fn((data: any) => ({ version: 1, ...data })),
      save: jest.fn(async (entity: any) => {
        storedSetting = { ...entity, version: (entity.version || 0) + (storedSetting ? 1 : 0) };
        return storedSetting;
      }),
    };

    const revisionRepo = {
      create: jest.fn((data: any) => data),
      save: jest.fn(async (rev: any) => {
        savedRevisions.push(rev);
        return rev;
      }),
    };

    const service = new StorageConfigService(settingRepo as any, revisionRepo as any);
    expect(await service.getPolicy()).toEqual({
      vaultTarget: 'local_disk',
      hotCacheTarget: 'local_disk',
    });

    const updated = await service.updatePolicy({ vaultTarget: 'cloudflare_r2' }, 'admin-1');
    expect(updated).toEqual({
      vaultTarget: 'cloudflare_r2',
      hotCacheTarget: 'local_disk',
    });
    expect(storedSetting.key).toBe(STORAGE_POLICY_SETTING_KEY);
    expect(savedRevisions).toHaveLength(1);
    expect(savedRevisions[0].newValue).toEqual(updated);
  });

  it('rejects invalid storage targets', async () => {
    const service = new StorageConfigService();
    await expect(
      service.updatePolicy({ vaultTarget: 'invalid_backend' as any }),
    ).rejects.toThrow(BadRequestException);
  });

  it('routes local_disk via StorageService and rejects unimplemented cloudflare_r2 in M6.9B-1', async () => {
    const cfg = {
      get: jest.fn(() => path.join(os.tmpdir(), 'afterhours-storage-router-test')),
    } as unknown as ConfigService;
    const localDisk = new LocalDiskProvider(cfg);
    const storageConfig = new StorageConfigService();
    const storageService = new StorageService(localDisk, storageConfig);

    expect(storageService.getProvider('local_disk')).toBe(localDisk);
    expect(await storageService.getVaultProvider()).toBe(localDisk);
    expect(await storageService.getHotCacheProvider()).toBe(localDisk);
    expect(() => storageService.getProvider('cloudflare_r2')).toThrow(
      ServiceUnavailableException,
    );
  });

  it('RoomsPlaybackService never silently redirects a cloudflare_r2 MediaAsset to local_disk', async () => {
    const cfg = {
      get: jest.fn(() => path.join(os.tmpdir(), 'afterhours-storage-r2-guard-test')),
    } as unknown as ConfigService;
    const localDisk = new LocalDiskProvider(cfg);
    const storageConfig = new StorageConfigService();
    const storageService = new StorageService(localDisk, storageConfig);

    const r2Track = {
      id: '11111111-1111-4111-8111-111111111111',
      title: 'R2 Track',
      sources: [
        {
          status: TrackSourceStatus.Active,
          sourceType: TrackSourceType.LocalFlac,
          mediaAsset: {
            storageBackend: 'cloudflare_r2',
            storageKey: 'vault/imported/r2_track.flac',
          },
        },
      ],
    };

    const playbackService = new RoomsPlaybackService(
      { findOne: jest.fn() } as any,
      { findOne: jest.fn() } as any,
      { findOne: jest.fn().mockResolvedValue(r2Track) } as any,
      { findOne: jest.fn() } as any,
      {} as any,
      {} as any,
      { getProvider: jest.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      storageService,
    );

    await expect(
      playbackService.resolveTrackAudioSource({ trackId: r2Track.id }),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
