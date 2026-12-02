import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import { promisify } from 'util';
import {
  BackupRetentionTier,
  DatabaseBackup,
  DatabaseBackupStatus,
} from '../../database/entities';
import { StorageService } from '../../storage/storage.service';
import { AdminAuditService } from './admin-audit.service';

const execFileAsync = promisify(execFile);

export interface BackupRetentionPolicy {
  dailyRetainCount: number;
  weeklyRetainCount: number;
  autoDeleteEnabled: boolean; // Must remain false unless explicitly authorized
}

export interface RetentionEvaluationItem {
  id: string;
  backupId: string;
  retentionTier: string;
  createdAt: string;
  decision: 'keep' | 'eligible_for_prune';
  reason: string;
}

export interface RetentionEvaluationReport {
  policy: BackupRetentionPolicy;
  evaluatedAt: string;
  totalBackups: number;
  keepCount: number;
  eligibleCount: number;
  items: RetentionEvaluationItem[];
}

export interface CreateBackupOptions {
  retentionTier?: BackupRetentionTier;
  actorUserId?: string | null;
  skipR2Upload?: boolean;
  localOnlyForVerification?: boolean;
}

export const DEFAULT_RETENTION_POLICY: BackupRetentionPolicy = {
  dailyRetainCount: 7,
  weeklyRetainCount: 4,
  autoDeleteEnabled: false,
};

@Injectable()
export class PostgresBackupService {
  private readonly logger = new Logger(PostgresBackupService.name);
  private readonly backupPrefix = 'backups/postgres';

  constructor(
    @InjectRepository(DatabaseBackup)
    private readonly backupRepo: Repository<DatabaseBackup>,
    private readonly storageService: StorageService,
    private readonly configService: ConfigService,
    @Optional() private readonly auditService?: AdminAuditService,
  ) {}

