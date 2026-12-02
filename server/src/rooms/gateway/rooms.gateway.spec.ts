import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import * as crypto from 'crypto';
import {
  AudioFrameFlags,
  AuthenticatedWsClient,
  buildBinaryAudioFrame,
  buildControlMessage,
  PROTOCOL_VERSION,
  WsCloseCode,
  WsEvent,
  WsOpCode,
} from './ws-types';
import { RoomPresenceService } from './room-presence.service';
import {
  BACKPRESSURE_THRESHOLD_BYTES,
  OVERFLOW_TERMINATION_THRESHOLD_BYTES,
  WsBroadcasterService,
} from './ws-broadcaster.service';
import { WsMessageRouterService } from './ws-message-router.service';
import {
  AUTH_TIMEOUT_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_UNAUTH_PER_IP,
  RoomsGateway,
} from './rooms.gateway';

/**
 * Lightweight Mock WebSocket for Gateway Testing
 */
class MockWebSocket extends EventEmitter {
  public readyState: any = WebSocket.OPEN;
  public bufferedAmount: number = 0;
  public data: any = {};
  public sentMessages: Buffer[] = [];
  public closedWith?: { code: number; reason: string };
  public terminated = false;

  public send(
    data: any,
    optionsOrCallback?: any,
    callback?: (err?: Error) => void,
  ): void {
    const cb = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.sentMessages.push(buf);
    if (cb) {
      cb();
    }
  }

  public close(code: number = 1000, reason: string = ''): void {
    this.readyState = WebSocket.CLOSED;
    this.closedWith = { code, reason };
    this.emit('close', code, Buffer.from(reason));
  }

  public terminate(): void {
    this.readyState = WebSocket.CLOSED;
    this.terminated = true;
    this.emit('close', 1006, Buffer.from('terminated'));
  }
}

/**
 * Creates a binary AuthHandshake Buffer (OpCode 0x00)
 */
function createAuthHandshakeBuffer(ticket: string, roomId: string): Buffer {
  const jsonStr = JSON.stringify({ ticket, roomId });
  const jsonBuf = Buffer.from(jsonStr, 'utf8');
  const buf = Buffer.alloc(4 + jsonBuf.length);
  buf[0] = PROTOCOL_VERSION;
  buf[1] = WsOpCode.AuthHandshake;
  buf.writeUInt16BE(jsonBuf.length, 2);
  jsonBuf.copy(buf, 4);
  return buf;
}

