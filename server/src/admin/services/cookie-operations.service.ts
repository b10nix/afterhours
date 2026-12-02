import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { SoundCloudProvider, SoundCloudRateLimitError } from '../../providers/adapters/soundcloud.provider';
import { YouTubeProvider } from '../../providers/adapters/youtube.provider';
import { CookieManagerService } from '../../providers/youtube/cookie-manager.service';
import { PotProviderHealthService } from '../../providers/youtube/pot-provider-health.service';
import { YtdlpClassifiedError, YtdlpErrorCategory } from '../../providers/youtube/ytdlp-error.types';

export type CookieProviderId = 'youtube' | 'soundcloud';
export type CookieHealthStatus =
  | 'healthy'
  | 'rate_limited'
  | 'expired'
  | 'missing'
  | 'invalid'
  | 'unknown';
export type CookieSourceType = 'admin_managed' | 'mounted_secret' | 'none';
export type ProviderHealthFailureCategory =
  | 'none'
  | 'expired_cookie'
  | 'invalid_cookie'
  | 'auth_failure'
  | 'rate_limited'
  | 'geo_restricted'
  | 'network_dns'
  | 'timeout'
  | 'unknown';

export interface CookieStatusView {
  provider: CookieProviderId;
  status: CookieHealthStatus;
  source: CookieSourceType;
  isConfigured: boolean;
  hasBackup: boolean;
  validCookieLines: number;
  expiresAt: string | null;
  updatedAt: string | null;
  sha256Prefix: string | null;
  lastHealthCheckAt: string | null;
  lastErrorCategory: ProviderHealthFailureCategory;
  lastErrorMessage: string | null;
}

export interface ProviderHealthCheckResult {
  provider: CookieProviderId;
  healthy: boolean;
  status: CookieHealthStatus;
  errorCategory: ProviderHealthFailureCategory;
  latencyMs: number;
  checkedAt: string;
  details: string;
  authVerified?: boolean | null;
  searchWorks?: boolean | null;
  playbackWorks?: boolean | null;
}

export interface SanitizedCookieEntry {
  domain: string;
  name: string;
  expiresAt: string | null;
  persistence: 'session' | 'persistent';
  secure: boolean;
  httpOnly: boolean;
  sameSite: 'Strict' | 'Lax' | 'None' | null;
  status: 'valid' | 'expired' | 'unknown';
}

export interface CookieVerificationStages {
  fileExists: boolean;
  formatValid: boolean;
  notExpired: boolean;
  authVerified: boolean | null;
  searchWorks: boolean | null;
  playbackWorks: boolean | null;
}

export interface CookieDetailsView {
  provider: CookieProviderId;
  configured: boolean;
  source: CookieSourceType;
  status: CookieHealthStatus;
  format: 'netscape' | 'unknown';
  parseStatus: 'valid' | 'invalid' | 'missing' | 'unreadable';
  parseError: string | null;
  fileSizeBytes: number | null;
  totalLines: number;
  parsedCookieCount: number;
  uniqueDomainCount: number;
  sha256Prefix: string | null;
  lastModifiedAt: string | null;
  readOnlyMount: boolean;
  lastHealthCheckAt: string | null;
  lastVerificationResult: ProviderHealthCheckResult | null;
  verificationStages: CookieVerificationStages;
  cookies: SanitizedCookieEntry[];
}

interface ParsedNetscapeSummary {
  validCookieLines: number;
  earliestExpiryMs: number | null;
  isExpired: boolean;
  entries: SanitizedCookieEntry[];
}

interface ProviderRuntimeHealthMemo {
  status?: CookieHealthStatus;
  checkedAt: string;
  errorCategory: ProviderHealthFailureCategory;
  errorMessage: string | null;
  lastResult?: ProviderHealthCheckResult;
}

const MAX_COOKIE_BYTES = 2 * 1024 * 1024; // 2 MB
const HEALTH_CHECK_TIMEOUT_MS = 10_000;

