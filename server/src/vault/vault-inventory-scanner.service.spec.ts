import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Api, errors as teleprotoErrors } from 'teleproto';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  GlobalRole,
  VaultInventoryImportStatus,
  VaultInventoryScanStatus,
} from '../database/entities';
import { StartVaultScanDto, VaultInventoryQueryDto } from './dto/vault-inventory.dto';
import { TelegramVaultAdapter } from './telegram-vault.adapter';
import { VaultController } from './vault.controller';
import { VaultInventoryScannerService } from './vault-inventory-scanner.service';

class TestableScannerService extends VaultInventoryScannerService {
  public sleepCalls: number[] = [];

  protected override sleepInterruptible(
    ms: number,
    state: any,
  ): Promise<'completed' | 'interrupted'> {
    this.sleepCalls.push(ms);
    if (state.pauseRequested) {
      return Promise.resolve('interrupted');
    }
    return Promise.resolve('completed');
  }
}

describe('M6.9B VaultInventoryScannerService & Admin Vault API', () => {
  const chatId = '-1004414876471';
  const adminUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  function createInMemoryRepos() {
    const inventoryMap = new Map<string, any>(); // key: chatId:messageId
    const checkpointMap = new Map<string, any>();
    const auditLogs: any[] = [];

    const inventoryRepo = {
      create: jest.fn((d: any) => ({
        id: d.id || `inv-${inventoryMap.size + 1}-${d.messageId}`,
        scannedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...d,
      })),
      find: jest.fn(async (opts: any) => {
        const wantedChat = opts?.where?.chatId;
        const wantedIds: number[] = opts?.where?.messageId?._value || [];
        return Array.from(inventoryMap.values()).filter(
          (row) =>
            (!wantedChat || row.chatId === wantedChat) &&
            (wantedIds.length === 0 || wantedIds.includes(row.messageId)),
        );
      }),
      save: jest.fn(async (input: any) => {
        const list = Array.isArray(input) ? input : [input];
        for (const item of list) {
          if (!item.id) item.id = `inv-${item.messageId}`;
          inventoryMap.set(`${item.chatId}:${item.messageId}`, item);
        }
        return input;
      }),
      count: jest.fn(async (opts?: any) => {
        const wantedChat = opts?.where?.chatId;
        return Array.from(inventoryMap.values()).filter(
          (r) => !wantedChat || r.chatId === wantedChat,
        ).length;
      }),
      createQueryBuilder: jest.fn(() => {
        let rows = Array.from(inventoryMap.values());
        let mode: 'rows' | 'agg' | 'fmt' | 'status' = 'rows';
        let skipCount = 0;
        let takeCount = 25;

        const qb: any = {
          where: jest.fn((sql: string, params?: Record<string, any>) => {
            if (sql.includes('item.chatId') && params?.chatId) {
              rows = rows.filter((r) => r.chatId === params.chatId);
            }
            return qb;
          }),
          andWhere: jest.fn((sql: string, params?: Record<string, any>) => {
            if (sql.includes('item.filename') && params?.q) {
              const needle = String(params.q).replace(/%/g, '').toLowerCase();
              rows = rows.filter((r) => (r.filename || '').toLowerCase().includes(needle));
            } else if (sql.includes('m4aFormats') && params?.m4aFormats) {
              rows = rows.filter((r) =>
                params.m4aFormats.includes((r.codec || '').toLowerCase()),
              );
            } else if (sql.includes("NOT IN ('mp3', 'flac', 'm4a', 'aac')")) {
              rows = rows.filter(
                (r) => !r.codec || !['mp3', 'flac', 'm4a', 'aac'].includes(r.codec.toLowerCase()),
              );
            } else if (sql.includes('= :fmt') && params?.fmt) {
              rows = rows.filter((r) => (r.codec || '').toLowerCase() === params.fmt);
            } else if (sql.includes('item.scanStatus') && params?.scanStatus) {
              rows = rows.filter((r) => r.scanStatus === params.scanStatus);
            }
            return qb;
          }),
          clone: jest.fn(() => ({ ...qb })),
          select: jest.fn((expr: string) => {
            if (expr === 'COUNT(*)') mode = 'agg';
            else if (expr.includes('codec')) mode = 'fmt';
            else if (expr.includes('item.scanStatus')) mode = 'status';
            return qb;
          }),
          addSelect: jest.fn(() => qb),
          groupBy: jest.fn(() => qb),
          orderBy: jest.fn(() => {
            rows = [...rows].sort((a, b) => b.messageId - a.messageId);
            return qb;
          }),
          skip: jest.fn((n: number) => {
            skipCount = n;
            return qb;
          }),
          take: jest.fn((n: number) => {
            takeCount = n;
            return qb;
          }),
          getRawOne: jest.fn(async () => {
            const totalBytes = rows.reduce(
              (acc, r) => acc + BigInt(r.fileSizeBytes || '0'),
              0n,
            );
            return { totalCount: String(rows.length), totalBytes: totalBytes.toString() };
          }),
          getRawMany: jest.fn(async () => {
            if (mode === 'fmt') {
              const counts = new Map<string, number>();
              for (const r of rows) {
                const k = (r.codec || 'other').toLowerCase();
                counts.set(k, (counts.get(k) || 0) + 1);
              }
              return Array.from(counts.entries()).map(([codec, cnt]) => ({
                codec,
                cnt: String(cnt),
              }));
            }
            const counts = new Map<string, number>();
            for (const r of rows) {
              counts.set(r.scanStatus, (counts.get(r.scanStatus) || 0) + 1);
            }
            return Array.from(counts.entries()).map(([scanStatus, cnt]) => ({
              scanStatus,
              cnt: String(cnt),
            }));
          }),
          getManyAndCount: jest.fn(async () => {
            const slice = rows.slice(skipCount, skipCount + takeCount);
            return [slice, rows.length];
          }),
        };
        return qb;
      }),
    };

    const checkpointRepo = {
      create: jest.fn((d: any) => ({ createdAt: new Date(), updatedAt: new Date(), ...d })),
      findOne: jest.fn(async (opts: any) => checkpointMap.get(opts?.where?.chatId) || null),
      save: jest.fn(async (d: any) => {
        d.updatedAt = new Date();
        checkpointMap.set(d.chatId, { ...d });
        return d;
      }),
    };

    const auditRepo = {
      create: jest.fn((d: any) => d),
      save: jest.fn(async (d: any) => {
        auditLogs.push(d);
        return d;
      }),
    };

    return { inventoryMap, checkpointMap, auditLogs, inventoryRepo, checkpointRepo, auditRepo };
  }

  function makeRealAdapter(batchFn: (opts: any) => Promise<any>) {
    const configService = {
      get: jest.fn((k: string) => {
        if (k === 'telegramVault') {
          return {
            apiId: 123456,
            apiHash: 'secret_hash_value_123',
            chatId,
            stringSession: '1AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz0123456789',
            isConfigured: true,
          };
        }
        if (k === 'env') return 'test';
        return undefined;
      }),
    } as unknown as ConfigService;

    const adapter = new TelegramVaultAdapter(configService);
    jest.spyOn(adapter, 'isConnected').mockReturnValue(true);
    jest.spyOn(adapter, 'fetchChannelMessagesBatch').mockImplementation(batchFn);
    return adapter;
  }

  describe('1. RBAC & Query/Body Validation', () => {
    it('enforces Admin RBAC on VaultController and validates DTOs strictly', async () => {
      const reflector = new Reflector();
      const guards = Reflect.getMetadata(GUARDS_METADATA, VaultController) || [];
      const roles = reflector.get<string[]>(ROLES_KEY, VaultController);
      expect(guards).toContain(JwtAuthGuard);
      expect(guards).toContain(RolesGuard);
      expect(roles).toEqual([GlobalRole.Admin]);

      const rolesGuard = new RolesGuard(reflector);
      const mkCtx = (user: any) =>
        ({
          getHandler: () => VaultController.prototype.startScan,
          getClass: () => VaultController,
          switchToHttp: () => ({ getRequest: () => ({ user }) }),
        }) as any;
      expect(() => rolesGuard.canActivate(mkCtx({ id: 'u1', globalRole: GlobalRole.User }))).toThrow(
        ForbiddenException,
      );

      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      });

      const validQuery = await pipe.transform(
        { page: '2', limit: '25', format: 'flac', status: 'discovered', search: 'album' },
        { type: 'query', metatype: VaultInventoryQueryDto },
      );
      expect(validQuery).toMatchObject({
        page: 2,
        limit: 25,
        format: 'flac',
        status: 'discovered',
        search: 'album',
      });

      await expect(
        pipe.transform({ format: 'exe' }, { type: 'query', metatype: VaultInventoryQueryDto }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform({ batchSize: 500 }, { type: 'body', metatype: StartVaultScanDto }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('2. Deduplication, Checkpoint & Resume', () => {
    it('deduplicates re-scanned messages without overwriting imported state and resumes from checkpoint', async () => {
      const { inventoryMap, checkpointMap, inventoryRepo, checkpointRepo, auditRepo } =
        createInMemoryRepos();

      // Seed existing imported record for message 10 and checkpoint at 10
      inventoryMap.set(`${chatId}:10`, {
        id: 'existing-imported-10',
        chatId,
        messageId: 10,
        telegramDocumentId: 'doc-10',
        filename: '01 - Existing.flac',
        codec: 'flac',
        fileSizeBytes: '40000000',
        scanStatus: VaultInventoryScanStatus.Imported,
        importStatus: VaultInventoryImportStatus.Imported,
        trackId: 'track-uuid-10',
        scannedAt: new Date(),
      });
      checkpointMap.set(chatId, {
        chatId,
        lastScannedMessageId: 10,
        highestSeenMessageId: 10,
        totalMessagesScanned: 10,
        totalAudioFound: 1,
        scanDirection: 'forward',
        lastScanStatus: 'scanning', // simulate crash/restart mid-scan!
        lastScanError: null,
      });

      let batchCalls = 0;
      const adapter = makeRealAdapter(async ({ minId }) => {
        batchCalls += 1;
        if (minId === 10) {
          return {
            rawCount: 3,
            totalInChannel: 14,
            inRangeMessages: [
              {
                id: 10, // duplicate if returned out of order — filtered or safely upserted
                date: 1700000010,
                media: {
                  document: {
                    id: 'doc-10',
                    accessHash: '10',
                    mimeType: 'audio/flac',
                    size: '40000000',
                    attributes: [new Api.DocumentAttributeFilename({ fileName: '01 - Existing.flac' })],
                  },
                },
              },
              {
                id: 11,
                date: 1700000020,
                media: {
                  document: {
                    id: 'doc-11',
                    accessHash: '11',
                    mimeType: 'audio/mpeg',
                    size: '5000000',
                    attributes: [new Api.DocumentAttributeFilename({ fileName: '02 - Track.mp3' })],
                  },
                },
              },
              {
                id: 12, // text message -> non-audio, still advances checkpoint
                date: 1700000030,
                message: 'Album notes',
              },
              {
                id: 13, // filename-less m4a audio
                date: 1700000040,
                media: {
                  document: {
                    id: 'doc-13',
                    accessHash: '13',
                    mimeType: 'audio/mp4',
                    size: '7500000',
                    attributes: [new Api.DocumentAttributeAudio({ duration: 210, title: 'Untitled Audio' })],
                  },
                },
              },
            ],
            maxMessageId: 13,
            hasMore: false,
          };
        }
        return { rawCount: 0, totalInChannel: 14, inRangeMessages: [], maxMessageId: null, hasMore: false };
      });

      const scanner = new TestableScannerService(
        inventoryRepo as any,
        checkpointRepo as any,
        adapter,
        auditRepo as any,
      );

      // onModuleInit recovers interrupted 'scanning' -> 'paused' without losing checkpoint 10
      await scanner.onModuleInit();
      const recoveredProgress = await scanner.getScanProgress();
      expect(recoveredProgress.status).toBe('paused');
      expect(recoveredProgress.lastScannedMessageId).toBe(10);

      // Resume scan from checkpoint 10
      await scanner.resumeScan({ batchSize: 50 }, adminUserId);
      // Attempting concurrent start while running/waiting throws ConflictException or wait for completion
      const active = (scanner as any).activeScan;
      if (active) {
        await expect(scanner.startScan({ batchSize: 50 }, adminUserId)).rejects.toThrow(
          ConflictException,
        );
        await active.runPromise;
      }

      expect(batchCalls).toBe(1);
      // Imported status on msg 10 must be preserved!
      expect(inventoryMap.get(`${chatId}:10`)?.scanStatus).toBe(VaultInventoryScanStatus.Imported);
      expect(inventoryMap.get(`${chatId}:10`)?.trackId).toBe('track-uuid-10');
      // New audio items 11 & 13 added cleanly without duplicates
      expect(inventoryMap.get(`${chatId}:11`)?.codec).toBe('mp3');
      expect(inventoryMap.get(`${chatId}:13`)?.filename).toBeNull();
      expect(inventoryMap.get(`${chatId}:13`)?.codec).toBe('m4a');
      expect(inventoryMap.has(`${chatId}:12`)).toBe(false);

      const done = await scanner.getScanProgress();
      expect(done.status).toBe('completed');
      expect(done.lastScannedMessageId).toBe(13);
      expect(done.totalAudioFound).toBe(3);

      // Verify summary & pagination/search/filter
      const summary = await scanner.getInventorySummary();
      expect(summary.totalDiscovered).toBe(3);
      expect(summary.totalSizeBytes).toBe('52500000');
      expect(summary.formatBreakdown).toMatchObject({ mp3: 1, flac: 1, m4a: 1, other: 0 });

      const flacPage = await scanner.listInventory({ format: 'flac', page: 1, limit: 10 });
      expect(flacPage.total).toBe(1);
      expect(flacPage.items[0].messageId).toBe(10);

      const searchPage = await scanner.listInventory({ search: 'track.mp3', page: 1, limit: 10 });
      expect(searchPage.total).toBe(1);
      expect(searchPage.items[0].messageId).toBe(11);
    });
  });

  describe('3. FloodWait & Failure Recovery', () => {
    it('sleeps for requested FloodWait + 1s and retries exact failed batch without losing checkpoint', async () => {
      const { inventoryMap, checkpointRepo, inventoryRepo } = createInMemoryRepos();

      let attempts = 0;
      const adapter = makeRealAdapter(async ({ minId }) => {
        attempts += 1;
        if (attempts === 1) {
          const err = new teleprotoErrors.FloodWaitError({ seconds: 4 } as any);
          (err as any).seconds = 4;
          throw err;
        }
        if (minId === 0) {
          return {
            rawCount: 1,
            totalInChannel: 1,
            inRangeMessages: [
              {
                id: 5,
                date: 1700000005,
                media: {
                  document: {
                    id: 'doc-5',
                    mimeType: 'audio/flac',
                    size: '12345678',
                    attributes: [new Api.DocumentAttributeFilename({ fileName: '05 - Flood.flac' })],
                  },
                },
              },
            ],
            maxMessageId: 5,
            hasMore: false,
          };
        }
        return { rawCount: 0, totalInChannel: 1, inRangeMessages: [], maxMessageId: null, hasMore: false };
      });

      const scanner = new TestableScannerService(
        inventoryRepo as any,
        checkpointRepo as any,
        adapter,
      );

      await scanner.startScan({ batchSize: 20 });
      await (scanner as any).activeScan?.runPromise;

      expect(attempts).toBe(2);
      expect(scanner.sleepCalls).toContain(5000); // 4s + 1s buffer
      expect(inventoryMap.get(`${chatId}:5`)?.filename).toBe('05 - Flood.flac');
      const progress = await scanner.getScanProgress();
      expect(progress.status).toBe('completed');
      expect(progress.lastScannedMessageId).toBe(5);
      expect(progress.lastScanError).toBeNull();
    });

    it('records sanitized error and preserves pre-failure checkpoint when a non-FloodWait error occurs', async () => {
      const { checkpointMap, checkpointRepo, inventoryRepo } = createInMemoryRepos();
      checkpointMap.set(chatId, {
        chatId,
        lastScannedMessageId: 42,
        highestSeenMessageId: 42,
        totalMessagesScanned: 42,
        totalAudioFound: 5,
        scanDirection: 'forward',
        lastScanStatus: 'idle',
        lastScanError: null,
      });

      const adapter = makeRealAdapter(async () => {
        throw new Error('RPC timeout with secret_hash_value_123');
      });

      const scanner = new TestableScannerService(
        inventoryRepo as any,
        checkpointRepo as any,
        adapter,
      );

      await scanner.startScan({ batchSize: 20 });
      await (scanner as any).activeScan?.runPromise;

      const progress = await scanner.getScanProgress();
      expect(progress.status).toBe('failed');
      expect(progress.lastScannedMessageId).toBe(42); // Did not skip failed range
      expect(progress.lastScanError).toContain('[REDACTED]');
      expect(progress.lastScanError).not.toContain('secret_hash_value_123');
    });
  });
});