describe('RoomsGateway Subsystem (Milestone 3)', () => {
  const testRoomId = '7e31e28b-95d9-4594-944f-65b45fbb9719';
  const testUserId = 'a1111111-1111-4111-a111-111111111111';
  const testHostId = 'h2222222-2222-4222-a222-222222222222';
  const validTicket = 'a7591451540818057ea6567dd08816ca1c5441fc6967eaaaae85c37be50e24bb';
  const hostTicket = 'b222222222222222222222222222222222222222222222222222222222222222';

  let presenceService: RoomPresenceService;
  let broadcasterService: WsBroadcasterService;
  let messageRouterService: WsMessageRouterService;
  let roomsGateway: RoomsGateway;

  // Mock dependencies
  let mockTicketService: any;
  let mockAudioService: any;
  let mockRoomsService: any;
  let mockWatchdogService: any;

  beforeEach(() => {
    jest.useFakeTimers();

    presenceService = new RoomPresenceService();
    broadcasterService = new WsBroadcasterService();

    mockTicketService = {
      consumeTicket: jest.fn(async (ticket: string) => {
        if (ticket === validTicket) {
          return { valid: true, userId: testUserId };
        }
        if (ticket === hostTicket) {
          return { valid: true, userId: testHostId };
        }
        return { valid: false, error: 'Invalid ticket' };
      }),
    };

    const dummyInitSegment = Buffer.from('ftypmoov-mock-init-segment');
    mockAudioService = {
      getInitSegment: jest.fn((roomId: string) => dummyInitSegment),
      getStreamState: jest.fn((roomId: string) => ({
        roomId,
        isPlaying: true,
        streamGeneration: 2,
        listenerCount: 1,
      })),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      unsyncListener: jest.fn(),
      syncListener: jest.fn(),
      resyncListener: jest.fn(() => true),
    };

    mockRoomsService = {
      isRoomActive: jest.fn(async (roomId: string) => true),
      getRoomById: jest.fn(async (roomId: string) => ({
        id: roomId,
        hostId: testHostId,
        ownerId: testUserId,
      })),
    };

    mockWatchdogService = {
      onHostDisconnected: jest.fn(async () => {}),
      onHostReconnected: jest.fn(async () => true),
      setPresenceProvider: jest.fn(),
    };

    messageRouterService = new WsMessageRouterService(
      mockTicketService,
      presenceService,
      broadcasterService,
      mockAudioService,
      mockRoomsService,
      mockWatchdogService,
    );

    roomsGateway = new RoomsGateway(
      presenceService,
      broadcasterService,
      messageRouterService,
      mockRoomsService,
      mockWatchdogService,
      mockAudioService,
    );
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe('1. Handshake Validation', () => {
    it('should authenticate client with valid OpCode 0x00 AuthHandshake, register presence, and send room:joined and InitSegment', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {},
      };

      await roomsGateway.handleConnection(client, fakeReq);
      expect(client.data.isAuthenticated).toBe(false);

      const handshakeBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      mockWs.emit('message', handshakeBuf);

      // Await async message handling
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockTicketService.consumeTicket).toHaveBeenCalledWith(validTicket);
      expect(client.data.isAuthenticated).toBe(true);
      expect(client.data.userId).toBe(testUserId);
      expect(client.data.roomId).toBe(testRoomId);
      expect(presenceService.isUserConnected(testRoomId, testUserId)).toBe(true);

      // Verify sent control event (room:joined)
      expect(mockWs.sentMessages.length).toBeGreaterThanOrEqual(2);
      const joinedFrame = mockWs.sentMessages[0];
      expect(joinedFrame[0]).toBe(PROTOCOL_VERSION);
      expect(joinedFrame[1]).toBe(WsOpCode.System);
      const json = JSON.parse(joinedFrame.subarray(6).toString('utf8'));
      expect(json.event).toBe(WsEvent.RoomJoined);
      expect(json.data.userId).toBe(testUserId);

      // Verify sent InitSegment binary audio frame (OpCode 0x01)
      const audioFrame = mockWs.sentMessages[1];
      expect(audioFrame[0]).toBe(PROTOCOL_VERSION);
      expect(audioFrame[1]).toBe(WsOpCode.Audio);
      expect(audioFrame[2]).toBe(AudioFrameFlags.IsInitSegment);
    });

    it('should reject non-handshake first message before authentication with code 4001', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);

      // Send Chat opcode (0x02) instead of handshake
      const chatBuf = Buffer.from([PROTOCOL_VERSION, WsOpCode.Chat, 0, 0, 0, 4, 1, 2, 3, 4]);
      mockWs.emit('message', chatBuf);

      await Promise.resolve();
      expect(mockWs.closedWith?.code).toBe(WsCloseCode.Unauthorized);
      expect(client.data.isAuthenticated).toBe(false);
    });

    it('should reject unauthenticated message smaller than 4 bytes with code 4002 (ProtocolError)', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);
      mockWs.emit('message', Buffer.from([0x01, 0x00]));

      await Promise.resolve();
      expect(mockWs.closedWith?.code).toBe(WsCloseCode.ProtocolError);
    });

    it('should reject unauthenticated message larger than 4100 bytes with code 4009 (MessageTooBig)', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);
      const oversizedBuf = Buffer.alloc(4101);
      mockWs.emit('message', oversizedBuf);

      await Promise.resolve();
      expect(mockWs.closedWith?.code).toBe(WsCloseCode.MessageTooBig);
    });
  });

  describe('2. Invalid / Expired Ticket Rejection', () => {
    it('should terminate connection with code 4001 when ticket is invalid or already consumed', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);

      const invalidHandshake = createAuthHandshakeBuffer(
        'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        testRoomId,
      );
      mockWs.emit('message', invalidHandshake);

      await Promise.resolve();
      await Promise.resolve();

      expect(mockWs.closedWith?.code).toBe(WsCloseCode.Unauthorized);
      expect(client.data.isAuthenticated).toBe(false);
    });
  });

  describe('3. 5-Second Authentication Timeout', () => {
    it('should terminate unauthenticated socket after 5000ms with code 4001', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);
      expect(mockWs.closedWith).toBeUndefined();

      // Advance time by 4999ms
      jest.advanceTimersByTime(4999);
      expect(mockWs.closedWith).toBeUndefined();

      // Cross 5000ms threshold
      jest.advanceTimersByTime(2);
      expect(mockWs.closedWith?.code).toBe(WsCloseCode.Unauthorized);
      expect(mockWs.closedWith?.reason).toContain('timeout');
    });

    it('should cancel 5s timeout once client successfully authenticates', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(client, fakeReq);
      const handshakeBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      mockWs.emit('message', handshakeBuf);

      await Promise.resolve();
      await Promise.resolve();

      expect(client.data.isAuthenticated).toBe(true);

      // Advance past 5000ms
      jest.advanceTimersByTime(6000);
      expect(mockWs.closedWith).toBeUndefined();
    });
  });

  describe('4. Binary Audio Frame Broadcasting', () => {
    it('should broadcast audio frame only to synced room listeners', () => {
      const mockSynced = new MockWebSocket();
      const syncedClient = mockSynced as unknown as AuthenticatedWsClient;
      syncedClient.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'c1',
        isAuthenticated: true,
        synced: true,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };

      const mockUnsynced = new MockWebSocket();
      const unsyncedClient = mockUnsynced as unknown as AuthenticatedWsClient;
      unsyncedClient.data = {
        roomId: testRoomId,
        userId: 'u2',
        connectionId: 'c2',
        isAuthenticated: true,
        synced: false,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };

      broadcasterService.addClient(testRoomId, syncedClient);
      broadcasterService.addClient(testRoomId, unsyncedClient);

      const audioPayload = Buffer.from('audio-fragment-bytes');
      const audioFrame = buildBinaryAudioFrame(
        testRoomId,
        1,
        1,
        AudioFrameFlags.IsMediaFragment,
        audioPayload,
      );

      broadcasterService.broadcastBinaryAudio(testRoomId, audioFrame);

      expect(mockSynced.sentMessages.length).toBe(1);
      expect(mockSynced.sentMessages[0]).toEqual(audioFrame);

      // Unsynced client should receive zero audio fragments
      expect(mockUnsynced.sentMessages.length).toBe(0);
    });
  });

  describe('5. Backpressure Unsync & Resync Required', () => {
    it('should mark client unsynced, stop sending audio, and emit room:resync_required when bufferedAmount > 512KB', () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      client.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'c1',
        isAuthenticated: true,
        synced: true,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };
      mockWs.bufferedAmount = BACKPRESSURE_THRESHOLD_BYTES + 1; // 512KB + 1

      broadcasterService.addClient(testRoomId, client);

      const frame = buildBinaryAudioFrame(
        testRoomId,
        1,
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('data'),
      );
      broadcasterService.broadcastBinaryAudio(testRoomId, frame);

      // Synced state should be flipped to false
      expect(client.data.synced).toBe(false);

      // Should have sent room:resync_required control message
      expect(mockWs.sentMessages.length).toBe(1);
      const resyncMsg = mockWs.sentMessages[0];
      expect(resyncMsg[0]).toBe(PROTOCOL_VERSION);
      expect(resyncMsg[1]).toBe(WsOpCode.System);
      const json = JSON.parse(resyncMsg.subarray(6).toString('utf8'));
      expect(json.event).toBe(WsEvent.ResyncRequired);
      expect(json.data.reason).toBe('backpressure_exceeded');
    });

    it('should terminate socket code 4008 (BufferOverflow) when bufferedAmount > 2MB', () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      client.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'c1',
        isAuthenticated: true,
        synced: true,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };
      mockWs.bufferedAmount = OVERFLOW_TERMINATION_THRESHOLD_BYTES + 1; // 2MB + 1

      broadcasterService.addClient(testRoomId, client);

      const frame = buildBinaryAudioFrame(
        testRoomId,
        1,
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('data'),
      );
      broadcasterService.broadcastBinaryAudio(testRoomId, frame);

      expect(mockWs.closedWith?.code).toBe(WsCloseCode.BufferOverflow);
      expect(mockWs.terminated).toBe(true);
      expect(broadcasterService.getClients(testRoomId).size).toBe(0);
    });
  });

  describe('6. Serialized Resync Delivery (OpCode 0x05)', () => {
    it('should set isResyncing=true, send InitSegment with Flags 0x05, and restore synced=true on socket flush', async () => {
      const mockWs = new MockWebSocket();
      const client = mockWs as unknown as AuthenticatedWsClient;
      client.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'c1',
        isAuthenticated: true,
        synced: false,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };

      messageRouterService.handleResync(client);

      expect(mockWs.sentMessages.length).toBe(1);
      const sentInitFrame = mockWs.sentMessages[0];

      // Verify 32-byte header with Flags 0x05 (IsInitSegment | Discontinuity)
      expect(sentInitFrame[0]).toBe(PROTOCOL_VERSION);
      expect(sentInitFrame[1]).toBe(WsOpCode.Audio);
      expect(sentInitFrame[2]).toBe(
        AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
      );

      // On socket send flush completion:
      expect(client.data.synced).toBe(true);
      expect(client.data.isResyncing).toBe(false);
    });
  });

  describe('7. Presence Tracking & Concurrency Queue', () => {
    it('should track multiple device connections for the same user correctly', () => {
      presenceService.registerConnection(testRoomId, testUserId, 'conn-1');
      presenceService.registerConnection(testRoomId, testUserId, 'conn-2');
      presenceService.registerConnection(testRoomId, 'user-2', 'conn-3');

      expect(presenceService.getConnectedUserCount(testRoomId)).toBe(2);
      expect(presenceService.isUserConnected(testRoomId, testUserId)).toBe(true);

      // Disconnect conn-1: user still has conn-2 active
      const userCompletelyGone = presenceService.removeConnection(
        testRoomId,
        testUserId,
        'conn-1',
      );
      expect(userCompletelyGone).toBe(false);
      expect(presenceService.isUserConnected(testRoomId, testUserId)).toBe(true);
      expect(presenceService.getConnectedUserCount(testRoomId)).toBe(2);

      // Disconnect conn-2: user now has 0 connections
      const userFinalGone = presenceService.removeConnection(
        testRoomId,
        testUserId,
        'conn-2',
      );
      expect(userFinalGone).toBe(true);
      expect(presenceService.isUserConnected(testRoomId, testUserId)).toBe(false);
      expect(presenceService.getConnectedUserCount(testRoomId)).toBe(1);
    });

    it('should serialize tasks per room sequentially using runWithRoomLock', async () => {
      const order: number[] = [];
      let resolveTask1: () => void;
      const task1Blocked = new Promise<void>((r) => {
        resolveTask1 = r;
      });

      const p1 = presenceService.runWithRoomLock(testRoomId, async () => {
        await task1Blocked;
        order.push(1);
        return 1;
      });

      const p2 = presenceService.runWithRoomLock(testRoomId, async () => {
        order.push(2);
        return 2;
      });

      // While task 1 is waiting on task1Blocked, p2 must NOT execute
      await Promise.resolve();
      expect(order).toEqual([]);

      // Now unblock task 1
      resolveTask1!();

      await Promise.all([p1, p2]);

      expect(order).toEqual([1, 2]);
    });
  });

  describe('8. Host Disconnect & Watchdog Integration', () => {
    it('should notify HostWatchdogService.onHostDisconnected when host drops their last connection', async () => {
      const mockHost = new MockWebSocket();
      const hostClient = mockHost as unknown as AuthenticatedWsClient;
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

      await roomsGateway.handleConnection(hostClient, fakeReq);

      // Authenticate as host via valid host ticket
      const hostHandshake = createAuthHandshakeBuffer(hostTicket, testRoomId);
      mockHost.emit('message', hostHandshake);

      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(hostClient.data.isAuthenticated).toBe(true);
      expect(hostClient.data.userId).toBe(testHostId);

      // Emit close
      mockHost.emit('close', 1000, Buffer.from('Normal close'));

      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockWatchdogService.onHostDisconnected).toHaveBeenCalledWith(
        testRoomId,
        testHostId,
      );
    });
  });

  describe('9. IP Resolution & Unauthenticated Connection Limits', () => {
    it('should resolve client IP correctly through trusted proxy CIDR (172.19.0.0/16)', () => {
      const reqFromProxy: any = {
        socket: { remoteAddress: '172.19.0.4' }, // Inside trusted CIDR
        headers: {
          'x-real-ip': '203.0.113.195',
        },
      };

      const resolved = roomsGateway.getClientIp(reqFromProxy);
      expect(resolved).toBe('203.0.113.195');
    });

    it('should discard X-Real-IP when peer IP is outside trusted proxy CIDR', () => {
      const reqFromUntrusted: any = {
        socket: { remoteAddress: '198.51.100.22' }, // Outside trusted CIDR
        headers: {
          'x-real-ip': '1.2.3.4',
          'x-forwarded-for': '1.2.3.4',
        },
      };

      const resolved = roomsGateway.getClientIp(reqFromUntrusted);
      expect(resolved).toBe('198.51.100.22');
    });

    it('should limit unauthenticated connections to 5 per IP and reject the 6th', async () => {
      const clients: MockWebSocket[] = [];
      const fakeReq: any = { socket: { remoteAddress: '10.5.5.5' }, headers: {} };

      // Connect 5 sockets from same IP
      for (let i = 0; i < MAX_UNAUTH_PER_IP; i++) {
        const c = new MockWebSocket();
        clients.push(c);
        await roomsGateway.handleConnection(c as any, fakeReq);
        expect(c.closedWith).toBeUndefined();
      }

      // 6th socket should be rejected
      const sixthClient = new MockWebSocket();
      await roomsGateway.handleConnection(sixthClient as any, fakeReq);
      expect(sixthClient.closedWith?.code).toBe(WsCloseCode.Unauthorized);
      expect(sixthClient.terminated).toBe(true);
    });
  });

  describe('10. 60-Second Heartbeat Sweep', () => {
    it('should terminate silent sockets inactive for > 60s with code 4003', () => {
      const mockSilent = new MockWebSocket();
      const silentClient = mockSilent as unknown as AuthenticatedWsClient;
      silentClient.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'silent-conn',
        isAuthenticated: true,
        synced: true,
        isResyncing: false,
        lastHeartbeat: Date.now() - (HEARTBEAT_TIMEOUT_MS + 5000), // 65s ago
        clientIp: '127.0.0.1',
      };

      broadcasterService.addClient(testRoomId, silentClient);

      roomsGateway.sweepHeartbeats();

      expect(mockSilent.closedWith?.code).toBe(WsCloseCode.HeartbeatTimeout);
      expect(mockSilent.terminated).toBe(true);
    });

    it('should not terminate active sockets receiving heartbeat (OpCode 0x04)', () => {
      const mockActive = new MockWebSocket();
      const activeClient = mockActive as unknown as AuthenticatedWsClient;
      activeClient.data = {
        roomId: testRoomId,
        userId: testUserId,
        connectionId: 'active-conn',
        isAuthenticated: true,
        synced: true,
        isResyncing: false,
        lastHeartbeat: Date.now(),
        clientIp: '127.0.0.1',
      };

      broadcasterService.addClient(testRoomId, activeClient);

      // Advance time by 30s
      jest.advanceTimersByTime(30000);

      // Client sends Heartbeat (OpCode 0x04)
      messageRouterService.handleHeartbeat(activeClient);

      // Advance time by another 40s (70s total, but last heartbeat was 40s ago)
      jest.advanceTimersByTime(40000);

      roomsGateway.sweepHeartbeats();

      expect(mockActive.closedWith).toBeUndefined();
    });
  });

  describe('11. Targeted Audio WebSocket Client Synchronization Scenarios', () => {
    it('Scenario 2: Pre-stream connected client remains unsynced, drops premature fragments, and syncs on init segment arrival', async () => {
      // Stream state before playback: not playing, no cached init segment
      mockAudioService.getStreamState.mockReturnValueOnce({
        roomId: testRoomId,
        isPlaying: false,
        streamGeneration: 1,
        listenerCount: 0,
      });
      mockAudioService.getInitSegment.mockReturnValueOnce(null);

      const mockWs = new MockWebSocket();
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
      await roomsGateway.handleConnection(mockWs as any, fakeReq);

      const handshakeBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      mockWs.emit('message', handshakeBuf);

      await Promise.resolve();
      await Promise.resolve();

      const client = mockWs as unknown as AuthenticatedWsClient;
      expect(client.data.isAuthenticated).toBe(true);
      expect(client.data.synced).toBe(false);
      expect(client.data.streamGeneration).toBeUndefined();

      // System control messages (room:joined and room:user_joined broadcast) sent so far
      expect(mockWs.sentMessages.length).toBe(2);
      expect(mockWs.sentMessages.every((m) => m[1] === WsOpCode.System)).toBe(true);

      const audioCallback = client.data.audioCallback;
      expect(typeof audioCallback).toBe('function');

      // 1. Spurious media fragment arrives before init segment
      const prematureFrag = buildBinaryAudioFrame(
        testRoomId,
        1,
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('premature-data'),
      );
      audioCallback!(prematureFrag);

      // Premature fragment MUST be dropped (sent count remains 2)
      expect(mockWs.sentMessages.length).toBe(2);

      // 2. Playback starts and init segment arrives
      const initFrame = buildBinaryAudioFrame(
        testRoomId,
        1,
        0,
        AudioFrameFlags.IsInitSegment,
        Buffer.from('init-segment-payload'),
      );
      audioCallback!(initFrame);

      // Client transitions to synced
      expect(client.data.synced).toBe(true);
      expect(client.data.streamGeneration).toBe(1);
      expect(client.data.isResyncing).toBe(false);
      expect(mockWs.sentMessages.length).toBe(3);
      expect(mockWs.sentMessages[2]).toEqual(initFrame);

      // 3. Subsequent media fragment arrives
      const mediaFrag = buildBinaryAudioFrame(
        testRoomId,
        1,
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('media-frag-1'),
      );
      audioCallback!(mediaFrag);

      expect(mockWs.sentMessages.length).toBe(4);
      expect(mockWs.sentMessages[3]).toEqual(mediaFrag);
    });

    it('Scenario 7: Client discards media fragments belonging to stale stream generations', async () => {
      mockAudioService.getStreamState.mockReturnValueOnce({
        roomId: testRoomId,
        isPlaying: true,
        streamGeneration: 2,
        listenerCount: 1,
      });

      const mockWs = new MockWebSocket();
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
      await roomsGateway.handleConnection(mockWs as any, fakeReq);

      const handshakeBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      mockWs.emit('message', handshakeBuf);

      await Promise.resolve();
      await Promise.resolve();

      const client = mockWs as unknown as AuthenticatedWsClient;
      // Client is synced on stream generation 2
      client.data.synced = true;
      client.data.streamGeneration = 2;

      const audioCallback = client.data.audioCallback;
      const initialSentCount = mockWs.sentMessages.length;

      // Fragment with stale generation 1 arrives
      const staleFrag = buildBinaryAudioFrame(
        testRoomId,
        1, // stale generation
        5,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('stale-generation-audio'),
      );
      audioCallback!(staleFrag);

      // Fragment must be rejected (no send)
      expect(mockWs.sentMessages.length).toBe(initialSentCount);

      // Fragment with future/mismatched generation 3 arrives
      const futureFrag = buildBinaryAudioFrame(
        testRoomId,
        3, // mismatch
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('future-audio'),
      );
      audioCallback!(futureFrag);
      expect(mockWs.sentMessages.length).toBe(initialSentCount);

      // Valid fragment matching generation 2 arrives
      const validFrag = buildBinaryAudioFrame(
        testRoomId,
        2, // match
        1,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('valid-generation-audio'),
      );
      audioCallback!(validFrag);
      expect(mockWs.sentMessages.length).toBe(initialSentCount + 1);
      expect(mockWs.sentMessages[initialSentCount]).toEqual(validFrag);
    });

    it('Scenario 5 & 6: Backpressure triggers room:resync_required, unsyncs listener, and resync restores sync', async () => {
      const mockWs = new MockWebSocket();
      const fakeReq: any = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
      await roomsGateway.handleConnection(mockWs as any, fakeReq);

      const handshakeBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      mockWs.emit('message', handshakeBuf);

      await Promise.resolve();
      await Promise.resolve();

      const client = mockWs as unknown as AuthenticatedWsClient;
      client.data.synced = true;
      client.data.streamGeneration = 1;

      const audioCallback = client.data.audioCallback;

      // 1. Simulate high backpressure (> 512KB)
      mockWs.bufferedAmount = 600_000;

      const mediaFrag = buildBinaryAudioFrame(
        testRoomId,
        1,
        2,
        AudioFrameFlags.IsMediaFragment,
        Buffer.from('high-pressure-frag'),
      );
      audioCallback!(mediaFrag);

      // Listener should be unsynced, unsyncListener invoked, resync_required sent
      expect(client.data.synced).toBe(false);
      expect(mockAudioService.unsyncListener).toHaveBeenCalledWith(
        testRoomId,
        client.data.connectionId,
      );

      const lastSent = mockWs.sentMessages[mockWs.sentMessages.length - 1];
      expect(lastSent[0]).toBe(PROTOCOL_VERSION);
      expect(lastSent[1]).toBe(WsOpCode.System);
      const json = JSON.parse(lastSent.subarray(6).toString('utf8'));
      expect(json.event).toBe(WsEvent.ResyncRequired);

      // 2. Clear backpressure and request resync
      mockWs.bufferedAmount = 0;
      messageRouterService.handleResync(client);

      // Synced state and streamGeneration restored on flush
      expect(client.data.synced).toBe(true);
      expect(client.data.streamGeneration).toBe(2); // mockAudioService returns generation 2
      expect(mockAudioService.syncListener).toHaveBeenCalledWith(
        testRoomId,
        client.data.connectionId,
      );
    });

    it('J2 PingMeasure responds with serverTimestampMs and AuthHandshake attaches authoritative jamState', async () => {
      const mockPlaybackSvc = {
        getAuthoritativeState: jest.fn().mockResolvedValue({
          jamId: testRoomId,
          roomId: testRoomId,
          revision: 9,
          streamGeneration: 3,
          status: 'playing',
          isPlaying: true,
          trackId: 'track-1',
          basePositionMs: 12000,
          positionMs: 12500,
          serverTimestampMs: Date.now(),
          queue: [],
        }),
      };
      const routerWithPlayback = new WsMessageRouterService(
        mockTicketService,
        presenceService,
        broadcasterService,
        mockAudioService,
        mockRoomsService,
        mockWatchdogService,
        mockPlaybackSvc as any,
      );

      const mockWs = new MockWebSocket();
      const authBuf = createAuthHandshakeBuffer(validTicket, testRoomId);
      await routerWithPlayback.routeMessage(mockWs as any, authBuf);

      const joinedRaw = mockWs.sentMessages.find((buf) => {
        if (buf[1] !== WsOpCode.System) return false;
        const parsed = JSON.parse(buf.subarray(6).toString('utf8'));
        return parsed.event === WsEvent.RoomJoined;
      });
      expect(joinedRaw).toBeDefined();
      const joinedEvent = JSON.parse(joinedRaw!.subarray(6).toString('utf8'));
      expect(joinedEvent.data.jamState).toEqual(
        expect.objectContaining({ jamId: testRoomId, revision: 9, status: 'playing' }),
      );

      // PingMeasure probe returns serverTimestampMs while preserving client timestamps
      const pingPayload = buildControlMessage(WsOpCode.PingMeasure, {
        seq: 4,
        timestamp: 1700000000100,
        clientSentAt: 1700000000100,
      });
      await routerWithPlayback.routeMessage(mockWs as any, pingPayload);
      const pingReplyRaw = mockWs.sentMessages[mockWs.sentMessages.length - 1];
      expect(pingReplyRaw[1]).toBe(WsOpCode.PingMeasure);
      const pingReply = JSON.parse(pingReplyRaw.subarray(6).toString('utf8'));
      expect(pingReply.seq).toBe(4);
      expect(pingReply.clientSentAt).toBe(1700000000100);
      expect(typeof pingReply.serverTimestampMs).toBe('number');
    });
  });
});
