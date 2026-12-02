import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PlaylistsService } from './playlists.service';

// Minimal 1x1 PNG buffer (valid magic bytes + IHDR dimensions 1x1)
const VALID_PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

// Minimal valid JPEG SOF0 header (width=10, height=10)
const VALID_JPEG_10X10 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
  0x00, 0x0a, 0x00, 0x0a, 0x03, 0x01, 0x22, 0x00,
]);

// Minimal valid WebP VP8X header (width=16, height=16)
const VALID_WEBP_16X16 = (() => {
  const buf = Buffer.alloc(30, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf[24] = 15; // width - 1 = 15
  buf[27] = 15; // height - 1 = 15
  return buf;
})();

describe('PlaylistsService (M6.13)', () => {
  let service: PlaylistsService;
  let tempDir: string;
  let playlistStore: Map<string, any>;
  let itemStore: any[];
  let trackStore: Map<string, any>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhours-pl-'));
    playlistStore = new Map();
    itemStore = [];
    trackStore = new Map();

    const playlistRepo: any = {
      create: jest.fn((d) => ({ id: 'pl-1', items: [], ...d })),
      save: jest.fn(async (p) => {
        playlistStore.set(p.id, p);
        return p;
      }),
      findOne: jest.fn(async ({ where }: any) => playlistStore.get(where.id) ?? null),
      count: jest.fn(async ({ where }: any) =>
        Array.from(playlistStore.values()).filter(
          (p) => p.coverStorageKey === where.coverStorageKey,
        ).length,
      ),
      remove: jest.fn(async (p) => {
        playlistStore.delete(p.id);
      }),
      manager: {
        transaction: async (cb: any) =>
          cb({
            getRepository: () => ({
              create: (d: any) => ({ id: d.trackId ? `item-${Math.random()}` : 'pl-tx-1', ...d }),
              save: async (entityOrArr: any) => {
                if (Array.isArray(entityOrArr)) {
                  itemStore.push(...entityOrArr);
                  return entityOrArr;
                }
                playlistStore.set(entityOrArr.id, entityOrArr);
                return entityOrArr;
              },
            }),
          }),
      },
    };

    const itemRepo: any = {
      create: jest.fn((d) => ({ id: `item-${itemStore.length + 1}`, ...d })),
      save: jest.fn(async (i) => {
        itemStore.push(i);
        return i;
      }),
      findOne: jest.fn(async ({ where }: any) => {
        if (where.trackId) {
          return itemStore.find((i) => i.playlistId === where.playlistId && i.trackId === where.trackId) ?? null;
        }
        return itemStore.filter((i) => i.playlistId === where.playlistId).pop() ?? null;
      }),
    };

    const trackRepo: any = {
      find: jest.fn(async () => Array.from(trackStore.values())),
      findOne: jest.fn(async ({ where }: any) => trackStore.get(where.id) ?? null),
    };

    const configService: any = {
      get: jest.fn((k: string) => (k === 'storage.dataDir' ? tempDir : undefined)),
    };

    service = new PlaylistsService(playlistRepo, itemRepo, trackRepo, configService);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates a playlist with initialTrackId atomically and blocks duplicate track additions', async () => {
    trackStore.set('track-1', { id: 'track-1', title: 'Midnight', artistName: 'Artist' });
    const created = await service.createPlaylist('user-1', {
      title: 'Late Night',
      initialTrackId: 'track-1',
    });

    expect(created.id).toBe('pl-tx-1');
    expect(created.items).toHaveLength(1);
    expect(created.items[0].trackId).toBe('track-1');

    await expect(
      service.addTrackToPlaylist('pl-tx-1', 'user-1', 'track-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('validates JPEG/PNG/WebP cover images and rejects SVG, invalid bytes, and oversized payloads', () => {
    expect(service.validateAndDecodeCoverBuffer(VALID_PNG_1X1).mimeType).toBe('image/png');
    expect(service.validateAndDecodeCoverBuffer(VALID_JPEG_10X10).mimeType).toBe('image/jpeg');
    expect(service.validateAndDecodeCoverBuffer(VALID_WEBP_16X16).mimeType).toBe('image/webp');

    expect(() =>
      service.validateAndDecodeCoverBuffer(Buffer.from('<svg></svg>', 'ascii')),
    ).toThrow(BadRequestException);
    expect(() =>
      service.validateAndDecodeCoverBuffer(Buffer.alloc(6 * 1024 * 1024, 0xff)),
    ).toThrow(BadRequestException);
  });

  it('uploads, replaces, and removes playlist covers while enforcing ownership', async () => {
    playlistStore.set('pl-1', {
      id: 'pl-1',
      userId: 'owner-1',
      title: 'My List',
      isPublic: true,
    });

    await expect(
      service.uploadPlaylistCover('pl-1', 'other-user', {
        dataBase64: VALID_PNG_1X1.toString('base64'),
      }),
    ).rejects.toThrow(ForbiddenException);

    const uploaded = await service.uploadPlaylistCover('pl-1', 'owner-1', {
      dataBase64: VALID_PNG_1X1.toString('base64'),
    });
    expect(uploaded.coverUrl).toMatch(/^\/api\/playlists\/covers\/pl-1_[0-9a-f]{8}\.png\?v=[0-9a-f]{8}$/);
    const firstFile = path.join(service.getPlaylistCoversDir(), path.basename(uploaded.coverStorageKey!));
    expect(fs.existsSync(firstFile)).toBe(true);

    // Replace with JPEG -> old PNG cleaned up
    const replaced = await service.uploadPlaylistCover('pl-1', 'owner-1', {
      dataBase64: VALID_JPEG_10X10.toString('base64'),
    });
    expect(replaced.coverMimeType).toBe('image/jpeg');
    expect(fs.existsSync(firstFile)).toBe(false);

    // Remove cover -> file deleted, playlist preserved
    const removed = await service.removePlaylistCover('pl-1', 'owner-1');
    expect(removed.coverUrl).toBeNull();
    expect(playlistStore.has('pl-1')).toBe(true);
  });
});
