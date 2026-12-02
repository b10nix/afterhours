import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import {
  BackupRetentionTier,
  DatabaseBackup,
  DatabaseBackupStatus,
} from '../../database/entities';
import { PostgresBackupService } from './postgres-backup.service';

class TestablePostgresBackupService extends PostgresBackupService {
  public dumpPayload = Buffer.from('PGDMP-TEST-CUSTOM-BACKUP');
  public restoreEntryCount = 42;
  public dumpShouldFail = false;

  protected override async runPgDump(
    _conn: any,
    outputFile: string,
  ): Promise<void> {
    if (this.dumpShouldFail) {
      throw new Error(
        'pg_dump failed for postgres://afterhours:supersecret@db:5432/afterhours_v2',
      );
    }
    await fs.promises.writeFile(outputFile, this.dumpPayload);
  }

  protected override async runPgRestoreList(_dumpFile: string): Promise<number> {
    return this.restoreEntryCount;
  }
}

describe('PostgresBackupService (M7.1–M7.4)', () => {
  const tempRoot = path.join(__dirname, '__tmp_backup_test__');

  beforeEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
    await fs.promises.mkdir(tempRoot, { recursive: true });
  });

  afterAll(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  function createService(r2Configured = true) {
    const records: DatabaseBackup[] = [];
    const backupRepo: any = {
      create: jest.fn((x: any) => ({
        id: `uuid-${records.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        pgRestoreVerified: false,
        protected: false,
        ...x,
      })),
      save: jest.fn(async (entity: DatabaseBackup) => {
        const idx = records.findIndex((r) => r.backupId === entity.backupId);
        if (idx >= 0) records[idx] = { ...entity };
        else records.push({ ...entity });
        return entity;
      }),
      find: jest.fn(async () => [...records]),
      findOne: jest.fn(async ({ where }: any) => {
        if (where?.backupId) return records.find((r) => r.backupId === where.backupId) || null;
        if (where?.id) return records.find((r) => r.id === where.id) || null;
        if (where?.status) return records.find((r) => r.status === where.status) || null;
        return null;
      }),
    };

    const r2Objects = new Map<string, Buffer>();
    const r2Provider: any = {
      isConfigured: () => r2Configured,
      getBucketName: () => 'afterhours-vault',
      headObject: jest.fn(async (key: string) => {
        const buf = r2Objects.get(key);
        return buf ? { key, sizeBytes: buf.length } : null;
      }),
      writeFromFile: jest.fn(async (key: string, filePath: string) => {
        const buf = await fs.promises.readFile(filePath);
        r2Objects.set(key, buf);
      }),
      readStream: jest.fn(async (key: string) => {
        const buf = r2Objects.get(key);
        if (!buf) throw new Error('NotFound');
        return Readable.from(buf);
      }),
    };

    const storageService: any = {
      getR2VaultProvider: () => r2Provider,
    };
    const configService: any = {
      get: jest.fn((k: string) => {
        if (k === 'DATABASE_URL') return 'postgresql://afterhours:mysecretpw@db:5432/afterhours_v2';
        if (k === 'storage.tempDir') return tempRoot;
        return undefined;
      }),
    };
    const auditService: any = {
      record: jest.fn(async () => ({})),
    };

    const svc = new TestablePostgresBackupService(
      backupRepo,
      storageService,
      configService,
      auditService,
    );
    return { svc, records, r2Objects, r2Provider };
  }

  it('creates custom-format backup, verifies checksum & pg_restore --list, uploads to R2, and never logs credentials', async () => {
    const { svc, r2Objects } = createService(true);
    const created = await svc.createBackup({
      retentionTier: BackupRetentionTier.Daily,
      actorUserId: 'admin-1',
    });

    const expectedSha = crypto.createHash('sha256').update(svc.dumpPayload).digest('hex');
    expect(created.status).toBe(DatabaseBackupStatus.Verified);
    expect(created.databaseIdentifier).toBe('postgres://db:5432/afterhours_v2');
    expect(created.databaseIdentifier).not.toContain('mysecretpw');
    expect(created.sha256).toBe(expectedSha);
    expect(created.pgRestoreVerified).toBe(true);
    expect(created.pgRestoreEntryCount).toBe(42);
    expect(created.r2ObjectKey).toMatch(/^backups\/postgres\/\d{4}-\d{2}-\d{2}\/pg-.*\.dump$/);
    expect(r2Objects.has(created.r2ObjectKey!)).toBe(true);

    // Temp .part file must be cleaned up
    const remaining = await fs.promises.readdir(tempRoot);
    expect(remaining).toEqual([]);

    // Verify restore roundtrip from R2
    const verified = await svc.verifyBackupById(created.backupId);
    expect(verified.verified).toBe(true);
    expect(verified.sizeMatch).toBe(true);
    expect(verified.sha256Match).toBe(true);
    expect(verified.pgRestoreEntryCount).toBe(42);
  });

  it('refuses silent local fallback when R2 is unconfigured and redacts DB credentials on failure', async () => {
    const { svc: unconfiguredSvc } = createService(false);
    await expect(unconfiguredSvc.createBackup()).rejects.toThrow(
      'Cloudflare R2 backup storage is not configured',
    );

    const { svc: failingSvc, records } = createService(true);
    failingSvc.dumpShouldFail = true;
    await expect(failingSvc.createBackup()).rejects.toThrow('postgres://[REDACTED]');
    expect(records[0].status).toBe(DatabaseBackupStatus.Failed);
    expect(records[0].errorMessage).not.toContain('supersecret');
  });

  it('evaluates retention policy protecting newest verified, in-progress, and protected backups without auto-deleting', async () => {
    const { svc, records } = createService(true);
    const baseTime = Date.now();
    records.push(
      {
        id: '1',
        backupId: 'b-active',
        databaseIdentifier: 'postgres://db:5432/afterhours_v2',
        format: 'custom',
        status: DatabaseBackupStatus.Uploading,
        fileSizeBytes: '100',
        sha256: null,
        pgRestoreVerified: false,
        pgRestoreEntryCount: null,
        r2Bucket: 'afterhours-vault',
        r2ObjectKey: 'backups/postgres/b-active.dump',
        retentionTier: BackupRetentionTier.Daily,
        protected: false,
        errorMessage: null,
        verifiedAt: null,
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime),
      },
      {
        id: '2',
        backupId: 'b-newest',
        databaseIdentifier: 'postgres://db:5432/afterhours_v2',
        format: 'custom',
        status: DatabaseBackupStatus.Verified,
        fileSizeBytes: '100',
        sha256: 'abc',
        pgRestoreVerified: true,
        pgRestoreEntryCount: 10,
        r2Bucket: 'afterhours-vault',
        r2ObjectKey: 'backups/postgres/b-newest.dump',
        retentionTier: BackupRetentionTier.Daily,
        protected: false,
        errorMessage: null,
        verifiedAt: new Date(baseTime - 1000),
        createdAt: new Date(baseTime - 1000),
        updatedAt: new Date(baseTime - 1000),
      },
      {
        id: '3',
        backupId: 'b-old-daily',
        databaseIdentifier: 'postgres://db:5432/afterhours_v2',
        format: 'custom',
        status: DatabaseBackupStatus.Verified,
        fileSizeBytes: '100',
        sha256: 'def',
        pgRestoreVerified: true,
        pgRestoreEntryCount: 10,
        r2Bucket: 'afterhours-vault',
        r2ObjectKey: 'backups/postgres/b-old-daily.dump',
        retentionTier: BackupRetentionTier.Daily,
        protected: false,
        errorMessage: null,
        verifiedAt: new Date(baseTime - 2000),
        createdAt: new Date(baseTime - 2000),
        updatedAt: new Date(baseTime - 2000),
      },
      {
        id: '4',
        backupId: 'b-oldest-daily',
        databaseIdentifier: 'postgres://db:5432/afterhours_v2',
        format: 'custom',
        status: DatabaseBackupStatus.Verified,
        fileSizeBytes: '100',
        sha256: 'ghi',
        pgRestoreVerified: true,
        pgRestoreEntryCount: 10,
        r2Bucket: 'afterhours-vault',
        r2ObjectKey: 'backups/postgres/b-oldest-daily.dump',
        retentionTier: BackupRetentionTier.Daily,
        protected: false,
        errorMessage: null,
        verifiedAt: new Date(baseTime - 3000),
        createdAt: new Date(baseTime - 3000),
        updatedAt: new Date(baseTime - 3000),
      },
    );

    const report = await svc.evaluateRetentionPolicy({
      dailyRetainCount: 1,
      weeklyRetainCount: 1,
      autoDeleteEnabled: true, // Forced false by safety rule
    });

    expect(report.policy.autoDeleteEnabled).toBe(false);
    expect(report.items.find((i) => i.backupId === 'b-active')?.decision).toBe('keep');
    expect(report.items.find((i) => i.backupId === 'b-newest')?.decision).toBe('keep');
    expect(report.items.find((i) => i.backupId === 'b-old-daily')?.decision).toBe('keep');
    expect(report.items.find((i) => i.backupId === 'b-oldest-daily')?.decision).toBe('eligible_for_prune');
  });
});
