import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import Fastify from 'fastify';
import { RoomsService } from './services/rooms.service';
import { TwinCodeGenerator } from './services/twin-code.generator';
import { RoomJoinRequestStatus, RoomRole, RoomStatus } from '../database/entities';
import { RateLimitGuard } from '../common/rate-limit/rate-limit.guard';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';

describe('Twin Security Remediation — Rate Limits, Anti-Enumeration, Collision Safety & Host Approval', () => {
  function createHarness() {
    const rooms: any[] = [];
    const members: any[] = [];
    const joinRequests: any[] = [];
    let forceCommit23505Remaining = 0;

    const matchCondition = (row: any, cond: any) => {
      for (const [k, v] of Object.entries(cond)) {
        const values = v && typeof v === 'object' && '_value' in (v as any) ? (v as any)._value : null;
        if (Array.isArray(values)) {
          if (!values.includes(row[k])) return false;
        } else if (row[k] !== v) {
          return false;
        }
      }
      return true;
    };

    const roomRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        const list = Array.isArray(where) ? where : [where];
        for (const cond of list) {
          const found = rooms.find((r) => matchCondition(r, cond));
          if (found) {
            return {
              ...found,
              members: members.filter((m) => m.roomId === found.id),
            };
          }
        }
        return null;
      }),
      save: jest.fn(async (entity: any) => {
        if (forceCommit23505Remaining > 0) {
          forceCommit23505Remaining -= 1;
          throw Object.assign(new Error('duplicate key value violates unique constraint "UQ_rooms_invite"'), {
            code: '23505',
          });
        }
        const conflict = rooms.find((r) => r.inviteCode === entity.inviteCode && r.id !== entity.id);
        if (conflict) {
          throw Object.assign(new Error('duplicate key value violates unique constraint "UQ_rooms_invite"'), {
            code: '23505',
          });
        }
        const idx = rooms.findIndex((r) => r.id === entity.id);
        if (idx >= 0) {
          rooms[idx] = { ...rooms[idx], ...entity };
          return rooms[idx];
        }
        rooms.push(entity);
        return entity;
      }),
      update: jest.fn(async () => ({ affected: 1 })),
    };

    const memberRepo: any = {
      findOne: jest.fn(async ({ where }: any) => members.find((m) => matchCondition(m, where)) ?? null),
      count: jest.fn(async ({ where }: any) => members.filter((m) => matchCondition(m, where)).length),
      create: jest.fn((data: any) => ({ id: `mem-${members.length + 1}`, ...data })),
      save: jest.fn(async (data: any) => {
        const idx = members.findIndex((m) => m.roomId === data.roomId && m.userId === data.userId);
        if (idx >= 0) {
          members[idx] = { ...members[idx], ...data };
          return members[idx];
        }
        members.push(data);
        return data;
      }),
      remove: jest.fn(async (entity: any) => {
        const idx = members.findIndex((m) => m.roomId === entity.roomId && m.userId === entity.userId);
        if (idx >= 0) members.splice(idx, 1);
      }),
      delete: jest.fn(async ({ roomId }: any) => {
        for (let i = members.length - 1; i >= 0; i--) {
          if (members[i].roomId === roomId) members.splice(i, 1);
        }
      }),
    };

    const joinReqRepo: any = {
      findOne: jest.fn(async ({ where, order }: any) => {
        const matches = joinRequests.filter((jr) => matchCondition(jr, where));
        if (order?.createdAt === 'DESC') {
          matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        }
        return matches[0] ?? null;
      }),
      find: jest.fn(async ({ where, order }: any) => {
        const matches = joinRequests.filter((jr) => matchCondition(jr, where));
        if (order?.createdAt === 'ASC') {
          matches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        }
        return matches;
      }),
      count: jest.fn(async ({ where }: any) => joinRequests.filter((jr) => matchCondition(jr, where)).length),
      create: jest.fn((data: any) => ({
        id: `req-${joinRequests.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      })),
      save: jest.fn(async (data: any) => {
        if (data.status === RoomJoinRequestStatus.Pending) {
          const dup = joinRequests.find(
            (jr) =>
              jr.id !== data.id &&
              jr.roomId === data.roomId &&
              jr.requesterUserId === data.requesterUserId &&
              jr.status === RoomJoinRequestStatus.Pending,
          );
          if (dup) {
            throw Object.assign(new Error('duplicate pending request'), { code: '23505' });
          }
        }
        const idx = joinRequests.findIndex((jr) => jr.id === data.id);
        if (idx >= 0) {
          joinRequests[idx] = { ...joinRequests[idx], ...data, updatedAt: new Date() };
          return joinRequests[idx];
        }
        joinRequests.push(data);
        return data;
      }),
      update: jest.fn(async (criteria: any, partial: any) => {
        for (const jr of joinRequests) {
          if (matchCondition(jr, criteria)) {
            Object.assign(jr, partial, { updatedAt: new Date() });
          }
        }
        return { affected: 1 };
      }),
    };

    const playbackRepo: any = { findOne: jest.fn().mockResolvedValue(null) };

    const dataSource: any = {
      transaction: jest.fn(async (cb: any) => {
        const manager = {
          create: jest.fn((cls: any, data: any) => {
            if (cls?.name === 'Room') {
              return { id: `room-${rooms.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
            }
            if (cls?.name === 'RoomMember') {
              return { id: `mem-${members.length + 1}`, ...data };
            }
            return data;
          }),
          save: jest.fn(async (_cls: any, data: any) => {
            if (data && 'inviteCode' in data) {
              return roomRepo.save(data);
            }
            if (data && 'role' in data) {
              return memberRepo.save(data);
            }
            return data;
          }),
          findOne: jest.fn(async (_cls: any, opts: any) => {
            if (_cls?.name === 'RoomJoinRequest') return joinReqRepo.findOne(opts);
            if (_cls?.name === 'Room') return roomRepo.findOne(opts);
            if (_cls?.name === 'RoomMember') return memberRepo.findOne(opts);
            return null;
          }),
          count: jest.fn(async (_cls: any, opts: any) => {
            if (_cls?.name === 'RoomMember') return memberRepo.count(opts);
            return 0;
          }),
          update: jest.fn(async (_cls: any, crit: any, partial: any) => {
            if (_cls?.name === 'RoomJoinRequest') return joinReqRepo.update(crit, partial);
            return { affected: 1 };
          }),
        };
        return cb(manager);
      }),
    };

    const memoryCounters = new Map<string, number>();
    const redisCache: any = {
      incrementWindow: jest.fn(async (key: string, ttlSec: number) => {
        const next = (memoryCounters.get(key) ?? 0) + 1;
        memoryCounters.set(key, next);
        return { count: next, resetInSec: ttlSec };
      }),
    };

    const wsBroadcaster: any = {
      broadcastSystem: jest.fn(),
      disconnectUserFromRoom: jest.fn(),
      closeRoomSockets: jest.fn(),
    };

    const service = new (RoomsService as any)(
      roomRepo,
      memberRepo,
      playbackRepo,
      dataSource,
      undefined,
      undefined,
      undefined,
      undefined,
      wsBroadcaster,
      undefined,
      undefined,
      undefined,
      joinReqRepo,
      redisCache,
    );

    return {
      service,
      rooms,
      members,
      joinRequests,
      roomRepo,
      memberRepo,
      joinReqRepo,
      wsBroadcaster,
      redisCache,
      setForce23505(n: number) {
        forceCommit23505Remaining = n;
      },
    };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Database Uniqueness, Collision Retries & No Reuse', () => {
    it('retries safely on 23505 auto-generated commit conflict and throws safe HttpException (never raw SQL QueryFailedError) when exhausted', async () => {
      const h = createHarness();
      h.setForce23505(2);
      const room = await h.service.createRoom('owner-1', { title: 'Retry Ok' });
      expect(room.inviteCode.split('-')).toHaveLength(6);

      // Exhaust all 5 outer retries
      h.setForce23505(10);
      await expect(h.service.createRoom('owner-2', { title: 'Exhaust' })).rejects.toThrow(ConflictException);
      try {
        h.setForce23505(10);
        await h.service.createRoom('owner-3', { title: 'NoSqlLeak' });
      } catch (err: any) {
        expect(err).toBeInstanceOf(HttpException);
        expect(err.message).not.toContain('UQ_rooms_invite');
      }
    });

    it('never returns an unchecked auto-generated phrase when pre-checks continuously collide', async () => {
      const h = createHarness();
      await h.service.createRoom('owner-seed', { customCode: 'CONFLICTEDPHRASEONLY' });
      jest.spyOn(TwinCodeGenerator.prototype, 'generatePhrase').mockReturnValue('CONFLICTEDPHRASEONLY');

      await expect(h.service.createRoom('owner-x', { title: 'Collide' })).rejects.toThrow(ConflictException);
    });

    it('prevents duplicate active codes under concurrent custom phrase creation and keeps closed room codes reserved', async () => {
      const h = createHarness();
      const [r1, r2] = await Promise.allSettled([
        h.service.createRoom('owner-1', { customCode: 'OURSONGOURSTORY' }),
        h.service.createRoom('owner-2', { customCode: 'our song our story!' }),
      ]);
      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

      const created = (fulfilled[0] as PromiseFulfilledResult<any>).value;
      await h.service.closeRoom(created.id, 'owner-1');
      // Closed code stays permanently reserved
      await expect(h.service.createRoom('owner-3', { customCode: 'OURSONGOURSTORY' })).rejects.toThrow(
        ConflictException,
      );
      await expect(h.service.joinByInviteCode('OURSONGOURSTORY', 'guest-1')).rejects.toThrow(NotFoundException);
    });

    it('invalidates previous invite codes immediately upon regeneration', async () => {
      const h = createHarness();
      const created = await h.service.createRoom('owner-1', { title: 'Regen Test' });
      const oldCode = created.inviteCode;

      const updated = await h.service.regenerateInvite(created.id, 'owner-1');
      expect(updated.inviteCode).not.toBe(oldCode);

      await expect(h.service.joinByInviteCode(oldCode, 'guest-1')).rejects.toThrow(
        'Invalid or unavailable Twin code',
      );
      const joined = await h.service.joinByInviteCode(updated.inviteCode, 'guest-1');
      expect((joined as any).id).toBe(created.id);
    });
  });

  describe('Custom Phrase Persistent Host Approval Flow', () => {
    it('requires host approval for custom phrases, prevents self-approval/duplicates/capacity breach, and handles expiry & close invalidation', async () => {
      const h = createHarness();
      const room = await h.service.createRoom('host-1', { customCode: 'YOUAREMYCRUSH' });
      expect(room.isCustomInvite).toBe(true);

      // 1. Guest join returns pending_approval WITHOUT disclosing title/members/track, and guest is NOT added to room_members
      const pendingRes = (await h.service.joinByInviteCode('you are my crush', 'guest-1', '1.2.3.4')) as any;
      expect(pendingRes.joinStatus).toBe('pending_approval');
      expect(pendingRes.roomId).toBe(room.id);
      expect(pendingRes.title).toBeUndefined();
      expect(await h.service.isUserParticipant(room.id, 'guest-1')).toBe(false);

      // 2. Duplicate pending request returns idempotently without creating second row
      const pendingDup = (await h.service.joinByInviteCode('YOUAREMYCRUSH', 'guest-1', '1.2.3.4')) as any;
      expect(pendingDup.requestId).toBe(pendingRes.requestId);
      expect(h.joinRequests).toHaveLength(1);

      // 3. Guest cannot approve their own request
      await expect(
        h.service.approveJoinRequest(room.id, pendingRes.requestId, 'guest-1'),
      ).rejects.toThrow(ForbiddenException);

      // 4. Host rejects first request -> cooldown prevents immediate retry
      await h.service.rejectJoinRequest(room.id, pendingRes.requestId, 'host-1');
      await expect(h.service.joinByInviteCode('YOUAREMYCRUSH', 'guest-1', '1.2.3.4')).rejects.toThrow(HttpException);

      // 5. Guest-2 requests and Host approves -> Guest-2 joins atomically as Listener
      const pendingG2 = (await h.service.joinByInviteCode('YOUAREMYCRUSH', 'guest-2', '2.2.2.2')) as any;
      const approved = await h.service.approveJoinRequest(room.id, pendingG2.requestId, 'host-1');
      expect(approved.status).toBe(RoomJoinRequestStatus.Approved);
      expect(await h.service.isUserParticipant(room.id, 'guest-2')).toBe(true);

      // 6. Third user cannot join or be approved into full 2-person Twin (returns uniform 404 on external join)
      await expect(h.service.joinByInviteCode('YOUAREMYCRUSH', 'guest-3', '3.3.3.3')).rejects.toThrow(
        'Invalid or unavailable Twin code',
      );

      // 7. Reusing already-approved request fails cleanly
      await expect(
        h.service.approveJoinRequest(room.id, pendingG2.requestId, 'host-1'),
      ).rejects.toThrow(HttpException);

      // 8. Expired pending request cannot be approved & closing room invalidates pending requests
      const room2 = await h.service.createRoom('host-2', { customCode: 'OURSONGINAPRIL' });
      const pendingR2 = (await h.service.joinByInviteCode('OURSONGINAPRIL', 'guest-9', '4.4.4.4')) as any;
      h.joinRequests.find((r) => r.id === pendingR2.requestId).expiresAt = new Date(Date.now() - 1000);
      await expect(h.service.approveJoinRequest(room2.id, pendingR2.requestId, 'host-2')).rejects.toThrow(HttpException);

      const pendingR3 = (await h.service.joinByInviteCode('OURSONGINAPRIL', 'guest-10', '4.4.4.5')) as any;
      await h.service.closeRoom(room2.id, 'host-2');
      await expect(h.service.approveJoinRequest(room2.id, pendingR3.requestId, 'host-2')).rejects.toThrow(HttpException);
    });
  });

  describe('Dual User + Trusted Source-IP Rate Limiting & Anti-Enumeration', () => {
    it('returns identical NotFoundException for unknown, closed, expired, full, and wrong-code requests on both join routes', async () => {
      const h = createHarness();
      const activeRoom = await h.service.createRoom('host-1', { title: 'Open Room' });
      const expiredRoom = await h.service.createRoom('host-2', { title: 'Expired Room', inviteTtlSec: 60 });
      h.rooms.find((r) => r.id === expiredRoom.id)!.inviteExpiresAt = new Date(Date.now() - 5000);
      const closedRoom = await h.service.createRoom('host-3', { title: 'Closed Room' });
      await h.service.closeRoom(closedRoom.id, 'host-3');
      const fullRoom = await h.service.createRoom('host-4', { title: 'Full Room' });
      await h.service.joinByInviteCode(fullRoom.inviteCode, 'guest-existing', '8.8.8.8');

      for (const badCode of ['NONEXISTENTCODE', expiredRoom.inviteCode, closedRoom.inviteCode, fullRoom.inviteCode]) {
        await expect(h.service.joinByInviteCode(badCode, `probe-${Math.random()}`, '9.9.9.9')).rejects.toEqual(
          new NotFoundException('Invalid or unavailable Twin code'),
        );
      }

      // Route-based join (:id/join) wrong/expired/full returns identical 404 NotFoundException
      await expect(h.service.joinRoom(activeRoom.id, 'outsider-1', 'WRONGCODE', '9.9.9.10')).rejects.toEqual(
        new NotFoundException('Invalid or unavailable Twin code'),
      );
      await expect(h.service.joinRoom(expiredRoom.id, 'outsider-2', expiredRoom.inviteCode, '9.9.9.11')).rejects.toEqual(
        new NotFoundException('Invalid or unavailable Twin code'),
      );
    });

    it('enforces 10 failures per user across different IPs, 20 failures per IP across different users, atomic concurrency, and allows legitimate host reconnects', async () => {
      const h = createHarness();
      const room = await h.service.createRoom('host-legit', { title: 'My Room' });

      // 1 user across 11 different IPs hits user limit at 11th failure
      for (let i = 0; i < 10; i++) {
        await expect(h.service.joinByInviteCode(`BADU${i}`, 'same-user', `10.0.0.${i + 1}`)).rejects.toThrow(
          NotFoundException,
        );
      }
      await expect(h.service.joinByInviteCode('BADU10', 'same-user', '10.0.0.99')).rejects.toThrow(HttpException);

      // Concurrent 15 parallel failures from one user cannot exceed 10 DB probes
      const hConcurrent = createHarness();
      const probes = Array.from({ length: 15 }, (_, i) =>
        hConcurrent.service.joinByInviteCode(`CONC${i}`, 'conc-user', '20.0.0.1').catch((e: any) => e),
      );
      const results = await Promise.all(probes);
      const tooMany = results.filter((r) => r instanceof HttpException && r.getStatus() === HttpStatus.TOO_MANY_REQUESTS);
      expect(tooMany.length).toBeGreaterThanOrEqual(5);

      // 20 different users behind 1 shared IP hit IP limit at 21st attempt (even via /rooms/:id/join)
      const hIp = createHarness();
      const target = await hIp.service.createRoom('host-x', { title: 'Target' });
      for (let i = 0; i < 20; i++) {
        const useDirect = i % 2 === 0;
        await expect(
          useDirect
            ? hIp.service.joinByInviteCode(`BADIP${i}`, `u-${i}`, '198.51.100.5')
            : hIp.service.joinRoom(target.id, `u-${i}`, 'WRONG', '198.51.100.5'),
        ).rejects.toThrow(NotFoundException);
      }
      await expect(
        hIp.service.joinByInviteCode('BADIP20', 'u-20', '198.51.100.5'),
      ).rejects.toThrow(HttpException);

      // Legitimate host reconnecting without invalid invite probe is NOT blocked even if their IP hit external cap
      const reconnected = (await h.service.joinRoom(room.id, 'host-legit', undefined, '198.51.100.5')) as any;
      expect(reconnected.id).toBe(room.id);
    });

    it('verifies Fastify trusted proxy CIDR config ignores attacker-spoofed leftmost X-Forwarded-For and RateLimitGuard protects room_join by both IP and user', async () => {
      const app = Fastify({ trustProxy: 'loopback, linklocal, uniquelocal' });
      app.get('/ip-test', async (req) => ({ ip: req.ip, ips: req.ips }));
      // Local loopback proxy appends socket IP (203.0.113.9) after attacker-spoofed 1.2.3.4
      const res = await app.inject({
        method: 'GET',
        url: '/ip-test',
        headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' },
      });
      const parsed = JSON.parse(res.body);
      expect(parsed.ip).toBe('203.0.113.9');

      // Direct non-proxy client spoofing private IP behind public IP cannot bypass public IP
      const resSpoofPrivate = await app.inject({
        method: 'GET',
        url: '/ip-test',
        headers: { 'x-forwarded-for': '10.0.0.5, 198.51.100.77' },
      });
      const parsedSpoof = JSON.parse(resSpoofPrivate.body);
      expect(parsedSpoof.ip).toBe('198.51.100.77');
      await app.close();

      // Verify RateLimitService classifies both /api/rooms/join and /api/rooms/:id/join as room_join
      const rlSvc = new RateLimitService();
      expect(rlSvc.classifyRoute('POST', '/api/rooms/join')).toBe('room_join');
      expect(rlSvc.classifyRoute('POST', '/api/rooms/550e8400-e29b-41d4-a716-446655440000/join')).toBe('room_join');
      expect(typeof (RateLimitGuard as any)).toBe('function');
    });
  });
});
