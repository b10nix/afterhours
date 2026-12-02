import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthService } from '../auth/services/auth.service';
import { GlobalRole, RoomStatus, UserStatus, VisibilityLevel } from '../database/entities';
import { validateAndInspectLyrics } from '../lyrics/lrc-parser';
import { LyricsService } from '../lyrics/lyrics.service';
import { UpdateProfileBodyDto } from '../profiles/profiles.controller';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

describe('M6.8 Admin Foundation, Authorization, Bootstrap & Lyrics Management', () => {
  const trackId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const adminId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const regularId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  describe('1. Controller & Guard Authorization', () => {
    it('applies JwtAuthGuard, RolesGuard, and @Roles(GlobalRole.Admin) across the entire AdminController', () => {
      const reflector = new Reflector();
      const guards = Reflect.getMetadata(GUARDS_METADATA, AdminController) || [];
      const roles = reflector.get<string[]>(ROLES_KEY, AdminController);

      expect(guards).toContain(JwtAuthGuard);
      expect(guards).toContain(RolesGuard);
      expect(roles).toEqual([GlobalRole.Admin]);
    });

    it('rejects regular users and unauthenticated requests in RolesGuard', () => {
      const reflector = new Reflector();
      const rolesGuard = new RolesGuard(reflector);

      const mkContext = (user: any) =>
        ({
          getHandler: () => AdminController.prototype.getOverview,
          getClass: () => AdminController,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as any;

      expect(() => rolesGuard.canActivate(mkContext(undefined))).toThrow(ForbiddenException);
      expect(() =>
        rolesGuard.canActivate(mkContext({ id: regularId, globalRole: GlobalRole.User })),
      ).toThrow(ForbiddenException);
      expect(
        rolesGuard.canActivate(mkContext({ id: adminId, globalRole: GlobalRole.Admin })),
      ).toBe(true);
    });

    it('rejects role escalation fields in UpdateProfileBodyDto via whitelist ValidationPipe', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          { displayName: 'Hacker', globalRole: 'admin' },
          { type: 'body', metatype: UpdateProfileBodyDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('2. Safe Admin Bootstrap (ADMIN_TELEGRAM_USER_IDS)', () => {
    it('promotes matching verified Telegram user IDs on login without trusting client roles or demoting existing admins', async () => {
      const users = new Map<string, any>();
      const identities = new Map<string, any>();
      const profiles = new Map<string, any>();
      const sessions = new Map<string, any>();

      const makeRepo = (map: Map<string, any>, keyFn: (x: any) => string) => ({
        create: jest.fn((d: any) => ({ id: d.id || 'u-' + (map.size + 1), ...d, createdAt: new Date() })),
        save: jest.fn(async (d: any) => {
          map.set(keyFn(d), d);
          return d;
        }),
        findOne: jest.fn(async (opts: any) => {
          if (opts?.where?.provider && opts?.where?.providerUserId) {
            const ident = identities.get(`${opts.where.provider}:${opts.where.providerUserId}`);
            if (ident && opts.relations?.includes('user')) {
              ident.user = users.get(ident.userId);
              if (ident.user && opts.relations.includes('user.profile')) {
                ident.user.profile = profiles.get(ident.user.id);
              }
            }
            return ident || null;
          }
          return users.get(opts?.where?.id) || null;
        }),
        find: jest.fn(async () => Array.from(identities.values())),
        update: jest.fn(),
      });

      const userRepo = makeRepo(users, (u) => u.id);
      const authIdentityRepo = makeRepo(identities, (i) => `${i.provider}:${i.providerUserId}`);
      const profileRepo = makeRepo(profiles, (p) => p.userId);
      const sessionRepo = makeRepo(sessions, (s) => s.id);

      // Seed an existing admin NOT in allowlist to verify never demoted
      users.set('existing-admin', {
        id: 'existing-admin',
        globalRole: GlobalRole.Admin,
        status: UserStatus.Active,
        isSuspended: false,
        createdAt: new Date(),
      });
      profiles.set('existing-admin', {
        id: 'prof-existing-admin',
        userId: 'existing-admin',
        username: 'founder',
        displayName: 'Founder',
        favoriteGenres: [],
        isPublic: true,
        currentlyListeningVisibility: VisibilityLevel.Public,
      });
      identities.set('telegram:999000', {
        id: 'id-existing',
        userId: 'existing-admin',
        provider: 'telegram',
        providerUserId: '999000',
        user: users.get('existing-admin'),
      });

      const mockConfig = {
        get: jest.fn((k: string, def?: any) => {
          if (k === 'auth.adminTelegramUserIds') return ['777888'];
          if (k === 'env') return 'production';
          return def;
        }),
      } as any;

      const mockTgValidator = {
        validate: jest.fn((initData: string) => {
          if (initData === 'admin_tg') {
            return { user: { id: 777888, username: 'tg_admin', first_name: 'Alice' } };
          }
          if (initData === 'existing_admin_tg') {
            return { user: { id: 999000, username: 'founder', first_name: 'Founder' } };
          }
          return { user: { id: 123456, username: 'regular_user', first_name: 'Bob' } };
        }),
      } as any;

      const mockDataSource = {
        createQueryRunner: () => ({
          connect: jest.fn(),
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          rollbackTransaction: jest.fn(),
          release: jest.fn(),
          manager: {
            findOne: async (entity: any, opts: any) => {
              if (entity.name === 'AuthIdentity') return authIdentityRepo.findOne(opts);
              return null;
            },
            create: (_entity: any, d: any) => ({ id: `${_entity.name}-${Math.random()}`, ...d, createdAt: new Date() }),
            save: async (entity: any, d: any) => {
              if (entity.name === 'User') return userRepo.save(d);
              if (entity.name === 'AuthIdentity') return authIdentityRepo.save(d);
              if (entity.name === 'Profile') return profileRepo.save(d);
              return d;
            },
            createQueryBuilder: () => ({
              where: () => ({
                getOne: async () => null,
              }),
            }),
          },
        }),
      } as any;

      const authService = new AuthService(
        userRepo as any,
        authIdentityRepo as any,
        profileRepo as any,
        sessionRepo as any,
        mockTgValidator,
        { sign: jest.fn(() => 'jwt') } as any,
        mockConfig,
        mockDataSource,
      );

      const adminLogin = await authService.loginWithTelegram('admin_tg');
      expect(adminLogin.user.globalRole).toBe(GlobalRole.Admin);

      const regularLogin = await authService.loginWithTelegram('regular_tg');
      expect(regularLogin.user.globalRole).toBe(GlobalRole.User);

      // Existing admin NOT in ADMIN_TELEGRAM_USER_IDS remains Admin
      const founderLogin = await authService.loginWithTelegram('existing_admin_tg');
      expect(founderLogin.user.globalRole).toBe(GlobalRole.Admin);
    });
  });

  describe('3. Lyrics Validation, Source Priority, Cache Invalidation & Audit', () => {
    let lyricsStore: Map<string, any>;
    let auditStore: any[];
    let tracksStore: Map<string, any>;
    let redisMap: Map<string, any>;
    let lrclibProvider: any;
    let lyricsService: LyricsService;
    let adminService: AdminService;

    beforeEach(() => {
      lyricsStore = new Map();
      auditStore = [];
      tracksStore = new Map([
        [
          trackId,
          {
            id: trackId,
            title: 'Nocturne in Ink',
            artistName: 'Paper Ensemble',
            albumTitle: 'Sketches',
            durationMs: 180000,
            isrc: null,
            coverUrl: null,
            artist: { name: 'Paper Ensemble' },
            album: { title: 'Sketches' },
          },
        ],
      ]);
      redisMap = new Map();

      const mockRedis = {
        isUsingRedis: () => true,
        get: jest.fn(async (k: string) => redisMap.get(k) ?? null),
        set: jest.fn(async (k: string, v: any) => {
          redisMap.set(k, v);
        }),
        del: jest.fn(async (k: string) => {
          redisMap.delete(k);
        }),
      } as any;

      const lyricsRepo = {
        findOne: jest.fn(async (opts: any) => lyricsStore.get(opts?.where?.trackId) || null),
        find: jest.fn(async () => Array.from(lyricsStore.values())),
        create: jest.fn((d: any) => ({ id: 'lyr-1', ...d, cachedAt: new Date(), updatedAt: new Date() })),
        save: jest.fn(async (d: any) => {
          d.updatedAt = new Date();
          lyricsStore.set(d.trackId, d);
          return d;
        }),
        delete: jest.fn(async ({ id }: { id: string }) => {
          for (const [k, v] of lyricsStore.entries()) {
            if (v.id === id) lyricsStore.delete(k);
          }
        }),
      } as any;

      const trackRepo = {
        findOne: jest.fn(async (opts: any) => {
          const t = tracksStore.get(opts?.where?.id);
          if (!t) return null;
          return { ...t, lyrics: lyricsStore.get(t.id) || null };
        }),
        count: jest.fn(async () => tracksStore.size),
        createQueryBuilder: jest.fn(() => ({
          leftJoinAndSelect: function () { return this; },
          orderBy: function () { return this; },
          where: function () { return this; },
          getMany: async () =>
            Array.from(tracksStore.values()).map((t) => ({
              ...t,
              lyrics: lyricsStore.get(t.id) || null,
            })),
        })),
      } as any;

      lrclibProvider = {
        id: 'lrclib',
        lookup: jest.fn(),
      };

      lyricsService = new LyricsService(lyricsRepo, trackRepo, lrclibProvider, mockRedis);

      const auditRepo = {
        create: jest.fn((d: any) => ({ id: `aud-${auditStore.length + 1}`, ...d, createdAt: new Date() })),
        save: jest.fn(async (d: any) => {
          auditStore.unshift(d);
          return d;
        }),
        createQueryBuilder: jest.fn(() => ({
          leftJoinAndSelect: function () { return this; },
          where: function () { return this; },
          andWhere: function () { return this; },
          orderBy: function () { return this; },
          take: function () { return this; },
          getMany: async () => auditStore,
        })),
      } as any;

      adminService = new AdminService(
        { count: jest.fn(async () => 4) } as any,
        trackRepo,
        lyricsRepo,
        { createQueryBuilder: () => ({ where: () => ({ getCount: async () => 1 }) }) } as any,
        auditRepo,
        lyricsService,
      );
    });

    it('detects Enhanced LRC accurately and warns without fabricating when Standard LRC is submitted under enhanced mode', () => {
      const enhancedReport = validateAndInspectLyrics({
        rawContent: '\uFEFF[00:05.00]<00:05.00>Quiet <00:05.50>paper <00:06.00>notes',
        expectedMode: 'enhanced',
        durationMs: 180000,
      });
      expect(enhancedReport.valid).toBe(true);
      expect(enhancedReport.detectedFormat).toBe('enhanced');
      expect(enhancedReport.wordTimestampCount).toBe(3);

      const mismatchReport = validateAndInspectLyrics({
        rawContent: '[00:05.00]Standard line only',
        expectedMode: 'enhanced',
        durationMs: 180000,
      });
      expect(mismatchReport.valid).toBe(true);
      expect(mismatchReport.detectedFormat).toBe('standard');
      expect(mismatchReport.warnings.some((w) => w.includes('Standard LRC detected instead of Enhanced'))).toBe(true);

      const metadataOnlyReport = validateAndInspectLyrics({
        rawContent: '[ti:No Lyrics]\n[ar:Empty]',
        expectedMode: 'auto',
      });
      expect(metadataOnlyReport.valid).toBe(false);
      expect(metadataOnlyReport.detectedFormat).toBe('unavailable');

      const malformedOnlyReport = validateAndInspectLyrics({
        rawContent: '[99:85.00]Broken line\n[00:99.00]Invalid sec',
        expectedMode: 'standard',
      });
      expect(malformedOnlyReport.valid).toBe(false);
      expect(malformedOnlyReport.errors.some((e) => e.includes('Malformed LRC timestamps'))).toBe(true);
    });

    it('rejects path-traversal filenames and disallowed extensions cleanly', () => {
      expect(() => adminService.validateLyricsFilename('../secret.lrc')).toThrow(BadRequestException);
      expect(() => adminService.validateLyricsFilename('song.exe')).toThrow(BadRequestException);
      expect(adminService.validateLyricsFilename('track-01.elrc')).toBe('track-01.elrc');
    });

    it('saves Admin Enhanced LRC, invalidates cache, preserves priority against refresh, records audit without lyric text, and restores LRCLIB after delete', async () => {
      // Seed stale Redis cache & non-admin DB lyrics first
      redisMap.set(`lyrics:v2:track:${trackId}`, { format: 'plain', plainLyrics: 'Old stale' });

      const uploaded = await adminService.saveOrReplaceLyrics({
        trackId,
        adminUserId: adminId,
        dto: {
          content: '[00:04.00]<00:04.00>Fresh <00:04.50>curated <00:05.00>words',
          filename: 'nocturne.elrc',
          expectedMode: 'enhanced',
        },
        sourceAction: 'upload',
      });
      expect(uploaded.action).toBe('create');
      expect(uploaded.lyrics.format).toBe('enhanced');
      expect(uploaded.lyrics.isAdminOverride).toBe(true);

      // Next getLyrics returns fresh Admin Enhanced LRC even when retry=true
      const served = await lyricsService.getLyrics(trackId, { retry: true });
      expect(served.format).toBe('enhanced');
      expect(served.matchSource).toBe('admin_override');
      expect(served.segments[0].words?.map((w) => w.text)).toEqual(['Fresh', 'curated', 'words']);

      // External refresh checks LRCLIB without overwriting Admin override
      lrclibProvider.lookup.mockResolvedValue({
        status: 'ok',
        exactCandidate: {
          id: 99,
          trackName: 'Nocturne in Ink',
          artistName: 'Paper Ensemble',
          duration: 180,
          plainLyrics: 'External plain only',
          syncedLyrics: null,
        },
      });
      const refreshRes = await adminService.refreshExternalLyrics(trackId, adminId);
      expect(refreshRes.preservedAdminOverride).toBe(true);
      expect(refreshRes.lyrics.format).toBe('enhanced');
      expect((await lyricsService.getLyrics(trackId)).matchSource).toBe('admin_override');

      // Audit entries recorded safely without storing lyric text
      const audit = await adminService.getAuditHistory({ trackId });
      expect(audit.items.length).toBe(2);
      expect(JSON.stringify(audit.items)).not.toContain('Fresh curated words');

      // Delete Admin override -> track remains intact & external LRCLIB fallback takes over cleanly
      const delRes = await adminService.deleteAdminOverride(trackId, adminId);
      expect(delRes.deleted).toBe(true);
      expect(tracksStore.has(trackId)).toBe(true);
      expect(delRes.fallbackLyrics?.format).toBe('plain');
      expect(delRes.fallbackLyrics?.plainLyrics).toBe('External plain only');

      const overview = await adminService.getOverview();
      expect(overview).toMatchObject({
        totalUsers: 4,
        totalTracks: 1,
        storedLyricsCount: 1,
        adminOverrideCount: 0,
        plainCount: 1,
        activeJamCount: 1,
      });
    });

    it('returns NotFound when deleting non-existent override', async () => {
      await expect(adminService.deleteAdminOverride(trackId, adminId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
