export type StorageTarget = 'local_disk' | 'cloudflare_r2';

export interface StorageObjectStat {
  sizeBytes: number;
  etag?: string;
  contentType?: string;
  lastModified?: Date;
}

export interface StorageReadableInput {
  type: 'path' | 'url';
  target: string;
  headers?: Record<string, string>;
  expiresAtMs?: number;
  providerBackend?: StorageTarget;
  storageKey?: string;
}

export interface StorageHealthReport {
  backend: StorageTarget;
  accessible: boolean;
  latencyMs: number;
  totalBytes?: number;
  freeBytes?: number;
  availableGb?: number;
  error?: string;
}

export interface StorageWriteOptions {
  contentType?: string;
}

export interface StorageReadInputOptions {
  ttlSeconds?: number;
}

export interface StorageReadStreamOptions {
  start?: number;
  end?: number;
  abortSignal?: AbortSignal;
}

export interface StorageProvider {
  readonly backend: StorageTarget;

  /**
   * Atomically persists a file from a local temporary/source path to the given storage key.
   */
  writeFromFile(
    key: string,
    localSourcePath: string,
    options?: StorageWriteOptions,
  ): Promise<StorageObjectStat>;

  /**
   * Atomically persists an in-memory buffer to the given storage key.
   */
  writeBuffer(
    key: string,
    data: Buffer,
    options?: StorageWriteOptions,
  ): Promise<StorageObjectStat>;

  /**
   * Opens a readable stream (optionally bounded to a byte range) for the object at the given storage key.
   */
  readStream(key: string, options?: StorageReadStreamOptions): Promise<NodeJS.ReadableStream>;

  /**
   * Resolves a storage key to an FFmpeg/playback-consumable input (local path or signed URL).
   */
  getReadableInput(
    key: string,
    options?: StorageReadInputOptions,
  ): Promise<StorageReadableInput>;

  /**
   * Explicitly deletes an object at the given storage key. Returns true if deleted, false if missing.
   */
  delete(key: string): Promise<boolean>;

  /**
   * Checks whether an object exists at the given storage key.
   */
  exists(key: string): Promise<boolean>;

  /**
   * Returns object metadata if it exists, or null otherwise.
   */
  headObject(key: string): Promise<StorageObjectStat | null>;

  /**
   * Checks backend accessibility and capacity using real filesystem/provider stats.
   */
  healthCheck(): Promise<StorageHealthReport>;
}
