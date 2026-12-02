import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import * as fs from 'fs';
import { R2BucketHealthResult } from '../storage/cloudflare-r2.provider';
import { StorageService } from '../storage/storage.service';

export interface StorageHealthInfo {
  accessible: boolean;
  freeBytes?: number;
  totalBytes?: number;
  freeGb?: number;
  totalGb?: number;
}

export interface HealthCheckResponse {
  status: 'ok' | 'degraded' | 'error';
  version: string;
  environment: string;
  uptime_seconds: number;
  timestamp: string;
  checks: {
    database: {
      status: 'connected' | 'disconnected';
      latency_ms?: number;
    };
    storage: {
      dataRoot: StorageHealthInfo;
      cacheDir: { accessible: boolean };
      flacDir: { accessible: boolean };
      r2Vault?: R2BucketHealthResult;
      r2HotCache?: R2BucketHealthResult;
    };
  };
}

@Injectable()
export class HealthService {
  private readonly startTime = Date.now();

  constructor(
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  public getUptimeSeconds(): number {
    return Math.floor((Date.now() - this.startTime) / 1000);
  }

  public async checkLiveness(): Promise<{ status: 'ok'; uptime_seconds: number; timestamp: string }> {
    return {
      status: 'ok',
      uptime_seconds: this.getUptimeSeconds(),
      timestamp: new Date().toISOString(),
    };
  }

  public async checkReadiness(): Promise<{ isReady: boolean; details: Record<string, unknown> }> {
    const dbCheck = await this.checkDatabase();
    const storageCheck = await this.checkStorage();

    const isReady = dbCheck.status === 'connected' && storageCheck.dataRoot.accessible;

    return {
      isReady,
      details: {
        database: dbCheck,
        storage: {
          dataRootAccessible: storageCheck.dataRoot.accessible,
          cacheAccessible: storageCheck.cacheDir.accessible,
          flacAccessible: storageCheck.flacDir.accessible,
        },
      },
    };
  }

  public async getFullHealth(): Promise<HealthCheckResponse> {
    const dbCheck = await this.checkDatabase();
    const storageCheck = await this.checkStorage();

    let overallStatus: 'ok' | 'degraded' | 'error' = 'ok';
    if (dbCheck.status !== 'connected') {
      overallStatus = 'error';
    } else if (!storageCheck.dataRoot.accessible || !storageCheck.cacheDir.accessible || !storageCheck.flacDir.accessible) {
      overallStatus = 'degraded';
    }

    return {
      status: overallStatus,
      version: '2.0.0',
      environment: this.configService.get<string>('env', 'development'),
      uptime_seconds: this.getUptimeSeconds(),
      timestamp: new Date().toISOString(),
      checks: {
        database: dbCheck,
        storage: storageCheck,
      },
    };
  }

  public async checkDatabase(): Promise<{ status: 'connected' | 'disconnected'; latency_ms?: number }> {
    if (!this.dataSource || !this.dataSource.isInitialized) {
      return { status: 'disconnected' };
    }

    const start = Date.now();
    try {
      await this.dataSource.query('SELECT 1');
      return {
        status: 'connected',
        latency_ms: Date.now() - start,
      };
    } catch {
      return { status: 'disconnected' };
    }
  }

  public async checkStorage(): Promise<{
    dataRoot: StorageHealthInfo;
    cacheDir: { accessible: boolean };
    flacDir: { accessible: boolean };
    r2Vault?: R2BucketHealthResult;
    r2HotCache?: R2BucketHealthResult;
  }> {
    const dataDir = this.configService.get<string>('storage.dataDir', './data');
    const cacheDir = this.configService.get<string>('storage.cacheDir', './data/hot-cache');
    const flacDir = this.configService.get<string>('storage.flacDir', './data/flac');

    const dataRootInfo: StorageHealthInfo = { accessible: false };

    if (this.storageService) {
      const report = await this.storageService.getLocalDiskProvider().healthCheck();
      dataRootInfo.accessible = report.accessible;
      if (report.freeBytes !== undefined) dataRootInfo.freeBytes = report.freeBytes;
      if (report.totalBytes !== undefined) dataRootInfo.totalBytes = report.totalBytes;
      if (report.freeBytes !== undefined) {
        dataRootInfo.freeGb = Math.round((report.freeBytes / (1024 * 1024 * 1024)) * 10) / 10;
      }
      if (report.totalBytes !== undefined) {
        dataRootInfo.totalGb = Math.round((report.totalBytes / (1024 * 1024 * 1024)) * 10) / 10;
      }
    } else {
      try {
        // Ensure directory exists or create safely
        if (!fs.existsSync(dataDir)) {
          fs.mkdirSync(dataDir, { recursive: true });
        }

        await fs.promises.access(dataDir, fs.constants.R_OK | fs.constants.W_OK);
        dataRootInfo.accessible = true;

        // Check filesystem stats if statfs is available in this Node runtime
        if (typeof fs.promises.statfs === 'function') {
          const stats = await fs.promises.statfs(dataDir);
          const freeBytes = Number(stats.bavail) * Number(stats.bsize);
          const totalBytes = Number(stats.blocks) * Number(stats.bsize);
          dataRootInfo.freeBytes = freeBytes;
          dataRootInfo.totalBytes = totalBytes;
          dataRootInfo.freeGb = Math.round((freeBytes / (1024 * 1024 * 1024)) * 10) / 10;
          dataRootInfo.totalGb = Math.round((totalBytes / (1024 * 1024 * 1024)) * 10) / 10;
        }
      } catch {
        dataRootInfo.accessible = false;
      }
    }

    const checkDirAccess = async (dir: string): Promise<boolean> => {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        await fs.promises.access(dir, fs.constants.R_OK | fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    };

    const [r2Vault, r2HotCache] = this.storageService
      ? await Promise.all([
          this.storageService.getR2VaultProvider().checkBucketHealth(),
          this.storageService.getR2HotCacheProvider().checkBucketHealth(),
        ])
      : [undefined, undefined];

    return {
      dataRoot: dataRootInfo,
      cacheDir: { accessible: await checkDirAccess(cacheDir) },
      flacDir: { accessible: await checkDirAccess(flacDir) },
      ...(r2Vault ? { r2Vault } : {}),
      ...(r2HotCache ? { r2HotCache } : {}),
    };
  }
}
