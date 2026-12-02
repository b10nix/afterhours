import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CloudflareR2Provider,
  R2BucketHealthResult,
  R2BucketPurpose,
} from './cloudflare-r2.provider';
import { LocalDiskProvider } from './local-disk.provider';
import { StorageConfigService } from './storage-config.service';
import {
  StorageHealthReport,
  StorageProvider,
  StorageTarget,
} from './storage-provider.interface';

export interface CombinedStorageHealth {
  localDisk: StorageHealthReport;
  r2Vault: R2BucketHealthResult;
  r2HotCache: R2BucketHealthResult;
}

@Injectable()
export class StorageService {
  private readonly r2VaultProvider: CloudflareR2Provider;
  private readonly r2HotCacheProvider: CloudflareR2Provider;

  constructor(
    private readonly localDiskProvider: LocalDiskProvider,
    private readonly storageConfigService: StorageConfigService,
    @Optional() private readonly configService?: ConfigService,
  ) {
    const r2Cfg = this.configService?.get<{
      accessKeyId?: string;
      secretAccessKey?: string;
      endpoint?: string;
      region?: string;
      vaultBucket?: string;
      hotCacheBucket?: string;
      signedUrlTtlSec?: number;
      requestTimeoutMs?: number;
    }>('r2');

    this.r2VaultProvider = new CloudflareR2Provider({
      purpose: 'vault',
      bucket: r2Cfg?.vaultBucket || 'afterhours-vault',
      endpoint: r2Cfg?.endpoint,
      region: r2Cfg?.region || 'auto',
      accessKeyId: r2Cfg?.accessKeyId,
      secretAccessKey: r2Cfg?.secretAccessKey,
      signedUrlTtlSec: r2Cfg?.signedUrlTtlSec,
      requestTimeoutMs: r2Cfg?.requestTimeoutMs,
    });

    this.r2HotCacheProvider = new CloudflareR2Provider({
      purpose: 'hot_cache',
      bucket: r2Cfg?.hotCacheBucket || 'afterhours-hot-cache',
      endpoint: r2Cfg?.endpoint,
      region: r2Cfg?.region || 'auto',
      accessKeyId: r2Cfg?.accessKeyId,
      secretAccessKey: r2Cfg?.secretAccessKey,
      signedUrlTtlSec: r2Cfg?.signedUrlTtlSec,
      requestTimeoutMs: r2Cfg?.requestTimeoutMs,
    });
  }

  public getLocalDiskProvider(): LocalDiskProvider {
    return this.localDiskProvider;
  }

  public getR2VaultProvider(): CloudflareR2Provider {
    return this.r2VaultProvider;
  }

  public getR2HotCacheProvider(): CloudflareR2Provider {
    return this.r2HotCacheProvider;
  }

  public getProvider(
    backend: string = 'local_disk',
    purpose: R2BucketPurpose = 'vault',
  ): StorageProvider {
    const normalized = (backend || 'local_disk') as StorageTarget;
    if (normalized === 'local_disk') {
      return this.localDiskProvider;
    }
    if (normalized === 'cloudflare_r2') {
      const provider =
        purpose === 'hot_cache' ? this.r2HotCacheProvider : this.r2VaultProvider;
      if (!provider.isConfigured()) {
        throw new ServiceUnavailableException(
          `Cloudflare R2 (${purpose}) is selected but not configured.`,
        );
      }
      return provider;
    }

    throw new ServiceUnavailableException(
      `Storage backend "${backend}" is not supported.`,
    );
  }

  public async getVaultProvider(): Promise<StorageProvider> {
    const policy = await this.storageConfigService.getPolicy();
    return this.getProvider(policy.vaultTarget, 'vault');
  }

  public async getHotCacheProvider(): Promise<StorageProvider> {
    const policy = await this.storageConfigService.getPolicy();
    return this.getProvider(policy.hotCacheTarget, 'hot_cache');
  }

  public async getAllStorageHealth(force = false): Promise<CombinedStorageHealth> {
    const [localDisk, r2Vault, r2HotCache] = await Promise.all([
      this.localDiskProvider.healthCheck(),
      this.r2VaultProvider.checkBucketHealth(force),
      this.r2HotCacheProvider.checkBucketHealth(force),
    ]);
    return { localDisk, r2Vault, r2HotCache };
  }
}
