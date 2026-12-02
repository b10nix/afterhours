import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { DataSource, In, Repository } from 'typeorm';
import {
  AuthIdentity,
  GlobalRole,
  Profile,
  User,
  UserSession,
  UserStatus,
  VisibilityLevel,
} from '../../database/entities';
import { AuthResponseDto, SafeProfileDto, SafeUserDto } from '../dto/auth-response.dto';
import { DevLoginDto } from '../dto/dev-login.dto';
import { TelegramValidatorService } from '../telegram/telegram-validator.service';

export interface JwtTokenPayload {
  sub: string;
  role: GlobalRole;
  jti: string; // Session ID
  iat?: number;
  exp?: number;
}

export interface SessionResult {
  accessToken: string;
  sessionId: string;
  expiresInSec: number;
  expiresAt: Date;
  user: SafeUserDto;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(AuthIdentity)
    private readonly authIdentityRepo: Repository<AuthIdentity>,
    @InjectRepository(Profile)
    private readonly profileRepo: Repository<Profile>,
    @InjectRepository(UserSession)
    private readonly sessionRepo: Repository<UserSession>,
    private readonly telegramValidator: TelegramValidatorService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  public async onModuleInit(): Promise<void> {
    await this.reconcileConfiguredAdminTelegramUsers();
  }

