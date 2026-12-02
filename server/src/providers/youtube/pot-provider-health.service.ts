/**
 * bgutil Proof-of-Origin (PO) Token Provider Health Service
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Monitors health and readiness of the internal bgutil PO token sidecar service.
 * Handles sidecar downtime gracefully with bounded retries and timeouts.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface PotProviderStatus {
  isEnabled: boolean;
  isHealthy: boolean;
  providerUrl: string;
  version?: string;
  serverUptime?: number;
  lastCheckedAt: number;
  error?: string;
}

@Injectable()
export class PotProviderHealthService {
  private readonly logger = new Logger(PotProviderHealthService.name);
  private readonly isEnabled: boolean;
  private readonly providerUrl: string;
  private lastStatus: PotProviderStatus;
  private checkPromise: Promise<PotProviderStatus> | null = null;

  constructor(private readonly configService: ConfigService) {
    this.isEnabled = this.configService.get<boolean>('youtube.poTokenEnabled', true);
    this.providerUrl = this.configService.get<string>(
      'youtube.potProviderUrl',
      'http://localhost:4416',
    );

    this.lastStatus = {
      isEnabled: this.isEnabled,
      isHealthy: false,
      providerUrl: this.providerUrl,
      lastCheckedAt: 0,
    };
  }

  public getProviderUrl(): string {
    return this.providerUrl;
  }

  public isPoTokenEnabled(): boolean {
    return this.isEnabled;
  }

  /**
   * Probes the bgutil PO token provider /ping endpoint.
   * Caches result for 30 seconds to avoid unnecessary HTTP polling.
   */
  public async getStatus(): Promise<PotProviderStatus> {
    if (!this.isEnabled) {
      return {
        isEnabled: false,
        isHealthy: false,
        providerUrl: this.providerUrl,
        lastCheckedAt: Date.now(),
      };
    }

    const now = Date.now();
    if (this.lastStatus.lastCheckedAt && now - this.lastStatus.lastCheckedAt < 30000) {
      return this.lastStatus;
    }

    if (this.checkPromise) {
      return this.checkPromise;
    }

    this.checkPromise = this.probeProvider();
    try {
      this.lastStatus = await this.checkPromise;
      return this.lastStatus;
    } finally {
      this.checkPromise = null;
    }
  }

  private async probeProvider(): Promise<PotProviderStatus> {
    const pingUrl = `${this.providerUrl.replace(/\/+$/, '')}/ping`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);

    try {
      const response = await fetch(pingUrl, {
        method: 'GET',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const data = (await response.json()) as {
        server_uptime?: number;
        version?: string;
      };

      return {
        isEnabled: true,
        isHealthy: true,
        providerUrl: this.providerUrl,
        version: data.version || 'unknown',
        serverUptime: data.server_uptime,
        lastCheckedAt: Date.now(),
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(`PO Token provider probe failed at ${pingUrl}: ${msg}`);

      return {
        isEnabled: true,
        isHealthy: false,
        providerUrl: this.providerUrl,
        lastCheckedAt: Date.now(),
        error: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
