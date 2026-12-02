import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  AuthIdentity,
  GlobalRole,
  Playlist,
  Profile,
  Room,
  User,
  UserSession,
  UserStatus,
} from '../../database/entities';
import { WsBroadcasterService } from '../../rooms/gateway/ws-broadcaster.service';
import { WsCloseCode } from '../../rooms/gateway/ws-types';
import { AdminAuditService } from './admin-audit.service';

export interface AdminUserListItem {
  id: string;
  globalRole: GlobalRole;
  status: UserStatus;
  isSuspended: boolean;
  suspensionReason: string | null;
  suspendedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  telegramUserId: string | null;
  authProviders: string[];
  profile: {
    username: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    isPublic: boolean;
  };
  activeSessionsCount: number;
  lastSessionAt: Date | null;
}

export interface AdminUserSessionSummary {
  id: string;
  isRevoked: boolean;
  revokedAt: Date | null;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}

export interface AdminUserDetail extends AdminUserListItem {
  suspendedByUserId: string | null;
  stats: {
    playlistsCount: number;
    roomsOwnedCount: number;
    activeSessionsCount: number;
  };
  sessions: AdminUserSessionSummary[];
}

export interface ListUsersQuery {
  search?: string;
  status?: 'all' | 'active' | 'suspended';
  role?: 'all' | 'user' | 'admin';
  page?: number;
  limit?: number;
}

