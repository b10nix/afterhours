import { ListeningHistoryController } from '../controllers/listening-history.controller';
import {
  ListeningHistory,
  PersonalPlayback,
  RoomMember,
  RoomPlayback,
  Track,
} from '../../database/entities';
import { ListeningHistoryService } from './listening-history.service';

describe('ListeningHistoryService & ListeningHistoryController', () => {
  let historyRows: ListeningHistory[];
  let personalPlaybacks: PersonalPlayback[];
  let roomPlaybacks: RoomPlayback[];
  let roomMembers: RoomMember[];
  let tracks: Track[];
  let listeningHistoryEnabled: boolean;
  let idSeq: number;
  let service: ListeningHistoryService;
  let controller: ListeningHistoryController;

  const makeMockService = (enabled = true) => {
    listeningHistoryEnabled = enabled;
    historyRows = [];
    personalPlaybacks = [];
    roomPlaybacks = [];
    roomMembers = [];
    tracks = [];
    idSeq = 1;

    const listeningHistoryRepo: any = {
      create: jest.fn((data: Partial<ListeningHistory>) => ({ ...data })),
      findOne: jest.fn(async ({ where }: any) => {
        return (
          historyRows.find(
            (r) =>
              (!where.userId || r.userId === where.userId) &&
              (!where.playbackSessionKey || r.playbackSessionKey === where.playbackSessionKey),
          ) ?? null
        );
      }),
      save: jest.fn(async (entity: Partial<ListeningHistory>) => {
        const duplicate = historyRows.find(
          (r) =>
            r.userId === entity.userId &&
            r.playbackSessionKey === entity.playbackSessionKey,
        );
        if (duplicate) {
          const err: any = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        const saved = {
          id: entity.id || `hist-${idSeq++}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...entity,
        } as ListeningHistory;
        historyRows.push(saved);
        return saved;
      }),
      find: jest.fn(async ({ where, take }: any) => {
        const filtered = historyRows
          .filter((r) => !where?.userId || r.userId === where.userId)
          .map((r) => ({
            ...r,
            track: tracks.find((t) => t.id === r.trackId) ?? null,
          }))
          .sort(
            (a, b) =>
              new Date(b.playedAt).getTime() - new Date(a.playedAt).getTime(),
          );
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      }),
    };

    const personalPlaybackRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        const found = personalPlaybacks.find((p) => p.userId === where.userId);
        if (!found) return null;
        return {
          ...found,
          track: tracks.find((t) => t.id === found.trackId) ?? found.track ?? null,
        };
      }),
    };

    const roomPlaybackRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        const found = roomPlaybacks.find((p) => p.roomId === where.roomId);
        if (!found) return null;
        return {
          ...found,
          track: tracks.find((t) => t.id === found.trackId) ?? found.track ?? null,
        };
      }),
    };

    const roomMemberRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        return (
          roomMembers.find(
            (m) => m.roomId === where.roomId && m.userId === where.userId,
          ) ?? null
        );
      }),
    };

    const trackRepo: any = {
      findOne: jest.fn(async ({ where }: any) => {
        return tracks.find((t) => t.id === where.id) ?? null;
      }),
    };

    const vpsSettingsService: any = {
      getActiveConfig: () => ({
        features: {
          listening_history_enabled: listeningHistoryEnabled,
        },
      }),
    };

    const svc = new ListeningHistoryService(
      listeningHistoryRepo,
      personalPlaybackRepo,
      roomPlaybackRepo,
      roomMemberRepo,
      trackRepo,
      vpsSettingsService,
    );
    return {
      svc,
      listeningHistoryRepo,
      ctrl: new ListeningHistoryController(svc),
    };
  };

  beforeEach(() => {
    const setup = makeMockService(true);
    service = setup.svc;
    controller = setup.ctrl;

    tracks.push(
      {
        id: '11111111-1111-4111-8111-111111111111',
        canonicalTrackId: 'aaaa1111-1111-4111-8111-111111111111',
        title: 'Midnight Drift',
        artistName: 'Kavinsky',
        albumTitle: 'OutRun',
        coverUrl: 'https://cdn.example/midnight.jpg',
        durationMs: 245000,
        sources: [{ provider: 'soundcloud', externalId: 'sc-1', priority: 1 }],
      } as any,
      {
        id: '22222222-2222-4222-8222-222222222222',
        canonicalTrackId: 'bbbb2222-2222-4222-8222-222222222222',
        title: 'Solar Echoes',
        artistName: 'Tycho',
        albumTitle: 'Epoch',
        coverUrl: 'https://cdn.example/solar.jpg',
        durationMs: 198000,
        sources: [{ provider: 'youtube', externalId: 'yt-2', priority: 1 }],
      } as any,
    );
  });

  it('records Personal Direct Play when playback genuinely starts and preserves CanonicalTrack ID', async () => {
    const startedAt = new Date('2026-12-12T10:00:00Z');
    personalPlaybacks.push({
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: true,
      streamGeneration: 2,
      startedAt,
      basePositionMs: 0,
    } as any);

    const res = await controller.confirmPlaybackStart(
      { id: 'user-1' } as any,
      { mode: 'personal', streamGeneration: 2, trackId: tracks[0].id },
    );

    expect(res.recorded).toBe(true);
    expect(res.item?.trackId).toBe(tracks[0].id);
    expect(res.item?.canonicalTrackId).toBe('aaaa1111-1111-4111-8111-111111111111');
    expect(res.item?.sourceMode).toBe('personal');
    expect(res.item?.provider).toBe('soundcloud');

    const recent = await controller.getRecentlyPlayed({ id: 'user-1' } as any);
    expect(recent.total).toBe(1);
    expect(recent.items[0].title).toBe('Midnight Drift');
  });

  it('does NOT record failed, paused, stopped, or generation-mismatched playback attempts', async () => {
    // Case 1: Nothing active in PersonalPlayback
    const emptyRes = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 2,
      trackId: tracks[0].id,
    });
    expect(emptyRes.recorded).toBe(false);

    // Case 2: Paused / failed session (isPlaying = false)
    personalPlaybacks.push({
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: false,
      streamGeneration: 2,
    } as any);
    const pausedRes = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 2,
      trackId: tracks[0].id,
    });
    expect(pausedRes.recorded).toBe(false);

    // Case 3: Stale streamGeneration
    personalPlaybacks[0].isPlaying = true;
    const staleRes = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 1,
      trackId: tracks[0].id,
    });
    expect(staleRes.recorded).toBe(false);
    expect(historyRows).toHaveLength(0);
  });

  it('deduplicates repeated confirmations for the same playback session', async () => {
    personalPlaybacks.push({
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: true,
      streamGeneration: 5,
      startedAt: new Date('2026-12-12T10:05:00Z'),
    } as any);

    const first = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 5,
      trackId: tracks[0].id,
    });
    const second = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 5,
      trackId: tracks[0].id,
    });

    expect(first.recorded).toBe(true);
    expect(second.recorded).toBe(true);
    expect(second.item?.id).toBe(first.item?.id);
    expect(historyRows).toHaveLength(1);
  });

  it('records Twin playback per participating user and ignores duplicate client confirmations for same session', async () => {
    const playedAt = new Date('2026-12-12T11:00:00Z');
    roomMembers.push(
      { roomId: 'room-1', userId: 'host-1' } as any,
      { roomId: 'room-1', userId: 'guest-2' } as any,
    );
    roomPlaybacks.push({
      roomId: 'room-1',
      trackId: tracks[1].id,
      isPlaying: true,
      status: 'playing',
      streamGeneration: 9,
      startedAt: playedAt,
    } as any);

    await service.recordTwinTransitionParticipants({
      roomId: 'room-1',
      streamGeneration: 9,
      trackId: tracks[1].id,
      participantUserIds: ['host-1', 'guest-2', 'host-1'],
      playedAt,
    });

    expect(historyRows).toHaveLength(2);

    // Late/duplicate confirmation from host-1 client must be idempotent
    const hostConfirm = await service.confirmPlaybackStart('host-1', {
      mode: 'twin',
      roomId: 'room-1',
      streamGeneration: 9,
      trackId: tracks[1].id,
    });
    expect(hostConfirm.recorded).toBe(true);
    expect(historyRows).toHaveLength(2);

    // Unauthorized non-member cannot confirm Twin history
    const outsiderConfirm = await service.confirmPlaybackStart('outsider-99', {
      mode: 'twin',
      roomId: 'room-1',
      streamGeneration: 9,
      trackId: tracks[1].id,
    });
    expect(outsiderConfirm.recorded).toBe(false);

    const hostRecent = await service.getUserRecentlyPlayed('host-1');
    const guestRecent = await service.getUserRecentlyPlayed('guest-2');
    expect(hostRecent.items).toHaveLength(1);
    expect(guestRecent.items).toHaveLength(1);
    expect(hostRecent.items[0].sourceMode).toBe('twin');
    expect(hostRecent.items[0].roomId).toBe('room-1');
    expect(guestRecent.items[0].title).toBe('Solar Echoes');
  });

  it('orders a genuinely new playback session newest-first without showing duplicate track rows', async () => {
    // Session 1: Track 1 at T0
    personalPlaybacks.push({
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: true,
      streamGeneration: 10,
      startedAt: new Date('2026-12-12T08:00:00Z'),
    } as any);
    await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 10,
      trackId: tracks[0].id,
    });

    // Session 2: Track 2 at T1
    personalPlaybacks[0] = {
      userId: 'user-1',
      trackId: tracks[1].id,
      isPlaying: true,
      streamGeneration: 11,
      startedAt: new Date('2026-12-12T08:05:00Z'),
    } as any;
    await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 11,
      trackId: tracks[1].id,
    });

    // Session 3: Replay Track 1 at T2
    personalPlaybacks[0] = {
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: true,
      streamGeneration: 12,
      startedAt: new Date('2026-12-12T08:10:00Z'),
    } as any;
    await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 12,
      trackId: tracks[0].id,
    });

    const recent = await service.getUserRecentlyPlayed('user-1');
    expect(recent.total).toBe(2);
    expect(recent.items.map((i) => i.title)).toEqual(['Midnight Drift', 'Solar Echoes']);
    expect(recent.items[0].playedAt).toBe('2026-12-12T08:10:00.000Z');
  });

  it('respects listening_history_enabled=false feature switch', async () => {
    listeningHistoryEnabled = false;
    personalPlaybacks.push({
      userId: 'user-1',
      trackId: tracks[0].id,
      isPlaying: true,
      streamGeneration: 20,
      startedAt: new Date(),
    } as any);

    const res = await service.confirmPlaybackStart('user-1', {
      mode: 'personal',
      streamGeneration: 20,
      trackId: tracks[0].id,
    });
    expect(res.recorded).toBe(false);
    expect(historyRows).toHaveLength(0);
  });
});
