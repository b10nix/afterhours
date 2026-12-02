/**
 * Multiple Cookie Files Management & Controlled Failover Engine
 * Milestone 6.3 — YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 *
 * Enforces strict security:
 * - Never logs or exposes raw cookie values or session tokens.
 * - Identifies credential files using safe internal IDs (e.g., "cookie-01").
 * - Validates Mozilla/Netscape format before usage.
 * - Creates an isolated, restrictive temporary copy (0600) per extraction attempt.
 * - Cleans up temporary copies securely on success, failure, timeout, and cancellation.
 * - Permits failover ONLY on verified session expiration or structural file failure.
 * - STRICTLY PROHIBITS failover on age gates, region restrictions, bot challenges, or rate limits.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  isCookieFailoverPermitted,
  YtdlpErrorCategory,
} from './ytdlp-error.types';

export interface CookieCandidate {
  safeId: string; // e.g. "cookie-01"
  originalPath: string;
  isValid: boolean;
  failureCount: number;
  cooldownUntil: number;
  lastUsedAt: number;
}

export interface PreparedCookieExecution {
  safeId: string;
  tempFilePath: string;
  cleanup: () => Promise<void>;
}

const COOLDOWN_DURATION_MS = 5 * 60 * 1000; // 5-minute cooldown for failing credential files

@Injectable()
export class CookieManagerService {
  private readonly logger = new Logger(CookieManagerService.name);
  private readonly isCookiesEnabled: boolean;
  private readonly isFailoverEnabled: boolean;
  private readonly maxAttempts: number;
  private readonly candidates: CookieCandidate[] = [];

  constructor(private readonly configService: ConfigService) {
    this.isCookiesEnabled = this.configService.get<boolean>('youtube.cookiesEnabled', false);
    this.isFailoverEnabled = this.configService.get<boolean>('youtube.cookieFailoverEnabled', true);
    this.maxAttempts = this.configService.get<number>('youtube.cookieMaxAttempts', 2);

    const dataDir = this.configService.get<string>('storage.dataDir', '/app/data');
    const managedPath = path.join(dataDir, 'secrets', 'youtube-cookies.txt');
    const configuredFiles = this.configService.get<string[]>('youtube.cookieFiles', []);
    const mergedFiles = fs.existsSync(managedPath)
      ? [managedPath, ...configuredFiles.filter((p) => p.trim() !== managedPath)]
      : configuredFiles;
    this.initializeCandidates(mergedFiles);
  }

  public reloadCookiePaths(filePaths: string[], forceEnable = true): void {
    this.candidates.length = 0;
    if (forceEnable && filePaths.length > 0) {
      (this as unknown as { isCookiesEnabled: boolean }).isCookiesEnabled = true;
    }
    this.initializeCandidates(filePaths);
  }

  public getConfiguredPaths(): string[] {
    return this.candidates.map((c) => c.originalPath);
  }

  private initializeCandidates(filePaths: string[]): void {
    if (!this.isCookiesEnabled || !filePaths || filePaths.length === 0) {
      return;
    }

    filePaths.forEach((filePath, index) => {
      const safeId = `cookie-${String(index + 1).padStart(2, '0')}`;
      const trimmed = filePath.trim();
      if (!trimmed) return;

      const isValid = this.validateNetscapeFormat(trimmed);
      this.candidates.push({
        safeId,
        originalPath: trimmed,
        isValid,
        failureCount: 0,
        cooldownUntil: 0,
        lastUsedAt: 0,
      });

      if (isValid) {
        this.logger.log(`Configured authorized cookie credential: ${safeId}`);
      } else {
        this.logger.warn(`Configured cookie credential ${safeId} is missing or structurally invalid. Skipping.`);
      }
    });
  }

  /**
   * Validates whether a file exists and adheres to the Mozilla/Netscape cookie format.
   * Does NOT log or leak cookie contents.
   */
  public validateNetscapeFormat(filePath: string): boolean {
    try {
      if (!fs.existsSync(filePath)) {
        return false;
      }

      fs.accessSync(filePath, fs.constants.R_OK);

      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0 || stat.size > 10 * 1024 * 1024) {
        return false;
      }

      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split(/\r?\n/);

      const nowSec = Math.floor(Date.now() / 1000);
      let validCookieLineCount = 0;
      let hasNonZeroExpiry = false;
      let hasUnexpiredCookie = false;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) {
          continue; // comments and empty lines are permitted
        }

        const parts = line.split('\t');
        if (parts.length >= 7) {
          // Field 0: domain, 1: flag, 2: path, 3: secure, 4: expiry, 5: name, 6: value
          const expiryNum = parseInt(parts[4], 10);
          if (!isNaN(expiryNum) && parts[0].length > 0 && parts[5].length > 0) {
            validCookieLineCount++;
            if (expiryNum === 0) {
              hasUnexpiredCookie = true;
            } else {
              hasNonZeroExpiry = true;
              if (expiryNum > nowSec) {
                hasUnexpiredCookie = true;
              }
            }
          }
        }
      }

      if (validCookieLineCount === 0) {
        return false;
      }

      if (hasNonZeroExpiry && !hasUnexpiredCookie) {
        return false;
      }

      return true;
    } catch {
      return false;
    }
  }

  public isEnabled(): boolean {
    return this.isCookiesEnabled && this.candidates.some((c) => c.isValid);
  }

  public getMaxAttempts(): number {
    return Math.max(1, this.maxAttempts);
  }

  /**
   * Gets available valid cookie candidates, ordered by least recent use and not currently on cooldown.
   */
  public getEligibleCandidates(): CookieCandidate[] {
    if (!this.isEnabled()) return [];

    const now = Date.now();
    return this.candidates.filter((c) => c.isValid && now >= c.cooldownUntil);
  }

  /**
   * Prepares a unique, secure temporary copy with mode 0600 for an extraction attempt.
   * Returns safeId, tempFilePath, and a secure cleanup callback.
   */
  public async prepareExecution(candidate: CookieCandidate): Promise<PreparedCookieExecution> {
    const tempDir = this.configService.get<string>('storage.tempDir', os.tmpdir());
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const uniqueId = crypto.randomBytes(12).toString('hex');
    const tempFilePath = path.join(tempDir, `ytdlp-${candidate.safeId}-${uniqueId}.tmp`);

    // Copy original file to temp file
    fs.copyFileSync(candidate.originalPath, tempFilePath);

    // Apply restrictive permissions (read/write by owner only)
    try {
      fs.chmodSync(tempFilePath, 0o600);
    } catch {
      // Best-effort on non-POSIX filesystems (Windows)
    }

    candidate.lastUsedAt = Date.now();

    const cleanup = async () => {
      try {
        if (fs.existsSync(tempFilePath)) {
          fs.unlinkSync(tempFilePath);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to remove temporary cookie copy: ${msg}`);
      }
    };

    return {
      safeId: candidate.safeId,
      tempFilePath,
      cleanup,
    };
  }

  /**
   * Records execution outcome for a candidate credential.
   * Returns true if failover to another candidate is permitted.
   */
  public handleExecutionFailure(safeId: string, category: YtdlpErrorCategory): boolean {
    const candidate = this.candidates.find((c) => c.safeId === safeId);
    if (!candidate) return false;

    candidate.failureCount++;

    if (category === YtdlpErrorCategory.COOKIE_SESSION_EXPIRED) {
      candidate.cooldownUntil = Date.now() + COOLDOWN_DURATION_MS;
      this.logger.warn(
        `Credential ${safeId} session expired. Placed on ${COOLDOWN_DURATION_MS / 1000}s cooldown.`,
      );
    } else if (category === YtdlpErrorCategory.COOKIE_FILE_INVALID || category === YtdlpErrorCategory.COOKIE_FILE_MISSING) {
      candidate.isValid = false;
      this.logger.warn(`Credential ${safeId} marked invalid.`);
    }

    // Check if failover is permitted by policy
    if (!this.isFailoverEnabled) {
      return false;
    }

    return isCookieFailoverPermitted(category);
  }

  public recordSuccess(safeId: string): void {
    const candidate = this.candidates.find((c) => c.safeId === safeId);
    if (candidate) {
      candidate.failureCount = 0;
      candidate.cooldownUntil = 0;
    }
  }
}