  public getConfiguredAdminTelegramIds(): Set<string> {
    const configured = this.configService.get<string[]>('auth.adminTelegramUserIds', []);
    if (Array.isArray(configured) && configured.length > 0) {
      return new Set(configured.map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id)));
    }
    const raw = this.configService.get<string>('ADMIN_TELEGRAM_USER_IDS', '') || '';
    return new Set(
      raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => /^\d+$/.test(id)),
    );
  }

  public isConfiguredAdminTelegramId(telegramUserId: string): boolean {
    if (!/^\d+$/.test(telegramUserId)) return false;
    return this.getConfiguredAdminTelegramIds().has(telegramUserId);
  }

  /**
   * Safe server-side Admin bootstrap: promotes pre-registered Telegram identities whose
   * numeric Telegram user ID appears in ADMIN_TELEGRAM_USER_IDS. Never demotes existing admins.
   */
  public async reconcileConfiguredAdminTelegramUsers(): Promise<number> {
    const adminIds = Array.from(this.getConfiguredAdminTelegramIds());
    if (adminIds.length === 0) return 0;

    try {
      const identities = await this.authIdentityRepo.find({
        where: { provider: 'telegram', providerUserId: In(adminIds) },
        relations: ['user'],
      });
      if (!Array.isArray(identities) || identities.length === 0) return 0;

      let promotedCount = 0;
      for (const identity of identities) {
        if (identity.user && identity.user.globalRole !== GlobalRole.Admin) {
          identity.user.globalRole = GlobalRole.Admin;
          await this.userRepo.save(identity.user);
          promotedCount += 1;
          this.logger.log(`Bootstrapped Admin role for configured Telegram user ${identity.user.id}`);
        }
      }
      return promotedCount;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Admin bootstrap reconciliation skipped: ${msg}`);
      return 0;
    }
  }

  public async loginWithTelegram(
    initData: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<SessionResult> {
    const validated = this.telegramValidator.validate(initData);
    const tgUser = validated.user;
    const providerUserId = tgUser.id.toString();
    const isBootstrapAdmin = this.isConfiguredAdminTelegramId(providerUserId);

    this.logger.log(`Authenticating Telegram user ID: ${providerUserId}`);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    let user: User;
    let profile: Profile;

    try {
      // 1. Check existing identity
      const existingIdentity = await queryRunner.manager.findOne(AuthIdentity, {
        where: { provider: 'telegram', providerUserId },
        relations: ['user', 'user.profile'],
      });

      if (existingIdentity) {
        user = existingIdentity.user;
        if (user.isSuspended || user.status === UserStatus.Suspended) {
          throw new UnauthorizedException('User account is suspended');
        }

        if (isBootstrapAdmin && user.globalRole !== GlobalRole.Admin) {
          user.globalRole = GlobalRole.Admin;
          await queryRunner.manager.save(User, user);
          this.logger.log(`Promoted configured Telegram admin user ${user.id}`);
        }

        profile = user.profile;

        // Synchronize Telegram fields if provided, without overwriting user-customized fields
        let profileChanged = false;

        // If user has no username set or Telegram username updated and not conflicting
        if (tgUser.username && tgUser.username.toLowerCase() !== (profile.username || '').toLowerCase()) {
          const conflicting = await queryRunner.manager
            .createQueryBuilder(Profile, 'p')
            .where('LOWER(p.username) = LOWER(:username)', { username: tgUser.username })
            .andWhere('p.id != :profileId', { profileId: profile.id })
            .getOne();

          if (!conflicting) {
            profile.username = tgUser.username;
            profileChanged = true;
          }
        }

        // Only populate avatarUrl if profile currently has none and Telegram provided one
        if (!profile.avatarUrl && tgUser.photo_url) {
          profile.avatarUrl = tgUser.photo_url;
          profileChanged = true;
        }

        if (profileChanged) {
          await queryRunner.manager.save(Profile, profile);
        }
      } else {
        // 2. New User Registration
        user = queryRunner.manager.create(User, {
          globalRole: isBootstrapAdmin ? GlobalRole.Admin : GlobalRole.User,
          status: UserStatus.Active,
          isSuspended: false,
        });
        await queryRunner.manager.save(User, user);

        const newIdentity = queryRunner.manager.create(AuthIdentity, {
          userId: user.id,
          provider: 'telegram',
          providerUserId,
        });
        await queryRunner.manager.save(AuthIdentity, newIdentity);

        // Derive unique username
        const baseUsername = (tgUser.username || `user_${providerUserId}`).toLowerCase();
        let candidateUsername = baseUsername;
        let suffix = 1;

        while (true) {
          const exists = await queryRunner.manager
            .createQueryBuilder(Profile, 'p')
            .where('LOWER(p.username) = LOWER(:username)', { username: candidateUsername })
            .getOne();

          if (!exists) break;
          candidateUsername = `${baseUsername}_${suffix}`;
          suffix += 1;
        }

        const nameParts = [tgUser.first_name, tgUser.last_name].filter(Boolean);
        const displayName = nameParts.length > 0 ? nameParts.join(' ') : tgUser.username || `User ${providerUserId}`;

        profile = queryRunner.manager.create(Profile, {
          userId: user.id,
          username: candidateUsername,
          displayName,
          avatarUrl: tgUser.photo_url || null,
          bio: null,
          gender: null,
          favoriteGenres: [],
          isPublic: true,
          currentlyListeningVisibility: VisibilityLevel.Public,
          favoritesVisibility: VisibilityLevel.Public,
          playlistsVisibility: VisibilityLevel.Public,
        });
        await queryRunner.manager.save(Profile, profile);
        user.profile = profile;

        this.logger.log(`Created new Telegram user ${user.id} with username @${candidateUsername}`);
      }

      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }

    // 3. Issue Session
    return this.createSession(user, profile, ipAddress, userAgent);
  }

  public async loginWithDev(
    dto: DevLoginDto,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<SessionResult> {
    const nodeEnv = this.configService.get<string>('env', 'development');
    if (nodeEnv !== 'development') {
      this.logger.warn(`Rejected attempt to use dev auth bypass in environment: ${nodeEnv}`);
      throw new ForbiddenException(
        'Development authentication bypass is strictly disabled outside development environment',
      );
    }

    const devUsername = (dto.username || 'dev_admin').trim().toLowerCase();
    const devRole = dto.role || GlobalRole.Admin;

    let user: User;
    let profile: Profile;

    const existingIdentity = await this.authIdentityRepo.findOne({
      where: { provider: 'dev', providerUserId: devUsername },
      relations: ['user', 'user.profile'],
    });

    if (existingIdentity) {
      user = existingIdentity.user;
      if (user.isSuspended || user.status === UserStatus.Suspended) {
        throw new UnauthorizedException('User account is suspended');
      }
      profile = user.profile;
      if (user.globalRole !== devRole) {
        user.globalRole = devRole;
        await this.userRepo.save(user);
      }
    } else {
      user = this.userRepo.create({
        globalRole: devRole,
        status: UserStatus.Active,
        isSuspended: false,
      });
      await this.userRepo.save(user);

      const identity = this.authIdentityRepo.create({
        userId: user.id,
        provider: 'dev',
        providerUserId: devUsername,
      });
      await this.authIdentityRepo.save(identity);

      profile = this.profileRepo.create({
        userId: user.id,
        username: devUsername,
        displayName: `Dev ${devUsername.toUpperCase()}`,
        avatarUrl: null,
        bio: 'Local development testing profile',
        gender: null,
        favoriteGenres: ['electronic'],
        isPublic: true,
        currentlyListeningVisibility: VisibilityLevel.Public,
        favoritesVisibility: VisibilityLevel.Public,
        playlistsVisibility: VisibilityLevel.Public,
      });
      await this.profileRepo.save(profile);
      user.profile = profile;
    }

    return this.createSession(user, profile, ipAddress, userAgent);
  }

  public async validateSession(sessionId: string): Promise<UserSession | null> {
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId, isRevoked: false },
      relations: ['user', 'user.profile'],
    });

    if (!session) return null;
    if (session.expiresAt <= new Date()) {
      return null;
    }
    if (session.user.isSuspended || session.user.status === UserStatus.Suspended) {
      return null;
    }

    return session;
  }

  public async isUserActiveAndSessionValid(
    userId: string,
    sessionId?: string | null,
  ): Promise<boolean> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user || user.isSuspended || user.status === UserStatus.Suspended) {
      return false;
    }

    if (sessionId) {
      const session = await this.sessionRepo.findOne({
        where: { id: sessionId, userId, isRevoked: false },
      });
      if (!session || session.expiresAt <= new Date()) {
        return false;
      }
    }

    return true;
  }

  public async revokeSession(sessionId: string): Promise<void> {
    await this.sessionRepo.update(sessionId, {
      isRevoked: true,
      revokedAt: new Date(),
    });
    this.logger.log(`Session ${sessionId} successfully revoked`);
  }

  public async getMe(userId: string): Promise<SafeUserDto> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: ['profile'],
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.toSafeUserDto(user, user.profile);
  }

  private async createSession(
    user: User,
    profile: Profile,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<SessionResult> {
    const sessionId = crypto.randomUUID();
    const expiresInSec = 7 * 86400; // 7 days (604,800s)
    const expiresAt = new Date(Date.now() + expiresInSec * 1000);

    const payload: JwtTokenPayload = {
      sub: user.id,
      role: user.globalRole,
      jti: sessionId,
    };

    const accessToken = this.jwtService.sign(payload);
    const tokenHash = crypto.createHash('sha256').update(accessToken).digest('hex');

    const session = this.sessionRepo.create({
      id: sessionId,
      userId: user.id,
      tokenHash,
      isRevoked: false,
      expiresAt,
      ipAddress: ipAddress || null,
      userAgent: userAgent || null,
    });

    await this.sessionRepo.save(session);

    return {
      accessToken,
      sessionId,
      expiresInSec,
      expiresAt,
      user: this.toSafeUserDto(user, profile),
    };
  }

  public toSafeUserDto(user: User, profile?: Profile | null): SafeUserDto {
    const prof: SafeProfileDto = {
      username: profile?.username || null,
      displayName: profile?.displayName || null,
      avatarUrl: profile?.avatarUrl || null,
      bio: profile?.bio || null,
      favoriteGenres: profile?.favoriteGenres || [],
      isPublic: profile ? profile.isPublic : true,
      currentlyListeningVisibility: profile?.currentlyListeningVisibility || VisibilityLevel.Public,
    };

    return {
      id: user.id,
      globalRole: user.globalRole,
      status: user.status,
      profile: prof,
      createdAt: user.createdAt,
    };
  }
}