@Injectable()
export class AdminUsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(UserSession)
    private readonly sessionRepo: Repository<UserSession>,
    @InjectRepository(AuthIdentity)
    private readonly identityRepo: Repository<AuthIdentity>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    private readonly auditService: AdminAuditService,
    @Optional() private readonly wsBroadcaster?: WsBroadcasterService,
  ) {}

  public async listUsers(query: ListUsersQuery): Promise<{
    items: AdminUserListItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const qb = this.userRepo
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.profile', 'p')
      .leftJoinAndSelect('u.authIdentities', 'ai');

    if (query.status === 'suspended') {
      qb.andWhere('(u.isSuspended = true OR u.status = :suspendedStatus)', {
        suspendedStatus: UserStatus.Suspended,
      });
    } else if (query.status === 'active') {
      qb.andWhere('u.isSuspended = false AND u.status != :suspendedStatus', {
        suspendedStatus: UserStatus.Suspended,
      });
    }

    if (query.role === 'admin') {
      qb.andWhere('u.globalRole = :role', { role: GlobalRole.Admin });
    } else if (query.role === 'user') {
      qb.andWhere('u.globalRole = :role', { role: GlobalRole.User });
    }

    const search = (query.search || '').trim();
    if (search) {
      qb.andWhere(
        '(LOWER(p.username) LIKE :q OR LOWER(p.displayName) LIKE :q OR ai.providerUserId LIKE :qExact OR CAST(u.id AS text) LIKE :q)',
        {
          q: `%${search.toLowerCase()}%`,
          qExact: `%${search}%`,
        },
      );
    }

    qb.orderBy('u.createdAt', 'DESC').skip(skip).take(limit);

    const [users, total] = await qb.getManyAndCount();
    const userIds = users.map((u) => u.id);

    const sessionMap = new Map<string, { activeCount: number; lastAt: Date | null }>();
    if (userIds.length > 0) {
      const now = new Date();
      const sessions = await this.sessionRepo.find({
        where: { userId: In(userIds) },
        order: { createdAt: 'DESC' },
      });
      for (const s of sessions) {
        const entry = sessionMap.get(s.userId) || { activeCount: 0, lastAt: null };
        if (!s.isRevoked && s.expiresAt > now) {
          entry.activeCount += 1;
        }
        if (!entry.lastAt || s.createdAt > entry.lastAt) {
          entry.lastAt = s.createdAt;
        }
        sessionMap.set(s.userId, entry);
      }
    }

    const items: AdminUserListItem[] = users.map((user) =>
      this.toListItem(user, sessionMap.get(user.id)),
    );

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  public async getUserDetail(userId: string): Promise<AdminUserDetail> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: ['profile', 'authIdentities'],
    });
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const [sessions, playlistsCount, roomsOwnedCount] = await Promise.all([
      this.sessionRepo.find({
        where: { userId },
        order: { createdAt: 'DESC' },
        take: 25,
      }),
      this.playlistRepo.count({ where: { userId } }),
      this.roomRepo.count({ where: { ownerId: userId } }),
    ]);

    const now = new Date();
    const activeSessionsCount = sessions.filter(
      (s) => !s.isRevoked && s.expiresAt > now,
    ).length;
    const lastSessionAt = sessions.length > 0 ? sessions[0].createdAt : null;

    const base = this.toListItem(user, {
      activeCount: activeSessionsCount,
      lastAt: lastSessionAt,
    });

    return {
      ...base,
      suspendedByUserId: user.suspendedByUserId ?? null,
      stats: {
        playlistsCount,
        roomsOwnedCount,
        activeSessionsCount,
      },
      sessions: sessions.map((s) => ({
        id: s.id,
        isRevoked: s.isRevoked,
        revokedAt: s.revokedAt,
        expiresAt: s.expiresAt,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
      })),
    };
  }

  public async suspendUser(params: {
    targetUserId: string;
    actorUserId: string;
    reason: string;
  }): Promise<AdminUserDetail> {
    const reason = (params.reason || '').trim();
    if (reason.length < 3) {
      throw new BadRequestException('A suspension reason of at least 3 characters is required.');
    }

    if (params.targetUserId === params.actorUserId) {
      throw new BadRequestException('Administrators cannot suspend their own account.');
    }

    const user = await this.userRepo.findOne({ where: { id: params.targetUserId } });
    if (!user) {
      throw new NotFoundException(`User ${params.targetUserId} not found`);
    }

    if (user.globalRole === GlobalRole.Admin) {
      throw new BadRequestException('Cannot suspend an administrator account.');
    }

    const now = new Date();
    user.isSuspended = true;
    user.status = UserStatus.Suspended;
    user.suspensionReason = reason;
    user.suspendedAt = now;
    user.suspendedByUserId = params.actorUserId;
    await this.userRepo.save(user);

    const revokeResult = await this.sessionRepo
      .createQueryBuilder()
      .update(UserSession)
      .set({ isRevoked: true, revokedAt: now })
      .where('user_id = :userId AND is_revoked = false', { userId: user.id })
      .execute();

    const disconnectedWs = this.wsBroadcaster
      ? this.wsBroadcaster.disconnectUser(
          user.id,
          WsCloseCode.Unauthorized,
          'Account suspended by administrator',
        )
      : 0;

    await this.auditService.record({
      actorUserId: params.actorUserId,
      action: 'admin.user.suspended',
      targetType: 'user',
      targetId: user.id,
      metadata: {
        reason,
        revokedSessions: revokeResult.affected ?? 0,
        disconnectedWs,
      },
    });

    return this.getUserDetail(user.id);
  }

  public async reactivateUser(params: {
    targetUserId: string;
    actorUserId: string;
    reason?: string;
  }): Promise<AdminUserDetail> {
    const user = await this.userRepo.findOne({ where: { id: params.targetUserId } });
    if (!user) {
      throw new NotFoundException(`User ${params.targetUserId} not found`);
    }

    const note = params.reason?.trim() || null;
    user.isSuspended = false;
    user.status = UserStatus.Active;
    user.suspensionReason = null;
    user.suspendedAt = null;
    user.suspendedByUserId = null;
    await this.userRepo.save(user);

    await this.auditService.record({
      actorUserId: params.actorUserId,
      action: 'admin.user.reactivated',
      targetType: 'user',
      targetId: user.id,
      metadata: {
        reason: note,
      },
    });

    return this.getUserDetail(user.id);
  }

  public async revokeUserSessions(params: {
    targetUserId: string;
    actorUserId: string;
  }): Promise<{ revokedSessions: number; disconnectedWs: number }> {
    const user = await this.userRepo.findOne({ where: { id: params.targetUserId } });
    if (!user) {
      throw new NotFoundException(`User ${params.targetUserId} not found`);
    }

    const now = new Date();
    const revokeResult = await this.sessionRepo
      .createQueryBuilder()
      .update(UserSession)
      .set({ isRevoked: true, revokedAt: now })
      .where('user_id = :userId AND is_revoked = false', { userId: user.id })
      .execute();

    const disconnectedWs = this.wsBroadcaster
      ? this.wsBroadcaster.disconnectUser(
          user.id,
          WsCloseCode.Unauthorized,
          'Sessions revoked by administrator',
        )
      : 0;

    const revokedSessions = revokeResult.affected ?? 0;

    await this.auditService.record({
      actorUserId: params.actorUserId,
      action: 'admin.user.sessions_revoked',
      targetType: 'user',
      targetId: user.id,
      metadata: {
        revokedSessions,
        disconnectedWs,
      },
    });

    return { revokedSessions, disconnectedWs };
  }

  private toListItem(
    user: User,
    sessionSummary?: { activeCount: number; lastAt: Date | null },
  ): AdminUserListItem {
    const identities = Array.isArray(user.authIdentities) ? user.authIdentities : [];
    const tgIdentity = identities.find((i) => i.provider === 'telegram');

    return {
      id: user.id,
      globalRole: user.globalRole,
      status: user.status,
      isSuspended: Boolean(user.isSuspended || user.status === UserStatus.Suspended),
      suspensionReason: user.suspensionReason ?? null,
      suspendedAt: user.suspendedAt ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      telegramUserId: tgIdentity?.providerUserId ?? null,
      authProviders: Array.from(new Set(identities.map((i) => i.provider))),
      profile: {
        username: user.profile?.username ?? null,
        displayName: user.profile?.displayName ?? null,
        avatarUrl: user.profile?.avatarUrl ?? null,
        isPublic: user.profile ? Boolean(user.profile.isPublic) : true,
      },
      activeSessionsCount: sessionSummary?.activeCount ?? 0,
      lastSessionAt: sessionSummary?.lastAt ?? null,
    };
  }
}
