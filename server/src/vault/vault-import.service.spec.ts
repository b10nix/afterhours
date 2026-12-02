import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  Album,
  Artist,
  AuditLog,
  MediaAsset,
  Track,
  TrackSource,
  TrackSourceStatus,
  VaultInventoryImportStatus,
  VaultInventoryItem,
  VaultInventoryScanStatus,
} from '../database/entities';
import { TelegramVaultAdapter } from './telegram-vault.adapter';
import { VaultImportService } from './vault-import.service';

describe('VaultImportService (M6.9C)', () => {
  let service: VaultImportService;
  let tempDir: string;
  let inventoryStore: Map<string, any>;
  let trackSourceStore: any[];
  let mediaAssetStore: Map<string, any>;
  let telegramAdapter: any;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhours-vault-import-'));
    inventoryStore = new Map();
    trackSourceStore = [];
    mediaAssetStore = new Map();

    const inventoryRepo = {
      find: jest.fn().mockImplementation(async ({ where }: any) => {
        const all = Array.from(inventoryStore.values());
        if (where?.id?._value) {
          return all.filter((i) => where.id._value.includes(i.id));
        }
        return all;
      }),
      findOne: jest.fn().mockImplementation(async ({ where }: any) => {
        const all = Array.from(inventoryStore.values());
        if (where?.id) return inventoryStore.get(where.id) ?? null;
        if (where?.chatId && where?.messageId) {
          return (
            all.find(
              (i) =>
                i.chatId === where.chatId &&
                i.messageId === where.messageId &&
                (!where.importStatus ||
                  (where.importStatus._value
                    ? where.importStatus._value.includes(i.importStatus)
                    : i.importStatus === where.importStatus)),
            ) ?? null
          );
        }
        if (where?.telegramDocumentId) {
          return (
            all.find(
              (i) =>
                i.telegramDocumentId === where.telegramDocumentId &&
                (!where.importStatus ||
                  (where.importStatus._value
                    ? where.importStatus._value.includes(i.importStatus)
                    : i.importStatus === where.importStatus)),
            ) ?? null
          );
        }
        return null;
      }),
      save: jest.fn().mockImplementation(async (item: any) => {
        inventoryStore.set(item.id, item);
        return item;
      }),
      update: jest.fn().mockResolvedValue(undefined),
    };

    const trackRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: 'track-imported-1', ...d })),
      save: jest.fn(async (d) => ({ id: d.id || 'track-imported-1', ...d })),
    };

    const trackSourceRepo = {
      find: jest.fn().mockImplementation(async () => trackSourceStore),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: `src-${trackSourceStore.length + 1}`, ...d })),
      save: jest.fn(async (d) => {
        const idx = trackSourceStore.findIndex((s) => s.id === d.id);
        if (idx >= 0) trackSourceStore[idx] = d;
        else trackSourceStore.push(d);
        return d;
      }),
    };

    const mediaAssetRepo = {
      findOne: jest.fn().mockImplementation(async ({ where: { id } }: any) => mediaAssetStore.get(id) ?? null),
      create: jest.fn((d) => ({ id: 'asset-1', ...d })),
      save: jest.fn(async (d) => {
        mediaAssetStore.set(d.id, d);
        return d;
      }),
    };

    const artistRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: 'artist-1', ...d })),
      save: jest.fn(async (d) => d),
    };

    const albumRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: 'album-1', ...d })),
      save: jest.fn(async (d) => d),
    };

    const auditRepo = {
      create: jest.fn((d) => d),
      save: jest.fn(async (d) => d),
    };

    telegramAdapter = {
      downloadMessageToFile: jest.fn().mockImplementation(async (_chatId, _msgId, partPath: string) => {
        await fs.promises.mkdir(path.dirname(partPath), { recursive: true });
        await fs.promises.writeFile(partPath, Buffer.from('fake-flac-bytes-123456'));
        return { bytesWritten: 22 };
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VaultImportService,
        { provide: getRepositoryToken(VaultInventoryItem), useValue: inventoryRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(TrackSource), useValue: trackSourceRepo },
        { provide: getRepositoryToken(MediaAsset), useValue: mediaAssetRepo },
        { provide: getRepositoryToken(Artist), useValue: artistRepo },
        { provide: getRepositoryToken(Album), useValue: albumRepo },
        { provide: getRepositoryToken(AuditLog), useValue: auditRepo },
        { provide: ConfigService, useValue: { get: () => tempDir } },
        { provide: TelegramVaultAdapter, useValue: telegramAdapter },
      ],
    }).compile();

    service = module.get<VaultImportService>(VaultImportService);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('imports, verifies with ffprobe, atomically moves from .part, marks READY, and supports explicit deletion', async () => {
    inventoryStore.set('inv-1', {
      id: 'inv-1',
      chatId: '-1004414876471',
      messageId: 42,
      telegramDocumentId: 'doc-42',
      fileUniqueId: 'uniq-42',
      filename: 'About You.flac',
      fileSizeBytes: '22',
      title: 'About You',
      artistName: 'The 1975',
      scanStatus: VaultInventoryScanStatus.Discovered,
      importStatus: VaultInventoryImportStatus.NotImported,
    });

    jest.spyOn(service, 'probeAudioFile').mockResolvedValue({
      codec: 'flac',
      audioFormat: 'flac',
      durationMs: 326000,
      bitrateKbps: 1050,
      sampleRateHz: 44100,
      channels: 2,
      title: 'About You',
      artist: 'The 1975',
      album: 'Being Funny',
    });

    await service.processSingleImport('inv-1');

    const updated = inventoryStore.get('inv-1');
    expect(updated.importStatus).toBe(VaultInventoryImportStatus.Ready);
    expect(updated.trackId).toBe('track-imported-1');
    expect(updated.mediaAssetId).toBe('asset-1');

    const asset = mediaAssetStore.get('asset-1');
    expect(asset.storageKey).toMatch(/^vault\/imported\/-1004414876471_42_/);
    const absPath = service.resolveStorageKeyToAbsolutePath(asset.storageKey);
    expect(fs.existsSync(absPath)).toBe(true);

    // Duplicate prevention: queuing the same item again skips it
    const dupRes = await service.queueImports(['inv-1'], 'admin-1');
    expect(dupRes.queuedIds).toEqual([]);
    expect(dupRes.skippedIds).toEqual(['inv-1']);

    // Explicit deletion removes local file, sets TrackSource inactive, preserves Track & inventory metadata
    trackSourceStore[0].mediaAsset = asset;
    await service.deleteImportedFile('inv-1', 'admin-1');
    expect(fs.existsSync(absPath)).toBe(false);
    expect(trackSourceStore[0].status).toBe(TrackSourceStatus.Inactive);
    expect(inventoryStore.get('inv-1').importStatus).toBe(VaultInventoryImportStatus.NotImported);
    expect(inventoryStore.get('inv-1').chatId).toBe('-1004414876471');
  });

  it('cleans up .part file and marks FAILED when FFprobe verification fails', async () => {
    inventoryStore.set('inv-bad', {
      id: 'inv-bad',
      chatId: '-1004414876471',
      messageId: 99,
      filename: 'corrupt.flac',
      fileSizeBytes: '22',
      scanStatus: VaultInventoryScanStatus.Discovered,
      importStatus: VaultInventoryImportStatus.NotImported,
    });

    jest.spyOn(service, 'probeAudioFile').mockRejectedValue(new Error('FFprobe invalid stream'));

    await service.processSingleImport('inv-bad');
    const item = inventoryStore.get('inv-bad');
    expect(item.importStatus).toBe(VaultInventoryImportStatus.Failed);
    expect(item.errorMessage).toContain('FFprobe invalid stream');
    expect(fs.existsSync(path.join(service.getImportedVaultDir(), '-1004414876471_99.part'))).toBe(
      false,
    );
  });

  it('computes rolling-window speed and ETA, handles unknown total size, and stops metrics during verification', () => {
    const t0 = 1_700_000_000_000;
    const init = service.recordDownloadProgress('inv-1', 0, 10_000_000, t0);
    expect(init.speedStatus).toBe('calculating');
    expect(init.etaStatus).toBe('calculating');
    expect(init.speedBytesPerSecond).toBeNull();
    expect(init.etaSeconds).toBeNull();

    // Advance 2s with 2 MB downloaded -> ~1 MB/s, ~8s remaining
    const mid = service.recordDownloadProgress('inv-1', 2 * 1024 * 1024, 10 * 1024 * 1024, t0 + 2000);
    expect(mid.speedStatus).toBe('measuring');
    expect(mid.speedMBps).toBeCloseTo(1.0, 1);
    expect(mid.etaStatus).toBe('available');
    expect(mid.etaSeconds).toBeGreaterThanOrEqual(7);
    expect(mid.etaSeconds).toBeLessThanOrEqual(9);

    // Concurrent import has independent metrics & unknown total size -> ETA unavailable
    service.recordDownloadProgress('inv-2', 0, null, t0);
    const unknownTotal = service.recordDownloadProgress('inv-2', 512 * 1024, null, t0 + 1500);
    expect(unknownTotal.totalBytes).toBeNull();
    expect(unknownTotal.etaStatus).toBe('unavailable');
    expect(unknownTotal.etaSeconds).toBeNull();
    expect(service.getLiveImportMetrics('inv-1')?.downloadedBytes).toBe(2 * 1024 * 1024);

    // Verification stops speed/ETA
    service.stopLiveMetrics('inv-1');
    const stopped = service.getLiveImportMetrics('inv-1')!;
    expect(stopped.speedStatus).toBe('stopped');
    expect(stopped.etaStatus).toBe('stopped');
    expect(stopped.speedBytesPerSecond).toBeNull();
    expect(stopped.etaSeconds).toBeNull();
  });

  it('detects JPEG/PNG/WebP magic bytes, rejects invalid/oversized images, and saves admin uploaded artwork', async () => {
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
    const webpHeader = Buffer.from('RIFF\x00\x00\x00\x00WEBP\x00\x00\x00\x00', 'ascii');
    const invalidHeader = Buffer.from('NOT_AN_IMAGE_DATA', 'ascii');

    expect(service.detectImageFormatFromBuffer(jpegHeader)?.mimeType).toBe('image/jpeg');
    expect(service.detectImageFormatFromBuffer(pngHeader)?.mimeType).toBe('image/png');
    expect(service.detectImageFormatFromBuffer(webpHeader)?.mimeType).toBe('image/webp');
    expect(service.detectImageFormatFromBuffer(invalidHeader)).toBeNull();

    inventoryStore.set('inv-art', {
      id: 'inv-art',
      chatId: '-1004414876471',
      messageId: 77,
      trackId: null,
    });

    await expect(
      service.uploadManualArtwork('inv-art', 'admin-1', {
        dataBase64: invalidHeader.toString('base64'),
        mimeType: 'image/jpeg',
      }),
    ).rejects.toThrow();

    const res = await service.uploadManualArtwork('inv-art', 'admin-1', {
      dataBase64: pngHeader.toString('base64'),
      mimeType: 'image/png',
      filename: '../../evil.png',
    });
    expect(res.artworkStatus).toBe('admin_uploaded');
    expect(res.artworkUrl).toMatch(/^\/api\/static\/artwork\/-1004414876471_77_[0-9a-f]{8}\.png\?v=[0-9a-f]{8}$/);
    expect(inventoryStore.get('inv-art').artworkStorageKey).toMatch(/^vault\/artwork\/-1004414876471_77_/);
  });
});
