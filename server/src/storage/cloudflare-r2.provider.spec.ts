import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { CloudflareR2Provider } from './cloudflare-r2.provider';
import { LocalDiskProvider } from './local-disk.provider';
import { StorageConfigService } from './storage-config.service';
import { StorageService } from './storage.service';

describe('CloudflareR2Provider', () => {
  let mockSend: jest.Mock;
  let mockPresign: jest.Mock;
  let provider: CloudflareR2Provider;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'afterhours-r2-test-'));
    mockSend = jest.fn();
    mockPresign = jest.fn().mockResolvedValue('https://signed.example.r2.dev/vault/track.flac?X-Amz-Signature=abc');

    provider = new CloudflareR2Provider({
      purpose: 'vault',
      bucket: 'afterhours-vault',
      endpoint: 'https://test-account.r2.cloudflarestorage.com',
      region: 'auto',
      s3Client: { send: mockSend } as unknown as S3Client,
      presignFn: mockPresign as any,
    });
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  it('rejects path traversal, null bytes, encoded traversal, and absolute keys', () => {
    const badKeys = [
      '',
      '../escape.flac',
      'vault/%2e%2e/escape.flac',
      '/abs/path.flac',
      'C:\\abs\\path.flac',
      'vault/bad\0.flac',
    ];
    for (const key of badKeys) {
      expect(() => provider.normalizeKey(key)).toThrow(BadRequestException);
    }
  });

  it('uploads a file via stream without buffering into memory', async () => {
    const srcPath = path.join(tempDir, 'sample.flac');
    await fs.promises.writeFile(srcPath, Buffer.from('flac-stream-payload'));
    mockSend.mockResolvedValueOnce({ ETag: '"etag-file-123"' });

    const stat = await provider.writeFromFile('vault/imported/sample.flac', srcPath);

    expect(mockSend).toHaveBeenCalledTimes(1);
    const cmd = mockSend.mock.calls[0][0];
    expect(cmd).toBeInstanceOf(PutObjectCommand);
    expect(cmd.input.Bucket).toBe('afterhours-vault');
    expect(cmd.input.Key).toBe('vault/imported/sample.flac');
    expect(cmd.input.ContentLength).toBe(19);
    expect(cmd.input.ContentType).toBe('audio/flac');
    expect(stat.sizeBytes).toBe(19);
    expect(stat.etag).toBe('etag-file-123');
  });

  it('uploads a buffer with PutObjectCommand', async () => {
    mockSend.mockResolvedValueOnce({ ETag: '"etag-buf-456"' });
    const stat = await provider.writeBuffer(
      'vault/artwork/cover.jpg',
      Buffer.from('jpeg-bytes'),
    );

    const cmd = mockSend.mock.calls[0][0];
    expect(cmd).toBeInstanceOf(PutObjectCommand);
    expect(cmd.input.Bucket).toBe('afterhours-vault');
    expect(cmd.input.ContentType).toBe('image/jpeg');
    expect(stat.sizeBytes).toBe(10);
    expect(stat.etag).toBe('etag-buf-456');
  });

  it('propagates upload failure cleanly without reporting success', async () => {
    mockSend.mockRejectedValueOnce(Object.assign(new Error('AccessDenied'), { name: 'AccessDenied' }));
    await expect(
      provider.writeBuffer('vault/imported/fail.mp3', Buffer.from('abc')),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('reads an object stream and throws NotFoundException when missing', async () => {
    mockSend.mockResolvedValueOnce({ Body: Readable.from([Buffer.from('audio-chunk')]) });
    const stream = await provider.readStream('vault/imported/track.mp3');
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString()).toBe('audio-chunk');

    mockSend.mockRejectedValueOnce(
      Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }),
    );
    await expect(provider.readStream('vault/imported/missing.mp3')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('returns headObject metadata and null for missing objects', async () => {
    const modified = new Date('2026-11-29T12:00:00Z');
    mockSend.mockResolvedValueOnce({
      ContentLength: 4096,
      ETag: '"head-etag"',
      ContentType: 'audio/mpeg',
      LastModified: modified,
    });

    const stat = await provider.headObject('vault/imported/track.mp3');
    expect(mockSend.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    expect(stat).toEqual({
      sizeBytes: 4096,
      etag: 'head-etag',
      contentType: 'audio/mpeg',
      lastModified: modified,
    });

    mockSend.mockRejectedValueOnce(
      Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }),
    );
    expect(await provider.headObject('vault/imported/missing.mp3')).toBeNull();
    expect(await provider.exists('vault/imported/missing.mp3').catch(() => false)).toBe(false);
  });

  it('deletes only when object exists and targets the bound bucket', async () => {
    mockSend
      .mockResolvedValueOnce({ ContentLength: 100 }) // headObject
      .mockResolvedValueOnce({}); // deleteObject

    const deleted = await provider.delete('vault/imported/track.mp3');
    expect(deleted).toBe(true);
    expect(mockSend.mock.calls[1][0]).toBeInstanceOf(DeleteObjectCommand);
    expect(mockSend.mock.calls[1][0].input.Bucket).toBe('afterhours-vault');

    mockSend.mockRejectedValueOnce(
      Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }),
    );
    expect(await provider.delete('vault/imported/missing.mp3')).toBe(false);
  });

  it('generates presigned URLs in getReadableInput', async () => {
    const input = await provider.getReadableInput('vault/imported/track.flac', { ttlSeconds: 600 });
    expect(input).toMatchObject({
      type: 'url',
      target: 'https://signed.example.r2.dev/vault/track.flac?X-Amz-Signature=abc',
      providerBackend: 'cloudflare_r2',
      storageKey: 'vault/imported/track.flac',
    });
    expect(typeof input.expiresAtMs).toBe('number');
    expect(mockPresign).toHaveBeenCalledTimes(1);
    const [, cmd, opts] = mockPresign.mock.calls[0];
    expect(cmd).toBeInstanceOf(GetObjectCommand);
    expect(cmd.input.Bucket).toBe('afterhours-vault');
    expect(opts).toEqual({ expiresIn: 600 });
  });

  it('measures HeadBucket health and sanitizes failures', async () => {
    mockSend.mockResolvedValueOnce({});
    const ok = await provider.checkBucketHealth(true);
    expect(mockSend.mock.calls[0][0]).toBeInstanceOf(HeadBucketCommand);
    expect(ok.status).toBe('healthy');
    expect(ok.accessible).toBe(true);
    expect(ok.bucket).toBe('afterhours-vault');
    expect(ok.latencyMs).toBeGreaterThanOrEqual(1);

    mockSend.mockRejectedValueOnce(
      Object.assign(new Error('Secret leak attempt: AKIA12345'), {
        name: 'InvalidAccessKeyId',
        $metadata: { httpStatusCode: 403 },
      }),
    );
    const failed = await provider.checkBucketHealth(true);
    expect(failed.status).toBe('unavailable');
    expect(failed.accessible).toBe(false);
    expect(failed.error).toBe('R2 access denied or invalid credentials');
    expect(failed.error).not.toContain('AKIA12345');
  });

  it('fails clearly when R2 credentials are missing and never falls back to local_disk', async () => {
    const unconfigured = new CloudflareR2Provider({
      purpose: 'vault',
      bucket: 'afterhours-vault',
    });
    expect(unconfigured.isConfigured()).toBe(false);
    const health = await unconfigured.checkBucketHealth(true);
    expect(health.status).toBe('unconfigured');
    await expect(unconfigured.readStream('vault/a.mp3')).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(unconfigured.getReadableInput('vault/a.mp3')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});

describe('StorageService Bucket Routing & Policy Guards', () => {
  it('routes Vault and Hot Cache to separate R2 buckets when configured', async () => {
    const cfg = {
      get: jest.fn((key: string) => {
        if (key === 'storage.dataDir') return path.join(os.tmpdir(), 'afterhours-r2-routing');
        if (key === 'r2') {
          return {
            accessKeyId: 'test-access-key',
            secretAccessKey: 'test-secret-key',
            endpoint: 'https://test.r2.cloudflarestorage.com',
            region: 'auto',
            vaultBucket: 'afterhours-vault',
            hotCacheBucket: 'afterhours-hot-cache',
          };
        }
        if (key === 'r2.isVaultConfigured') return true;
        if (key === 'r2.isHotCacheConfigured') return true;
        return undefined;
      }),
    } as unknown as ConfigService;

    const localDisk = new LocalDiskProvider(cfg);
    const storageConfig = new StorageConfigService(undefined, undefined, cfg);
    const storageService = new StorageService(localDisk, storageConfig, cfg);

    expect(storageService.getR2VaultProvider().getBucketName()).toBe('afterhours-vault');
    expect(storageService.getR2HotCacheProvider().getBucketName()).toBe('afterhours-hot-cache');

    // Defaults remain local_disk
    expect(await storageService.getVaultProvider()).toBe(localDisk);
    expect(await storageService.getHotCacheProvider()).toBe(localDisk);

    const r2Vault = storageService.getProvider('cloudflare_r2', 'vault') as CloudflareR2Provider;
    const r2HotCache = storageService.getProvider('cloudflare_r2', 'hot_cache') as CloudflareR2Provider;
    expect(r2Vault.getBucketName()).toBe('afterhours-vault');
    expect(r2HotCache.getBucketName()).toBe('afterhours-hot-cache');
    expect(r2Vault).not.toBe(r2HotCache);
  });

  it('rejects switching policy to cloudflare_r2 when R2 credentials are missing', async () => {
    const cfg = {
      get: jest.fn(() => false),
    } as unknown as ConfigService;
    const storageConfig = new StorageConfigService(undefined, undefined, cfg);

    await expect(
      storageConfig.updatePolicy({ vaultTarget: 'cloudflare_r2' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      storageConfig.updatePolicy({ hotCacheTarget: 'cloudflare_r2' }),
    ).rejects.toThrow(BadRequestException);
  });
});
