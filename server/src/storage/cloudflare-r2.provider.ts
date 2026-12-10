import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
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

export type R2BucketPurpose = 'vault' | 'hot_cache';

export interface CloudflareR2ProviderOptions {
  purpose: R2BucketPurpose;
  bucket: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  signedUrlTtlSec?: number;
  requestTimeoutMs?: number;
  s3Client?: S3Client;
  presignFn?: typeof getSignedUrl;
}

export interface R2BucketHealthResult {
  provider: 'cloudflare_r2';
  purpose: R2BucketPurpose;
  bucket: string | null;
  status: 'unconfigured' | 'healthy' | 'unavailable';
  accessible: boolean;
  latencyMs: number;
  error?: string;
}

const HEALTH_CACHE_TTL_MS = 10_000;

export class CloudflareR2Provider implements StorageProvider {
  public readonly backend: StorageTarget = 'cloudflare_r2';
  public readonly purpose: R2BucketPurpose;
  private readonly logger: Logger;
  private readonly bucket: string;
  private readonly endpoint?: string;
  private readonly region: string;
  private readonly signedUrlTtlSec: number;
  private readonly requestTimeoutMs: number;
  private readonly configured: boolean;
  private readonly client: S3Client | null;
  private readonly presignFn: typeof getSignedUrl;

  private cachedHealth?: { expiresAt: number; result: R2BucketHealthResult };

  constructor(options: CloudflareR2ProviderOptions) {
    this.purpose = options.purpose;
    this.bucket = (options.bucket || '').trim();
    this.endpoint = options.endpoint?.trim();
    this.region = options.region?.trim() || 'auto';
    this.signedUrlTtlSec = options.signedUrlTtlSec ?? 900;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.presignFn = options.presignFn ?? getSignedUrl;
    this.logger = new Logger(`CloudflareR2Provider:${this.purpose}`);

    if (options.s3Client) {
      this.client = options.s3Client;
      this.configured = Boolean(this.bucket);
    } else {
      const hasCreds = Boolean(
        options.accessKeyId?.trim() &&
          options.secretAccessKey?.trim() &&
          this.endpoint &&
          this.bucket,
      );
      this.configured = hasCreds;
      this.client = hasCreds
        ? new S3Client({
            region: this.region,
            endpoint: this.endpoint,
            credentials: {
              accessKeyId: options.accessKeyId!.trim(),
              secretAccessKey: options.secretAccessKey!.trim(),
            },
          })
        : null;
    }
  }

  public isConfigured(): boolean {
    return this.configured && this.client !== null;
  }

  public getBucketName(): string {
    return this.bucket;
  }

  public normalizeKey(key: string): string {
    if (!key || typeof key !== 'string') {
      throw new BadRequestException('Storage key must be a non-empty string.');
    }
    if (key.includes('\0')) {
      throw new BadRequestException('Storage key contains invalid null byte.');
    }
    if (/(%2e%2e|%2f|%5c)/i.test(key)) {
      throw new BadRequestException(`Invalid storage key (encoded traversal rejected): ${key}`);
    }

    const normalizedSlashes = key.replace(/\\/g, '/').trim();
    if (
      !normalizedSlashes ||
      normalizedSlashes.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalizedSlashes)
    ) {
      throw new BadRequestException(`Storage key must be relative: ${key}`);
    }

