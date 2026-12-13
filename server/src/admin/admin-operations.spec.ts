import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AudioService } from '../audio/audio.service';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GlobalRole, StorageMigrationCategory } from '../database/entities';
import { ProviderManagerService } from '../providers/provider-manager.service';
import { YtdlpClassifiedError, YtdlpErrorCategory } from '../providers/youtube/ytdlp-error.types';
import { OperationalSwitchesService } from '../storage/operational-switches.service';
import { AdminOperationsController } from './controllers/admin-operations.controller';
import { AdminStorageController } from './controllers/admin-storage.controller';
import { AdminAuditService } from './services/admin-audit.service';
import { CookieOperationsService } from './services/cookie-operations.service';
import { OperationsTelemetryService } from './services/operations-telemetry.service';

describe('M6.9B-6 Admin API & Daily Operations Backend', () => {
  describe('RBAC & Guard Metadata Verification', () => {
    it('enforces JwtAuthGuard, RolesGuard, and GlobalRole.Admin on both controllers', () => {
      const reflector = new Reflector();

      for (const ctrl of [AdminStorageController, AdminOperationsController]) {
        const guards = Reflect.getMetadata('__guards__', ctrl) || [];
        expect(guards).toContain(JwtAuthGuard);
        expect(guards).toContain(RolesGuard);

        const roles = reflector.getAllAndOverride<GlobalRole[]>(ROLES_KEY, [ctrl]);
        expect(roles).toEqual([GlobalRole.Admin]);
      }
    });

    it('rejects non-admin users and unauthenticated requests in RolesGuard', () => {
      const reflector = new Reflector();
      const guard = new RolesGuard(reflector);

      const makeCtx = (user: any) =>
        ({
          getHandler: () => AdminOperationsController.prototype.getAllCookies,
          getClass: () => AdminOperationsController,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as any;

      expect(() => guard.canActivate(makeCtx(null))).toThrow(ForbiddenException);
      expect(() =>
        guard.canActivate(makeCtx({ id: 'u1', globalRole: GlobalRole.User })),
      ).toThrow(ForbiddenException);
      expect(
        guard.canActivate(makeCtx({ id: 'a1', globalRole: GlobalRole.Admin })),
      ).toBe(true);
    });
  });

  describe('AdminAuditService Redaction', () => {
    it('redacts secret keys and presigned URL query strings before saving', async () => {
      const saved: any[] = [];
      const mockRepo = {
        create: (d: any) => d,
        save: async (d: any) => {
          saved.push(d);
          return d;
        },
      } as any;

      const audit = new AdminAuditService(mockRepo);
      await audit.record({
        actorUserId: 'admin-1',
        action: 'ops.cookie.rotated',
        targetType: 'provider_cookie',
        targetId: 'youtube',
        metadata: {
          cookieContent: 'SECRET_COOKIE_VALUE',
          r2SecretKey: 'super-secret',
          signedUrl: 'https://r2.example.com/key?X-Amz-Signature=deadbeef',
          nested: {
            accessToken: 'tok-123',
            url: 'https://cdn.example.com/file.m4a?sig=abc123',
            safeField: 'ok',
          },
        },
      });

      expect(saved).toHaveLength(1);
      expect(saved[0].metadata.cookieContent).toBe('[REDACTED]');
      expect(saved[0].metadata.r2SecretKey).toBe('[REDACTED]');
      expect(saved[0].metadata.signedUrl).toBe('[REDACTED]');
      expect(saved[0].metadata.nested.accessToken).toBe('[REDACTED]');
      expect(saved[0].metadata.nested.url).toBe('https://cdn.example.com/file.m4a?[REDACTED]');
      expect(saved[0].metadata.nested.safeField).toBe('ok');
    });
  });

  describe('CookieOperationsService', () => {
    let tempDir: string;
    let configService: ConfigService;
    let mockCookieManager: { reloadCookiePaths: jest.Mock; getConfiguredPaths: jest.Mock };
    let mockSoundcloud: {
      isEnabled: jest.Mock;
      searchTracks: jest.Mock;
      setCookieFilePath: jest.Mock;
      getCookieFilePath: jest.Mock;
    };
    let mockYoutube: { isEnabled: jest.Mock; searchTracks: jest.Mock };
    let mockPotHealth: { isPoTokenEnabled: jest.Mock; getStatus: jest.Mock };
    let service: CookieOperationsService;

    const futureExpiry = Math.floor(Date.now() / 1000) + 86400 * 30;
    const validNetscape = [
      '# Netscape HTTP Cookie File',
      `.youtube.com\tTRUE\t/\tTRUE\t${futureExpiry}\tSID\ttest_session_value_123`,
    ].join('\n');
    const rotatedNetscape = [
      '# Netscape HTTP Cookie File',
      `.youtube.com\tTRUE\t/\tTRUE\t${futureExpiry + 1000}\tSID\trotated_session_value_456`,
    ].join('\n');

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-cookie-ops-'));
      configService = {
        get: jest.fn((key: string, def?: any) => {
          if (key === 'storage.dataDir') return tempDir;
          if (key === 'youtube.cookieFiles') return [];
          if (key === 'soundcloud.cookiesFile') return '';
          return def;
        }),
      } as any;
      mockCookieManager = {
        reloadCookiePaths: jest.fn(),
        getConfiguredPaths: jest.fn().mockReturnValue([]),
      };
      mockSoundcloud = {
        isEnabled: jest.fn().mockReturnValue(true),
        searchTracks: jest.fn().mockResolvedValue([]),
        setCookieFilePath: jest.fn(),
        getCookieFilePath: jest.fn().mockReturnValue(''),
      };
      mockYoutube = {
        isEnabled: jest.fn().mockReturnValue(true),
        searchTracks: jest.fn().mockResolvedValue([]),
      };
      mockPotHealth = {
        isPoTokenEnabled: jest.fn().mockReturnValue(true),
        getStatus: jest.fn().mockResolvedValue({ isHealthy: true }),
      };

      service = new CookieOperationsService(
        configService,
        mockCookieManager as any,
        mockSoundcloud as any,
        mockYoutube as any,
        mockPotHealth as any,
      );
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('rejects invalid, empty, null-byte, and expired cookie uploads', () => {
      expect(() => service.uploadCookie('youtube', '')).toThrow(BadRequestException);
      expect(() => service.uploadCookie('youtube', 'not-a-netscape-file')).toThrow(
        BadRequestException,
      );
      expect(() => service.uploadCookie('youtube', `${validNetscape}\u0000`)).toThrow(
        BadRequestException,
      );

      const expired = `.youtube.com\tTRUE\t/\tTRUE\t1000\tSID\told`;
      expect(() => service.uploadCookie('youtube', expired)).toThrow(BadRequestException);
    });

    it('rotates cookies atomically into DATA_DIR/secrets, creates backup, refreshes runtime, and supports rollback without exposing contents', () => {
      const first = service.uploadCookie('youtube', validNetscape);
      expect(first.status).toBe('healthy');
      expect(first.source).toBe('admin_managed');
      expect(first.validCookieLines).toBe(1);
      expect(first.hasBackup).toBe(false);
      expect(JSON.stringify(first)).not.toContain('test_session_value_123');
      expect(mockCookieManager.reloadCookiePaths).toHaveBeenCalledTimes(1);

      const second = service.uploadCookie('youtube', rotatedNetscape);
      expect(second.hasBackup).toBe(true);
      expect(second.sha256Prefix).not.toBe(first.sha256Prefix);
      expect(JSON.stringify(second)).not.toContain('rotated_session_value_456');

      const rolledBack = service.rollbackCookie('youtube');
      expect(rolledBack.sha256Prefix).toBe(first.sha256Prefix);
      expect(mockCookieManager.reloadCookiePaths).toHaveBeenCalledTimes(3);

      // SoundCloud rotation
      const scRes = service.uploadCookie(
        'soundcloud',
        `.soundcloud.com\tTRUE\t/\tTRUE\t${futureExpiry}\toauth_token\tsc_secret`,
      );
      expect(scRes.provider).toBe('soundcloud');
      expect(scRes.source).toBe('admin_managed');
      expect(mockSoundcloud.setCookieFilePath).toHaveBeenCalledWith(
        path.join(tempDir, 'secrets', 'sc_cookies.txt'),
      );
      expect(JSON.stringify(scRes)).not.toContain('sc_secret');
    });

    it('classifies provider health check failures accurately', async () => {
      mockYoutube.searchTracks.mockRejectedValueOnce(
        new YtdlpClassifiedError(
          YtdlpErrorCategory.COOKIE_SESSION_EXPIRED,
          'cookies expired',
          'Session expired',
        ),
      );
      const expiredRes = await service.verifyProviderHealth('youtube');
      expect(expiredRes.healthy).toBe(false);
      expect(expiredRes.errorCategory).toBe('expired_cookie');
      expect(expiredRes.status).toBe('expired');

      mockSoundcloud.searchTracks.mockRejectedValueOnce(new Error('HTTP 429 rate limit'));
      const rateRes = await service.verifyProviderHealth('soundcloud');
      expect(rateRes.healthy).toBe(false);
      expect(rateRes.errorCategory).toBe('rate_limited');
      expect(rateRes.status).toBe('rate_limited');
    });

    it('inspects Netscape cookie metadata safely without ever returning cookie values', () => {
      const sample = [
        '# Netscape HTTP Cookie File',
        `#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t${futureExpiry}\tHSID\tsuper_secret_value_abc`,
        `.google.com\tTRUE\t/\tFALSE\t0\tPREF\tanother_secret_xyz`,
      ].join('\n');
      service.uploadCookie('youtube', sample);

      const details = service.getCookieDetails('youtube');
      expect(details.configured).toBe(true);
      expect(details.format).toBe('netscape');
      expect(details.parseStatus).toBe('valid');
      expect(details.parsedCookieCount).toBe(2);
      expect(details.uniqueDomainCount).toBe(2);
      expect(details.verificationStages.fileExists).toBe(true);
      expect(details.verificationStages.formatValid).toBe(true);
      expect(details.verificationStages.notExpired).toBe(true);
      expect(details.verificationStages.authVerified).toBeNull();
      expect(details.cookies[0]).toMatchObject({
        domain: '.youtube.com',
        name: 'HSID',
        httpOnly: true,
        secure: true,
        persistence: 'persistent',
        status: 'valid',
      });
      expect(details.cookies[1]).toMatchObject({
        domain: '.google.com',
        name: 'PREF',
        httpOnly: false,
        secure: false,
        persistence: 'session',
        status: 'valid',
      });
      expect(JSON.stringify(details)).not.toContain('super_secret_value_abc');
      expect(JSON.stringify(details)).not.toContain('another_secret_xyz');
    });
  });

  describe('AudioService FFmpeg Monitor & Safe Force-Stop', () => {
    it('rejects arbitrary PIDs and healthy active streams, but stops confirmed stuck processes', () => {
      const mockVps = {
        getActiveConfig: () => ({ streaming: { max_active_room_encoders: 5, room_audio_bitrate: 128 } }),
      } as any;
      const audioService = new AudioService(mockVps);

      // Arbitrary PID
      expect(() => audioService.forceStopOwnedProcess(999999)).toThrow(NotFoundException);

      // Inject healthy & stuck mock rooms
      const mockKillHealthy = jest.fn();
      const mockKillStuck = jest.fn();
      const roomsMap = (audioService as any).rooms as Map<string, any>;

      roomsMap.set('room-healthy', {
        roomId: 'room-healthy',
        ffmpegProcess: {
          pid: 10001,
          killed: false,
          exitCode: null,
          stdout: { removeAllListeners: jest.fn() },
          stderr: { removeAllListeners: jest.fn() },
          removeAllListeners: jest.fn(),
          kill: mockKillHealthy,
        },
        parser: null,
        streamGeneration: 1,
        sequenceNumber: 10,
        isPlaying: true,
        isPaused: false,
        intentionalStop: false,
        cachedInitSegment: null,
        listeners: new Map(),
        bitrateKbps: 128,
        hotCacheEntryId: null,
        startedAt: Date.now() - 5000,
        lastActivityAt: Date.now() - 500,
        ffmpegPid: 10001,
        ffmpegArgsSummary: 'ffmpeg -re -i ...',
        initSegmentAtMs: Date.now() - 4000,
        firstMediaFragmentAtMs: Date.now() - 3500,
        ffmpegStartupMs: 1000,
        firstFrameMs: 1500,
      });

      roomsMap.set('personal:user-1', {
        roomId: 'personal:user-1',
        ffmpegProcess: {
          pid: 10002,
          killed: false,
          exitCode: null,
          stdout: { removeAllListeners: jest.fn() },
          stderr: { removeAllListeners: jest.fn() },
          removeAllListeners: jest.fn(),
          kill: mockKillStuck,
        },
        parser: null,
        streamGeneration: 2,
        sequenceNumber: 0,
        isPlaying: true,
        isPaused: false,
        intentionalStop: false,
        cachedInitSegment: null,
        listeners: new Map(),
        bitrateKbps: 128,
        hotCacheEntryId: null,
        startedAt: Date.now() - 45_000,
        lastActivityAt: Date.now() - 45_000,
        ffmpegPid: 10002,
        ffmpegArgsSummary: 'ffmpeg -re -i ...',
        initSegmentAtMs: null,
        firstMediaFragmentAtMs: null,
        ffmpegStartupMs: null,
        firstFrameMs: null,
      });

      const snapshot = audioService.getActiveStreamsSnapshot();
      expect(snapshot).toHaveLength(2);
      expect(snapshot.find((s) => s.pid === 10001)?.isStuck).toBe(false);
      expect(snapshot.find((s) => s.pid === 10002)?.isStuck).toBe(true);
      expect(snapshot.find((s) => s.pid === 10002)?.sessionType).toBe('personal');

      // Healthy stream cannot be force-stopped
      expect(() => audioService.forceStopOwnedProcess(10001, 'test')).toThrow(
        ConflictException,
      );
      expect(mockKillHealthy).not.toHaveBeenCalled();

      // Stuck stream IS force-stopped
      const stopped = audioService.forceStopOwnedProcess(10002, 'hung stream');
      expect(stopped.stopped).toBe(true);
      expect(stopped.sessionType).toBe('personal');
      expect(mockKillStuck).toHaveBeenCalledWith('SIGTERM');
    });
  });

  describe('Vault-Only Mode Enforcement & Switches', () => {
    it('persists switch state and blocks external playback resolution when enabled', async () => {
      const store = new Map<string, any>();
      const settingRepo = {
        findOne: jest.fn(async ({ where }: any) => store.get(where.key) ?? null),
        create: jest.fn((d: any) => d),
        save: jest.fn(async (d: any) => {
          store.set(d.key, d);
          return d;
        }),
      } as any;
      const revisionRepo = {
        create: jest.fn((d: any) => d),
        save: jest.fn(async (d: any) => d),
      } as any;

      const switches = new OperationalSwitchesService(settingRepo, revisionRepo);
      expect(await switches.isVaultOnlyMode()).toBe(false);

      await switches.setVaultOnlyMode(true, 'Incident drill', 'admin-1');
      expect(await switches.isVaultOnlyMode()).toBe(true);

      const manager = new ProviderManagerService(
        { id: 'audius', name: 'Audius', isEnabled: () => true } as any,
        { id: 'musicbrainz', name: 'MusicBrainz', isEnabled: () => true } as any,
        { id: 'jamendo', name: 'Jamendo', isEnabled: () => true } as any,
        undefined,
        undefined,
        undefined,
        switches,
      );

      await expect(manager.resolvePlayback('audius', 't1')).rejects.toThrow(
        ServiceUnavailableException,
      );

      await switches.setVaultOnlyMode(false, 'All clear', 'admin-1');
      expect(await switches.isVaultOnlyMode()).toBe(false);
    });
  });

  describe('AdminStorageController & OperationsTelemetryService', () => {
    it('returns sanitized storage config without secrets and audits updates/migrations', async () => {
      const mockConfigService = {
        getPolicy: jest.fn().mockResolvedValue({
          vaultTarget: 'local_disk',
          hotCacheTarget: 'local_disk',
        }),
        updatePolicy: jest.fn().mockResolvedValue({
          vaultTarget: 'cloudflare_r2',
          hotCacheTarget: 'local_disk',
        }),
      } as any;
      const mockStorageService = {
        getAllStorageHealth: jest.fn().mockResolvedValue({
          localDisk: { accessible: true, freeBytes: 1000, totalBytes: 2000 },
          r2Vault: { status: 'healthy', accessible: true, bucket: 'afterhours-vault' },
          r2HotCache: { status: 'healthy', accessible: true, bucket: 'afterhours-hot-cache' },
        }),
      } as any;
      const mockMigrationService = {
        createJob: jest.fn().mockResolvedValue({
          id: 'job-1',
          category: StorageMigrationCategory.Vault,
          sourceBackend: 'local_disk',
          destinationBackend: 'cloudflare_r2',
          totalItems: 3,
        }),
        getJobStatus: jest.fn().mockResolvedValue({
          id: 'job-1',
          totalItems: 4,
          completedItems: 2,
          skippedItems: 0,
          failedItems: 0,
        }),
        cancelJob: jest.fn(),
        retryJob: jest.fn(),
      } as any;
      const mockAudit = { record: jest.fn().mockResolvedValue({}) } as any;
      const mockSettingRepo = {
        findOne: jest.fn().mockResolvedValue({ version: 2, updatedAt: new Date() }),
      } as any;

      const controller = new AdminStorageController(
        mockConfigService,
        mockStorageService,
        mockMigrationService,
        {} as any,
        mockAudit,
        mockSettingRepo,
        {} as any,
        {} as any,
        {} as any,
      );

      const cfg = await controller.getStorageConfig();
      expect(cfg.policy.vaultTarget).toBe('local_disk');
      expect(JSON.stringify(cfg)).not.toContain('secretAccessKey');

      const detail = await controller.getMigrationDetail('job-1');
      expect(detail.progressPercent).toBe(50);

      await controller.createMigration(
        {
          category: StorageMigrationCategory.Vault,
          sourceBackend: 'local_disk',
          targetBackend: 'cloudflare_r2',
        },
        { id: 'admin-1' } as any,
      );
      expect(mockAudit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'admin-1',
          action: 'storage.migration.created',
        }),
      );
    });

    it('collects process and host telemetry with explicit scopeNote', () => {
      const telemetry = new OperationsTelemetryService();
      const snap = telemetry.getSnapshot();
      expect(snap.process.pid).toBe(process.pid);
      expect(snap.host.cpuCount).toBeGreaterThan(0);
      expect(snap.scopeNote.length).toBeGreaterThan(10);
      expect(['v2', 'v1', 'unavailable']).toContain(snap.containerCgroup.version);
      telemetry.onModuleDestroy();
    });
  });
});