  private parseSafeDbConnection(): {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
    safeIdentifier: string;
  } {
    const rawUrl =
      this.configService.get<string>('DATABASE_URL') ||
      process.env.DATABASE_URL ||
      '';
    if (!rawUrl) {
      throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ServiceUnavailableException('DATABASE_URL format is invalid.');
    }
    const host = parsed.hostname || 'localhost';
    const port = parsed.port || '5432';
    const user = decodeURIComponent(parsed.username || 'afterhours');
    const password = decodeURIComponent(parsed.password || '');
    const database = (parsed.pathname || '/afterhours_v2').replace(/^\//, '');

    return {
      host,
      port,
      user,
      password,
      database,
      safeIdentifier: `postgres://${host}:${port}/${database}`,
    };
  }

  private getTempDir(): string {
    return (
      this.configService.get<string>('storage.tempDir') ||
      process.env.TEMP_DIR ||
      path.resolve(process.cwd(), 'data/temp')
    );
  }

  private sanitizeError(err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err);
    return msg
      .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
      .replace(/PGPASSWORD=[^\s'"]+/gi, 'PGPASSWORD=[REDACTED]')
      .replace(/(https?:\/\/[^\s'"<>]+?)\?[^\s'"<>]+/gi, '$1?[REDACTED]')
      .slice(0, 500);
  }

  private async computeFileSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  private async computeStreamSha256(
    stream: NodeJS.ReadableStream,
  ): Promise<{ bytesRead: number; sha256: string }> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      let bytesRead = 0;
      stream.on('data', (chunk: Buffer) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytesRead += buf.length;
        hash.update(buf);
      });
      stream.on('end', () => resolve({ bytesRead, sha256: hash.digest('hex') }));
      stream.on('error', reject);
    });
  }

  protected async runPgDump(
    conn: ReturnType<PostgresBackupService['parseSafeDbConnection']>,
    outputFile: string,
  ): Promise<void> {
    await execFileAsync(
      'pg_dump',
      [
        '-Fc',
        '--no-owner',
        '--no-acl',
        '-h',
        conn.host,
        '-p',
        conn.port,
        '-U',
        conn.user,
        '-d',
        conn.database,
        '-f',
        outputFile,
      ],
      {
        env: {
          ...process.env,
          PGPASSWORD: conn.password,
        },
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
  }

  protected async runPgRestoreList(dumpFile: string): Promise<number> {
    const { stdout } = await execFileAsync('pg_restore', ['--list', dumpFile], {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith(';'));
    if (lines.length === 0) {
      throw new Error('pg_restore --list returned 0 archive entries.');
    }
    return lines.length;
  }

  public async listBackups(limit = 50): Promise<DatabaseBackup[]> {
    const take = Math.min(Math.max(1, limit), 100);
    return this.backupRepo.find({
      order: { createdAt: 'DESC' },
      take,
    });
  }

  public async getBackupStatusSummary(): Promise<{
    totalBackups: number;
    verifiedCount: number;
    failedCount: number;
    inProgressCount: number;
    latestVerified: DatabaseBackup | null;
    r2Configured: boolean;
  }> {
    const [all, latestVerified] = await Promise.all([
      this.backupRepo.find({ order: { createdAt: 'DESC' }, take: 50 }),
      this.backupRepo.findOne({
        where: { status: DatabaseBackupStatus.Verified },
        order: { verifiedAt: 'DESC', createdAt: 'DESC' },
      }),
    ]);

    return {
      totalBackups: all.length,
      verifiedCount: all.filter((b) => b.status === DatabaseBackupStatus.Verified).length,
      failedCount: all.filter((b) => b.status === DatabaseBackupStatus.Failed).length,
      inProgressCount: all.filter((b) =>
        [
          DatabaseBackupStatus.Pending,
          DatabaseBackupStatus.Dumping,
          DatabaseBackupStatus.Verifying,
          DatabaseBackupStatus.Uploading,
        ].includes(b.status),
      ).length,
      latestVerified: latestVerified || null,
      r2Configured: this.storageService.getR2VaultProvider().isConfigured(),
    };
  }

  public async createBackup(options: CreateBackupOptions = {}): Promise<DatabaseBackup> {
    const conn = this.parseSafeDbConnection();
    const r2 = this.storageService.getR2VaultProvider();
    if (!options.skipR2Upload && !r2.isConfigured()) {
      throw new ServiceUnavailableException(
        'Cloudflare R2 backup storage is not configured. Refusing silent local fallback.',
      );
    }

    const now = new Date();
    const datePrefix = now.toISOString().slice(0, 10);
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const shortRand = crypto.randomBytes(4).toString('hex');
    const backupId = `pg-${stamp}-${shortRand}`;
    const r2ObjectKey = `${this.backupPrefix}/${datePrefix}/${backupId}.dump`;

    const record = this.backupRepo.create({
      backupId,
      databaseIdentifier: conn.safeIdentifier,
      format: 'custom',
      status: DatabaseBackupStatus.Dumping,
      fileSizeBytes: '0',
      retentionTier: options.retentionTier || BackupRetentionTier.Manual,
      protected: false,
      r2Bucket: options.skipR2Upload ? null : r2.getBucketName(),
      r2ObjectKey: options.skipR2Upload ? null : r2ObjectKey,
    });
    await this.backupRepo.save(record);

    const tempDir = this.getTempDir();
    await fs.promises.mkdir(tempDir, { recursive: true });
    const tempPartPath = path.join(tempDir, `${backupId}.dump.part`);

    try {
      // 1. Run pg_dump -Fc into controlled temp .part file
      await this.runPgDump(conn, tempPartPath);

      const stat = await fs.promises.stat(tempPartPath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error('pg_dump produced an empty backup file.');
      }

      // 2. Verify archive integrity via SHA-256 and pg_restore --list
      record.status = DatabaseBackupStatus.Verifying;
      record.fileSizeBytes = String(stat.size);
      await this.backupRepo.save(record);

      const sha256 = await this.computeFileSha256(tempPartPath);
      const entryCount = await this.runPgRestoreList(tempPartPath);
      record.sha256 = sha256;
      record.pgRestoreVerified = true;
      record.pgRestoreEntryCount = entryCount;

      if (!options.skipR2Upload) {
        // 3. Never overwrite a previously existing verified backup object
        const existingRemote = await r2.headObject(r2ObjectKey);
        if (existingRemote) {
          throw new ConflictException(
            `R2 backup object "${r2ObjectKey}" already exists; refusing overwrite.`,
          );
        }

        record.status = DatabaseBackupStatus.Uploading;
        await this.backupRepo.save(record);

        await r2.writeFromFile(r2ObjectKey, tempPartPath);

        // 4. Verify uploaded object size and streaming SHA-256 on R2
        const remoteHead = await r2.headObject(r2ObjectKey);
        if (!remoteHead || remoteHead.sizeBytes !== stat.size) {
          throw new Error(
            `R2 uploaded size mismatch (expected=${stat.size}, actual=${remoteHead?.sizeBytes ?? 0})`,
          );
        }
        const remoteStream = await r2.readStream(r2ObjectKey);
        const remoteVerify = await this.computeStreamSha256(remoteStream);
        if (remoteVerify.bytesRead !== stat.size || remoteVerify.sha256 !== sha256) {
          throw new Error('R2 uploaded object SHA-256 verification failed.');
        }
      }

      record.status = DatabaseBackupStatus.Verified;
      record.verifiedAt = new Date();
      record.errorMessage = null;
      const saved = await this.backupRepo.save(record);

      await this.auditService
        ?.record({
          actorUserId: options.actorUserId ?? null,
          action: 'admin.backup.create',
          targetType: 'database_backup',
          targetId: saved.backupId,
          metadata: {
            databaseIdentifier: saved.databaseIdentifier,
            sizeBytes: Number(saved.fileSizeBytes),
            pgRestoreEntryCount: saved.pgRestoreEntryCount,
            r2ObjectKey: saved.r2ObjectKey,
            retentionTier: saved.retentionTier,
          },
        })
        .catch(() => {});

      return saved;
    } catch (err: unknown) {
      const safeErr = this.sanitizeError(err);
      record.status = DatabaseBackupStatus.Failed;
      record.errorMessage = safeErr;
      await this.backupRepo.save(record).catch(() => {});
      this.logger.error(`Backup ${backupId} failed: ${safeErr}`);
      throw err instanceof ServiceUnavailableException || err instanceof ConflictException
        ? err
        : new ServiceUnavailableException(`Database backup failed: ${safeErr}`);
    } finally {
      await fs.promises.unlink(tempPartPath).catch(() => {});
    }
  }

  public async verifyBackupById(backupIdOrUuid: string): Promise<{
    backupId: string;
    verified: boolean;
    sizeMatch: boolean;
    sha256Match: boolean;
    pgRestoreVerified: boolean;
    pgRestoreEntryCount: number;
  }> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      backupIdOrUuid,
    );
    const record = await this.backupRepo.findOne({
      where: isUuid ? { id: backupIdOrUuid } : { backupId: backupIdOrUuid },
    });
    if (!record) {
      throw new NotFoundException(`Backup ${backupIdOrUuid} not found`);
    }
    if (!record.r2ObjectKey) {
      throw new BadRequestException('Backup has no R2 object key to verify.');
    }

    const r2 = this.storageService.getR2VaultProvider();
    if (!r2.isConfigured()) {
      throw new ServiceUnavailableException('Cloudflare R2 is not configured.');
    }

    const tempDir = this.getTempDir();
    await fs.promises.mkdir(tempDir, { recursive: true });
    const tempVerifyPath = path.join(
      tempDir,
      `verify-${record.backupId}-${crypto.randomBytes(3).toString('hex')}.dump.part`,
    );

    try {
      const head = await r2.headObject(record.r2ObjectKey);
      if (!head) {
        throw new NotFoundException(`R2 object missing for backup ${record.backupId}`);
      }
      const stream = await r2.readStream(record.r2ObjectKey);
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(tempVerifyPath);
        stream.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        stream.pipe(ws);
      });

      const stat = await fs.promises.stat(tempVerifyPath);
      const gotSha = await this.computeFileSha256(tempVerifyPath);
      const entryCount = await this.runPgRestoreList(tempVerifyPath);

      const expectedSize = Number(record.fileSizeBytes || 0);
      const sizeMatch = expectedSize > 0 ? stat.size === expectedSize : stat.size > 0;
      const sha256Match = record.sha256 ? gotSha === record.sha256 : true;

      if (sizeMatch && sha256Match) {
        record.pgRestoreVerified = true;
        record.pgRestoreEntryCount = entryCount;
        await this.backupRepo.save(record);
      }

      return {
        backupId: record.backupId,
        verified: sizeMatch && sha256Match && entryCount > 0,
        sizeMatch,
        sha256Match,
        pgRestoreVerified: entryCount > 0,
        pgRestoreEntryCount: entryCount,
      };
    } finally {
      await fs.promises.unlink(tempVerifyPath).catch(() => {});
    }
  }

