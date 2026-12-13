import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Room, RoomMember, RoomQueueItem, Track } from '../database/entities';
import { WsBroadcasterService } from '../rooms/gateway/ws-broadcaster.service';
import { JamStateCoordinatorService } from '../rooms/services/jam-state-coordinator.service';
import { RoomsPlaybackService } from '../rooms/services/rooms-playback.service';
import { SmartQueueService } from './smart-queue.service';
import { QueueService } from './queue.service';

describe('QueueService', () => {
  let service: QueueService;
  let queueRepo: any;
  let roomRepo: any;
  let trackRepo: any;
  let memberRepo: any;
  let roomsPlaybackService: any;
  let wsBroadcaster: any;

  const roomId = 'room-1';
  const userId = 'user-1';
  const trackId = 'track-1';

  beforeEach(async () => {
    queueRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((d) => ({ id: 'item-1', ...d })),
      save: jest.fn().mockImplementation(async (d) => d),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    roomRepo = {
      findOne: jest.fn().mockResolvedValue({ id: roomId, hostId: userId, ownerId: userId, isPrivate: false }),
    };
    trackRepo = {
      findOne: jest.fn().mockResolvedValue({ id: trackId, title: 'Love Me Not' }),
    };
    memberRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    roomsPlaybackService = {
      ensureTrackEntity: jest.fn().mockImplementation(async (params: any) => ({
        id: params.trackId || 'ext-track-uuid',
        title: params.title || 'Love Me Not',
        artistName: params.artistName || 'Taylor Swift',
        externalProvider: params.provider,
        externalId: params.externalId,
      })),
    };
    wsBroadcaster = {
      broadcastSystem: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QueueService,
        { provide: getRepositoryToken(RoomQueueItem), useValue: queueRepo },
        { provide: getRepositoryToken(Room), useValue: roomRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(RoomMember), useValue: memberRepo },
        { provide: WsBroadcasterService, useValue: wsBroadcaster },
        { provide: RoomsPlaybackService, useValue: roomsPlaybackService },
      ],
    }).compile();

    service = module.get<QueueService>(QueueService);
  });

  it('should return empty queue', async () => {
    const queue = await service.getQueue(roomId);
    expect(queue).toEqual([]);
    expect(queueRepo.find).toHaveBeenCalled();
  });

  it('should add track to queue', async () => {
    const item = await service.addToQueue(roomId, userId, trackId);
    expect(item).toBeDefined();
    expect(item.trackId).toBe(trackId);
    expect(queueRepo.save).toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
  });

  it('should reject add to queue if room not found', async () => {
    roomRepo.findOne.mockResolvedValue(null);
    await expect(service.addToQueue(roomId, userId, trackId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('should dequeue next track', async () => {
    const mockNext = {
      id: 'item-1',
      roomId,
      trackId,
      position: 0,
      track: { id: trackId, title: 'Love Me Not' },
    };
    queueRepo.findOne.mockResolvedValue(mockNext);
    queueRepo.find.mockResolvedValue([]);

    const next = await service.dequeueNext(roomId);
    expect(next).toEqual(mockNext.track);
    expect(queueRepo.remove).toHaveBeenCalledWith(mockNext);
  });

  it('should remove item and compact positions', async () => {
    const mockItem = {
      id: 'item-1',
      roomId,
      trackId,
      addedById: userId,
      position: 0,
    };
    queueRepo.findOne.mockResolvedValue(mockItem);
    queueRepo.find.mockResolvedValue([]);

    await service.removeFromQueue(roomId, userId, 'item-1');
    expect(queueRepo.remove).toHaveBeenCalledWith(mockItem);
  });

  it('should resolve external track, derive addedById from authenticated user, and return hydrated profile', async () => {
    const hydratedItem = {
      id: 'item-ext-1',
      roomId,
      trackId: 'ext-track-uuid',
      addedById: userId,
      position: 0,
      addedBy: { id: userId, profile: { displayName: 'Alice', username: 'alice' } },
      track: { id: 'ext-track-uuid', title: 'Blank Space' },
    };
    queueRepo.findOne.mockResolvedValueOnce(hydratedItem);

    const result = await service.addToQueue(roomId, userId, {
      provider: 'youtube',
      externalId: 'e-ORhEE9VVg',
      title: 'Blank Space',
      artistName: 'Taylor Swift',
      durationMs: 231000,
    });

    expect(roomsPlaybackService.ensureTrackEntity).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'youtube',
        externalId: 'e-ORhEE9VVg',
        title: 'Blank Space',
      }),
    );
    expect(queueRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId,
        trackId: 'ext-track-uuid',
        addedById: userId,
      }),
    );
    expect(result.addedBy?.profile?.displayName).toBe('Alice');
  });

  it('should reject non-member adding to private room', async () => {
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: 'owner-9',
      hostId: 'owner-9',
      isPrivate: true,
    });
    memberRepo.findOne.mockResolvedValue(null);

    await expect(
      service.addToQueue(roomId, 'intruder-user', { trackId }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should reject empty remove or unauthorized remove by another listener', async () => {
    queueRepo.findOne.mockResolvedValue({
      id: 'item-other',
      roomId,
      trackId,
      addedById: 'user-owner-of-item',
      position: 0,
    });
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: 'room-owner',
      hostId: 'room-host',
    });

    await expect(
      service.removeFromQueue(roomId, 'other-listener', 'item-other'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should seed queue idempotently from handoff without duplicates', async () => {
    queueRepo.find.mockResolvedValue([{ id: 'existing-1', roomId, trackId }]);
    await service.seedQueueFromHandoff(roomId, userId, [{ trackId }]);
    expect(queueRepo.save).not.toHaveBeenCalled();

    queueRepo.find.mockResolvedValue([]);
    await service.seedQueueFromHandoff(roomId, userId, [
      { trackId },
      { provider: 'youtube', externalId: 'e-ORhEE9VVg', title: 'Blank Space' },
    ]);
    expect(queueRepo.save).toHaveBeenCalledTimes(1);
    expect(queueRepo.save).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ roomId, trackId, position: 0, addedById: userId }),
        expect.objectContaining({ roomId, trackId: 'ext-track-uuid', position: 1, addedById: userId }),
      ]),
    );
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalled();
  });

  it('allows Jam Guest member to reorder and remove any queue item, while rejecting non-members', async () => {
    const guestId = 'guest-1';
    const itemA = { id: 'q-a', roomId, trackId: 't-a', position: 0, addedById: userId };
    const itemB = { id: 'q-b', roomId, trackId: 't-b', position: 1, addedById: userId };
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: userId,
      hostId: userId,
      isPrivate: true,
      status: 'active',
    });
    memberRepo.findOne.mockImplementation(async ({ where }: any) =>
      where.userId === guestId ? { roomId, userId: guestId, role: 'member' } : null,
    );
    queueRepo.find.mockResolvedValue([itemA, itemB]);
    queueRepo.findOne.mockResolvedValue(itemA);
    roomsPlaybackService.bumpRevision = jest.fn().mockResolvedValue(7);

    // Non-member cannot reorder or remove
    await expect(service.reorderQueue(roomId, 'intruder', 'q-b', 0)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.removeFromQueue(roomId, 'intruder', 'q-a')).rejects.toThrow(
      ForbiddenException,
    );

    // Guest member CAN reorder and remove host's queued track
    const reordered = await service.reorderQueue(roomId, guestId, 'q-b', 0);
    expect(reordered[0].id).toBe('q-b');
    expect(roomsPlaybackService.bumpRevision).toHaveBeenCalledWith(roomId, guestId, undefined);
    expect(wsBroadcaster.broadcastSystem).toHaveBeenCalledWith(
      roomId,
      'room:queue_updated',
      expect.objectContaining({
        roomId,
        jamId: roomId,
        revision: 7,
        serverTimestampMs: expect.any(Number),
      }),
    );

    await service.removeFromQueue(roomId, guestId, 'q-a', 7);
    expect(queueRepo.remove).toHaveBeenCalledWith(itemA);
  });

  it('enforces private Jam authorization on getQueue(roomId, userId) and preserves historical attribution', async () => {
    const guestId = 'guest-2';
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: userId,
      hostId: userId,
      isPrivate: true,
      status: 'active',
    });
    memberRepo.findOne.mockImplementation(async ({ where }: any) =>
      where.userId === guestId ? { roomId, userId: guestId, role: 'member' } : null,
    );
    queueRepo.find.mockResolvedValue([
      {
        id: 'q-hist-1',
        roomId,
        trackId,
        position: 0,
        addedById: null,
        addedBy: null,
        track: { id: trackId, title: 'Old Track' },
      },
      {
        id: 'q-hist-2',
        roomId,
        trackId,
        position: 1,
        addedById: guestId,
        addedBy: { id: guestId, profile: { displayName: 'Nobi', username: 'nobi' } },
        track: { id: trackId, title: 'Old Track' },
      },
    ]);

    await expect(service.getQueue(roomId, 'outsider-1')).rejects.toThrow(ForbiddenException);
    const items = await service.getQueue(roomId, guestId);
    expect(items).toHaveLength(2);
    expect(items[0].addedById).toBeNull();
    expect(items[1].addedBy?.profile?.displayName).toBe('Nobi');
  });

  it('serializes concurrent Host + Guest duplicate track adds in FIFO order and removes only the targeted itemId', async () => {
    const stored: any[] = [];
    let seq = 0;
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: userId,
      hostId: userId,
      isPrivate: true,
      status: 'active',
    });
    memberRepo.findOne.mockResolvedValue({ roomId, userId: 'guest-1', role: 'member' });
    queueRepo.findOne.mockImplementation(async (opts: any) => {
      if (opts?.where?.id) {
        return stored.find((i) => i.id === opts.where.id) ?? null;
      }
      if (opts?.order?.position === 'DESC') {
        return stored.length ? stored[stored.length - 1] : null;
      }
      return null;
    });
    queueRepo.create.mockImplementation((d: any) => ({ id: `item-${++seq}`, ...d }));
    queueRepo.save.mockImplementation(async (d: any) => {
      if (Array.isArray(d)) {
        stored.splice(0, stored.length, ...d);
      } else {
        stored.push(d);
      }
      return d;
    });
    queueRepo.find.mockImplementation(async () => [...stored].sort((a, b) => a.position - b.position));
    queueRepo.remove.mockImplementation(async (target: any) => {
      const idx = stored.findIndex((x) => x.id === target.id);
      if (idx >= 0) stored.splice(idx, 1);
    });
    let rev = 1;
    roomsPlaybackService.bumpRevision = jest.fn().mockImplementation(async () => ++rev);

    const [a1, a2] = await Promise.all([
      service.addToQueue(roomId, userId, { trackId }),
      service.addToQueue(roomId, 'guest-1', { trackId }),
    ]);
    expect(a1.id).not.toBe(a2.id);
    expect(stored.map((x) => [x.id, x.position, x.addedById])).toEqual([
      ['item-1', 0, userId],
      ['item-2', 1, 'guest-1'],
    ]);

    // Removing first occurrence preserves the second occurrence and compacts position -> 0
    await service.removeFromQueue(roomId, 'guest-1', 'item-1');
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe('item-2');
    expect(stored[0].position).toBe(0);
  });

  it('supports Play Next, duplicate check when allowDuplicate=false, moveToTop, clearQueue, and Smart Queue toggle', async () => {
    const stored: any[] = [
      { id: 'item-m1', roomId, trackId: 't-m1', position: 0, origin: 'manual', addedById: userId },
      { id: 'item-s1', roomId, trackId: 't-s1', position: 1, origin: 'smart', smartReason: 'Same artist', addedById: null },
    ];
    let seq = 1;
    queueRepo.find.mockImplementation(async () => [...stored].sort((a, b) => a.position - b.position));
    queueRepo.create.mockImplementation((d: any) => ({ id: `item-new-${++seq}`, ...d }));
    queueRepo.save.mockImplementation(async (d: any) => {
      if (Array.isArray(d)) {
        stored.splice(0, stored.length, ...d);
      } else {
        stored.push(d);
      }
      return d;
    });
    queueRepo.remove.mockImplementation(async (target: any) => {
      const targets = Array.isArray(target) ? target : [target];
      for (const t of targets) {
        const idx = stored.findIndex((x) => x.id === t.id);
        if (idx >= 0) stored.splice(idx, 1);
      }
    });

    // Duplicate check when allowDuplicate=false
    await expect(
      service.addToQueue(roomId, userId, { trackId: 't-m1', allowDuplicate: false }),
    ).rejects.toThrow();

    // Play Next inserts at position 0 ahead of existing manual & smart items
    await service.addToQueue(roomId, userId, { trackId: 't-next', position: 'next' });
    expect(stored.map((x) => [x.trackId, x.position, x.origin])).toEqual([
      ['t-next', 0, 'manual'],
      ['t-m1', 1, 'manual'],
      ['t-s1', 2, 'smart'],
    ]);

    // Move smart item to top promotes it to manual at position 0
    await service.moveToTop(roomId, userId, 'item-s1');
    expect(stored[0].id).toBe('item-s1');
    expect(stored[0].origin).toBe('manual');
    expect(stored[0].smartReason).toBeNull();

    // Clear queue empties upcoming
    const cleared = await service.clearQueue(roomId, userId);
    expect(cleared.cleared).toBe(3);
    expect(stored).toHaveLength(0);
  });

  it('rejects preview-only tracks and unresolved Deezer previews from Manual Queue', async () => {
    await expect(
      service.addToQueue(roomId, userId, {
        provider: 'deezer',
        externalId: '3135556',
        title: 'Preview Only Song',
        artistName: 'Daft Punk',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.addToQueue(roomId, userId, {
        provider: 'soundcloud',
        externalId: 'sc-snip',
        title: 'SNIP Song',
        isPreviewOnly: true,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('QueueService — Smart Queue V2 Twin Integration', () => {
  let service: QueueService;
  let stored: any[];
  let queueRepo: any;
  let roomRepo: any;
  let trackRepo: any;
  let memberRepo: any;
  let smartQueueService: any;
  let jamCoordinator: any;

  const roomId = 'twin-room-1';

  beforeEach(async () => {
    stored = [
      {
        id: 'manual-1',
        roomId,
        trackId: 'track-manual-1',
        position: 0,
        origin: 'manual',
        smartReason: null,
        track: {
          id: 'track-manual-1',
          canonicalTrackId: 'ct-manual-1',
          title: 'Cruel Summer',
          artistName: 'Taylor Swift',
        },
      },
    ];

    queueRepo = {
      find: jest.fn().mockImplementation(async () =>
        [...stored].sort((a, b) => a.position - b.position),
      ),
      create: jest.fn().mockImplementation((d) => ({
        id: `smart-${Math.random().toString(36).slice(2, 7)}`,
        ...d,
      })),
      save: jest.fn().mockImplementation(async (rows: any) => {
        const arr = Array.isArray(rows) ? rows : [rows];
        for (const r of arr) {
          const idx = stored.findIndex((s) => s.id === r.id);
          if (idx >= 0) stored[idx] = r;
          else stored.push(r);
        }
        return rows;
      }),
      remove: jest.fn().mockImplementation(async (rows: any) => {
        const arr = Array.isArray(rows) ? rows : [rows];
        const ids = new Set(arr.map((r) => r.id));
        stored = stored.filter((s) => !ids.has(s.id));
      }),
    };

    roomRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: roomId,
        ownerId: 'owner-u1',
        hostId: 'host-u2',
        status: 'active',
        smartQueueEnabled: true,
        playback: {
          trackId: 'seed-love-story',
          previousTrackIds: ['prev-1'],
        },
      }),
    };

    trackRepo = {
      findOne: jest.fn(),
    };

    memberRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([
        { roomId, userId: 'owner-u1' },
        { roomId, userId: 'guest-u3' },
      ]),
    };

    jamCoordinator = {
      runExclusive: jest.fn(async (_id: string, fn: () => Promise<any>) => fn()),
    };

    smartQueueService = {
      generateCandidates: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QueueService,
        { provide: getRepositoryToken(RoomQueueItem), useValue: queueRepo },
        { provide: getRepositoryToken(Room), useValue: roomRepo },
        { provide: getRepositoryToken(Track), useValue: trackRepo },
        { provide: getRepositoryToken(RoomMember), useValue: memberRepo },
        { provide: JamStateCoordinatorService, useValue: jamCoordinator },
        { provide: SmartQueueService, useValue: smartQueueService },
      ],
    }).compile();

    service = module.get<QueueService>(QueueService);
  });

  it('requests window size 8, forwards deduplicated Twin participant userIds, preserves manual items, and deduplicates canonicalTrackId & base-song alternates inside lock', async () => {
    smartQueueService.generateCandidates.mockResolvedValueOnce([
      // Duplicate canonicalTrackId of manual-1 (must be skipped)
      {
        track: {
          id: 'track-dup-ct',
          canonicalTrackId: 'ct-manual-1',
          title: 'Different Label',
          artistName: 'Taylor Swift',
        },
        reason: 'YT Music Radio',
        score: 0.99,
      },
      // Alternate version of manual-1 (must be skipped)
      {
        track: {
          id: 'track-alt-live',
          canonicalTrackId: 'ct-alt-live',
          title: 'Cruel Summer (Live from Paris)',
          artistName: 'Taylor Swift',
        },
        reason: 'YT Music Radio',
        score: 0.98,
      },
      // Valid smart items
      {
        track: {
          id: 'track-speak-now',
          canonicalTrackId: 'ct-speak-now',
          title: 'Speak Now',
          artistName: 'Taylor Swift',
        },
        reason: 'YT Music Radio · Artist mix',
        score: 0.95,
      },
      {
        track: {
          id: 'track-you-belong',
          canonicalTrackId: 'ct-you-belong',
          title: 'You Belong With Me',
          artistName: 'Taylor Swift',
        },
        reason: 'YT Music Radio · Artist mix',
        score: 0.92,
      },
    ]);

    const result = await service.syncSmartQueueBuffer(roomId, { currentTrackId: 'seed-love-story' });

    expect(smartQueueService.generateCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        seedTrackId: 'track-manual-1', // last manual item seeds upcoming smart buffer
        limit: 8,
        userIds: expect.arrayContaining(['owner-u1', 'host-u2', 'guest-u3']),
      }),
    );
    const callArgs = smartQueueService.generateCandidates.mock.calls[0][0];
    expect(new Set(callArgs.userIds).size).toBe(3);

    // Manual item stays at position 0, followed only by deduplicated valid smart items
    expect(result.map((r) => [r.trackId, r.position, r.origin])).toEqual([
      ['track-manual-1', 0, 'manual'],
      ['track-speak-now', 1, 'smart'],
      ['track-you-belong', 2, 'smart'],
    ]);
  });

  it('coalesces concurrent syncSmartQueueBuffer calls per room via inFlightSmartSync', async () => {
    let resolveCandidates!: (val: any) => void;
    smartQueueService.generateCandidates.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCandidates = resolve;
        }),
    );

    const p1 = service.syncSmartQueueBuffer(roomId, { currentTrackId: 'seed-love-story' });
    const p2 = service.syncSmartQueueBuffer(roomId, { currentTrackId: 'seed-love-story' });

    await new Promise((r) => setImmediate(r));
    resolveCandidates([
      {
        track: {
          id: 'track-speak-now',
          canonicalTrackId: 'ct-speak-now',
          title: 'Speak Now',
          artistName: 'Taylor Swift',
        },
        reason: 'YT Music Radio',
        score: 0.95,
      },
    ]);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(smartQueueService.generateCandidates).toHaveBeenCalledTimes(1);
    expect(r1).toHaveLength(2);
    expect(r2).toHaveLength(2);
  });

  it('rejects Deezer metadata-only/preview tracks from entering the room queue', async () => {
    const actorUserId = 'owner-u1';
    roomRepo.findOne.mockResolvedValue({
      id: roomId,
      ownerId: actorUserId,
      hostId: actorUserId,
      isPrivate: true,
      status: 'active',
    });

    await expect(
      service.addToQueue(roomId, actorUserId, {
        provider: 'deezer',
        externalId: '3135556',
        title: 'Harder, Better, Faster, Stronger',
        artistName: 'Daft Punk',
      }),
    ).rejects.toThrow(/Preview-only tracks cannot be added/i);

    await expect(
      service.addToQueue(roomId, actorUserId, {
        provider: 'soundcloud',
        externalId: 'sc-snip',
        title: 'Clip',
        isPreviewOnly: true,
      }),
    ).rejects.toThrow(/Preview-only tracks cannot be added/i);
  });
});
