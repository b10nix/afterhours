import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Api, TelegramClient } from 'teleproto';
import {
  Logger as TeleprotoLogger,
  LogLevel as TeleprotoLogLevel,
} from 'teleproto/extensions/Logger';
import { StringSession } from 'teleproto/sessions';
import * as fs from 'fs';
import * as path from 'path';

export type TelegramVaultConnectionState =
  | 'unconfigured'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'unauthorized'
  | 'error';

export interface TelegramVaultAccountSummary {
  isBot: false;
  userId: string;
  username: string | null;
}

export interface TelegramVaultChannelInfo {
  chatId: string;
  title: string | null;
  username: string | null;
  participantCount: number | null;
  accessConfirmed: boolean;
}

export interface TelegramVaultAudioMessageMeta {
  chatId: string;
  messageId: number;
  telegramDocumentId: string | null;
  accessHash: string | null;
  fileUniqueId: string | null;
  mimeType: string | null;
  audioFormat: string | null;
  fileSizeBytes: string | null;
  durationSec: number | null;
  filename: string | null;
  title: string | null;
  performer: string | null;
  messageDate: Date | null;
}

export interface TelegramBatchFetchOptions {
  minId?: number;
  maxId?: number;
  limit?: number;
}

export interface TelegramBatchFetchResult {
  rawCount: number;
  totalInChannel: number | null;
  inRangeMessages: any[];
  maxMessageId: number | null;
  hasMore: boolean;
}

export interface TelegramVaultAdapterStatus {
  isConfigured: boolean;
  sessionMode: 'user_mtproto';
  connectionState: TelegramVaultConnectionState;
  hasApiId: boolean;
  hasApiHash: boolean;
  hasChatId: boolean;
  hasDedicatedUserSession: boolean;
  chatId: string | null;
  account: TelegramVaultAccountSummary | null;
  lastError: string | null;
  lastConnectedAt: string | null;
}

export interface TelegramIterMessagesOptions {
  limit?: number;
  offsetId?: number;
  minId?: number;
  maxId?: number;
  reverse?: boolean;
  waitTime?: number;
}

export interface TeleprotoClientLike {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  destroy?(): Promise<void>;
  checkAuthorization(): Promise<boolean>;
  getMe(): Promise<any>;
  getEntity(entity: any): Promise<any>;
  getMessages(entity: any, params?: Record<string, any>): Promise<any>;
  iterMessages(entity: any, params?: Record<string, any>): AsyncIterable<any>;
  iterDownload?(file: any, params?: Record<string, any>): AsyncGenerator<Buffer, void, unknown>;
  downloadMedia?(media: any, params?: Record<string, any>): Promise<Buffer | string | undefined>;
  connected?: boolean;
}

interface TelegramVaultResolvedConfig {
  apiId?: number;
  apiHash?: string;
  chatId?: string;
  stringSession?: string;
  isConfigured: boolean;
}

const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  '.flac',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.aiff',
]);

const SUPPORTED_AUDIO_MIME_FORMAT_MAP: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'application/flac': 'flac',
  'application/x-flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
};

class RedactingTeleprotoLogger extends TeleprotoLogger {
  constructor(
    private readonly nestLogger: Logger,
    private readonly redactFn: (text: string) => string,
  ) {
    super(TeleprotoLogLevel.WARN);
  }

  public override log(
    level: TeleprotoLogLevel,
    message: string,
    error?: unknown,
  ): void {
    const safeMsg = this.redactFn(String(message || ''));
    const safeErr =
      error !== undefined
        ? ` (${this.redactFn(error instanceof Error ? error.message : String(error))})`
        : '';
    const line = `[teleproto] ${safeMsg}${safeErr}`;

    if (level === TeleprotoLogLevel.ERROR) {
      this.nestLogger.error(line);
    } else if (level === TeleprotoLogLevel.WARN) {
      this.nestLogger.warn(line);
    } else if (level === TeleprotoLogLevel.INFO) {
      this.nestLogger.log(line);
    } else if (level === TeleprotoLogLevel.DEBUG) {
      this.nestLogger.debug(line);
    }
  }
}

