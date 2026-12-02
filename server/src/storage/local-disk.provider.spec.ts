import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LocalDiskProvider } from './local-disk.provider';

describe('LocalDiskProvider', () => {
  let tempRoot: string;
  let provider: LocalDiskProvider;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-storage-test-'));
    const configService = {
      get: jest.fn((key: string) => (key === 'storage.dataDir' ? tempRoot : undefined)),
    } as unknown as ConfigService;
    provider = new LocalDiskProvider(configService);
  });

  afterEach(async () => {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  describe('path traversal protection', () => {
    it('rejects .. traversal, absolute paths, null bytes, and empty keys', () => {
      const invalidKeys = [
        '',
        '   ',
        '../outside.mp3',
        'vault/../../secret.txt',
        'vault\\..\\..\\secret.txt',
        'vault/%2e%2e/secret.txt',
        'vault/%2E%2E%2Fsecret.txt',
        'vault%2fsecret.txt',
        'vault%5csecret.txt',
        '/etc/passwd',
        'C:\\Windows\\System32\\cmd.exe',
        'vault/file\0.mp3',
      ];

      for (const key of invalidKeys) {
        expect(() => provider.resolveSafeKeyPath(key)).toThrow(BadRequestException);
      }
    });

    it('rejects .. traversal and arbitrary host absolute paths in resolveLegacyOrKeyPath', async () => {
      const outsideDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-outside-'));
      const outsideFile = path.join(outsideDir, 'outside.mp3');
      await fs.promises.writeFile(outsideFile, 'secret');

      try {
        expect(() => provider.resolveLegacyOrKeyPath('/app/data/../etc/passwd')).toThrow(
          BadRequestException,
        );
        expect(() => provider.resolveLegacyOrKeyPath(outsideFile)).toThrow(BadRequestException);
        await expect(provider.readStream(outsideFile)).rejects.toThrow(BadRequestException);
        await expect(provider.getReadableInput(outsideFile)).rejects.toThrow(BadRequestException);
        await expect(provider.delete(outsideFile)).rejects.toThrow(BadRequestException);
        await expect(provider.exists(outsideFile)).rejects.toThrow(BadRequestException);
        await expect(provider.headObject(outsideFile)).rejects.toThrow(BadRequestException);
        expect(fs.existsSync(outsideFile)).toBe(true);
      } finally {
        await fs.promises.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('allows legacy absolute paths inside permitted storage roots', async () => {
      await provider.writeBuffer('vault/imported/legacy.flac', Buffer.from('legacy-audio'));
      const absLegacy = path.join(tempRoot, 'vault', 'imported', 'legacy.flac');
      expect(await provider.exists(absLegacy)).toBe(true);
      const input = await provider.getReadableInput(absLegacy);
      expect(input).toMatchObject({ type: 'path', target: absLegacy, providerBackend: 'local_disk' });
    });

    it('blocks symlink/junction directory escapes on write, read, and delete', async () => {
      const outsideDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-sym-out-'));
      const outsideFile = path.join(outsideDir, 'secret.txt');
      await fs.promises.writeFile(outsideFile, 'do-not-touch');

      const vaultDir = path.join(tempRoot, 'vault');
      await fs.promises.mkdir(vaultDir, { recursive: true });
      const linkDir = path.join(vaultDir, 'escape-link');

      try {
        await fs.promises.symlink(
          outsideDir,
          linkDir,
          process.platform === 'win32' ? 'junction' : 'dir',
        );

        await expect(
          provider.writeBuffer('vault/escape-link/pwned.txt', Buffer.from('bad')),
        ).rejects.toThrow(BadRequestException);
        await expect(provider.readStream('vault/escape-link/secret.txt')).rejects.toThrow(
          BadRequestException,
        );
        await expect(provider.getReadableInput('vault/escape-link/secret.txt')).rejects.toThrow(
          BadRequestException,
        );
        await expect(provider.delete('vault/escape-link/secret.txt')).rejects.toThrow(
          BadRequestException,
        );
        await expect(provider.exists('vault/escape-link/secret.txt')).rejects.toThrow(
          BadRequestException,
        );
        expect(fs.existsSync(outsideFile)).toBe(true);
      } finally {
        await fs.promises.rm(linkDir, { recursive: true, force: true }).catch(() => {});
        await fs.promises.rm(outsideDir, { recursive: true, force: true });
      }
    });

    it('resolves valid relative keys strictly inside rootDir', () => {
      const resolved = provider.resolveSafeKeyPath('vault/imported/test_track.flac');
      expect(resolved).toBe(path.resolve(tempRoot, 'vault', 'imported', 'test_track.flac'));
    });
  });

  describe('atomic writes and incomplete-write handling', () => {
    it('atomically writes a buffer without leaving .part files behind', async () => {
      const data = Buffer.from('hello-afterhours-audio');
      const stat = await provider.writeBuffer('vault/imported/sample.mp3', data);

      expect(stat.sizeBytes).toBe(data.length);
      expect(await provider.exists('vault/imported/sample.mp3')).toBe(true);

      const dirEntries = await fs.promises.readdir(path.join(tempRoot, 'vault', 'imported'));
      expect(dirEntries).toEqual(['sample.mp3']);
    });

    it('atomically writes from a source file and leaves no .part file on failure', async () => {
      const srcFile = path.join(tempRoot, 'source.tmp');
      await fs.promises.writeFile(srcFile, Buffer.from('flac-bytes'));

      const stat = await provider.writeFromFile('vault/imported/good.flac', srcFile);
      expect(stat.sizeBytes).toBe(10);
      expect(await provider.exists('vault/imported/good.flac')).toBe(true);

      await expect(
        provider.writeFromFile('vault/imported/missing.flac', path.join(tempRoot, 'does-not-exist')),
      ).rejects.toThrow();

      expect(await provider.exists('vault/imported/missing.flac')).toBe(false);
      const dirEntries = await fs.promises.readdir(path.join(tempRoot, 'vault', 'imported'));
      expect(dirEntries).toEqual(['good.flac']);
    });
  });

  describe('reads, metadata, and deletion', () => {
    it('throws NotFoundException for missing files on readStream and getReadableInput', async () => {
      await expect(provider.readStream('vault/imported/missing.mp3')).rejects.toThrow(
        NotFoundException,
      );
      await expect(provider.getReadableInput('vault/imported/missing.mp3')).rejects.toThrow(
        NotFoundException,
      );
      expect(await provider.headObject('vault/imported/missing.mp3')).toBeNull();
      expect(await provider.exists('vault/imported/missing.mp3')).toBe(false);
    });

    it('reads stream, returns local path input, and explicitly deletes objects', async () => {
      await provider.writeBuffer('vault/artwork/cover.jpg', Buffer.from('jpeg-data'));

      const head = await provider.headObject('vault/artwork/cover.jpg');
      expect(head?.sizeBytes).toBe(9);

      const input = await provider.getReadableInput('vault/artwork/cover.jpg');
      expect(input).toMatchObject({
        type: 'path',
        target: path.resolve(tempRoot, 'vault', 'artwork', 'cover.jpg'),
        providerBackend: 'local_disk',
        storageKey: 'vault/artwork/cover.jpg',
      });

      const stream = await provider.readStream('vault/artwork/cover.jpg');
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      expect(Buffer.concat(chunks).toString()).toBe('jpeg-data');

      expect(await provider.delete('vault/artwork/cover.jpg')).toBe(true);
      expect(await provider.delete('vault/artwork/cover.jpg')).toBe(false);
      expect(await provider.exists('vault/artwork/cover.jpg')).toBe(false);
    });
  });

  describe('healthCheck', () => {
    it('reports accessible local storage with real filesystem capacity when available', async () => {
      const report = await provider.healthCheck();
      expect(report.backend).toBe('local_disk');
      expect(report.accessible).toBe(true);
      expect(report.latencyMs).toBeGreaterThanOrEqual(0);
      if (typeof fs.promises.statfs === 'function') {
        expect(typeof report.freeBytes).toBe('number');
        expect(typeof report.totalBytes).toBe('number');
      }
    });

    it('reports inaccessible when rootDir cannot be accessed as a directory', async () => {
      const fileNotDir = path.join(tempRoot, 'not-a-directory');
      await fs.promises.writeFile(fileNotDir, 'blocking-file');
      const badConfig = {
        get: jest.fn(() => fileNotDir),
      } as unknown as ConfigService;
      const brokenProvider = new LocalDiskProvider(badConfig);

      const report = await brokenProvider.healthCheck();
      expect(report.backend).toBe('local_disk');
      expect(report.accessible).toBe(false);
      expect(report.error).toBeDefined();
    });
  });
});
