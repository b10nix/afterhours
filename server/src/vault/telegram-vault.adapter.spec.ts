import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Api } from 'teleproto';
import configuration from '../config/configuration';
import { validateEnvironment } from '../config/env.validation';
import {
  TeleprotoClientLike,
  TelegramVaultAdapter,
} from './telegram-vault.adapter';

class TestableTelegramVaultAdapter extends TelegramVaultAdapter {
  public mockClientFactory?: (
    stringSession: string,
    apiId: number,
    apiHash: string,
  ) => TeleprotoClientLike;

  protected override createTeleprotoClient(
    stringSession: string,
    apiId: number,
    apiHash: string,
  ): TeleprotoClientLike {
    if (this.mockClientFactory) {
      return this.mockClientFactory(stringSession, apiId, apiHash);
    }
    throw new Error('Unexpected real teleproto client instantiation in unit test');
  }
}

describe('M6.9A TelegramVaultAdapter & Configuration', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.TELEGRAM_API_ID;
    delete process.env.TELEGRAM_API_HASH;
    delete process.env.TELEGRAM_VAULT_CHAT_ID;
    delete process.env.TELEGRAM_VAULT_STRING_SESSION;
    delete process.env.TELEGRAM_STRING_SESSION;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('Environment Validation & V1 Session Isolation', () => {
    it('accepts empty strings for Telegram Vault vars and ignores V1 TELEGRAM_STRING_SESSION', () => {
      const validated = validateEnvironment({
        DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
        TELEGRAM_API_ID: '',
        TELEGRAM_API_HASH: '',
        TELEGRAM_VAULT_CHAT_ID: '',
        TELEGRAM_VAULT_STRING_SESSION: '',
        TELEGRAM_STRING_SESSION: '1V1SessionMustNeverBeReused1234567890abcdef',
      });

      expect(validated.TELEGRAM_API_ID).toBeUndefined();
      expect(validated.TELEGRAM_API_HASH).toBeUndefined();
      expect(validated.TELEGRAM_VAULT_CHAT_ID).toBeUndefined();
      expect(validated.TELEGRAM_VAULT_STRING_SESSION).toBeUndefined();

      process.env.TELEGRAM_STRING_SESSION = '1V1SessionMustNeverBeReused1234567890abcdef';
      process.env.TELEGRAM_API_ID = '999999';
      process.env.TELEGRAM_API_HASH = 'abc123def456';
      process.env.TELEGRAM_VAULT_CHAT_ID = '-1004414876471';

      const cfg = configuration();
      expect(cfg.telegramVault.stringSession).toBeUndefined();
      expect(cfg.telegramVault.isConfigured).toBe(false);
    });

    it('validates numeric negative supergroup chat IDs and rejects non-numeric chat IDs', () => {
      const valid = validateEnvironment({
        DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
        TELEGRAM_API_ID: '123456',
        TELEGRAM_API_HASH: 'hash_value_here',
        TELEGRAM_VAULT_CHAT_ID: '-1004414876471',
        TELEGRAM_VAULT_STRING_SESSION: '1BVtsOHQtestSessionString',
      });
      expect(valid.TELEGRAM_API_ID).toBe(123456);
      expect(valid.TELEGRAM_VAULT_CHAT_ID).toBe('-1004414876471');

      expect(() =>
        validateEnvironment({
          DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
          TELEGRAM_VAULT_CHAT_ID: '@not_numeric_channel',
        }),
      ).toThrow(/TELEGRAM_VAULT_CHAT_ID/);
    });
  });

  describe('Disconnected / No-Op Behavior Without Dedicated User Session', () => {
    it('stays unconfigured and performs zero network calls onModuleInit or connect', async () => {
      const configService = {
        get: jest.fn((key: string) => {
          if (key === 'telegramVault') {
            return {
              apiId: 123456,
              apiHash: 'test_api_hash_secret',
              chatId: '-1004414876471',
              stringSession: undefined,
              isConfigured: false,
            };
          }
          if (key === 'env') return 'development';
          return undefined;
        }),
      } as unknown as ConfigService;

      const adapter = new TestableTelegramVaultAdapter(configService);
      const factorySpy = jest.fn();
      adapter.mockClientFactory = factorySpy;

      await adapter.onModuleInit();
      expect(adapter.isConfigured()).toBe(false);
      expect(adapter.isConnected()).toBe(false);
      expect(await adapter.connect()).toBe(false);
      expect(factorySpy).not.toHaveBeenCalled();

      const status = adapter.getStatus();
      expect(status).toEqual({
        isConfigured: false,
        sessionMode: 'user_mtproto',
        connectionState: 'unconfigured',
        hasApiId: true,
        hasApiHash: true,
        hasChatId: true,
        hasDedicatedUserSession: false,
        chatId: '-1004414876471',
        account: null,
        lastError: null,
        lastConnectedAt: null,
      });
      expect(JSON.stringify(status)).not.toContain('test_api_hash_secret');

      const items: any[] = [];
      for await (const msg of adapter.iterMessages({ limit: 10 })) {
        items.push(msg);
      }
      expect(items).toEqual([]);
    });
  });

  describe('User MTProto Session Lifecycle, Bot Guard & Secret Redaction', () => {
    const buildConfiguredAdapter = () => {
      const configService = {
        get: jest.fn((key: string) => {
          if (key === 'telegramVault') {
            return {
              apiId: 223344,
              apiHash: 'super_secret_api_hash_xyz',
              chatId: '-1004414876471',
              stringSession: '1AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz0123456789',
              isConfigured: true,
            };
          }
          if (key === 'auth.telegramBotToken') return '123456:BOT_SECRET_TOKEN_XYZ';
          if (key === 'env') return 'test';
          return undefined;
        }),
      } as unknown as ConfigService;

      return new TestableTelegramVaultAdapter(configService);
    };

    it('rejects a bot account session even if pasted into TELEGRAM_VAULT_STRING_SESSION', async () => {
      const adapter = buildConfiguredAdapter();
      const disconnect = jest.fn(async () => undefined);
      adapter.mockClientFactory = () => ({
        connected: true,
        connect: jest.fn(async () => undefined),
        disconnect,
        checkAuthorization: jest.fn(async () => true),
        getMe: jest.fn(async () => ({ id: 999, bot: true, username: 'some_bot' })),
        getEntity: jest.fn(),
        getMessages: jest.fn(),
        iterMessages: jest.fn() as any,
      });

      const ok = await adapter.connect();
      expect(ok).toBe(false);
      expect(adapter.isConnected()).toBe(false);
      expect(adapter.getStatus().connectionState).toBe('unauthorized');
      expect(adapter.getStatus().lastError).toContain('User MTProto session is required');
      expect(disconnect).toHaveBeenCalled();
    });

    it('marks expired/unauthorized user sessions without interactive login or bot fallback', async () => {
      const adapter = buildConfiguredAdapter();
      const disconnect = jest.fn(async () => undefined);
      adapter.mockClientFactory = () => ({
        connected: true,
        connect: jest.fn(async () => undefined),
        disconnect,
        checkAuthorization: jest.fn(async () => false),
        getMe: jest.fn(),
        getEntity: jest.fn(),
        getMessages: jest.fn(),
        iterMessages: jest.fn() as any,
      });

      const ok = await adapter.connect();
      expect(ok).toBe(false);
      expect(adapter.getStatus().connectionState).toBe('unauthorized');
      expect(disconnect).toHaveBeenCalled();
    });

    it('connects with a valid user session, inspects channel, enumerates audio messages, and redacts secrets', async () => {
      const adapter = buildConfiguredAdapter();
      const disconnect = jest.fn(async () => undefined);
      const mockMessages = [
        {
          id: 101,
          date: 1700000100,
          media: {
            document: {
              id: '555001',
              accessHash: '9999999999999999999',
              mimeType: 'audio/flac',
              size: '52428800',
              attributes: [
                new Api.DocumentAttributeAudio({
                  duration: 245,
                  title: 'Midnight Drift',
                  performer: 'Velvet Horizon',
                }),
                new Api.DocumentAttributeFilename({
                  fileName: '01 - Midnight Drift.flac',
                }),
              ],
            },
          },
        },
        {
          id: 102,
          date: 1700000200,
          message: 'Just a text announcement',
        },
        {
          id: 103,
          date: 1700000300,
          media: {
            document: {
              id: '555003',
              accessHash: '123456',
              mimeType: 'audio/ogg',
              size: '4096',
              attributes: [
                new Api.DocumentAttributeAudio({
                  voice: true,
                  duration: 5,
                }),
              ],
            },
          },
        },
      ];

      adapter.mockClientFactory = () => ({
        connected: true,
        connect: jest.fn(async () => undefined),
        disconnect,
        checkAuthorization: jest.fn(async () => true),
        getMe: jest.fn(async () => ({ id: 6598291638, bot: false, username: 'vault_user' })),
        getEntity: jest.fn(async () => ({
          title: 'Afterhours Private Vault',
          username: null,
          participantsCount: 2,
        })),
        getMessages: jest.fn(),
        iterMessages: jest.fn(async function* () {
          for (const m of mockMessages) {
            yield m;
          }
        }),
      });

      const ok = await adapter.connect();
      expect(ok).toBe(true);
      expect(adapter.isConnected()).toBe(true);

      const status = adapter.getStatus();
      expect(status.connectionState).toBe('connected');
      expect(status.account).toEqual({
        isBot: false,
        userId: '6598291638',
        username: 'vault_user',
      });
      // Secrets must never appear in status output
      const serialized = JSON.stringify(status);
      expect(serialized).not.toContain('super_secret_api_hash_xyz');
      expect(serialized).not.toContain('1AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz0123456789');
      expect(serialized).not.toContain('BOT_SECRET_TOKEN_XYZ');

      const channelInfo = await adapter.getChannelInfo();
      expect(channelInfo).toEqual({
        chatId: '-1004414876471',
        title: 'Afterhours Private Vault',
        username: null,
        participantCount: 2,
        accessConfirmed: true,
      });

      const enumerated: any[] = [];
      for await (const meta of adapter.iterMessages({ limit: 10 })) {
        enumerated.push(meta);
      }
      expect(enumerated).toHaveLength(1);
      expect(enumerated[0]).toMatchObject({
        chatId: '-1004414876471',
        messageId: 101,
        telegramDocumentId: '555001',
        accessHash: '9999999999999999999',
        fileUniqueId: null,
        mimeType: 'audio/flac',
        audioFormat: 'flac',
        fileSizeBytes: '52428800',
        durationSec: 245,
        filename: '01 - Midnight Drift.flac',
        title: 'Midnight Drift',
        performer: 'Velvet Horizon',
      });

      // Verify secret redaction helper
      const leaked =
        'Failure with hash super_secret_api_hash_xyz, bot 123456:BOT_SECRET_TOKEN_XYZ, session 1AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz0123456789';
      const cleaned = adapter.redactSecrets(leaked);
      expect(cleaned).not.toContain('super_secret_api_hash_xyz');
      expect(cleaned).not.toContain('BOT_SECRET_TOKEN_XYZ');
      expect(cleaned).not.toContain('1AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz0123456789');

      await adapter.onModuleDestroy();
      expect(disconnect).toHaveBeenCalled();
      expect(adapter.isConnected()).toBe(false);
    });

    it('creates a real non-connecting teleproto client wrapper with RedactingTeleprotoLogger cleanly', async () => {
      const adapter = buildConfiguredAdapter();
      const baseAdapter = new TelegramVaultAdapter((adapter as any).configService);
      const warnSpy = jest
        .spyOn((baseAdapter as any).logger, 'warn')
        .mockImplementation(() => undefined);
      const realClient = (baseAdapter as any).createTeleprotoClient(
        '',
        223344,
        'super_secret_api_hash_xyz',
      );
      expect(realClient).toBeDefined();
      expect(typeof realClient.connect).toBe('function');

      // Exercise teleproto Logger.log(level, message, error) redaction path
      const baseLogger = (realClient as any)._log;
      expect(baseLogger).toBeDefined();
      baseLogger.warn(
        'Issue with super_secret_api_hash_xyz',
        new Error('Leak 123456:BOT_SECRET_TOKEN_XYZ'),
      );
      expect(warnSpy).toHaveBeenCalled();
      const loggedLine = String(warnSpy.mock.calls[0]?.[0] || '');
      expect(loggedLine).toContain('[teleproto]');
      expect(loggedLine).not.toContain('super_secret_api_hash_xyz');
      expect(loggedLine).not.toContain('BOT_SECRET_TOKEN_XYZ');
      warnSpy.mockRestore();
    });

    it('extracts MP3, FLAC, M4A/AAC, and filename-less audio while excluding video, images, stickers, and voice notes', () => {
      const adapter = buildConfiguredAdapter();

      const filenameLessMp3 = adapter.extractAudioMessageMeta('-1004414876471', {
        id: 201,
        date: 1700000400,
        media: {
          document: {
            id: '7001',
            accessHash: '8001',
            mimeType: 'audio/mpeg',
            size: '8388608',
            attributes: [new Api.DocumentAttributeAudio({ duration: 198, title: 'Untitled', performer: 'Artist' })],
          },
        },
      });
      expect(filenameLessMp3).toMatchObject({
        messageId: 201,
        filename: null,
        audioFormat: 'mp3',
        fileUniqueId: null,
        telegramDocumentId: '7001',
        durationSec: 198,
      });

      const m4aAudio = adapter.extractAudioMessageMeta('-1004414876471', {
        id: 202,
        date: 1700000500,
        media: {
          document: {
            id: '7002',
            accessHash: '8002',
            mimeType: 'audio/mp4',
            size: '10485760',
            attributes: [new Api.DocumentAttributeFilename({ fileName: 'track.m4a' })],
          },
        },
      });
      expect(m4aAudio?.audioFormat).toBe('m4a');

      const videoMsg = adapter.extractAudioMessageMeta('-1004414876471', {
        id: 203,
        media: {
          document: {
            id: '7003',
            mimeType: 'video/mp4',
            attributes: [
              new Api.DocumentAttributeVideo({ duration: 30, w: 1920, h: 1080 }),
              new Api.DocumentAttributeFilename({ fileName: 'clip.mp4' }),
            ],
          },
        },
      });
      expect(videoMsg).toBeNull();

      const stickerMsg = adapter.extractAudioMessageMeta('-1004414876471', {
        id: 204,
        media: {
          document: {
            id: '7004',
            mimeType: 'application/x-tgsticker',
            attributes: [new Api.DocumentAttributeFilename({ fileName: 'sticker.tgs' })],
          },
        },
      });
      expect(stickerMsg).toBeNull();

      const photoMsg = adapter.extractAudioMessageMeta('-1004414876471', {
        id: 205,
        media: { photo: { id: '9001' } },
      });
      expect(photoMsg).toBeNull();
    });

    it('sets hasMore=true when raw Telegram batch hits limit even if filtered/out-of-range messages reduce inRangeMessages', async () => {
      const configService = {
        get: jest.fn((key: string) => {
          if (key === 'telegramVault') {
            return {
              apiId: 123456,
              apiHash: 'test_api_hash_secret',
              chatId: '-1004414876471',
              stringSession: '1BVtsOHQtestSessionString',
              isConfigured: true,
            };
          }
          if (key === 'env') return 'test';
          return undefined;
        }),
      } as unknown as ConfigService;

      const adapter = new TestableTelegramVaultAdapter(configService);
      const rawBatch = [
        null, // deleted/empty entry
        ...Array.from({ length: 9 }, (_, i) => ({ id: i + 1 })),
      ];
      (adapter as any).client = {
        connected: true,
        getEntity: jest.fn().mockResolvedValue({ id: -1004414876471 }),
        getMessages: jest.fn().mockResolvedValue(rawBatch),
      };
      jest.spyOn(adapter, 'isConnected').mockReturnValue(true);

      const res = await adapter.fetchChannelMessagesBatch({ minId: 0, limit: 10 });
      expect(res.rawCount).toBe(10);
      expect(res.inRangeMessages.length).toBe(9);
      expect(res.maxMessageId).toBe(9);
      expect(res.hasMore).toBe(true);
    });
  });
});