    const segments = normalizedSlashes.split('/').filter((s) => s.length > 0);
    if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
      throw new BadRequestException(`Invalid storage key (path traversal rejected): ${key}`);
    }

    return segments.join('/');
  }

  private requireClient(): S3Client {
    if (!this.configured || !this.client) {
      throw new ServiceUnavailableException(
        `Cloudflare R2 (${this.purpose}) is not configured. Check R2 credentials, endpoint, and bucket.`,
      );
    }
    return this.client;
  }

  public async writeFromFile(
    key: string,
    localSourcePath: string,
    options?: StorageWriteOptions,
  ): Promise<StorageObjectStat> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);

    const stat = await fs.promises.stat(localSourcePath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new NotFoundException(`Local source file not found for R2 upload: ${localSourcePath}`);
    }

    const contentType = options?.contentType || this.inferContentType(normalizedKey);
    const fileStream = fs.createReadStream(localSourcePath);

    try {
      const response = await client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: normalizedKey,
          Body: fileStream,
          ContentLength: stat.size,
          ContentType: contentType,
        }),
        { abortSignal: AbortSignal.timeout(Math.max(this.requestTimeoutMs, 60_000)) },
      );

      return {
        sizeBytes: stat.size,
        etag: this.cleanEtag(response?.ETag),
        contentType,
        lastModified: new Date(),
      };
    } catch (err) {
      throw this.mapS3Error(err, `upload ${normalizedKey}`);
    } finally {
      fileStream.destroy();
    }
  }

  public async writeBuffer(
    key: string,
    data: Buffer,
    options?: StorageWriteOptions,
  ): Promise<StorageObjectStat> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);
    const contentType = options?.contentType || this.inferContentType(normalizedKey);

    try {
      const response = await client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: normalizedKey,
          Body: data,
          ContentLength: data.length,
          ContentType: contentType,
        }),
        { abortSignal: AbortSignal.timeout(Math.max(this.requestTimeoutMs, 30_000)) },
      );

      return {
        sizeBytes: data.length,
        etag: this.cleanEtag(response?.ETag),
        contentType,
        lastModified: new Date(),
      };
    } catch (err) {
      throw this.mapS3Error(err, `upload buffer ${normalizedKey}`);
    }
  }

  public async readStream(
    key: string,
    options?: StorageReadStreamOptions,
  ): Promise<NodeJS.ReadableStream> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);
    const hasRange = options?.start !== undefined && options?.end !== undefined;
    const timeoutSignal = AbortSignal.timeout(Math.max(this.requestTimeoutMs, 60_000));
    const combinedSignal =
      options?.abortSignal && typeof (AbortSignal as any).any === 'function'
        ? (AbortSignal as any).any([timeoutSignal, options.abortSignal])
        : options?.abortSignal ?? timeoutSignal;

    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: normalizedKey,
          ...(hasRange ? { Range: `bytes=${options!.start}-${options!.end}` } : {}),
        }),
        { abortSignal: combinedSignal },
      );

      if (!response.Body) {
        throw new NotFoundException(`Object body empty in R2: ${normalizedKey}`);
      }

      let stream: NodeJS.ReadableStream;
      if (response.Body instanceof Readable) {
        stream = response.Body;
      } else if (typeof (response.Body as any).transformToWebStream === 'function') {
        stream = Readable.fromWeb((response.Body as any).transformToWebStream());
      } else {
        stream = response.Body as unknown as NodeJS.ReadableStream;
      }

      if (options?.abortSignal && typeof (stream as any).destroy === 'function') {
        const onAbort = () => {
          if (!(stream as any).destroyed) {
            (stream as any).destroy();
          }
        };
        if (options.abortSignal.aborted) {
          onAbort();
        } else {
          options.abortSignal.addEventListener('abort', onAbort, { once: true });
          (stream as any).once?.('close', () => {
            options.abortSignal?.removeEventListener('abort', onAbort);
          });
        }
      }

      return stream;
    } catch (err) {
      if (err instanceof NotFoundException) {
        throw err;
      }
      throw this.mapS3Error(err, `read ${normalizedKey}`);
    }
  }

  public async getReadableInput(
    key: string,
    options?: StorageReadInputOptions,
  ): Promise<StorageReadableInput> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);
    const expiresIn = Math.max(60, options?.ttlSeconds ?? this.signedUrlTtlSec);
    const expiresAtMs = Date.now() + expiresIn * 1000;

    try {
      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: normalizedKey,
      });
      const signedUrl = await this.presignFn(client, command, { expiresIn });
      return {
        type: 'url',
        target: signedUrl,
        expiresAtMs,
        providerBackend: 'cloudflare_r2',
        storageKey: normalizedKey,
      };
    } catch (err) {
      throw this.mapS3Error(err, `presign ${normalizedKey}`);
    }
  }

  public async delete(key: string): Promise<boolean> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);

    const existing = await this.headObject(normalizedKey);
    if (!existing) {
      return false;
    }

    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: normalizedKey,
        }),
        { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
      );
      return true;
    } catch (err) {
      throw this.mapS3Error(err, `delete ${normalizedKey}`);
    }
  }

  public async exists(key: string): Promise<boolean> {
    const stat = await this.headObject(key);
    return stat !== null;
  }

  public async headObject(key: string): Promise<StorageObjectStat | null> {
    const client = this.requireClient();
    const normalizedKey = this.normalizeKey(key);

    try {
      const response = await client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: normalizedKey,
        }),
        { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
      );
      return {
        sizeBytes: Number(response.ContentLength ?? 0),
        etag: this.cleanEtag(response.ETag),
        contentType: response.ContentType,
        lastModified: response.LastModified,
      };
    } catch (err: any) {
      if (this.isNotFoundError(err)) {
        return null;
      }
      throw this.mapS3Error(err, `head ${normalizedKey}`);
    }
  }

  public async healthCheck(): Promise<StorageHealthReport> {
    const bucketHealth = await this.checkBucketHealth();
    return {
      backend: this.backend,
      accessible: bucketHealth.accessible,
      latencyMs: bucketHealth.latencyMs,
      ...(bucketHealth.error ? { error: bucketHealth.error } : {}),
    };
  }

  public async checkBucketHealth(force = false): Promise<R2BucketHealthResult> {
    if (!this.isConfigured()) {
      return {
        provider: 'cloudflare_r2',
        purpose: this.purpose,
        bucket: this.bucket || null,
        status: 'unconfigured',
        accessible: false,
        latencyMs: 0,
        error: 'Cloudflare R2 credentials or bucket name not configured.',
      };
    }

    if (!force && this.cachedHealth && Date.now() < this.cachedHealth.expiresAt) {
      return this.cachedHealth.result;
    }

    const started = performance.now();
    try {
      await this.client!.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
        { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
      );
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      const result: R2BucketHealthResult = {
        provider: 'cloudflare_r2',
        purpose: this.purpose,
        bucket: this.bucket,
        status: 'healthy',
        accessible: true,
        latencyMs,
      };
      this.cachedHealth = { expiresAt: Date.now() + HEALTH_CACHE_TTL_MS, result };
      return result;
    } catch (err: any) {
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      const sanitized = this.sanitizeErrorMessage(err);
      this.logger.warn(
        `R2 HeadBucket failed for bucket "${this.bucket}" (${latencyMs}ms): ${sanitized}`,
      );
      const result: R2BucketHealthResult = {
        provider: 'cloudflare_r2',
        purpose: this.purpose,
        bucket: this.bucket,
        status: 'unavailable',
        accessible: false,
        latencyMs,
        error: sanitized,
      };
      this.cachedHealth = { expiresAt: Date.now() + HEALTH_CACHE_TTL_MS, result };
      return result;
    }
  }

  private isNotFoundError(err: any): boolean {
    const name = String(err?.name || err?.Code || '');
    const status = err?.$metadata?.httpStatusCode;
    return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
  }

  private sanitizeErrorMessage(err: any): string {
    const name = String(err?.name || err?.Code || '');
    const code = String(err?.code || '');
    const status = err?.$metadata?.httpStatusCode;

    if (
      name === 'TimeoutError' ||
      name === 'AbortError' ||
      code === 'ETIMEDOUT' ||
      code === 'ESOCKETTIMEDOUT'
    ) {
      return 'R2 request timed out';
    }
    if (
      status === 403 ||
      name === 'AccessDenied' ||
      name === 'InvalidAccessKeyId' ||
      name === 'SignatureDoesNotMatch'
    ) {
      return 'R2 access denied or invalid credentials';
    }
    if (status === 404 || name === 'NoSuchBucket' || name === 'NotFound') {
      return 'R2 bucket or object not found';
    }
    if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN') {
      return 'R2 network connection failed';
    }
    return 'R2 storage service unavailable';
  }

  private mapS3Error(err: any, operation: string): Error {
    if (err instanceof BadRequestException || err instanceof NotFoundException) {
      return err;
    }
    if (this.isNotFoundError(err)) {
      return new NotFoundException(`Object not found in R2 (${this.purpose}): ${operation}`);
    }
    const sanitized = this.sanitizeErrorMessage(err);
    this.logger.warn(`R2 ${operation} failed (${this.bucket}): ${sanitized}`);
    return new ServiceUnavailableException(`${sanitized} (${operation})`);
  }

  public async listObjects(options?: {
    prefix?: string;
    continuationToken?: string;
    maxKeys?: number;
  }): Promise<{
    objects: Array<{
      key: string;
      sizeBytes: number;
      lastModified: Date | null;
      etag: string | null;
    }>;
    nextContinuationToken: string | null;
    isTruncated: boolean;
  }> {
    const client = this.requireClient();
    const maxKeys = Math.min(500, Math.max(1, options?.maxKeys ?? 200));

    try {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          ...(options?.prefix ? { Prefix: options.prefix } : {}),
          ...(options?.continuationToken
            ? { ContinuationToken: options.continuationToken }
            : {}),
          MaxKeys: maxKeys,
        }),
      );

      const objects = (response.Contents || [])
        .filter((obj: { Key?: string }) => typeof obj.Key === 'string' && obj.Key.length > 0 && !obj.Key.endsWith('/'))
        .map((obj: { Key?: string; Size?: number; LastModified?: Date; ETag?: string }) => ({
          key: obj.Key!,
          sizeBytes: Number(obj.Size ?? 0),
          lastModified: obj.LastModified ?? null,
          etag: this.cleanEtag(obj.ETag) ?? null,
        }));

      return {
        objects,
        nextContinuationToken: response.NextContinuationToken ?? null,
        isTruncated: Boolean(response.IsTruncated),
      };
    } catch (err: unknown) {
      throw this.mapS3Error(err, 'listObjects');
    }
  }

  private cleanEtag(etag?: string): string | undefined {
    return etag ? etag.replace(/^"+|"+$/g, '') : undefined;
  }

  private inferContentType(key: string): string {
    const ext = path.extname(key).toLowerCase();
    switch (ext) {
      case '.flac':
        return 'audio/flac';
      case '.mp3':
        return 'audio/mpeg';
      case '.m4a':
      case '.aac':
        return 'audio/mp4';
      case '.ogg':
        return 'audio/ogg';
      case '.opus':
        return 'audio/opus';
      case '.wav':
        return 'audio/wav';
      case '.webp':
        return 'image/webp';
      case '.png':
        return 'image/png';
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      default:
        return 'application/octet-stream';
    }
  }
}
