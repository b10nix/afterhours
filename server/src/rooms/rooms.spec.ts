import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { Room, RoomMember, RoomPlayback, RoomRole, RoomStatus, User } from '../database/entities';
import { RoomsController } from './controllers/rooms.controller';
import { CreateRoomDto } from './dto/create-room.dto';
import { TransferHostDto } from './dto/transfer-host.dto';
import { IRoomPresenceProvider } from './interfaces/room-presence.interface';
import {
  HostWatchdogService,
  InMemoryRoomPresenceProvider,
} from './services/host-watchdog.service';
import { RoomMemberService } from './services/room-member.service';
import { RoomsService } from './services/rooms.service';

describe('Rooms Domain & Host Watchdog System', () => {
  const creatorId = '11111111-1111-4111-a111-111111111111';
  const ownerId = creatorId;
  const hostId = '22222222-2222-4222-a222-222222222222';
  const modId = '33333333-3333-4333-a333-333333333333';
  const djId = '44444444-4444-4444-a444-444444444444';
  const optInId = '55555555-5555-4555-a555-555555555555';
  const regularId = '66666666-6666-4666-a666-666666666666';
  const roomId = '77777777-7777-4777-a777-777777777777';

  let roomsService: RoomsService;
  let roomMemberService: RoomMemberService;
  let watchdogService: HostWatchdogService;
  let presenceProvider: InMemoryRoomPresenceProvider;

  let mockRoomRepo: jest.Mocked<Repository<Room>>;
  let mockMemberRepo: jest.Mocked<Repository<RoomMember>>;
  let mockPlaybackRepo: jest.Mocked<Repository<RoomPlayback>>;
  let mockDataSource: jest.Mocked<DataSource>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.clearAllTimers();

    presenceProvider = new InMemoryRoomPresenceProvider();

    mockRoomRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      save: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      createQueryBuilder: jest.fn(),
    } as unknown as jest.Mocked<Repository<Room>>;

    mockMemberRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      save: jest.fn(),
      create: jest.fn(),
      remove: jest.fn(),
      count: jest.fn(),
    } as unknown as jest.Mocked<Repository<RoomMember>>;

    mockPlaybackRepo = {
      findOne: jest.fn(),
      save: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    } as unknown as jest.Mocked<Repository<RoomPlayback>>;

    mockDataSource = {
      query: jest.fn(),
      transaction: jest.fn(),
    } as unknown as jest.Mocked<DataSource>;

    watchdogService = new HostWatchdogService(
      mockRoomRepo,
      mockMemberRepo,
      mockPlaybackRepo,
      mockDataSource,
      presenceProvider,
    );

    roomsService = new RoomsService(
      mockRoomRepo,
      mockMemberRepo,
      mockPlaybackRepo,
      mockDataSource,
      watchdogService,
    );

    roomMemberService = new RoomMemberService(
      mockMemberRepo,
      mockRoomRepo,
    );
  });

  afterEach(() => {
    watchdogService.onModuleDestroy();
  });

  describe('1. Room Creation & CRUD', () => {
    it('should create a room with creator as owner and initial host, with member and playback initialized', async () => {
      const dto: CreateRoomDto = {
        title: 'Deep House Lounge',
        isPrivate: false,
        maxMembers: 50,
        emptyTimeoutSec: 300,
        hostGraceSec: 90,
      };

      const fakeRoom = {
        id: roomId,
        ownerId: creatorId,
        hostId: creatorId,
        title: dto.title,
        inviteCode: 'A1B2C3D4',
        isPrivate: false,
        maxMembers: 50,
        emptyTimeoutSec: 300,
        hostGraceSec: 90,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockDataSource.transaction.mockImplementation(async (cb: any) => {
        const mockManager = {
          create: jest.fn().mockImplementation((entityClass, data) => ({ ...data, id: roomId })),
          save: jest.fn().mockImplementation(async (_cls, data) => data || _cls),
        };
        return cb(mockManager);
      });

      mockRoomRepo.findOne.mockResolvedValue(null); // inviteCode uniqueness check

      const result = await roomsService.createRoom(creatorId, dto);

      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(result.ownerId).toBe(creatorId);
      expect(result.hostId).toBe(creatorId);
      expect(result.status).toBe(RoomStatus.Active);
      expect(result.version).toBe(1);
    });

    it('should get room by ID or throw NotFoundException', async () => {
      const fakeRoom = { id: roomId, title: 'Test Room' } as Room;
      mockRoomRepo.findOne.mockResolvedValueOnce(fakeRoom);

      const found = await roomsService.getRoomById(roomId);
      expect(found).toBe(fakeRoom);

      mockRoomRepo.findOne.mockResolvedValueOnce(null);
      await expect(roomsService.getRoomById('non-existent')).rejects.toThrow(NotFoundException);
    });

    it('should close room only when called by the owner', async () => {
      const fakeRoom = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...fakeRoom });
      mockRoomRepo.save.mockImplementation(async (r: any) => r);

      // Non-owner attempt -> Forbidden
      await expect(roomsService.closeRoom(roomId, 'stranger-id')).rejects.toThrow(
        ForbiddenException,
      );

      // Owner attempt -> Success
      const closed = await roomsService.closeRoom(roomId, ownerId);
      expect(closed.status).toBe(RoomStatus.Closed);
      expect(closed.version).toBe(2);
    });

    it('should check if room is active correctly', async () => {
      mockRoomRepo.findOne.mockResolvedValueOnce({ id: roomId, status: RoomStatus.Active } as Room);
      expect(await roomsService.isRoomActive(roomId)).toBe(true);

      mockRoomRepo.findOne.mockResolvedValueOnce({ id: roomId, status: RoomStatus.Closed } as Room);
      expect(await roomsService.isRoomActive(roomId)).toBe(false);

      mockRoomRepo.findOne.mockResolvedValueOnce(null);
      expect(await roomsService.isRoomActive(roomId)).toBe(false);
    });
  });

  describe('2. Owner vs Host Permissions & Delegation', () => {
    it('should allow current host to transfer host to a valid room member', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 3,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });
      mockMemberRepo.findOne.mockResolvedValue({
        id: 'member-1',
        roomId,
        userId: modId,
        role: RoomRole.Moderator,
      } as RoomMember);

      mockDataSource.query.mockResolvedValueOnce([
        { id: roomId, host_id: modId, version: 4, status: 'active' },
      ]);

      const updated = await roomsService.transferHostTo(roomId, hostId, modId);
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [modId, roomId, hostId, 3],
      );
    });

    it('should allow room owner to transfer host even if owner is not current host', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 2,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });
      mockMemberRepo.findOne.mockResolvedValue({
        id: 'member-1',
        roomId,
        userId: djId,
        role: RoomRole.Dj,
      } as RoomMember);

      mockDataSource.query.mockResolvedValueOnce([
        { id: roomId, host_id: djId, version: 3, status: 'active' },
      ]);

      await roomsService.transferHostTo(roomId, ownerId, djId);
      expect(mockDataSource.query).toHaveBeenCalled();
    });

    it('should reject host transfer from unauthorized user with ForbiddenException', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });

      await expect(
        roomsService.transferHostTo(roomId, 'unauthorized-user', modId),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject host transfer to a user who is not a room member', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });
      mockMemberRepo.findOne.mockResolvedValue(null); // Not a member

      await expect(
        roomsService.transferHostTo(roomId, hostId, 'non-member-id'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject host transfer when room is not active', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Closed,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      await expect(
        roomsService.transferHostTo(roomId, hostId, modId),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ConflictException if concurrent CAS update fails during transfer', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });
      mockMemberRepo.findOne.mockResolvedValue({ roomId, userId: modId } as RoomMember);
      mockDataSource.query.mockResolvedValueOnce([]); // 0 rows affected

      await expect(
        roomsService.transferHostTo(roomId, hostId, modId),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('3. Atomic Owner Reclaim', () => {
    it('should atomically reclaim host for room owner and increment version', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId, // Someone else is currently host
        status: RoomStatus.Active,
        version: 5,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue({ ...room });
      mockDataSource.query.mockResolvedValueOnce([
        { id: roomId, host_id: ownerId, version: 6, status: 'active' },
      ]);

      await roomsService.reclaimHost(roomId, ownerId);

      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [roomId, ownerId],
      );
    });

    it('should throw ForbiddenException if non-owner tries to reclaim host', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      await expect(
        roomsService.reclaimHost(roomId, 'impostor-id'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw BadRequestException if owner attempts to reclaim host in inactive room', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Closed,
        version: 1,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      await expect(
        roomsService.reclaimHost(roomId, ownerId),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('4. 90-Second Disconnect Watchdog & Timer Lifecycle', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should NOT disconnect host if host still has an active socket connection', async () => {
      // Register an active socket connection for host
      presenceProvider.registerConnection(roomId, hostId, 'conn-1');

      await watchdogService.onHostDisconnected(roomId, hostId);

      expect(mockDataSource.query).not.toHaveBeenCalled();
      expect(watchdogService.hasActiveWatchdog(roomId)).toBe(false);
    });

    it('should stamp host_disconnected_at and schedule 90s timer when host has 0 active sockets', async () => {
      const room = {
        id: roomId,
        hostId,
        status: RoomStatus.Active,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockDataSource.query.mockResolvedValue([]);

      await watchdogService.onHostDisconnected(roomId, hostId);

      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('SET host_disconnected_at = CURRENT_TIMESTAMP'),
        [roomId, hostId],
      );
      expect(watchdogService.hasActiveWatchdog(roomId)).toBe(true);
    });

    it('should cancel watchdog timer when host reconnects before grace period expires', async () => {
      const room = {
        id: roomId,
        hostId,
        status: RoomStatus.Active,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockDataSource.query.mockResolvedValue([]);

      await watchdogService.onHostDisconnected(roomId, hostId);
      expect(watchdogService.hasActiveWatchdog(roomId)).toBe(true);

      // Host reconnects
      mockDataSource.query.mockResolvedValueOnce([
        { id: roomId, host_id: hostId, version: 2 },
      ]);

      const reconnected = await watchdogService.onHostReconnected(roomId, hostId);
      expect(reconnected).toBe(true);
      expect(watchdogService.hasActiveWatchdog(roomId)).toBe(false);
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('SET host_disconnected_at = NULL, version = version + 1'),
        [roomId, hostId],
      );
    });
  });

  describe('5. Deterministic Successor Priority Selection', () => {
    it('should prioritize candidates in order: Owner > Mod > DJ > OptIn > Oldest Member', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        hostDisconnectedAt: new Date(Date.now() - 95000), // 95s ago (> 90s)
        version: 1,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      // Register presence for candidates: mod, dj, optIn, regular
      presenceProvider.registerConnection(roomId, modId, 'c-mod');
      presenceProvider.registerConnection(roomId, djId, 'c-dj');
      presenceProvider.registerConnection(roomId, optInId, 'c-optin');
      presenceProvider.registerConnection(roomId, regularId, 'c-regular');

      // Successor query returns members ordered by SQL priority
      mockDataSource.query.mockImplementation(async (query: string) => {
        if (query.includes('FROM room_members')) {
          // SQL deterministic order would return mod first
          return [
            { user_id: modId, role: 'moderator', opt_in_handover: false },
            { user_id: djId, role: 'dj', opt_in_handover: false },
            { user_id: optInId, role: 'listener', opt_in_handover: true },
            { user_id: regularId, role: 'listener', opt_in_handover: false },
          ];
        }
        if (query.includes('UPDATE rooms')) {
          return [{ id: roomId, host_id: modId, version: 2 }];
        }
        return [];
      });

      const success = await watchdogService.executeHandover(roomId, hostId);
      expect(success).toBe(true);
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [modId, roomId, hostId, 1],
      );
    });

    it('should select OptIn listener over regular oldest listener when no mod or DJ online', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        hostDisconnectedAt: new Date(Date.now() - 95000),
        version: 1,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      presenceProvider.registerConnection(roomId, optInId, 'c-optin');
      presenceProvider.registerConnection(roomId, regularId, 'c-regular');

      mockDataSource.query.mockImplementation(async (query: string) => {
        if (query.includes('FROM room_members')) {
          return [
            { user_id: optInId, role: 'listener', opt_in_handover: true },
            { user_id: regularId, role: 'listener', opt_in_handover: false },
          ];
        }
        if (query.includes('UPDATE rooms')) {
          return [{ id: roomId, host_id: optInId, version: 2 }];
        }
        return [];
      });

      const success = await watchdogService.executeHandover(roomId, hostId);
      expect(success).toBe(true);
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [optInId, roomId, hostId, 1],
      );
    });

    it('should transition room to Idle, pause playback, and arm empty timeout when 0 members online', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        hostDisconnectedAt: new Date(Date.now() - 95000),
        version: 1,
        emptyTimeoutSec: 300,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      // No active connections in presenceProvider

      const success = await watchdogService.executeHandover(roomId, hostId);
      expect(success).toBe(false);
      expect(mockRoomRepo.update).toHaveBeenCalledWith(
        { id: roomId, status: RoomStatus.Active },
        { status: RoomStatus.Idle, hostDisconnectedAt: null },
      );
      expect(mockPlaybackRepo.update).toHaveBeenCalledWith(
        { roomId },
        { isPlaying: false },
      );
    });
  });

  describe('6. Synchronous Revalidation & Reconnection Race', () => {
    it('should skip a candidate who disconnects immediately prior to CAS query', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        hostDisconnectedAt: new Date(Date.now() - 95000),
        version: 1,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);

      // Only candidate 2 (djId) is still connected when revalidation executes
      presenceProvider.registerConnection(roomId, djId, 'c-dj');
      // modId is in DB query results but NOT connected in presenceProvider

      mockDataSource.query.mockImplementation(async (query: string) => {
        if (query.includes('FROM room_members')) {
          return [
            { user_id: modId, role: 'moderator' },
            { user_id: djId, role: 'dj' },
          ];
        }
        if (query.includes('UPDATE rooms')) {
          return [{ id: roomId, host_id: djId, version: 2 }];
        }
        return [];
      });

      const success = await watchdogService.executeHandover(roomId, hostId);
      expect(success).toBe(true);
      // Selected candidate was djId because modId failed presence revalidation
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [djId, roomId, hostId, 1],
      );
    });

    it('should abort cleanly if CAS update returns 0 rows (reconnect or concurrent update won)', async () => {
      const room = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        hostDisconnectedAt: new Date(Date.now() - 95000),
        version: 1,
        hostGraceSec: 90,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      presenceProvider.registerConnection(roomId, modId, 'c-mod');

      mockDataSource.query.mockImplementation(async (query: string) => {
        if (query.includes('FROM room_members')) {
          return [{ user_id: modId, role: 'moderator' }];
        }
        if (query.includes('UPDATE rooms')) {
          return []; // 0 rows: former host reconnected or deadline condition failed
        }
        return [];
      });

      const success = await watchdogService.executeHandover(roomId, hostId);
      expect(success).toBe(false);
    });
  });

  describe('7. Crash Recovery (onApplicationBootstrap)', () => {
    it('should resume watchdog for rooms with disconnected hosts on server startup', async () => {
      const expiredRoom = {
        id: 'room-expired',
        hostId: 'host-1',
        status: RoomStatus.Active,
        hostGraceSec: 90,
        hostDisconnectedAt: new Date(Date.now() - 100000), // 100s ago
        version: 1,
      } as Room;

      const activeGraceRoom = {
        id: 'room-grace',
        hostId: 'host-2',
        status: RoomStatus.Active,
        hostGraceSec: 90,
        hostDisconnectedAt: new Date(Date.now() - 30000), // 30s ago
        version: 1,
      } as Room;

      mockRoomRepo.find.mockResolvedValue([expiredRoom, activeGraceRoom]);
      mockRoomRepo.findOne.mockImplementation(async (opts: any) => {
        if (opts.where.id === 'room-expired') return expiredRoom;
        if (opts.where.id === 'room-grace') return activeGraceRoom;
        return null;
      });

      // Provide active candidate for expired room
      presenceProvider.registerConnection('room-expired', modId, 'c-mod');
      mockDataSource.query.mockImplementation(async (query: string) => {
        if (query.includes('FROM room_members')) {
          return [{ user_id: modId, role: 'moderator' }];
        }
        if (query.includes('UPDATE rooms')) {
          return [{ id: 'room-expired', host_id: modId, version: 2 }];
        }
        return [];
      });

      await watchdogService.onApplicationBootstrap();

      // Expired room immediately triggered handover
      expect(mockDataSource.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE rooms'),
        [modId, 'room-expired', 'host-1', 1],
      );

      // Active grace room had timer scheduled
      expect(watchdogService.hasActiveWatchdog('room-grace')).toBe(true);
    });
  });

  describe('8. RoomMemberService Unit Operations', () => {
    it('should add member up to maxMembers capacity', async () => {
      const room = {
        id: roomId,
        status: RoomStatus.Active,
        maxMembers: 2,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockMemberRepo.findOne.mockResolvedValue(null); // not yet a member
      mockMemberRepo.count.mockResolvedValue(1); // 1 member currently
      mockMemberRepo.create.mockImplementation((d: any) => d);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      const member = await roomMemberService.addMember(roomId, regularId);
      expect(member.userId).toBe(regularId);
      expect(member.role).toBe(RoomRole.Listener);
    });

    it('should throw ConflictException if adding member exceeds capacity', async () => {
      const room = {
        id: roomId,
        status: RoomStatus.Active,
        maxMembers: 2,
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockMemberRepo.findOne.mockResolvedValue(null);
      mockMemberRepo.count.mockResolvedValue(2); // At capacity

      await expect(roomMemberService.addMember(roomId, regularId)).rejects.toThrow(
        ConflictException,
      );
    });

    it('should update lastSeenAt if member already exists', async () => {
      const room = { id: roomId, status: RoomStatus.Active, maxMembers: 10 } as Room;
      const existingMember = {
        id: 'mem-1',
        roomId,
        userId: regularId,
        lastSeenAt: new Date(Date.now() - 10000),
      } as RoomMember;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockMemberRepo.findOne.mockResolvedValue(existingMember);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      const member = await roomMemberService.addMember(roomId, regularId);
      expect(member.id).toBe('mem-1');
      expect(mockMemberRepo.create).not.toHaveBeenCalled();
    });

    it('should allow owner to update member role, but forbid modifying owner role', async () => {
      const room = { id: roomId, ownerId, hostId: ownerId } as Room;
      const targetMember = {
        id: 'mem-2',
        roomId,
        userId: regularId,
        role: RoomRole.Listener,
      } as RoomMember;

      mockRoomRepo.findOne.mockResolvedValue(room);
      mockMemberRepo.findOne.mockResolvedValue(targetMember);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      const updated = await roomMemberService.updateMemberRole(
        roomId,
        ownerId,
        regularId,
        RoomRole.Dj,
      );
      expect(updated.role).toBe(RoomRole.Dj);

      // Attempt to modify owner's role -> BadRequestException
      await expect(
        roomMemberService.updateMemberRole(roomId, ownerId, ownerId, RoomRole.Listener),
      ).rejects.toThrow(BadRequestException);
    });

    it('should update optInHandover flag', async () => {
      const member = {
        id: 'mem-1',
        roomId,
        userId: regularId,
        optInHandover: false,
      } as RoomMember;

      mockMemberRepo.findOne.mockResolvedValue(member);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      const result = await roomMemberService.setOptInHandover(roomId, regularId, true);
      expect(result.optInHandover).toBe(true);
    });
  });

  describe('9. RoomsController REST Endpoints', () => {
    let controller: RoomsController;
    const testUser = { id: ownerId } as User;

    beforeEach(() => {
      controller = new RoomsController(roomsService);
    });

    it('should create room via POST /api/rooms', async () => {
      const dto: CreateRoomDto = { title: 'Controller Test Room' };
      const created = { id: roomId, title: dto.title } as Room;
      jest.spyOn(roomsService, 'createRoom').mockResolvedValue(created);

      const res = await controller.createRoom(dto, testUser);
      expect(res).toBe(created);
      expect(roomsService.createRoom).toHaveBeenCalledWith(ownerId, dto);
    });

    it('should query caller active Jam via GET /api/rooms', async () => {
      const rooms = [{ id: roomId }] as Room[];
      jest.spyOn(roomsService, 'getActiveRooms').mockResolvedValue(rooms);

      const res = await controller.getActiveRooms('true', testUser);
      expect(res).toBe(rooms);
      expect(roomsService.getActiveRooms).toHaveBeenCalledWith({ isPrivate: true }, ownerId);
    });

    it('should get private Jam by id via GET /api/rooms/:id for members only', async () => {
      const room = { id: roomId } as Room;
      jest.spyOn(roomsService, 'getRoomForMember').mockResolvedValue(room);

      const res = await controller.getRoomById(roomId, testUser);
      expect(res).toBe(room);
      expect(roomsService.getRoomForMember).toHaveBeenCalledWith(roomId, ownerId);
    });

    it('should join by invite code via POST /api/rooms/join', async () => {
      const room = { id: roomId, inviteCode: 'secret_invite' } as Room;
      jest.spyOn(roomsService, 'joinByInviteCode').mockResolvedValue(room);

      const res = await controller.joinByInviteCode({ inviteCode: 'secret_invite' }, testUser);
      expect(res).toBe(room);
      expect(roomsService.joinByInviteCode).toHaveBeenCalledWith('secret_invite', ownerId);
    });

    it('should transfer host via POST /api/rooms/:id/transfer-host', async () => {
      const dto: TransferHostDto = { targetUserId: modId };
      const room = { id: roomId, hostId: modId } as Room;
      jest.spyOn(roomsService, 'transferHostTo').mockResolvedValue(room);

      const res = await controller.transferHost(roomId, dto, testUser);
      expect(res).toBe(room);
      expect(roomsService.transferHostTo).toHaveBeenCalledWith(roomId, ownerId, modId);
    });

    it('should reclaim host via POST /api/rooms/:id/reclaim-host', async () => {
      const room = { id: roomId, hostId: ownerId } as Room;
      jest.spyOn(roomsService, 'reclaimHost').mockResolvedValue(room);

      const res = await controller.reclaimHost(roomId, testUser);
      expect(res).toBe(room);
      expect(roomsService.reclaimHost).toHaveBeenCalledWith(roomId, ownerId);
    });

    it('should query user active room via GET /api/rooms/user/active', async () => {
      const room = { id: roomId, ownerId } as Room;
      jest.spyOn(roomsService, 'getUserActiveRoom').mockResolvedValue(room);

      const res = await controller.getUserActiveRoom(testUser);
      expect(res).toBe(room);
      expect(roomsService.getUserActiveRoom).toHaveBeenCalledWith(ownerId);
    });

    it('should close room via DELETE /api/rooms/:id', async () => {
      const room = { id: roomId, status: RoomStatus.Closed } as Room;
      jest.spyOn(roomsService, 'closeRoom').mockResolvedValue(room);

      const res = await controller.closeRoom(roomId, testUser);
      expect(res).toBe(room);
      expect(roomsService.closeRoom).toHaveBeenCalledWith(roomId, ownerId);
    });

    it('should join room via POST /api/rooms/:id/join and leave without closing via POST /api/rooms/:id/leave', async () => {
      const joinedRoom = { id: roomId, status: RoomStatus.Active } as Room;
      jest.spyOn(roomsService, 'joinRoom').mockResolvedValue(joinedRoom);
      jest.spyOn(roomsService, 'leaveRoom').mockResolvedValue({ left: true, roomId });

      const joinRes = await controller.joinRoom(roomId, testUser, { inviteCode: 'abc123' });
      expect(joinRes).toBe(joinedRoom);
      expect(roomsService.joinRoom).toHaveBeenCalledWith(roomId, ownerId, 'abc123');

      const leaveRes = await controller.leaveRoom(roomId, testUser);
      expect(leaveRes).toEqual({ left: true, roomId });
      expect(roomsService.leaveRoom).toHaveBeenCalledWith(roomId, ownerId);
    });

    it('should regenerate invite and remove guest via host-only controller routes', async () => {
      const regenerated = { id: roomId, inviteCode: 'new_code_999' } as Room;
      jest.spyOn(roomsService, 'regenerateInvite').mockResolvedValue(regenerated);
      jest.spyOn(roomsService, 'removeMember').mockResolvedValue(regenerated);

      const regenRes = await controller.regenerateInvite(roomId, testUser, { inviteTtlSec: 3600 });
      expect(regenRes).toBe(regenerated);
      expect(roomsService.regenerateInvite).toHaveBeenCalledWith(roomId, ownerId, 3600);

      const remRes = await controller.removeMember(roomId, regularId, testUser);
      expect(remRes).toBe(regenerated);
      expect(roomsService.removeMember).toHaveBeenCalledWith(roomId, ownerId, regularId);
    });
  });

  describe('7. Private 2-Person Jam Invite, Capacity, Reconnect & Host Controls', () => {
    it('should enforce isPrivate=true, maxMembers=2, and non-guessable invite code on Jam creation', async () => {
      mockDataSource.transaction.mockImplementation(async (cb: any) => {
        const mockManager = {
          create: jest.fn().mockImplementation((_entityClass, data) => ({ ...data, id: roomId })),
          save: jest.fn().mockImplementation(async (_cls, data) => data || _cls),
        };
        return cb(mockManager);
      });
      mockRoomRepo.findOne.mockResolvedValue(null);

      const result = await roomsService.createRoom(creatorId, {
        title: 'Public Attempt',
        isPrivate: false,
        maxMembers: 50,
      });

      expect(result.isPrivate).toBe(true);
      expect(result.maxMembers).toBe(2);
      expect(result.inviteCode.length).toBeGreaterThanOrEqual(12);
      expect(result.inviteCode.length).toBeLessThanOrEqual(58);
      expect(result.inviteCode).toMatch(/^[A-Z]+(-[A-Z]+){5}$/);
      expect(result.inviteExpiresAt).toBeInstanceOf(Date);
    });

    it('should allow guest join with valid invite code and preserve Jam active status on leaveRoom', async () => {
      const activeRoom = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        isPrivate: true,
        maxMembers: 2,
        inviteCode: 'VALID_INVITE_12',
        inviteExpiresAt: new Date(Date.now() + 60000),
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(activeRoom);
      mockMemberRepo.findOne.mockResolvedValueOnce(null);
      mockMemberRepo.count.mockResolvedValueOnce(1);
      mockMemberRepo.create.mockImplementation((d: any) => d);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      const joined = await roomsService.joinRoom(roomId, regularId, 'VALID_INVITE_12');
      expect('id' in joined ? joined.id : joined.roomId).toBe(roomId);
      expect(mockMemberRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ roomId, userId: regularId, role: RoomRole.Listener }),
      );

      mockMemberRepo.findOne.mockResolvedValueOnce({
        id: 'mem-1',
        roomId,
        userId: regularId,
        role: RoomRole.Listener,
      } as RoomMember);

      const leftRes = await roomsService.leaveRoom(roomId, regularId);
      expect(leftRes).toEqual({ left: true, roomId });
      expect(mockMemberRepo.remove).toHaveBeenCalled();
      expect(activeRoom.status).toBe(RoomStatus.Active);
    });

    it('should reject guest without valid invite code, reject expired invites, and reject 3rd participant', async () => {
      const activeRoom = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        isPrivate: true,
        maxMembers: 2,
        inviteCode: 'SECRET_TOKEN_1',
        inviteExpiresAt: new Date(Date.now() + 60000),
      } as Room;

      mockRoomRepo.findOne.mockResolvedValue(activeRoom);
      mockMemberRepo.findOne.mockResolvedValue(null);

      // Missing / wrong invite code -> uniform anti-enumeration 404
      await expect(roomsService.joinRoom(roomId, regularId, 'WRONG')).rejects.toThrow(
        NotFoundException,
      );

      // Expired invite -> uniform anti-enumeration 404
      activeRoom.inviteExpiresAt = new Date(Date.now() - 1000);
      await expect(roomsService.joinRoom(roomId, regularId, 'SECRET_TOKEN_1')).rejects.toThrow(
        NotFoundException,
      );

      // Valid invite, but Jam already has 2 participants -> uniform anti-enumeration 404
      activeRoom.inviteExpiresAt = new Date(Date.now() + 60000);
      mockMemberRepo.count.mockResolvedValueOnce(2);
      await expect(roomsService.joinRoom(roomId, 'third-user-id', 'SECRET_TOKEN_1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should handle reconnects idempotently without creating duplicate participant rows', async () => {
      const activeRoom = {
        id: roomId,
        ownerId,
        hostId,
        status: RoomStatus.Active,
        isPrivate: true,
        maxMembers: 2,
        inviteCode: 'SECRET_TOKEN_1',
      } as Room;
      const existingGuest = {
        id: 'mem-guest',
        roomId,
        userId: regularId,
        role: RoomRole.Listener,
        lastSeenAt: new Date(Date.now() - 5000),
      } as RoomMember;

      mockRoomRepo.findOne.mockResolvedValue(activeRoom);
      mockMemberRepo.findOne.mockResolvedValueOnce(existingGuest);
      mockMemberRepo.save.mockImplementation(async (d: any) => d);

      await roomsService.joinRoom(roomId, regularId);
      expect(mockMemberRepo.create).not.toHaveBeenCalled();
      expect(mockMemberRepo.save).toHaveBeenCalledWith(existingGuest);
    });

    it('should reject non-member access in getRoomForMember and allow host to remove guest', async () => {
      const activeRoom = {
        id: roomId,
        ownerId,
        hostId: ownerId,
        status: RoomStatus.Active,
        members: [{ userId: ownerId }, { userId: regularId }],
      } as Room;
      mockRoomRepo.findOne.mockResolvedValue(activeRoom);

      await expect(roomsService.getRoomForMember(roomId, 'outsider-id')).rejects.toThrow(
        ForbiddenException,
      );
      const allowed = await roomsService.getRoomForMember(roomId, regularId);
      expect(allowed.id).toBe(roomId);

      // Non-host cannot remove member
      await expect(roomsService.removeMember(roomId, regularId, ownerId)).rejects.toThrow(
        ForbiddenException,
      );

      // Host removes guest
      mockMemberRepo.findOne.mockResolvedValueOnce({
        id: 'mem-guest',
        roomId,
        userId: regularId,
      } as RoomMember);
      await roomsService.removeMember(roomId, ownerId, regularId);
      expect(mockMemberRepo.remove).toHaveBeenCalled();
    });
  });

  describe('8. Personal-to-Room Playback Handoff', () => {
    it('should start Room stream BEFORE stopping Personal playback on playing handoff and seed queue', async () => {
      const callOrder: string[] = [];
      const mockPersonalPlayback = {
        getPlayback: jest.fn().mockResolvedValue({ isPlaying: true, basePositionMs: 42000 }),
        stopPlayback: jest.fn().mockImplementation(async () => {
          callOrder.push('personal.stopPlayback');
        }),
      };
      const mockRoomsPlayback = {
        startPlayback: jest.fn().mockImplementation(async () => {
          callOrder.push('room.startPlayback');
          return { roomId, trackId: 'track-1', isPlaying: true, basePositionMs: 42000, streamGeneration: 2 };
        }),
        handoffPausedPlayback: jest.fn(),
      };
      const mockQueueService = {
        seedQueueFromHandoff: jest.fn().mockImplementation(async () => {
          callOrder.push('queue.seed');
        }),
      };

      const txManager = {
        create: jest.fn().mockImplementation((_e, data) => ({ id: 'room-new', ...data })),
        save: jest.fn().mockImplementation(async (_e, entity) => entity),
      };
      mockDataSource.transaction = jest.fn().mockImplementation(async (cb: any) => cb(txManager));

      const serviceWithHandoff = new RoomsService(
        mockRoomRepo,
        mockMemberRepo,
        mockPlaybackRepo,
        mockDataSource,
        watchdogService,
        mockRoomsPlayback as any,
        mockPersonalPlayback as any,
        mockQueueService as any,
      );

      // Stub findOne: unique inviteCode check then full room reload
      mockRoomRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'room-new',
          title: 'Handoff Room',
          ownerId,
          hostId: ownerId,
          status: RoomStatus.Active,
          playback: { roomId: 'room-new', trackId: 'track-1', isPlaying: true, basePositionMs: 42000 },
        } as Room);

      const result = await serviceWithHandoff.createRoom(ownerId, {
        title: 'Handoff Room',
        handoff: {
          trackId: 'track-1',
          provider: 'youtube',
          externalId: 'dQw4w9WgXcQ',
          title: 'Never Gonna Give You Up',
          positionMs: 42000,
          isPlaying: true,
          queue: [{ trackId: 'track-2', title: 'Next Song' }],
        },
      });

      expect(mockQueueService.seedQueueFromHandoff).toHaveBeenCalledWith(
        'room-new',
        ownerId,
        [{ trackId: 'track-2', title: 'Next Song' }],
      );
      expect(mockRoomsPlayback.startPlayback).toHaveBeenCalledWith(
        'room-new',
        ownerId,
        expect.objectContaining({
          trackId: 'track-1',
          provider: 'youtube',
          externalId: 'dQw4w9WgXcQ',
          seekPositionMs: 42000,
        }),
      );
      expect(callOrder.indexOf('room.startPlayback')).toBeLessThan(callOrder.indexOf('personal.stopPlayback'));
      expect((result as any).handoffResult?.status).toBe('playing');
    });

    it('should preserve paused state and position on paused handoff and stop personal session cleanly', async () => {
      const mockPersonalPlayback = {
        getPlayback: jest.fn().mockResolvedValue({ isPlaying: true, basePositionMs: 18500 }),
        stopPlayback: jest.fn().mockResolvedValue(undefined),
      };
      const mockRoomsPlayback = {
        startPlayback: jest.fn(),
        handoffPausedPlayback: jest.fn().mockResolvedValue({
          roomId: 'room-paused',
          trackId: 'track-1',
          isPlaying: false,
          basePositionMs: 18500,
        }),
      };

      const txManager = {
        create: jest.fn().mockImplementation((_e, data) => ({ id: 'room-paused', ...data })),
        save: jest.fn().mockImplementation(async (_e, entity) => entity),
      };
      mockDataSource.transaction = jest.fn().mockImplementation(async (cb: any) => cb(txManager));

      const serviceWithHandoff = new RoomsService(
        mockRoomRepo,
        mockMemberRepo,
        mockPlaybackRepo,
        mockDataSource,
        watchdogService,
        mockRoomsPlayback as any,
        mockPersonalPlayback as any,
      );

      mockRoomRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'room-paused',
          title: 'Paused Handoff Room',
          ownerId,
          hostId: ownerId,
          status: RoomStatus.Active,
        } as Room);

      const result = await serviceWithHandoff.createRoom(ownerId, {
        title: 'Paused Handoff Room',
        handoff: {
          trackId: 'track-1',
          title: 'Paused Track',
          positionMs: 18500,
          isPlaying: false,
        },
      });

      expect(mockRoomsPlayback.startPlayback).not.toHaveBeenCalled();
      expect(mockRoomsPlayback.handoffPausedPlayback).toHaveBeenCalledWith(
        'room-paused',
        ownerId,
        expect.objectContaining({ trackId: 'track-1', seekPositionMs: 18500 }),
      );
      expect(mockPersonalPlayback.stopPlayback).toHaveBeenCalledWith(ownerId);
      expect((result as any).handoffResult?.status).toBe('paused');
    });

    it('should keep personal playback alive when room handoff startPlayback fails', async () => {
      const mockPersonalPlayback = {
        getPlayback: jest.fn().mockResolvedValue({ isPlaying: true }),
        stopPlayback: jest.fn(),
      };
      const mockRoomsPlayback = {
        startPlayback: jest.fn().mockRejectedValue(new Error('Upstream CDN timeout')),
        handoffPausedPlayback: jest.fn(),
      };

      const txManager = {
        create: jest.fn().mockImplementation((_e, data) => ({ id: 'room-fail', ...data })),
        save: jest.fn().mockImplementation(async (_e, entity) => entity),
      };
      mockDataSource.transaction = jest.fn().mockImplementation(async (cb: any) => cb(txManager));

      const serviceWithHandoff = new RoomsService(
        mockRoomRepo,
        mockMemberRepo,
        mockPlaybackRepo,
        mockDataSource,
        watchdogService,
        mockRoomsPlayback as any,
        mockPersonalPlayback as any,
      );

      mockRoomRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'room-fail',
          title: 'Failed Handoff Room',
          ownerId,
          hostId: ownerId,
          status: RoomStatus.Active,
        } as Room);

      const result = await serviceWithHandoff.createRoom(ownerId, {
        title: 'Failed Handoff Room',
        handoff: {
          trackId: 'track-1',
          positionMs: 12000,
          isPlaying: true,
        },
      });

      expect(mockPersonalPlayback.stopPlayback).not.toHaveBeenCalled();
      expect((result as any).handoffResult).toEqual({
        status: 'failed',
        error: 'Upstream CDN timeout',
      });
    });

    it('should NOT stop personal playback immediately when handoff.deferPersonalStop is true', async () => {
      const mockPersonalPlayback = {
        getPlayback: jest.fn().mockResolvedValue({ isPlaying: true, basePositionMs: 31000 }),
        stopPlayback: jest.fn().mockResolvedValue(undefined),
      };
      const mockRoomsPlayback = {
        startPlayback: jest.fn().mockResolvedValue({
          roomId: 'room-deferred',
          trackId: 'track-1',
          isPlaying: true,
          basePositionMs: 31000,
          streamGeneration: 4,
        }),
        handoffPausedPlayback: jest.fn(),
      };

      const txManager = {
        create: jest.fn().mockImplementation((_e, data) => ({ id: 'room-deferred', ...data })),
        save: jest.fn().mockImplementation(async (_e, entity) => entity),
      };
      mockDataSource.transaction = jest.fn().mockImplementation(async (cb: any) => cb(txManager));

      const serviceWithHandoff = new RoomsService(
        mockRoomRepo,
        mockMemberRepo,
        mockPlaybackRepo,
        mockDataSource,
        watchdogService,
        mockRoomsPlayback as any,
        mockPersonalPlayback as any,
      );

      mockRoomRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'room-deferred',
          title: 'Deferred Stop Twin',
          ownerId,
          hostId: ownerId,
          status: RoomStatus.Active,
        } as Room);

      const result = await serviceWithHandoff.createRoom(ownerId, {
        title: 'Deferred Stop Twin',
        handoff: {
          trackId: 'track-1',
          positionMs: 31000,
          isPlaying: true,
          deferPersonalStop: true,
        },
      });

      expect(mockRoomsPlayback.startPlayback).toHaveBeenCalledWith(
        'room-deferred',
        ownerId,
        expect.objectContaining({
          trackId: 'track-1',
          seekPositionMs: 31000,
        }),
      );
      expect(mockPersonalPlayback.stopPlayback).not.toHaveBeenCalled();
      expect((result as any).handoffResult?.status).toBe('playing');
    });
  });

  describe('J4 Experimental Native Jam Audio HTTP Range Endpoint', () => {
    it('serves 200, 206 Partial Content byte ranges, and 416 Range Not Satisfiable cleanly', async () => {
      const os = require('os');
      const fs = require('fs');
      const path = require('path');
      const tmpFile = path.join(os.tmpdir(), `afterhours-j4-range-${Date.now()}.bin`);
      fs.writeFileSync(tmpFile, Buffer.from('0123456789ABCDEFGHIJ')); // 20 bytes

      try {
        const mockPlaybackSvc = {
          resolveVaultAudioFileForRoom: jest.fn().mockResolvedValue({
            track: { id: 't-1' },
            filePath: tmpFile,
            mimeType: 'audio/flac',
            sizeBytes: 20,
          }),
        };
        const ctrl = new RoomsController(roomsService, mockPlaybackSvc as any);
        const user = { id: creatorId } as User;

        const makeReply = () => {
          const headers: Record<string, string> = {};
          let statusCode = 200;
          let payload: any;
          const reply: any = {
            header: jest.fn((k: string, v: string) => {
              headers[k.toLowerCase()] = v;
              return reply;
            }),
            code: jest.fn((c: number) => {
              statusCode = c;
              return reply;
            }),
            send: jest.fn((p: any) => {
              payload = p;
              return p;
            }),
            _get: () => ({ statusCode, headers, payload }),
          };
          return reply;
        };

        // 1. No Range header -> 200 OK full content
        const rFull = makeReply();
        await ctrl.streamExperimentalVaultAudio(roomId, user, rFull);
        const streamFull: any = rFull._get().payload;
        streamFull?.destroy?.();
        expect(rFull._get().statusCode).toBe(200);
        expect(rFull._get().headers['accept-ranges']).toBe('bytes');
        expect(rFull._get().headers['content-type']).toBe('audio/flac');
        expect(rFull._get().headers['content-length']).toBe('20');

        // 2. Partial byte range bytes=4-11 -> 206 Partial Content
        const rPartial = makeReply();
        await ctrl.streamExperimentalVaultAudio(
          roomId,
          user,
          rPartial,
          'bytes=4-11',
        );
        const streamPartial: any = rPartial._get().payload;
        const chunks: Buffer[] = [];
        await new Promise<void>((resolve) => {
          streamPartial.on('data', (c: Buffer) => chunks.push(c));
          streamPartial.on('end', () => resolve());
        });
        expect(rPartial._get().statusCode).toBe(206);
        expect(rPartial._get().headers['content-range']).toBe('bytes 4-11/20');
        expect(rPartial._get().headers['content-length']).toBe('8');
        expect(Buffer.concat(chunks).toString()).toBe('456789AB');

        // 3. Out-of-bounds range bytes=99-120 -> 416 Range Not Satisfiable
        const rOob = makeReply();
        await ctrl.streamExperimentalVaultAudio(roomId, user, rOob, 'bytes=99-120');
        expect(rOob._get().statusCode).toBe(416);
        expect(rOob._get().headers['content-range']).toBe('bytes */20');
      } finally {
        try {
          fs.unlinkSync(tmpFile);
        } catch {}
      }
    });

    it('should rate-limit excessive invalid invite attempts per user', async () => {
      mockRoomRepo.findOne.mockResolvedValue(null);
      const attackerId = 'brute-user-1';
      for (let i = 0; i < 10; i++) {
        await expect(
          roomsService.joinByInviteCode(`BADCODE${i}`, attackerId),
        ).rejects.toThrow('Invalid or unavailable Twin code');
      }
      await expect(
        roomsService.joinByInviteCode('BADCODE10', attackerId),
      ).rejects.toThrow('Too many invalid invite attempts');
    });
  });
});
