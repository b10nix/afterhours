import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GlobalRole, UserStatus } from '../../database/entities';
import { AdminUsersService } from './admin-users.service';

describe('AdminUsersService', () => {
  const makeQueryBuilder = (items: any[] = [], total = 0) => {
    const qb: any = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([items, total]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    return qb;
  };

  let userRepo: any;
  let sessionRepo: any;
  let identityRepo: any;
  let playlistRepo: any;
  let roomRepo: any;
  let auditService: any;
  let wsBroadcaster: any;
  let service: AdminUsersService;

  beforeEach(() => {
    userRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder([], 0)),
      findOne: jest.fn(),
      save: jest.fn(async (u: any) => u),
    };
    sessionRepo = {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn().mockReturnValue(makeQueryBuilder()),
    };
    identityRepo = {};
    playlistRepo = { count: jest.fn().mockResolvedValue(3) };
    roomRepo = { count: jest.fn().mockResolvedValue(1) };
    auditService = { record: jest.fn().mockResolvedValue(undefined) };
    wsBroadcaster = { disconnectUser: jest.fn().mockReturnValue(1) };

    service = new AdminUsersService(
      userRepo,
      sessionRepo,
      identityRepo,
      playlistRepo,
      roomRepo,
      auditService,
      wsBroadcaster,
    );
  });

  it('lists sanitized users with session counts and no secret fields', async () => {
    const now = new Date();
    const future = new Date(Date.now() + 60_000);
    const qb = makeQueryBuilder(
      [
        {
          id: 'u-1',
          globalRole: GlobalRole.User,
          status: UserStatus.Active,
          isSuspended: false,
          suspensionReason: null,
          suspendedAt: null,
          createdAt: now,
          updatedAt: now,
          authIdentities: [{ provider: 'telegram', providerUserId: '123456789' }],
          profile: {
            username: 'alice',
            displayName: 'Alice',
            avatarUrl: null,
            isPublic: true,
          },
        },
      ],
      1,
    );
    userRepo.createQueryBuilder.mockReturnValue(qb);
    sessionRepo.find.mockResolvedValue([
      { userId: 'u-1', isRevoked: false, expiresAt: future, createdAt: now, tokenHash: 'secret-hash' },
    ]);

    const result = await service.listUsers({ search: 'alice', status: 'active', page: 1, limit: 25 });

    expect(result.total).toBe(1);
    expect(result.items[0].telegramUserId).toBe('123456789');
    expect(result.items[0].activeSessionsCount).toBe(1);
    expect((result.items[0] as any).tokenHash).toBeUndefined();
  });

  it('prevents suspending self or another administrator', async () => {
    await expect(
      service.suspendUser({ targetUserId: 'admin-1', actorUserId: 'admin-1', reason: 'Testing' }),
    ).rejects.toThrow(BadRequestException);

    userRepo.findOne.mockResolvedValue({
      id: 'admin-2',
      globalRole: GlobalRole.Admin,
      status: UserStatus.Active,
      isSuspended: false,
    });

    await expect(
      service.suspendUser({ targetUserId: 'admin-2', actorUserId: 'admin-1', reason: 'Testing' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('suspends a public user, revokes sessions, disconnects WS, and records audit log', async () => {
    const targetUser: any = {
      id: 'user-1',
      globalRole: GlobalRole.User,
      status: UserStatus.Active,
      isSuspended: false,
      authIdentities: [],
      profile: { username: 'bob', displayName: 'Bob', avatarUrl: null, isPublic: true },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    userRepo.findOne.mockResolvedValue(targetUser);

    const detail = await service.suspendUser({
      targetUserId: 'user-1',
      actorUserId: 'admin-1',
      reason: 'Abusive spam behavior',
    });

    expect(targetUser.isSuspended).toBe(true);
    expect(targetUser.status).toBe(UserStatus.Suspended);
    expect(targetUser.suspensionReason).toBe('Abusive spam behavior');
    expect(wsBroadcaster.disconnectUser).toHaveBeenCalledWith(
      'user-1',
      expect.any(Number),
      'Account suspended by administrator',
    );
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'admin.user.suspended',
        targetType: 'user',
        targetId: 'user-1',
      }),
    );
    expect(detail.isSuspended).toBe(true);
  });

  it('reactivates a suspended user and clears suspension metadata', async () => {
    const targetUser: any = {
      id: 'user-1',
      globalRole: GlobalRole.User,
      status: UserStatus.Suspended,
      isSuspended: true,
      suspensionReason: 'Old reason',
      suspendedAt: new Date(),
      suspendedByUserId: 'admin-1',
      authIdentities: [],
      profile: { username: 'bob', displayName: 'Bob', avatarUrl: null, isPublic: true },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    userRepo.findOne.mockResolvedValue(targetUser);

    const detail = await service.reactivateUser({
      targetUserId: 'user-1',
      actorUserId: 'admin-1',
      reason: 'Appeal approved',
    });

    expect(targetUser.isSuspended).toBe(false);
    expect(targetUser.status).toBe(UserStatus.Active);
    expect(targetUser.suspensionReason).toBeNull();
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.user.reactivated',
        targetId: 'user-1',
      }),
    );
    expect(detail.isSuspended).toBe(false);
  });

  it('throws NotFoundException when revoking sessions for unknown user', async () => {
    userRepo.findOne.mockResolvedValue(null);
    await expect(
      service.revokeUserSessions({ targetUserId: 'missing', actorUserId: 'admin-1' }),
    ).rejects.toThrow(NotFoundException);
  });
});