@Injectable()
export class TelegramVaultAdapter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramVaultAdapter.name);

  private client: TeleprotoClientLike | null = null;
  private connectionState: TelegramVaultConnectionState = 'unconfigured';
  private connectingPromise: Promise<boolean> | null = null;
  private accountSummary: TelegramVaultAccountSummary | null = null;
  private lastError: string | null = null;
  private lastConnectedAt: string | null = null;

  constructor(private readonly configService: ConfigService) {}

  private resolveConfig(): TelegramVaultResolvedConfig {
    const cfg = this.configService.get<TelegramVaultResolvedConfig>('telegramVault');
    const apiId = cfg?.apiId && Number.isInteger(cfg.apiId) && cfg.apiId > 0 ? cfg.apiId : undefined;
    const apiHash = cfg?.apiHash?.trim() || undefined;
    const chatId = cfg?.chatId?.trim() || undefined;
    const stringSession = cfg?.stringSession?.trim() || undefined;

    return {
      apiId,
      apiHash,
      chatId,
      stringSession,
      isConfigured: Boolean(apiId && apiHash && chatId && stringSession),
    };
  }

  public redactSecrets(input: string): string {
    if (!input) return '';
    let redacted = input;
    const cfg = this.configService.get<TelegramVaultResolvedConfig>('telegramVault');
    const botToken = this.configService.get<string>('auth.telegramBotToken');

    const secrets = [cfg?.apiHash, cfg?.stringSession, botToken].filter(
      (s): s is string => typeof s === 'string' && s.length >= 6,
    );
    for (const secret of secrets) {
      redacted = redacted.split(secret).join('[REDACTED]');
    }

    // Defensive redaction of teleproto/GramJS StringSession-like payloads (starts with "1" + long base64url)
    redacted = redacted.replace(/\b1[A-Za-z0-9+/=_-]{40,}\b/g, '[REDACTED_SESSION]');
    return redacted;
  }

  public isConfigured(): boolean {
    return this.resolveConfig().isConfigured;
  }

  public isConnected(): boolean {
    return this.connectionState === 'connected' && Boolean(this.client?.connected);
  }

  public getStatus(): TelegramVaultAdapterStatus {
    const cfg = this.resolveConfig();
    const state: TelegramVaultConnectionState = cfg.isConfigured
      ? this.connectionState === 'unconfigured'
        ? 'disconnected'
        : this.connectionState
      : 'unconfigured';

    return {
      isConfigured: cfg.isConfigured,
      sessionMode: 'user_mtproto',
      connectionState: state,
      hasApiId: Boolean(cfg.apiId),
      hasApiHash: Boolean(cfg.apiHash),
      hasChatId: Boolean(cfg.chatId),
      hasDedicatedUserSession: Boolean(cfg.stringSession),
      chatId: cfg.chatId || null,
      account: this.accountSummary,
      lastError: this.lastError,
      lastConnectedAt: this.lastConnectedAt,
    };
  }

  public async onModuleInit(): Promise<void> {
    const cfg = this.resolveConfig();
    if (!cfg.isConfigured) {
      this.connectionState = 'unconfigured';
      this.accountSummary = null;
      this.lastError = null;
      this.logger.log(
        'Telegram Vault MTProto adapter in disconnected/no-op mode (missing dedicated V2 user StringSession or MTProto config).',
      );
      return;
    }

    const env = this.configService.get<string>('env');
    if (env === 'test') {
      this.connectionState = 'disconnected';
      return;
    }

    // Non-blocking startup connection so MTProto network issues never fail HTTP readiness.
    void this.connect().catch((err: unknown) => {
      const msg = this.redactSecrets(err instanceof Error ? err.message : String(err));
      this.logger.warn(`Deferred Telegram Vault startup connection failed: ${msg}`);
    });
  }

  public async onModuleDestroy(): Promise<void> {
    await this.disconnect();
  }

  protected createTeleprotoClient(
    stringSession: string,
    apiId: number,
    apiHash: string,
  ): TeleprotoClientLike {
    const baseLogger = new RedactingTeleprotoLogger(this.logger, (msg) =>
      this.redactSecrets(msg),
    );
    return new TelegramClient(new StringSession(stringSession), apiId, apiHash, {
      connectionRetries: 3,
      retryDelay: 1000,
      autoReconnect: true,
      floodSleepThreshold: 0,
      baseLogger,
    }) as unknown as TeleprotoClientLike;
  }

  /**
   * Connects using a pre-generated, dedicated V2 User MTProto StringSession.
   * Never performs interactive login and never falls back to TELEGRAM_BOT_TOKEN.
   */
  public async connect(): Promise<boolean> {
    const cfg = this.resolveConfig();
    if (!cfg.isConfigured || !cfg.apiId || !cfg.apiHash || !cfg.stringSession) {
      this.connectionState = 'unconfigured';
      this.accountSummary = null;
      this.lastError = null;
      return false;
    }

    if (this.isConnected() && this.accountSummary) {
      return true;
    }

    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.connectingPromise = this.performConnect(cfg.stringSession, cfg.apiId, cfg.apiHash);
    try {
      return await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  private async performConnect(
    stringSession: string,
    apiId: number,
    apiHash: string,
  ): Promise<boolean> {
    await this.disconnect();

    this.connectionState = 'connecting';
    this.lastError = null;

    let client: TeleprotoClientLike | null = null;
    try {
      client = this.createTeleprotoClient(stringSession, apiId, apiHash);
      await client.connect();

      const authorized = await client.checkAuthorization();
      if (!authorized) {
        this.connectionState = 'unauthorized';
        this.accountSummary = null;
        this.lastError =
          'Dedicated user MTProto session is not authorized or has expired. Re-generate TELEGRAM_VAULT_STRING_SESSION interactively.';
        await this.safeCloseClient(client);
        return false;
      }

      const me = await client.getMe();
      if (me?.bot) {
        this.connectionState = 'unauthorized';
        this.accountSummary = null;
        this.lastError =
          'Configured TELEGRAM_VAULT_STRING_SESSION belongs to a bot account; a dedicated User MTProto session is required.';
        this.logger.error(this.lastError);
        await this.safeCloseClient(client);
        return false;
      }

      this.client = client;
      this.connectionState = 'connected';
      this.accountSummary = {
        isBot: false,
        userId: me?.id !== undefined && me?.id !== null ? String(me.id) : 'unknown',
        username: typeof me?.username === 'string' && me.username ? me.username : null,
      };
      this.lastConnectedAt = new Date().toISOString();
      this.lastError = null;

      this.logger.log(
        `Telegram Vault MTProto user session connected (userId=${this.accountSummary.userId}).`,
      );
      return true;
    } catch (err: unknown) {
      const safeMsg = this.redactSecrets(err instanceof Error ? err.message : String(err));
      this.connectionState = 'error';
      this.accountSummary = null;
      this.lastError = safeMsg || 'MTProto connection failed';
      this.logger.warn(`Telegram Vault MTProto connection error: ${this.lastError}`);
      if (client) {
        await this.safeCloseClient(client);
      }
      return false;
    }
  }

  public async disconnect(): Promise<void> {
    const existing = this.client;
    this.client = null;
    this.accountSummary = null;

    if (existing) {
      await this.safeCloseClient(existing);
    }

    this.connectionState = this.isConfigured() ? 'disconnected' : 'unconfigured';
  }

  private async safeCloseClient(client: TeleprotoClientLike): Promise<void> {
    try {
      await client.disconnect();
    } catch {
      // Ignore disconnect errors during teardown
    }
    if (typeof client.destroy === 'function') {
      try {
        await client.destroy();
      } catch {
        // Ignore destroy errors during teardown
      }
    }
  }

  private resolveChatEntityPeer(): string {
    const cfg = this.resolveConfig();
    if (!cfg.chatId) {
      throw new Error('TELEGRAM_VAULT_CHAT_ID is not configured');
    }
    return cfg.chatId;
  }

  public async getChannelInfo(): Promise<TelegramVaultChannelInfo | null> {
    const cfg = this.resolveConfig();
    if (!cfg.isConfigured || !cfg.chatId) {
      return null;
    }
    if (!this.isConnected() || !this.client) {
      return null;
    }

    try {
      const entity = await this.client.getEntity(this.resolveChatEntityPeer());
      return {
        chatId: cfg.chatId,
        title: typeof entity?.title === 'string' ? entity.title : null,
        username: typeof entity?.username === 'string' && entity.username ? entity.username : null,
        participantCount:
          typeof entity?.participantsCount === 'number' ? entity.participantsCount : null,
        accessConfirmed: true,
      };
    } catch (err: unknown) {
      const safeMsg = this.redactSecrets(err instanceof Error ? err.message : String(err));
      this.lastError = `Failed to inspect Vault channel: ${safeMsg}`;
      this.logger.warn(this.lastError);
      return {
        chatId: cfg.chatId,
        title: null,
        username: null,
        participantCount: null,
        accessConfirmed: false,
      };
    }
  }

  /**
   * Fetches one bounded chronological batch of channel messages strictly newer than `minId`.
   * Preserves all message IDs (including non-audio messages) so checkpoints advance cleanly.
   */
  public async fetchChannelMessagesBatch(
    options: TelegramBatchFetchOptions = {},
  ): Promise<TelegramBatchFetchResult> {
    const cfg = this.resolveConfig();
    if (!cfg.isConfigured || !cfg.chatId) {
      throw new Error('Telegram Vault MTProto is not configured.');
    }

    if (!this.isConnected() || !this.client) {
      const connected = await this.connect();
      if (!connected || !this.client) {
        throw new Error(this.lastError || 'Telegram Vault MTProto client is not connected.');
      }
    }

    const minId = Math.max(0, options.minId ?? 0);
    const limit = Math.min(100, Math.max(1, options.limit ?? 50));
    const entity = await this.client.getEntity(this.resolveChatEntityPeer());

    const params: Record<string, any> = {
      limit,
      minId,
      reverse: true,
    };
    if (options.maxId !== undefined) {
      params.maxId = options.maxId;
    }

    const rawList = await this.client.getMessages(entity, params);
    const rawArray = Array.isArray(rawList) ? rawList : [];
    const totalInChannel =
      typeof rawList?.total === 'number' && Number.isFinite(rawList.total)
        ? rawList.total
        : null;

    const inRangeMessages = rawArray
      .filter(
        (m: any) =>
          m &&
          typeof m.id === 'number' &&
          m.id > minId &&
          (options.maxId === undefined || m.id < options.maxId),
      )
      .sort((a: any, b: any) => a.id - b.id);

    const maxMessageId =
      inRangeMessages.length > 0
        ? inRangeMessages[inRangeMessages.length - 1].id
        : null;

    // In reverse GetHistory, Telegram returns `< limit` raw messages when reaching channel head.
    // Check rawArray.length (not inRangeMessages.length) so filtered/service entries at the
    // end of a batch do not prematurely terminate multi-page scanning.
    const hasMore =
      rawArray.length >= limit && maxMessageId !== null && maxMessageId > minId;

    return {
      rawCount: rawArray.length,
      totalInChannel,
      inRangeMessages,
      maxMessageId,
      hasMore,
    };
  }

  /**
   * Enumerates audio message metadata from the configured Vault channel without downloading media payloads.
   */
  public async *iterMessages(
    options: TelegramIterMessagesOptions = {},
  ): AsyncGenerator<TelegramVaultAudioMessageMeta> {
    const cfg = this.resolveConfig();
    if (!cfg.isConfigured || !cfg.chatId) {
      return;
    }

    if (!this.isConnected() || !this.client) {
      const connected = await this.connect();
      if (!connected || !this.client) {
        return;
      }
    }

    const entity = await this.client.getEntity(this.resolveChatEntityPeer());
    const iterParams: Record<string, any> = {};
    if (options.limit !== undefined) iterParams.limit = options.limit;
    if (options.offsetId !== undefined) iterParams.offsetId = options.offsetId;
    if (options.minId !== undefined) iterParams.minId = options.minId;
    if (options.maxId !== undefined) iterParams.maxId = options.maxId;
    if (options.reverse !== undefined) iterParams.reverse = options.reverse;
    if (options.waitTime !== undefined) iterParams.waitTime = options.waitTime;

    for await (const message of this.client.iterMessages(entity, iterParams)) {
      const extracted = this.extractAudioMessageMeta(cfg.chatId, message);
      if (extracted) {
        yield extracted;
      }
    }
  }

  /**
   * Streams a specific Telegram Vault audio message to disk using Teleproto's iterDownload
   * in bounded 512KB chunks without buffering the entire file in memory.
   */
  public async downloadMessageToFile(
    chatId: string,
    messageId: number,
    destPartPath: string,
    options?: {
      signal?: AbortSignal;
      expectedSizeBytes?: number;
      onProgress?: (downloadedBytes: number, totalBytes: number) => void;
    },
  ): Promise<{ bytesWritten: number }> {
    const cfg = this.resolveConfig();
    if (this.connectionState !== 'connected' || !this.client) {
      throw new Error('Telegram Vault MTProto adapter is not connected.');
    }
    if (cfg.chatId && String(cfg.chatId) !== String(chatId)) {
      throw new Error(`Chat ID mismatch: expected ${cfg.chatId}, got ${chatId}`);
    }
    if (typeof this.client.iterDownload !== 'function') {
      throw new Error('Installed Teleproto client does not support streaming iterDownload.');
    }

    const entity = await this.client.getEntity(this.resolveChatEntityPeer());
    const messages = await this.client.getMessages(entity, { ids: [messageId] });
    const message = Array.isArray(messages) ? messages[0] : null;
    if (!message || (!message.media && !message.document)) {
      throw new Error(`Telegram message ${messageId} not found or contains no downloadable media.`);
    }

    const docSizeRaw =
      message.document?.size ??
      message.media?.document?.size ??
      options?.expectedSizeBytes ??
      0;
    const totalBytes = Number(docSizeRaw) || options?.expectedSizeBytes || 0;

    await fs.promises.mkdir(path.dirname(destPartPath), { recursive: true });
    const writeStream = fs.createWriteStream(destPartPath);
    let bytesWritten = 0;

    const closeStream = () =>
      new Promise<void>((resolve, reject) => {
        writeStream.end((err?: Error | null) => {
          if (err) reject(err);
          else resolve();
        });
      });

    try {
      const streamIter = this.client.iterDownload(message, {
        requestSize: 512 * 1024,
        signal: options?.signal,
      });

      for await (const chunk of streamIter) {
        if (options?.signal?.aborted) {
          throw new Error('Import download cancelled');
        }
        if (chunk && chunk.length > 0) {
          if (!writeStream.write(chunk)) {
            await new Promise<void>((resolve) => writeStream.once('drain', resolve));
          }
          bytesWritten += chunk.length;
          options?.onProgress?.(bytesWritten, totalBytes);
        }
      }

      await closeStream();
      return { bytesWritten };
    } catch (err) {
      writeStream.destroy();
      await fs.promises.unlink(destPartPath).catch(() => {});
      throw err;
    }
  }

  /**
   * Priority 2 Artwork: Inspects the Telegram audio message's document thumbnails,
   * selects the highest-resolution suitable PhotoSize, and downloads it to destTempPath.
   */
  public async downloadMessageThumbnail(
    chatId: string,
    messageId: number,
    destTempPath: string,
  ): Promise<{ downloaded: boolean; sizeBytes?: number }> {
    const cfg = this.resolveConfig();
    if (this.connectionState !== 'connected' || !this.client) {
      return { downloaded: false };
    }
    if (cfg.chatId && String(cfg.chatId) !== String(chatId)) {
      return { downloaded: false };
    }
    if (typeof this.client.downloadMedia !== 'function') {
      return { downloaded: false };
    }

    try {
      const entity = await this.client.getEntity(this.resolveChatEntityPeer());
      const messages = await this.client.getMessages(entity, { ids: [messageId] });
      const message = Array.isArray(messages) ? messages[0] : null;
      const doc = message?.document || message?.media?.document;
      const thumbs: any[] = Array.isArray(doc?.thumbs) ? doc.thumbs : [];
      if (thumbs.length === 0) {
        return { downloaded: false };
      }

      // Prefer full PhotoSize / PhotoCachedSize over PhotoStrippedSize; pick largest pixel area
      const candidates = thumbs
        .filter(
          (t) =>
            t &&
            (t instanceof Api.PhotoSize ||
              t?.className === 'PhotoSize' ||
              t instanceof Api.PhotoCachedSize ||
              t?.className === 'PhotoCachedSize' ||
              typeof t?.size === 'number' ||
              typeof t?.w === 'number'),
        )
        .sort((a, b) => {
          const areaA = (Number(a?.w) || 0) * (Number(a?.h) || 0) || Number(a?.size) || 0;
          const areaB = (Number(b?.w) || 0) * (Number(b?.h) || 0) || Number(b?.size) || 0;
          return areaB - areaA;
        });

      const bestThumb = candidates[0] || thumbs[thumbs.length - 1];
      if (!bestThumb) {
        return { downloaded: false };
      }

      const raw = await this.client.downloadMedia(message, { thumb: bestThumb });
      const buf = Buffer.isBuffer(raw) ? raw : typeof raw === 'string' ? Buffer.from(raw, 'binary') : null;
      if (!buf || buf.length === 0) {
        return { downloaded: false };
      }

      await fs.promises.mkdir(path.dirname(destTempPath), { recursive: true });
      await fs.promises.writeFile(destTempPath, buf);
      return { downloaded: true, sizeBytes: buf.length };
    } catch {
      return { downloaded: false };
    }
  }

  /**
   * Priority 3 Artwork: When the imported audio message belongs to a Telegram media group
   * (non-null groupedId), looks up confirmed sibling messages with the exact same groupedId
   * and downloads an associated MessageMediaPhoto cover if present.
   * Never guesses based on message proximity alone.
   */
  public async downloadMediaGroupCover(
    chatId: string,
    messageId: number,
    destTempPath: string,
  ): Promise<{ downloaded: boolean; sizeBytes?: number }> {
    const cfg = this.resolveConfig();
    if (this.connectionState !== 'connected' || !this.client) {
      return { downloaded: false };
    }
    if (cfg.chatId && String(cfg.chatId) !== String(chatId)) {
      return { downloaded: false };
    }
    if (typeof this.client.downloadMedia !== 'function') {
      return { downloaded: false };
    }

    try {
      const entity = await this.client.getEntity(this.resolveChatEntityPeer());
      const messages = await this.client.getMessages(entity, { ids: [messageId] });
      const targetMsg = Array.isArray(messages) ? messages[0] : null;
      const groupedId = targetMsg?.groupedId;
      if (!groupedId) {
        return { downloaded: false };
      }

      const groupKey = String(groupedId);
      const minId = Math.max(0, messageId - 10);
      const maxId = messageId + 10;

      let photoMsg: any = null;
      for await (const msg of this.client.iterMessages(entity, {
        minId,
        maxId,
        limit: 25,
      })) {
        if (!msg || msg.id === messageId) continue;
        if (!msg.groupedId || String(msg.groupedId) !== groupKey) continue;
        if (msg.media && (msg.media instanceof Api.MessageMediaPhoto || msg.media.photo)) {
          photoMsg = msg;
          break;
        }
      }

      if (!photoMsg) {
        return { downloaded: false };
      }

      const raw = await this.client.downloadMedia(photoMsg);
      const buf = Buffer.isBuffer(raw) ? raw : typeof raw === 'string' ? Buffer.from(raw, 'binary') : null;
      if (!buf || buf.length === 0) {
        return { downloaded: false };
      }

      await fs.promises.mkdir(path.dirname(destTempPath), { recursive: true });
      await fs.promises.writeFile(destTempPath, buf);
      return { downloaded: true, sizeBytes: buf.length };
    } catch {
      return { downloaded: false };
    }
  }

  /**
   * Extracts normalized audio metadata from a teleproto Message (or duck-typed test message).
   * Returns null for non-audio messages (text, photos, stickers, video, voice notes, unsupported docs).
   * Never fabricates identifiers unavailable through teleproto.
   */
  public extractAudioMessageMeta(
    chatId: string,
    message: any,
  ): TelegramVaultAudioMessageMeta | null {
    if (!message || typeof message.id !== 'number') {
      return null;
    }

    const media = message.media;
    // Exclude photos, webpages, polls, and non-document media explicitly
    if (media && (media instanceof Api.MessageMediaPhoto || media.photo)) {
      return null;
    }

    const document =
      message.document ||
      (media && (media instanceof Api.MessageMediaDocument || media.document) ? media.document : null);

    if (!document) {
      return null;
    }

    const attributes: any[] = Array.isArray(document.attributes) ? document.attributes : [];
    let audioAttr: any = null;
    let filenameAttr: any = null;
    let hasVideoOrStickerOrAnimated = false;

    for (const attr of attributes) {
      if (
        attr instanceof Api.DocumentAttributeAudio ||
        attr?.className === 'DocumentAttributeAudio'
      ) {
        audioAttr = attr;
      } else if (
        attr instanceof Api.DocumentAttributeFilename ||
        attr?.className === 'DocumentAttributeFilename'
      ) {
        filenameAttr = attr;
      } else if (
        attr instanceof Api.DocumentAttributeVideo ||
        attr?.className === 'DocumentAttributeVideo' ||
        attr instanceof Api.DocumentAttributeSticker ||
        attr?.className === 'DocumentAttributeSticker' ||
        attr instanceof Api.DocumentAttributeAnimated ||
        attr?.className === 'DocumentAttributeAnimated'
      ) {
        hasVideoOrStickerOrAnimated = true;
      }
    }

    if (hasVideoOrStickerOrAnimated) {
      return null;
    }

    const isVoiceNote = Boolean(audioAttr?.voice);
    if (isVoiceNote) {
      return null;
    }

    const filename: string | null =
      typeof filenameAttr?.fileName === 'string' && filenameAttr.fileName.trim()
        ? filenameAttr.fileName.trim()
        : typeof message?.file?.name === 'string' && message.file.name.trim()
          ? message.file.name.trim()
          : null;

    const mimeType: string | null =
      typeof document.mimeType === 'string' && document.mimeType.trim()
        ? document.mimeType.trim()
        : null;
    const mimeLower = (mimeType || '').toLowerCase();

    if (mimeLower.startsWith('video/') || mimeLower.startsWith('image/')) {
      return null;
    }

    const ext = filename && filename.includes('.')
      ? `.${filename.split('.').pop()!.toLowerCase()}`
      : '';

    const mimeMappedFormat = SUPPORTED_AUDIO_MIME_FORMAT_MAP[mimeLower] || null;
    const isAudioMime = mimeLower.startsWith('audio/') || Boolean(mimeMappedFormat);
    const hasSupportedExt = SUPPORTED_AUDIO_EXTENSIONS.has(ext);
    const hasAudioAttr = Boolean(audioAttr);

    if (!hasAudioAttr && !isAudioMime && !hasSupportedExt) {
      return null;
    }

    // Derive normalized audio format strictly from extension or MIME type (never invent unknown format)
    let audioFormat: string | null = null;
    if (hasSupportedExt) {
      audioFormat = ext.slice(1);
    } else if (mimeMappedFormat) {
      audioFormat = mimeMappedFormat;
    } else if (mimeLower.startsWith('audio/')) {
      const sub = mimeLower.slice('audio/'.length).split(';')[0].trim().replace(/^x-/, '');
      if (sub === 'mpeg') audioFormat = 'mp3';
      else if (sub === 'mp4') audioFormat = 'm4a';
      else if (sub) audioFormat = sub.slice(0, 32);
    }

    const docId =
      document.id !== undefined && document.id !== null ? String(document.id) : null;
    const accessHash =
      document.accessHash !== undefined && document.accessHash !== null
        ? String(document.accessHash)
        : null;
    // Teleproto MTProto Api.Document does not provide Bot API file_unique_id; do not fabricate one.
    const fileUniqueId =
      typeof (document as any).fileUniqueId === 'string' && (document as any).fileUniqueId.trim()
        ? (document as any).fileUniqueId.trim()
        : null;
    const fileSizeBytes =
      document.size !== undefined && document.size !== null ? String(document.size) : null;

    const durationRaw = audioAttr?.duration;
    const durationSec =
      typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw >= 0
        ? Math.round(durationRaw)
        : null;

    const title =
      typeof audioAttr?.title === 'string' && audioAttr.title.trim()
        ? audioAttr.title.trim().slice(0, 255)
        : null;
    const performer =
      typeof audioAttr?.performer === 'string' && audioAttr.performer.trim()
        ? audioAttr.performer.trim().slice(0, 255)
        : null;

    const messageDate =
      typeof message.date === 'number' && message.date > 0
        ? new Date(message.date * 1000)
        : message.date instanceof Date
          ? message.date
          : null;

    return {
      chatId,
      messageId: message.id,
      telegramDocumentId: docId,
      accessHash,
      fileUniqueId,
      mimeType,
      audioFormat,
      fileSizeBytes,
      durationSec,
      filename,
      title,
      performer,
      messageDate,
    };
  }
}
