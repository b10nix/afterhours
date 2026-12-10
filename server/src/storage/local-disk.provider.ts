import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  StorageHealthReport,
  StorageObjectStat,
  StorageProvider,
  StorageReadableInput,
  StorageReadInputOptions,
  StorageReadStreamOptions,
  StorageTarget,
  StorageWriteOptions,
} from './storage-provider.interface';

@Injectable()
export class LocalDiskProvider implements StorageProvider {
  public readonly backend: StorageTarget = 'local_disk';
  private readonly rootDir: string;
  private readonly allowedLegacyRoots: string[];

  constructor(private readonly configService?: ConfigService) {
    const configured =
      this.configService?.get<string>('storage.dataDir') ||
      process.env.DATA_DIR ||
      path.resolve(process.cwd(), 'data');
    this.rootDir = path.resolve(configured);

    const candidates = [
      this.rootDir,
      this.configService?.get<string>('storage.vaultDir') || process.env.VAULT_DIR,
      this.configService?.get<string>('storage.flacDir') || process.env.FLAC_DIR,
      this.configService?.get<string>('storage.cacheDir') || process.env.CACHE_DIR,
      '/app/data/vault',
      '/app/data/artwork',
      path.resolve(process.cwd(), 'data/vault'),
      path.resolve(process.cwd(), 'data/artwork'),
      path.resolve(process.cwd(), '../afterhours/cache/audio'),
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

    this.allowedLegacyRoots = Array.from(new Set(candidates.map((p) => path.resolve(p))));
  }

  public getRootDir(): string {
    return this.rootDir;
  }

  public getAllowedLegacyRoots(): string[] {
    return [...this.allowedLegacyRoots];
  }

  private assertNoEncodedTraversal(raw: string): void {
    if (/(%2e%2e|%2f|%5c)/i.test(raw)) {
      throw new BadRequestException(`Invalid storage key (encoded traversal rejected): ${raw}`);
    }
  }

  private isInsideRoot(candidate: string, root: string): boolean {
    return candidate === root || candidate.startsWith(root + path.sep);
  }

  /**
   * Normalizes and validates a relative storage key against rootDir, rejecting path traversal.
   */
  public resolveSafeKeyPath(key: string): string {
    if (!key || typeof key !== 'string') {
      throw new BadRequestException('Storage key must be a non-empty string.');
    }
    if (key.includes('\0')) {
      throw new BadRequestException('Storage key contains invalid null byte.');
    }
    this.assertNoEncodedTraversal(key);

    const normalizedSlashes = key.replace(/\\/g, '/').trim();
    if (!normalizedSlashes || normalizedSlashes.startsWith('/') || /^[a-zA-Z]:/.test(normalizedSlashes)) {
      throw new BadRequestException(`Storage key must be relative: ${key}`);
    }

    const segments = normalizedSlashes.split('/').filter((s) => s.length > 0);
    if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
      throw new BadRequestException(`Invalid storage key (path traversal rejected): ${key}`);
    }

    const resolved = path.resolve(this.rootDir, ...segments);
    if (!this.isInsideRoot(resolved, this.rootDir)) {
      throw new BadRequestException(`Storage key escapes root directory: ${key}`);
    }

    return resolved;
  }

  /**
   * Resolves either a portable relative storage key or a legacy absolute path within allowed roots.
   * Rejects traversal, encoded traversal, and arbitrary host absolute paths.
   */
  public resolveLegacyOrKeyPath(storageKey: string): string {
    if (!storageKey || typeof storageKey !== 'string' || storageKey.includes('\0')) {
      throw new BadRequestException('Invalid storage key.');
    }
    this.assertNoEncodedTraversal(storageKey);

    const normalizedSlashes = storageKey.replace(/\\/g, '/').trim();
    const segments = normalizedSlashes.split('/');
    if (segments.some((s) => s === '..')) {
      throw new BadRequestException(`Invalid storage key (path traversal rejected): ${storageKey}`);
    }

    if (path.isAbsolute(storageKey)) {
      const resolved = path.resolve(storageKey);
      const allowed = this.allowedLegacyRoots.some((root) => this.isInsideRoot(resolved, root));
      if (!allowed) {
        throw new BadRequestException(
          `Absolute storage path is outside permitted storage roots: ${storageKey}`,
        );
      }
      return resolved;
    }

    return this.resolveSafeKeyPath(storageKey);
  }

