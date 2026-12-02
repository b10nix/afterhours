import { AuthService } from './auth.service';
import { TelegramValidatorService } from '../telegram/telegram-validator.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { DataSource, Repository } from 'typeorm';
import {
  AuthIdentity,
  GlobalRole,
  Profile,
  User,
  UserSession,
  UserStatus,
  VisibilityLevel,
} from '../../database/entities';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';

describe('AuthService', () => {
  let service: AuthService;
  let mockUserRepo: Partial<Repository<User>>;
  let mockAuthIdentityRepo: Partial<Repository<AuthIdentity>>;
  let mockProfileRepo: Partial<Repository<Profile>>;
  let mockSessionRepo: Partial<Repository<UserSession>>;
  let mockTelegramValidator: Partial<TelegramValidatorService>;
  let mockJwtService: Partial<JwtService>;
  let mockConfigService: Partial<ConfigService>;
  let mockDataSource: Partial<DataSource>;

  const usersDb = new Map<string, User>();
  const identitiesDb = new Map<string, AuthIdentity>();
  const profilesDb = new Map<string, Profile>();
  const sessionsDb = new Map<string, UserSession>();

  beforeEach(() => {
    usersDb.clear();
    identitiesDb.clear();
    profilesDb.clear();
    sessionsDb.clear();

    mockTelegramValidator = {
      validate: jest.fn(),
    };

    mockJwtService = {
      sign: jest.fn((payload: any) => `mock_signed_jwt_${payload.sub}_${payload.jti}`),
      verify: jest.fn(),
    };

    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'env') return 'development';
        return defaultValue;
      }),
    };

    mockUserRepo = {
      create: jest.fn((dto: any) => ({
        id: crypto.randomUUID(),
        ...dto,
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as any,
      save: jest.fn(async (entity: any) => {
        usersDb.set(entity.id, entity);
        return entity;
      }),
      findOne: jest.fn(async (opts: any) => {
        const id = opts.where?.id;
        const user = usersDb.get(id);
        if (user && opts.relations?.includes('profile')) {
          user.profile = profilesDb.get(user.id) as Profile;
        }
        return user || null;
      }),
    };

    mockAuthIdentityRepo = {
      create: jest.fn((dto: any) => ({
        id: crypto.randomUUID(),
        ...dto,
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as any,
      save: jest.fn(async (entity: any) => {
        identitiesDb.set(`${entity.provider}_${entity.providerUserId}`, entity);
        return entity;
      }),
      findOne: jest.fn(async (opts: any) => {
        const key = `${opts.where?.provider}_${opts.where?.providerUserId}`;
        const identity = identitiesDb.get(key);
        if (identity && opts.relations?.includes('user')) {
          identity.user = usersDb.get(identity.userId) as User;
          if (identity.user) {
            identity.user.profile = profilesDb.get(identity.userId) as Profile;
          }
        }
        return identity || null;
      }),
    };

    mockProfileRepo = {
      create: jest.fn((dto: any) => ({
        id: crypto.randomUUID(),
        ...dto,
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as any,
      save: jest.fn(async (entity: any) => {
        profilesDb.set(entity.userId, entity);
        return entity;
      }),
      createQueryBuilder: jest.fn(() => ({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getOne: jest.fn(async () => null),
      })) as any,
    };

    mockSessionRepo = {
      create: jest.fn((dto: any) => ({
        ...dto,
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as any,
      save: jest.fn(async (entity: any) => {
        sessionsDb.set(entity.id, entity);
        return entity;
      }),
      findOne: jest.fn(async (opts: any) => {
        const id = opts.where?.id;
        const session = sessionsDb.get(id);
        if (session && opts.where?.isRevoked !== undefined && session.isRevoked !== opts.where.isRevoked) {
          return null;
        }
        if (session && opts.relations?.includes('user')) {
          session.user = usersDb.get(session.userId) as User;
          if (session.user) {
            session.user.profile = profilesDb.get(session.userId) as Profile;
          }
        }
        return session || null;
      }),
      update: jest.fn(async (id: any, updateVals: any) => {
        const session = sessionsDb.get(id);
        if (session) {
          Object.assign(session, updateVals);
        }
        return { affected: 1 } as any;
      }),
    };

    mockDataSource = {
      createQueryRunner: jest.fn(() => {
        const manager: any = {
          findOne: jest.fn(async (entityClass: any, opts: any) => {
            if (entityClass === AuthIdentity) {
              return mockAuthIdentityRepo.findOne!(opts);
            }
            if (entityClass === User) {
              return mockUserRepo.findOne!(opts);
            }
            return null;
          }),
          create: jest.fn((entityClass: any, dto: any) => {
            if (entityClass === User) return mockUserRepo.create!(dto);
            if (entityClass === AuthIdentity) return mockAuthIdentityRepo.create!(dto);
            if (entityClass === Profile) return mockProfileRepo.create!(dto);
            return dto;
          }),
          save: jest.fn(async (entityClass: any, entity: any) => {
            if (entityClass === User) return mockUserRepo.save!(entity);
            if (entityClass === AuthIdentity) return mockAuthIdentityRepo.save!(entity);
            if (entityClass === Profile) return mockProfileRepo.save!(entity);
            return entity;
          }),
          createQueryBuilder: jest.fn((entityClass: any, alias: string) => {
            let whereClause = '';
            let whereParams: any = {};
            const qb: any = {
              where: jest.fn((clause: string, params: any) => {
                whereClause = clause;
                whereParams = params;
                return qb;
              }),
              andWhere: jest.fn().mockReturnThis(),
              getOne: jest.fn(async () => {
                if (whereClause.includes('LOWER(p.username) = LOWER(:username)')) {
                  const checkUsername = (whereParams.username || '').toLowerCase();
                  for (const p of profilesDb.values()) {
                    if ((p.username || '').toLowerCase() === checkUsername) {
                      return p;
                    }
                  }
                }
                return null;
              }),
            };
            return qb;
          }),
        };

        return {
          connect: jest.fn(),
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          rollbackTransaction: jest.fn(),
          release: jest.fn(),
          manager,
        } as any;
      }),
    };

    service = new AuthService(
      mockUserRepo as Repository<User>,
      mockAuthIdentityRepo as Repository<AuthIdentity>,
      mockProfileRepo as Repository<Profile>,
      mockSessionRepo as Repository<UserSession>,
      mockTelegramValidator as TelegramValidatorService,
      mockJwtService as JwtService,
      mockConfigService as ConfigService,
      mockDataSource as DataSource,
    );
  });

  describe('Telegram Registration & Login', () => {
    it('should register a new user, identity, and profile on first Telegram login', async () => {
      (mockTelegramValidator.validate as jest.Mock).mockReturnValue({
        user: {
          id: 12345678,
          username: 'firsttimer',
          first_name: 'First',
          last_name: 'Timer',
        },
        authDate: 1700000000,
      });

      const result = await service.loginWithTelegram('valid_init_data');

      expect(result.accessToken).toBeDefined();
      expect(result.sessionId).toBeDefined();
      expect(result.user.profile.username).toBe('firsttimer');
      expect(result.user.profile.displayName).toBe('First Timer');
      expect(result.user.globalRole).toBe(GlobalRole.User);
      expect(usersDb.size).toBe(1);
      expect(identitiesDb.size).toBe(1);
      expect(profilesDb.size).toBe(1);
    });

    it('should handle username collision on new registration by appending suffix', async () => {
      // Pre-seed an existing profile with username 'johndoe'
      profilesDb.set('existing-user-uuid', {
        id: crypto.randomUUID(),
        userId: 'existing-user-uuid',
        username: 'johndoe',
      } as Profile);

      (mockTelegramValidator.validate as jest.Mock).mockReturnValue({
        user: {
          id: 88888888,
          username: 'johndoe',
          first_name: 'John',
        },
        authDate: 1700000000,
      });

      const result = await service.loginWithTelegram('valid_init_data');
      expect(result.user.profile.username).toBe('johndoe_1');
    });

    it('should login existing user and sync Telegram username without overwriting customized fields', async () => {
      // 1. Initial registration
      (mockTelegramValidator.validate as jest.Mock).mockReturnValue({
        user: { id: 55555, username: 'oldname', first_name: 'Old' },
        authDate: 1700000000,
      });
      const firstLogin = await service.loginWithTelegram('init_1');
      const userId = firstLogin.user.id;

      // User customizes bio and favorite genres
      const prof = profilesDb.get(userId)!;
      prof.bio = 'My custom bio';
      prof.favoriteGenres = ['ambient'];

      // 2. Subsequent login with new Telegram username and photo
      (mockTelegramValidator.validate as jest.Mock).mockReturnValue({
        user: { id: 55555, username: 'newname', first_name: 'New', photo_url: 'http://pic.jpg' },
        authDate: 1700000100,
      });

      const secondLogin = await service.loginWithTelegram('init_2');

      expect(secondLogin.user.id).toBe(userId);
      expect(secondLogin.user.profile.username).toBe('newname');
      expect(secondLogin.user.profile.bio).toBe('My custom bio'); // Preserved!
      expect(secondLogin.user.profile.favoriteGenres).toEqual(['ambient']); // Preserved!
      expect(secondLogin.user.profile.avatarUrl).toBe('http://pic.jpg'); // Synced!
    });

    it('should reject login if user account is suspended', async () => {
      // Create suspended user
      (mockTelegramValidator.validate as jest.Mock).mockReturnValue({
        user: { id: 99999, username: 'banned_user' },
        authDate: 1700000000,
      });
      const login = await service.loginWithTelegram('init');
      const user = usersDb.get(login.user.id)!;
      user.isSuspended = true;

      await expect(service.loginWithTelegram('init_again')).rejects.toThrow(UnauthorizedException);
      await expect(service.loginWithTelegram('init_again')).rejects.toThrow(/User account is suspended/);
    });
  });

  describe('Development Authentication Bypass', () => {
    it('should issue a valid session in development environment', async () => {
      const result = await service.loginWithDev({ username: 'dev_tester', role: GlobalRole.Admin });

      expect(result.accessToken).toBeDefined();
      expect(result.user.globalRole).toBe(GlobalRole.Admin);
      expect(result.user.profile.username).toBe('dev_tester');
    });

    it('should reject dev login when NODE_ENV is production', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValue('production');

      await expect(service.loginWithDev({ username: 'dev_admin' })).rejects.toThrow(ForbiddenException);
      await expect(service.loginWithDev({ username: 'dev_admin' })).rejects.toThrow(/disabled outside development/);
    });

    it('should reject dev login when NODE_ENV is test', async () => {
      (mockConfigService.get as jest.Mock).mockReturnValue('test');

      await expect(service.loginWithDev({ username: 'dev_admin' })).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Session Validation & Revocation', () => {
    it('should validate an active session', async () => {
      const login = await service.loginWithDev({ username: 'session_test' });
      const session = await service.validateSession(login.sessionId);

      expect(session).toBeDefined();
      expect(session?.userId).toBe(login.user.id);
      expect(session?.isRevoked).toBe(false);
    });

    it('should return null when validating a revoked session', async () => {
      const login = await service.loginWithDev({ username: 'session_test' });
      await service.revokeSession(login.sessionId);

      const session = await service.validateSession(login.sessionId);
      expect(session).toBeNull();
    });

    it('should return null when validating an expired session', async () => {
      const login = await service.loginWithDev({ username: 'expired_test' });
      const stored = sessionsDb.get(login.sessionId)!;
      stored.expiresAt = new Date(Date.now() - 1000); // Past

      const session = await service.validateSession(login.sessionId);
      expect(session).toBeNull();
    });
  });
});
