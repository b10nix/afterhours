/**
 * Safe yt-dlp Subprocess Runner & Concurrency Coordinator
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Implements:
 * - Safe execFile execution with explicit argument arrays (never shell interpolation)
 * - Concurrency semaphore limiting active extraction processes
 * - PO token sidecar extractor arguments configuration
 * - Controlled multiple-cookie failover with restrictive temporary files
 * - Optional proxy support with credential redaction
 * - Output and error sanitization
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { CookieManagerService } from './cookie-manager.service';
import { PotProviderHealthService } from './pot-provider-health.service';
import {
  classifyYtdlpError,
  isCookieFallbackEligible,
  YtdlpClassifiedError,
  YtdlpErrorCategory,
} from './ytdlp-error.types';

const execFileAsync = promisify(execFile);

export interface YtdlpRunOptions {
  timeoutMs?: number;
  fallbackTimeoutMs?: number;
  maxBufferBytes?: number;
  skipCookies?: boolean;
}

@Injectable()
export class YtdlpRunnerService {
  private readonly logger = new Logger(YtdlpRunnerService.name);
  private readonly ytdlpPath: string;
  private readonly proxy: string;
  private readonly maxConcurrent: number = 4;
  private activeCount: number = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly configService: ConfigService,
    private readonly potProviderHealth: PotProviderHealthService,
    private readonly cookieManager: CookieManagerService,
  ) {
    this.ytdlpPath = this.configService.get<string>('youtube.ytdlpPath', 'yt-dlp');
    this.proxy = this.configService.get<string>('youtube.proxy', '').trim();
  }

  public getYtdlpPath(): string {
    return this.ytdlpPath;
  }

  /**
   * Acquires a concurrency slot before running a subprocess.
   */
  private async acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return;
    }

    return new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.activeCount++;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.activeCount--;
    if (this.queue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.queue.shift();
      if (next) next();
    }
  }

  /**
   * Sanitizes text to remove potential credentials, proxy passwords, or cookie values.
   */
  public sanitize(text: string): string {
    if (!text) return '';
    return text
      .replace(/:\/\/[^:]+:[^@]+@/g, '://***:***@') // Redact user:pass in URLs
      .replace(/--cookies\s+\S+/gi, '--cookies ***')
      .replace(/\/run\/secrets\/\S+/gi, '/run/secrets/***')
      .replace(/ytdlp-cookie-\d+-[a-f0-9]+\.tmp/gi, 'ytdlp-cookie-***.tmp')
      .replace(/cookie[_-]?(?:val|data|str)?=([^\s;&]+)/gi, 'cookie=***')
      .replace(/po_token=([^\s;&]+)/gi, 'po_token=***');
  }

  /**
   * Executes yt-dlp with the given command-line arguments using safe argument arrays.
   * Handles cookies and controlled failover when enabled.
   */
  public async execute(args: string[], options: YtdlpRunOptions = {}): Promise<string> {
    await this.acquireSlot();
    try {
      return await this.executeInternal(args, options);
    } finally {
      this.releaseSlot();
    }
  }

  private async executeInternal(baseArgs: string[], options: YtdlpRunOptions): Promise<string> {
    const timeout = options.timeoutMs || 15000;
    const maxBuffer = options.maxBufferBytes || 10 * 1024 * 1024; // 10MB default buffer

    // Build base options with Node JS runtime
    const commonArgs = [
      '--js-runtimes',
      'node',
      ...baseArgs,
    ];

    // PO Token arguments if enabled
    if (this.potProviderHealth.isPoTokenEnabled()) {
      const potUrl = this.potProviderHealth.getProviderUrl();
      commonArgs.push(
        '--extractor-args',
        `youtubepot-bgutilhttp:base_url=${potUrl}`,
      );
    }

    // Proxy arguments if configured
    if (this.proxy) {
      commonArgs.push('--proxy', this.proxy);
    }

    // 1. Primary extraction: PO Token architecture (unauthenticated)
    try {
      return await this.runSubprocess(commonArgs, timeout, maxBuffer);
    } catch (primaryErr: unknown) {
      const classified =
        primaryErr instanceof YtdlpClassifiedError ? primaryErr : classifyYtdlpError(primaryErr);

      const fallbackEligible =
        !options.skipCookies &&
        this.cookieManager.isEnabled() &&
        isCookieFallbackEligible(classified.category);

      if (!fallbackEligible) {
        throw classified;
      }

      const candidates = this.cookieManager.getEligibleCandidates();
      if (candidates.length === 0) {
        throw classified;
      }

      // 2. Single controlled cookie-assisted fallback attempt (no account rotation)
      const candidate = candidates[0];
      const execution = await this.cookieManager.prepareExecution(candidate);
      const fallbackArgs = [...commonArgs, '--cookies', execution.tempFilePath];
      const fallbackTimeout = Math.min(timeout, options.fallbackTimeoutMs ?? 20000);

      this.logger.log(
        `Primary PO Token extraction hit ${classified.category}; attempting single controlled cookie fallback (${candidate.safeId}).`,
      );

      try {
        const stdout = await this.runSubprocess(fallbackArgs, fallbackTimeout, maxBuffer);
        this.cookieManager.recordSuccess(candidate.safeId);
        return stdout;
      } catch (fallbackErr: unknown) {
        const fallbackClassified =
          fallbackErr instanceof YtdlpClassifiedError
            ? fallbackErr
            : classifyYtdlpError(fallbackErr);

        this.cookieManager.handleExecutionFailure(candidate.safeId, fallbackClassified.category);
        this.logger.warn(
          `Cookie fallback (${candidate.safeId}) failed with ${fallbackClassified.category}.`,
        );
        throw fallbackClassified;
      } finally {
        await execution.cleanup();
      }
    }
  }

  private async runSubprocess(
    args: string[],
    timeoutMs: number,
    maxBufferBytes: number,
  ): Promise<string> {
    try {
      const { stdout, stderr } = await execFileAsync(this.ytdlpPath, args, {
        timeout: timeoutMs,
        maxBuffer: maxBufferBytes,
      });

      return stdout;
    } catch (err: any) {
      const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
      const sanitizedStderr = this.sanitize(stderr);
      const classified = classifyYtdlpError(err, sanitizedStderr);
      throw classified;
    }
  }
}