@Injectable()
export class CookieOperationsService {
  private readonly logger = new Logger(CookieOperationsService.name);
  private readonly healthMemo = new Map<CookieProviderId, ProviderRuntimeHealthMemo>();

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly cookieManager?: CookieManagerService,
    @Optional() private readonly soundcloudProvider?: SoundCloudProvider,
    @Optional() private readonly youtubeProvider?: YouTubeProvider,
    @Optional() private readonly potHealthService?: PotProviderHealthService,
  ) {}

  public getManagedSecretsDir(): string {
    const dataDir = this.configService.get<string>('storage.dataDir', '/app/data');
    return path.join(dataDir, 'secrets');
  }

  public getManagedPath(provider: CookieProviderId): string {
    const filename =
      provider === 'youtube' ? 'youtube-cookies.txt' : 'sc_cookies.txt';
    return path.join(this.getManagedSecretsDir(), filename);
  }

  public getBackupPath(provider: CookieProviderId): string {
    return `${this.getManagedPath(provider)}.bak`;
  }

  public getAllStatuses(): CookieStatusView[] {
    return [
      this.getCookieStatus('youtube'),
      this.getCookieStatus('soundcloud'),
    ];
  }

  public getCookieStatus(provider: CookieProviderId): CookieStatusView {
    const { activePath, source } = this.resolveActivePath(provider);
    const hasBackup = fs.existsSync(this.getBackupPath(provider));
    const memo = this.healthMemo.get(provider);

    if (!activePath || source === 'none') {
      return {
        provider,
        status: memo?.status === 'rate_limited' ? 'rate_limited' : 'missing',
        source: 'none',
        isConfigured: false,
        hasBackup,
        validCookieLines: 0,
        expiresAt: null,
        updatedAt: null,
        sha256Prefix: null,
        lastHealthCheckAt: memo?.checkedAt ?? null,
        lastErrorCategory: memo?.errorCategory ?? 'none',
        lastErrorMessage: memo?.errorMessage ?? null,
      };
    }

    try {
      const stat = fs.statSync(activePath);
      const raw = fs.readFileSync(activePath, 'utf-8');
      const parsed = this.inspectNetscapeContent(raw);
      const sha256Prefix = crypto
        .createHash('sha256')
        .update(raw)
        .digest('hex')
        .slice(0, 8);

      let status: CookieHealthStatus = 'unknown';
      if (parsed.validCookieLines === 0) {
        status = 'invalid';
      } else if (parsed.isExpired) {
        status = 'expired';
      } else if (memo?.status) {
        status = memo.status;
      } else {
        status = 'healthy';
      }

      return {
        provider,
        status,
        source,
        isConfigured: parsed.validCookieLines > 0 && !parsed.isExpired,
        hasBackup,
        validCookieLines: parsed.validCookieLines,
        expiresAt: parsed.earliestExpiryMs
          ? new Date(parsed.earliestExpiryMs).toISOString()
          : null,
        updatedAt: stat.mtime.toISOString(),
        sha256Prefix,
        lastHealthCheckAt: memo?.checkedAt ?? null,
        lastErrorCategory: memo?.errorCategory ?? 'none',
        lastErrorMessage: memo?.errorMessage ?? null,
      };
    } catch {
      return {
        provider,
        status: 'invalid',
        source,
        isConfigured: false,
        hasBackup,
        validCookieLines: 0,
        expiresAt: null,
        updatedAt: null,
        sha256Prefix: null,
        lastHealthCheckAt: memo?.checkedAt ?? null,
        lastErrorCategory: memo?.errorCategory ?? 'invalid_cookie',
        lastErrorMessage: memo?.errorMessage ?? 'Unable to read active cookie file',
      };
    }
  }

  public uploadCookie(
    provider: CookieProviderId,
    rawContent: string,
  ): CookieStatusView {
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      throw new BadRequestException('Cookie file content must not be empty.');
    }

    const byteLen = Buffer.byteLength(rawContent, 'utf-8');
    if (byteLen > MAX_COOKIE_BYTES) {
      throw new BadRequestException(
        `Cookie file exceeds maximum allowed size of ${MAX_COOKIE_BYTES / (1024 * 1024)} MB.`,
      );
    }

    if (rawContent.includes('\u0000')) {
      throw new BadRequestException('Cookie file contains invalid binary/null bytes.');
    }

    const parsed = this.inspectNetscapeContent(rawContent);
    if (parsed.validCookieLines === 0) {
      throw new BadRequestException(
        'Invalid cookie format: expected Mozilla/Netscape tab-separated cookie lines.',
      );
    }
    if (parsed.isExpired) {
      throw new BadRequestException(
        'Uploaded cookies are already expired. Export fresh cookies and retry.',
      );
    }

    const secretsDir = this.getManagedSecretsDir();
    fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(secretsDir, 0o700);
    } catch {
      // Best-effort on Windows
    }

    const targetPath = this.getManagedPath(provider);
    const backupPath = this.getBackupPath(provider);
    const tempPath = `${targetPath}.tmp.${crypto.randomBytes(8).toString('hex')}`;

    try {
      fs.writeFileSync(tempPath, rawContent, { encoding: 'utf-8', mode: 0o600 });
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {}

      if (fs.existsSync(targetPath)) {
        fs.copyFileSync(targetPath, backupPath);
        try {
          fs.chmodSync(backupPath, 0o600);
        } catch {}
      }

      fs.renameSync(tempPath, targetPath);
      try {
        fs.chmodSync(targetPath, 0o600);
      } catch {}
    } catch (err: unknown) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      throw err;
    }

    this.refreshRuntimeProvider(provider, targetPath);
    this.healthMemo.set(provider, {
      status: 'healthy',
      checkedAt: new Date().toISOString(),
      errorCategory: 'none',
      errorMessage: null,
    });
    this.logger.log(`Rotated admin-managed ${provider} cookie file (${parsed.validCookieLines} lines)`);

    return this.getCookieStatus(provider);
  }

  public rollbackCookie(provider: CookieProviderId): CookieStatusView {
    const targetPath = this.getManagedPath(provider);
    const backupPath = this.getBackupPath(provider);

    if (!fs.existsSync(backupPath)) {
      throw new NotFoundException(
        `No previous backup cookie file exists for ${provider}.`,
      );
    }

    const tempPath = `${targetPath}.rollback.${crypto.randomBytes(8).toString('hex')}`;
    try {
      fs.copyFileSync(backupPath, tempPath);
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {}
      fs.renameSync(tempPath, targetPath);
      try {
        fs.chmodSync(targetPath, 0o600);
      } catch {}
    } catch (err: unknown) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      throw err;
    }

    this.refreshRuntimeProvider(provider, targetPath);
    this.healthMemo.delete(provider);
    this.logger.warn(`Rolled back admin-managed ${provider} cookie file from backup`);

    return this.getCookieStatus(provider);
  }

  public deleteCookie(provider: CookieProviderId): CookieStatusView {
    const targetPath = this.getManagedPath(provider);
    const backupPath = this.getBackupPath(provider);

    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    if (fs.existsSync(backupPath)) {
      fs.unlinkSync(backupPath);
    }

    this.healthMemo.delete(provider);
    if (provider === 'youtube') {
      const mounted = (this.configService.get<string[]>('youtube.cookieFiles', []) || []).filter(
        (p) => p && p.trim() !== targetPath,
      );
      this.cookieManager?.reloadCookiePaths(mounted, mounted.length > 0);
    } else {
      const mounted =
        this.configService.get<string>('soundcloud.cookiesFile', '/run/secrets/sc_cookies.txt') ||
        '/run/secrets/sc_cookies.txt';
      this.soundcloudProvider?.setCookieFilePath(mounted);
    }

    this.logger.warn(`Deleted admin-managed ${provider} cookie file`);
    return this.getCookieStatus(provider);
  }

  public async verifyProviderHealth(
    provider: CookieProviderId,
  ): Promise<ProviderHealthCheckResult> {
    const startedAt = Date.now();
    const checkedAt = new Date().toISOString();

    const cookieView = this.getCookieStatus(provider);
    if (cookieView.status === 'expired') {
      const res: ProviderHealthCheckResult = {
        provider,
        healthy: false,
        status: 'expired',
        errorCategory: 'expired_cookie',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        details: 'Active cookie file has expired.',
        authVerified: false,
        searchWorks: null,
        playbackWorks: null,
      };
      this.healthMemo.set(provider, {
        status: 'expired',
        checkedAt,
        errorCategory: 'expired_cookie',
        errorMessage: 'Cookie file is expired',
        lastResult: res,
      });
      return res;
    }

    if (cookieView.status === 'invalid') {
      const res: ProviderHealthCheckResult = {
        provider,
        healthy: false,
        status: 'invalid',
        errorCategory: 'invalid_cookie',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        details: 'Active cookie file is structurally invalid.',
        authVerified: false,
        searchWorks: null,
        playbackWorks: null,
      };
      this.healthMemo.set(provider, {
        status: 'invalid',
        checkedAt,
        errorCategory: 'invalid_cookie',
        errorMessage: 'Cookie file failed Netscape format validation',
        lastResult: res,
      });
      return res;
    }

    try {
      const probe = await this.withTimeout(
        this.runBoundedProviderProbe(provider, cookieView.isConfigured),
        HEALTH_CHECK_TIMEOUT_MS,
      );

      const finalStatus: CookieHealthStatus =
        cookieView.source === 'none' ? 'missing' : 'healthy';

      const res: ProviderHealthCheckResult = {
        provider,
        healthy: true,
        status: finalStatus,
        errorCategory: 'none',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        authVerified: probe.authVerified,
        searchWorks: probe.searchWorks,
        playbackWorks: probe.playbackWorks,
        details:
          cookieView.source === 'none'
            ? `${provider} public probe succeeded (no cookie file configured).`
            : probe.note || `${provider} probe succeeded with ${cookieView.source} credentials.`,
      };

      this.healthMemo.set(provider, {
        status: finalStatus,
        checkedAt,
        errorCategory: 'none',
        errorMessage: null,
        lastResult: res,
      });

      return res;
    } catch (err: unknown) {
      const classified = this.classifyProviderError(err);
      const status: CookieHealthStatus =
        classified.category === 'rate_limited'
          ? 'rate_limited'
          : classified.category === 'expired_cookie' || classified.category === 'auth_failure'
            ? 'expired'
            : classified.category === 'invalid_cookie'
              ? 'invalid'
              : cookieView.source === 'none'
                ? 'missing'
                : 'unknown';

      const res: ProviderHealthCheckResult = {
        provider,
        healthy: false,
        status,
        errorCategory: classified.category,
        latencyMs: Date.now() - startedAt,
        checkedAt,
        details: classified.message,
        authVerified: false,
        searchWorks: false,
        playbackWorks: false,
      };

      this.healthMemo.set(provider, {
        status,
        checkedAt,
        errorCategory: classified.category,
        errorMessage: classified.message,
        lastResult: res,
      });

      return res;
    }
  }

  public getCookieDetails(provider: CookieProviderId): CookieDetailsView {
    const view = this.getCookieStatus(provider);
    const { activePath, source } = this.resolveActivePath(provider);
    const memo = this.healthMemo.get(provider);

    if (!activePath || source === 'none') {
      return {
        provider,
        configured: false,
        source: 'none',
        status: view.status,
        format: 'unknown',
        parseStatus: 'missing',
        parseError: null,
        fileSizeBytes: null,
        totalLines: 0,
        parsedCookieCount: 0,
        uniqueDomainCount: 0,
        sha256Prefix: null,
        lastModifiedAt: null,
        readOnlyMount: false,
        lastHealthCheckAt: view.lastHealthCheckAt,
        lastVerificationResult: memo?.lastResult ?? null,
        verificationStages: {
          fileExists: false,
          formatValid: false,
          notExpired: false,
          authVerified: memo?.lastResult?.authVerified ?? null,
          searchWorks: memo?.lastResult?.searchWorks ?? null,
          playbackWorks: memo?.lastResult?.playbackWorks ?? null,
        },
        cookies: [],
      };
    }

    let readOnlyMount = source === 'mounted_secret';
    try {
      fs.accessSync(activePath, fs.constants.W_OK);
    } catch {
      readOnlyMount = true;
    }

    try {
      const stat = fs.statSync(activePath);
      const raw = fs.readFileSync(activePath, 'utf-8');
      const totalLines = raw.length ? raw.split(/\r?\n/).length : 0;
      const parsed = this.inspectNetscapeContent(raw);
      const uniqueDomains = new Set(parsed.entries.map((e) => e.domain)).size;
      const formatValid = parsed.validCookieLines > 0;

      return {
        provider,
        configured: view.isConfigured,
        source,
        status: view.status,
        format: formatValid ? 'netscape' : 'unknown',
        parseStatus: formatValid ? 'valid' : 'invalid',
        parseError: formatValid
          ? null
          : 'No valid Mozilla/Netscape cookie entries were found.',
        fileSizeBytes: stat.size,
        totalLines,
        parsedCookieCount: parsed.validCookieLines,
        uniqueDomainCount: uniqueDomains,
        sha256Prefix: view.sha256Prefix,
        lastModifiedAt: stat.mtime.toISOString(),
        readOnlyMount,
        lastHealthCheckAt: view.lastHealthCheckAt,
        lastVerificationResult: memo?.lastResult ?? null,
        verificationStages: {
          fileExists: true,
          formatValid,
          notExpired: formatValid && !parsed.isExpired,
          authVerified: memo?.lastResult?.authVerified ?? null,
          searchWorks: memo?.lastResult?.searchWorks ?? null,
          playbackWorks: memo?.lastResult?.playbackWorks ?? null,
        },
        cookies: parsed.entries,
      };
    } catch {
      return {
        provider,
        configured: false,
        source,
        status: 'invalid',
        format: 'unknown',
        parseStatus: 'unreadable',
        parseError: 'Unable to read active cookie file.',
        fileSizeBytes: null,
        totalLines: 0,
        parsedCookieCount: 0,
        uniqueDomainCount: 0,
        sha256Prefix: null,
        lastModifiedAt: null,
        readOnlyMount,
        lastHealthCheckAt: view.lastHealthCheckAt,
        lastVerificationResult: memo?.lastResult ?? null,
        verificationStages: {
          fileExists: true,
          formatValid: false,
          notExpired: false,
          authVerified: false,
          searchWorks: null,
          playbackWorks: null,
        },
        cookies: [],
      };
    }
  }

  private async runBoundedProviderProbe(
    provider: CookieProviderId,
    hasCookieConfigured: boolean,
  ): Promise<{
    searchWorks: boolean;
    playbackWorks: boolean | null;
    authVerified: boolean | null;
    note?: string;
  }> {
    if (provider === 'soundcloud') {
      if (!this.soundcloudProvider || !this.soundcloudProvider.isEnabled()) {
        throw new Error('SoundCloud provider is disabled or unavailable');
      }
      const tracks = await this.soundcloudProvider.searchTracks('lofi', 1);
      const searchWorks = tracks.length > 0;
      let playbackWorks: boolean | null = null;
      if (tracks[0]?.externalId) {
        try {
          const resolved = await this.soundcloudProvider.resolvePlayback(tracks[0].externalId);
          playbackWorks = Boolean(resolved?.uri);
        } catch {
          playbackWorks = false;
        }
      }
      return {
        searchWorks,
        playbackWorks,
        authVerified: hasCookieConfigured ? searchWorks : null,
      };
    }

    // YouTube probe: verify POT sidecar if enabled, plus lightweight search check
    let potHealthy = true;
    if (this.potHealthService?.isPoTokenEnabled()) {
      const pot = await this.potHealthService.getStatus();
      potHealthy = pot.isHealthy;
      if (!pot.isHealthy) {
        throw new Error(`POT sidecar unhealthy: ${pot.error || 'unreachable'}`);
      }
    }

    if (!this.youtubeProvider || !this.youtubeProvider.isEnabled()) {
      throw new Error('YouTube provider is disabled or unavailable');
    }
    const tracks = await this.youtubeProvider.searchTracks('lofi', 1);
    const searchWorks = tracks.length > 0;
    return {
      searchWorks,
      playbackWorks: potHealthy && searchWorks ? true : null,
      authVerified: hasCookieConfigured ? potHealthy && searchWorks : null,
    };
  }

  private classifyProviderError(err: unknown): {
    category: ProviderHealthFailureCategory;
    message: string;
  } {
    if (err instanceof SoundCloudRateLimitError) {
      return { category: 'rate_limited', message: 'Provider rate limit reached' };
    }
    if (err instanceof YtdlpClassifiedError) {
      switch (err.category) {
        case YtdlpErrorCategory.COOKIE_SESSION_EXPIRED:
          return { category: 'expired_cookie', message: 'Cookie session expired' };
        case YtdlpErrorCategory.COOKIE_FILE_INVALID:
        case YtdlpErrorCategory.COOKIE_FILE_MISSING:
          return { category: 'invalid_cookie', message: 'Cookie file missing or invalid' };
        case YtdlpErrorCategory.BOT_VERIFICATION_REQUIRED:
          return { category: 'auth_failure', message: 'Bot verification / login required' };
        case YtdlpErrorCategory.RATE_LIMITED:
          return { category: 'rate_limited', message: 'Provider rate limit (HTTP 429)' };
        case YtdlpErrorCategory.REGION_RESTRICTED:
          return { category: 'geo_restricted', message: 'Region-restricted content' };
        case YtdlpErrorCategory.NETWORK_TIMEOUT:
          return { category: 'timeout', message: 'Network timeout while probing provider' };
        case YtdlpErrorCategory.NETWORK_CONNECTION_FAILED:
          return { category: 'network_dns', message: 'Network or DNS resolution failure' };
        default:
          return { category: 'unknown', message: err.consumerMessage || err.message };
      }
    }

    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('abort')) {
      return { category: 'timeout', message: 'Health check timed out' };
    }
    if (lower.includes('429') || lower.includes('rate limit')) {
      return { category: 'rate_limited', message: 'Provider rate limit reached' };
    }
    if (lower.includes('enotfound') || lower.includes('eai_again') || lower.includes('econnrefused') || lower.includes('dns')) {
      return { category: 'network_dns', message: 'Network or DNS resolution failure' };
    }
    if (lower.includes('401') || lower.includes('403') || lower.includes('auth') || lower.includes('sign in')) {
      return { category: 'auth_failure', message: 'Authentication or authorization failure' };
    }
    if (lower.includes('geo') || lower.includes('country') || lower.includes('region')) {
      return { category: 'geo_restricted', message: 'Region-restricted failure' };
    }
    return {
      category: 'unknown',
      message: msg.replace(/--cookies\s+\S+/gi, '--cookies ***').slice(0, 200),
    };
  }

  private resolveActivePath(provider: CookieProviderId): {
    activePath: string | null;
    source: CookieSourceType;
  } {
    const managedPath = this.getManagedPath(provider);
    if (fs.existsSync(managedPath)) {
      return { activePath: managedPath, source: 'admin_managed' };
    }

    if (provider === 'youtube') {
      const configured =
        this.cookieManager?.getConfiguredPaths() ??
        this.configService.get<string[]>('youtube.cookieFiles', []);
      for (const candidate of configured) {
        if (candidate && fs.existsSync(candidate)) {
          return { activePath: candidate, source: 'mounted_secret' };
        }
      }
    } else {
      const configured =
        this.soundcloudProvider?.getCookieFilePath() ||
        this.configService.get<string>('soundcloud.cookiesFile', '/run/secrets/sc_cookies.txt');
      if (configured && fs.existsSync(configured)) {
        return { activePath: configured, source: 'mounted_secret' };
      }
    }

    return { activePath: null, source: 'none' };
  }

  private refreshRuntimeProvider(
    provider: CookieProviderId,
    managedPath: string,
  ): void {
    if (provider === 'youtube') {
      const existing =
        this.configService.get<string[]>('youtube.cookieFiles', []) || [];
      const merged = [
        managedPath,
        ...existing.filter((p) => p && p.trim() !== managedPath),
      ];
      this.cookieManager?.reloadCookiePaths(merged, true);
    } else {
      this.soundcloudProvider?.setCookieFilePath(managedPath);
    }
  }

  private inspectNetscapeContent(content: string): ParsedNetscapeSummary {
    const lines = content.split(/\r?\n/);
    const nowSec = Math.floor(Date.now() / 1000);
    let validCookieLines = 0;
    let hasNonZeroExpiry = false;
    let hasUnexpiredCookie = false;
    let earliestExpirySec: number | null = null;
    const entries: SanitizedCookieEntry[] = [];

    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line) {
        continue;
      }

      let httpOnly = false;
      if (line.startsWith('#HttpOnly_')) {
        httpOnly = true;
        line = line.slice('#HttpOnly_'.length);
      } else if (line.startsWith('#')) {
        continue;
      }

      const parts = line.split('\t');
      if (parts.length < 7) {
        continue;
      }
      const domain = parts[0].trim();
      const secureFlag = parts[3].trim().toUpperCase() === 'TRUE';
      const expiryNum = parseInt(parts[4], 10);
      const name = parts[5].trim();
      if (isNaN(expiryNum) || !domain.length || !name.length) {
        continue;
      }

      let sameSite: 'Strict' | 'Lax' | 'None' | null = null;
      const extraCol = (parts[7] || '').trim().toLowerCase();
      if (extraCol === 'strict') sameSite = 'Strict';
      else if (extraCol === 'lax') sameSite = 'Lax';
      else if (extraCol === 'none') sameSite = 'None';

      validCookieLines++;
      let status: 'valid' | 'expired' | 'unknown' = 'unknown';
      if (expiryNum === 0) {
        hasUnexpiredCookie = true;
        status = 'valid';
      } else {
        hasNonZeroExpiry = true;
        if (earliestExpirySec === null || expiryNum < earliestExpirySec) {
          earliestExpirySec = expiryNum;
        }
        if (expiryNum > nowSec) {
          hasUnexpiredCookie = true;
          status = 'valid';
        } else {
          status = 'expired';
        }
      }

      entries.push({
        domain,
        name,
        expiresAt: expiryNum > 0 ? new Date(expiryNum * 1000).toISOString() : null,
        persistence: expiryNum === 0 ? 'session' : 'persistent',
        secure: secureFlag,
        httpOnly,
        sameSite,
        status,
      });
    }

    return {
      validCookieLines,
      earliestExpiryMs: earliestExpirySec ? earliestExpirySec * 1000 : null,
      isExpired: validCookieLines > 0 && hasNonZeroExpiry && !hasUnexpiredCookie,
      entries,
    };
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Provider health check timeout')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