  /**
   * Evaluates backup retention policy safely without deleting any backups.
   * Never marks in-progress backups, protected backups, or the newest verified backup for deletion.
   */
  public async evaluateRetentionPolicy(
    policy: BackupRetentionPolicy = DEFAULT_RETENTION_POLICY,
  ): Promise<RetentionEvaluationReport> {
    const all = await this.backupRepo.find({
      order: { createdAt: 'DESC' },
    });

    const newestVerified = all.find((b) => b.status === DatabaseBackupStatus.Verified);
    let dailyKept = 0;
    let weeklyKept = 0;

    const items: RetentionEvaluationItem[] = all.map((b) => {
      if (
        [
          DatabaseBackupStatus.Pending,
          DatabaseBackupStatus.Dumping,
          DatabaseBackupStatus.Verifying,
          DatabaseBackupStatus.Uploading,
        ].includes(b.status)
      ) {
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'keep',
          reason: `Protected: active status (${b.status})`,
        };
      }

      if (b.protected) {
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'keep',
          reason: 'Protected: explicit protection flag',
        };
      }

      if (newestVerified && b.id === newestVerified.id) {
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'keep',
          reason: 'Protected: newest verified backup',
        };
      }

      if (b.status !== DatabaseBackupStatus.Verified) {
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'keep',
          reason: 'Retained for inspection (unverified/failed)',
        };
      }

      if (b.retentionTier === BackupRetentionTier.Weekly) {
        if (weeklyKept < Math.max(1, policy.weeklyRetainCount)) {
          weeklyKept += 1;
          return {
            id: b.id,
            backupId: b.backupId,
            retentionTier: b.retentionTier,
            createdAt: b.createdAt.toISOString(),
            decision: 'keep',
            reason: `Within weekly retention window (${weeklyKept}/${policy.weeklyRetainCount})`,
          };
        }
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'eligible_for_prune',
          reason: 'Exceeds weekly retention count (requires explicit authorization to delete)',
        };
      }

      if (dailyKept < Math.max(1, policy.dailyRetainCount)) {
        dailyKept += 1;
        return {
          id: b.id,
          backupId: b.backupId,
          retentionTier: b.retentionTier,
          createdAt: b.createdAt.toISOString(),
          decision: 'keep',
          reason: `Within daily/manual retention window (${dailyKept}/${policy.dailyRetainCount})`,
        };
      }

      return {
        id: b.id,
        backupId: b.backupId,
        retentionTier: b.retentionTier,
        createdAt: b.createdAt.toISOString(),
        decision: 'eligible_for_prune',
        reason: 'Exceeds daily retention count (requires explicit authorization to delete)',
      };
    });

    const keepCount = items.filter((i) => i.decision === 'keep').length;
    return {
      policy: {
        ...policy,
        autoDeleteEnabled: false, // Never unattended in local/unapproved state
      },
      evaluatedAt: new Date().toISOString(),
      totalBackups: items.length,
      keepCount,
      eligibleCount: items.length - keepCount,
      items,
    };
  }
}