  /**
   * Ensures neither the target nor any existing ancestor directory is a symlink escaping allowedRoots.
   */
  private async assertNoSymlinkEscape(
    targetPath: string,
    allowedRoots: string[],
  ): Promise<void> {
    const resolvedAllowedRoots: string[] = [];
    for (const root of allowedRoots) {
      try {
        resolvedAllowedRoots.push(await fs.promises.realpath(root));
      } catch {
        resolvedAllowedRoots.push(path.resolve(root));
      }
    }

    // If the target itself exists, verify it is not a symlink and its realpath stays inside an allowed root.
    try {
      const lstat = await fs.promises.lstat(targetPath);
      if (lstat.isSymbolicLink()) {
        throw new BadRequestException(`Symlink storage target is not permitted: ${targetPath}`);
      }
      const realTarget = await fs.promises.realpath(targetPath);
      if (!resolvedAllowedRoots.some((root) => this.isInsideRoot(realTarget, root))) {
        throw new BadRequestException(`Storage target resolves outside permitted roots: ${targetPath}`);
      }
      return;
    } catch (err: any) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      if (err?.code !== 'ENOENT') {
        throw err;
      }
    }

    // Target does not exist yet: walk up to the nearest existing ancestor and verify its realpath.
    let current = path.dirname(targetPath);
    while (true) {
      try {
        const lstat = await fs.promises.lstat(current);
        if (lstat.isSymbolicLink()) {
          throw new BadRequestException(`Symlink parent directory is not permitted: ${current}`);
        }
        const realAncestor = await fs.promises.realpath(current);
        if (!resolvedAllowedRoots.some((root) => this.isInsideRoot(realAncestor, root))) {
          throw new BadRequestException(
            `Storage parent directory resolves outside permitted roots: ${current}`,
          );
        }
        return;
      } catch (err: any) {
        if (err instanceof BadRequestException) {
          throw err;
        }
        if (err?.code !== 'ENOENT') {
          throw err;
        }
        const parent = path.dirname(current);
        if (parent === current) {
          return;
        }
        current = parent;
      }
    }
  }

  public async writeFromFile(
    key: string,
    localSourcePath: string,
    _options?: StorageWriteOptions,
  ): Promise<StorageObjectStat> {
    const targetPath = this.resolveSafeKeyPath(key);
    await this.assertNoSymlinkEscape(targetPath, [this.rootDir]);

    const targetDir = path.dirname(targetPath);
    await fs.promises.mkdir(targetDir, { recursive: true });

    const partPath = `${targetPath}.part.${randomUUID()}`;
    try {
      await fs.promises.copyFile(localSourcePath, partPath);
      await fs.promises.rename(partPath, targetPath);
      const stat = await fs.promises.stat(targetPath);
      return {
        sizeBytes: stat.size,
        lastModified: stat.mtime,
      };
    } catch (err) {
      await fs.promises.unlink(partPath).catch(() => {});
      throw err;
    }
  }

  public async writeBuffer(
    key: string,
    data: Buffer,
    _options?: StorageWriteOptions,
  ): Promise<StorageObjectStat> {
    const targetPath = this.resolveSafeKeyPath(key);
    await this.assertNoSymlinkEscape(targetPath, [this.rootDir]);

    const targetDir = path.dirname(targetPath);
    await fs.promises.mkdir(targetDir, { recursive: true });

    const partPath = `${targetPath}.part.${randomUUID()}`;
    try {
      await fs.promises.writeFile(partPath, data);
      await fs.promises.rename(partPath, targetPath);
      const stat = await fs.promises.stat(targetPath);
      return {
        sizeBytes: stat.size,
        lastModified: stat.mtime,
      };
    } catch (err) {
      await fs.promises.unlink(partPath).catch(() => {});
      throw err;
    }
  }

  public async readStream(
    key: string,
    options?: StorageReadStreamOptions,
  ): Promise<NodeJS.ReadableStream> {
    const targetPath = this.resolveLegacyOrKeyPath(key);
    await this.assertNoSymlinkEscape(targetPath, this.allowedLegacyRoots);
    const stat = await fs.promises.stat(targetPath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new NotFoundException(`Object not found in local storage: ${key}`);
    }
    const streamOpts =
      options?.start !== undefined && options?.end !== undefined
        ? { start: options.start, end: options.end }
        : undefined;
    const stream = fs.createReadStream(targetPath, streamOpts);
    if (options?.abortSignal) {
      if (options.abortSignal.aborted) {
        stream.destroy();
      } else {
        const onAbort = () => {
          if (!stream.destroyed) {
            stream.destroy();
          }
        };
        options.abortSignal.addEventListener('abort', onAbort, { once: true });
        stream.once('close', () => {
          options.abortSignal?.removeEventListener('abort', onAbort);
        });
      }
    }
    return stream;
  }

  public async getReadableInput(
    key: string,
    _options?: StorageReadInputOptions,
  ): Promise<StorageReadableInput> {
    const targetPath = this.resolveLegacyOrKeyPath(key);
    await this.assertNoSymlinkEscape(targetPath, this.allowedLegacyRoots);
    const stat = await fs.promises.stat(targetPath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new NotFoundException(`Object not found in local storage: ${key}`);
    }
    return {
      type: 'path',
      target: targetPath,
      providerBackend: 'local_disk',
      storageKey: key,
    };
  }

  public async delete(key: string): Promise<boolean> {
    const targetPath = this.resolveLegacyOrKeyPath(key);
    await this.assertNoSymlinkEscape(targetPath, this.allowedLegacyRoots);
    try {
      await fs.promises.unlink(targetPath);
      return true;
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  public async exists(key: string): Promise<boolean> {
    try {
      const targetPath = this.resolveLegacyOrKeyPath(key);
      await this.assertNoSymlinkEscape(targetPath, this.allowedLegacyRoots);
      const stat = await fs.promises.stat(targetPath);
      return stat.isFile();
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      return false;
    }
  }

  public async headObject(key: string): Promise<StorageObjectStat | null> {
    try {
      const targetPath = this.resolveLegacyOrKeyPath(key);
      await this.assertNoSymlinkEscape(targetPath, this.allowedLegacyRoots);
      const stat = await fs.promises.stat(targetPath);
      if (!stat.isFile()) {
        return null;
      }
      return {
        sizeBytes: stat.size,
        lastModified: stat.mtime,
      };
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      return null;
    }
  }

  public async healthCheck(): Promise<StorageHealthReport> {
    const started = Date.now();
    try {
      await fs.promises.mkdir(this.rootDir, { recursive: true });
      await fs.promises.access(this.rootDir, fs.constants.R_OK | fs.constants.W_OK);

      let totalBytes: number | undefined;
      let freeBytes: number | undefined;
      let availableGb: number | undefined;

      if (typeof fs.promises.statfs === 'function') {
        const stats = await fs.promises.statfs(this.rootDir);
        const bsize = Number(stats.bsize || 0);
        totalBytes = Number(stats.blocks || 0) * bsize;
        freeBytes = Number(stats.bavail || stats.bfree || 0) * bsize;
        availableGb = Number((freeBytes / 1024 ** 3).toFixed(2));
      }

      return {
        backend: this.backend,
        accessible: true,
        latencyMs: Date.now() - started,
        totalBytes,
        freeBytes,
        availableGb,
      };
    } catch (err: any) {
      return {
        backend: this.backend,
        accessible: false,
        latencyMs: Date.now() - started,
        error: err?.message || 'Local storage directory is inaccessible',
      };
    }
  }
}
