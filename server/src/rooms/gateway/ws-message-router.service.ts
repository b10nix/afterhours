import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { WebSocket } from 'ws';
import { AuthService } from '../../auth/services/auth.service';
import { WsTicketService } from '../../auth/services/ws-ticket.service';
import { AudioService } from '../../audio/audio.service';
import { HostWatchdogService } from '../services/host-watchdog.service';
import { RoomsPlaybackService } from '../services/rooms-playback.service';
import { RoomsService } from '../services/rooms.service';
import { RoomPresenceService } from './room-presence.service';
import { WsBroadcasterService } from './ws-broadcaster.service';
import {
  AudioFrameFlags,
  AuthenticatedWsClient,
  buildBinaryAudioFrame,
  buildControlMessage,
  parseAuthHandshake,
  PROTOCOL_VERSION,
  WsCloseCode,
  WsEvent,
  WsOpCode,
} from './ws-types';

export const CHAT_RATE_LIMIT_MS = 1000;
export const CHAT_MAX_MESSAGE_LENGTH = 500;

/**
 * WsMessageRouterService
 *
 * Routes incoming binary WebSocket messages according to OpCode:
 *  - 0x00 AuthHandshake: parseAuthHandshake, consumeTicket, presence registration, room:joined & InitSegment
 *  - 0x02 Chat: anti-spam rate limiting, length validation, broadcast
 *  - 0x04 Heartbeat: update lastHeartbeat
 *  - 0x05 Resync: serialized resync delivery (Flags 0x05 IS_INIT_SEGMENT | DISCONTINUITY)
 *  - 0x06 ListenerStatus: toggle listening flag, unsync/resync audio, update listener count
 *  - 0x07 Reaction: broadcast emoji reaction
 *  - 0x08 PingMeasure: echo timestamp buffer back to client
 */
@Injectable()
export class WsMessageRouterService {
  private readonly logger = new Logger(WsMessageRouterService.name);

  // userId -> lastChatTimestamp (anti-spam rate limit)
  private readonly lastChatTimes = new Map<string, number>();

  constructor(
    private readonly ticketService: WsTicketService,
    private readonly presenceService: RoomPresenceService,
    private readonly broadcaster: WsBroadcasterService,
    @Optional() private readonly audioService?: AudioService,
    @Inject(forwardRef(() => RoomsService))
    @Optional()
    private readonly roomsService?: RoomsService,
    @Inject(forwardRef(() => HostWatchdogService))
    @Optional()
    private readonly watchdogService?: HostWatchdogService,
    @Inject(forwardRef(() => RoomsPlaybackService))
    @Optional()
    private readonly roomsPlaybackService?: RoomsPlaybackService,
    @Inject(forwardRef(() => AuthService))
    @Optional()
    private readonly authService?: AuthService,
  ) {}

  /**
   * Main entry point to route incoming binary message buffers.
   */
  public async routeMessage(
    client: AuthenticatedWsClient,
    buf: Buffer,
  ): Promise<void> {
    if (!buf || buf.length === 0) return;

    const opcode = this.extractOpCode(buf);
    if (opcode === null) return;

    switch (opcode) {
      case WsOpCode.AuthHandshake:
        await this.handleAuthHandshake(client, buf);
        break;

      case WsOpCode.Chat:
        this.handleChat(client, buf);
        break;

      case WsOpCode.System:
        await this.handleSystemMessage(client, buf);
        break;

      case WsOpCode.Heartbeat:
        this.handleHeartbeat(client);
        break;

      case WsOpCode.Resync:
        this.handleResync(client);
        break;

      case WsOpCode.ListenerStatus:
        this.handleListenerStatus(client, buf);
        break;

      case WsOpCode.Reaction:
        this.handleReaction(client, buf);
        break;

      case WsOpCode.PingMeasure:
        this.handlePingMeasure(client, buf);
        break;

      default:
        this.logger.debug(`Unhandled OpCode 0x${opcode.toString(16)} received`);
        break;
    }
  }

  /**
   * Handles OpCode 0x00 AuthHandshake.
   * Parses credentials, validates single-use ticket, binds presence,
   * sends room:joined and cached InitSegment.
   */
  public async handleAuthHandshake(
    client: AuthenticatedWsClient,
    buf: Buffer,
  ): Promise<void> {
    const handshake = parseAuthHandshake(buf);
    if (!handshake) {
      this.logger.warn(
        `Invalid AuthHandshake framing from connection ${client.data?.connectionId}`,
      );
      client.close(WsCloseCode.Unauthorized, 'Invalid handshake framing');
      client.terminate();
      return;
    }

    const { ticket, roomId, isPersonal } = handshake;

    // 1. Consume ticket via WsTicketService
    const ticketResult = await this.ticketService.consumeTicket(ticket);
    if (!ticketResult.valid || !ticketResult.userId) {
      this.logger.warn(
        `Ticket consumption rejected for connection ${client.data?.connectionId}: ${ticketResult.error || 'Invalid ticket'}`,
      );
      client.close(WsCloseCode.Unauthorized, 'Invalid or expired ticket');
      client.terminate();
      return;
    }

    const userId = ticketResult.userId;

    // 1b. Verify user is not suspended and issuing session is still active
    if (this.authService && typeof this.authService.isUserActiveAndSessionValid === 'function') {
      const active = await this.authService.isUserActiveAndSessionValid(userId, ticketResult.sessionId);
      if (!active) {
        this.logger.warn(
          `WS handshake rejected for user ${userId}: account suspended or session revoked`,
        );
        client.close(WsCloseCode.Unauthorized, 'Account suspended or session revoked');
        client.terminate();
        return;
      }
    }

    // 2. Validate room status or personal session ownership
    if (isPersonal) {
      // Personal listening: must be strictly owned by authenticated user
      if (roomId !== userId) {
        this.logger.warn(
          `User ${userId} attempted to join unauthorized personal session ${roomId}`,
        );
        client.close(WsCloseCode.Unauthorized, 'Unauthorized personal session');
        client.terminate();
        return;
      }
    } else if (this.roomsService) {
      try {
        const isActive = await this.roomsService.isRoomActive(roomId);
        if (!isActive) {
          this.logger.warn(`User ${userId} attempted to join inactive room ${roomId}`);
          client.close(WsCloseCode.RoomNotFound, 'Room not found or inactive');
          client.terminate();
          return;
        }
        if (typeof this.roomsService.isUserParticipant === 'function') {
          const isAllowed = await this.roomsService.isUserParticipant(roomId, userId);
          if (!isAllowed) {
            this.logger.warn(`User ${userId} denied WS join to private Jam ${roomId} without invite membership`);
            client.close(WsCloseCode.Unauthorized, 'Invite membership required to join Jam');
            client.terminate();
            return;
          }
        }
      } catch (err: unknown) {
        this.logger.error(`Failed to verify room ${roomId}: ${err}`);
        client.close(WsCloseCode.RoomNotFound, 'Room verification error');
        client.terminate();
        return;
      }
    }

    // 3. Cancel unauthenticated 5s timeout
    if ((client as any).authTimeout) {
      clearTimeout((client as any).authTimeout);
      (client as any).authTimeout = undefined;
    }

    // 4. Transition client state to AUTHENTICATED
    client.data.isAuthenticated = true;
    client.data.userId = userId;
    client.data.roomId = roomId;
    client.data.isPersonal = Boolean(isPersonal);
    client.data.lastHeartbeat = Date.now();
    client.data.synced = false;
    client.data.isResyncing = false;
    (client.data as any).isListening = true;

    // 5. Register in RoomPresenceService (collaborative rooms only) & WsBroadcasterService
    if (!isPersonal) {
      this.presenceService.registerConnection(
        roomId,
        userId,
        client.data.connectionId,
        client,
      );
      if (this.roomsPlaybackService?.handleParticipantConnected) {
        await this.roomsPlaybackService
          .handleParticipantConnected(roomId, userId)
          .catch(() => {});
      }
    }
    this.broadcaster.addClient(roomId, client);

    // 6. Fetch authoritative Jam state snapshot (for non-personal Jams) and send room:joined
    const jamState =
      !isPersonal && this.roomsPlaybackService
        ? await this.roomsPlaybackService.getAuthoritativeState(roomId).catch(() => null)
        : null;

    const joinedMsg = buildControlMessage(WsOpCode.System, {
      event: WsEvent.RoomJoined,
      data: {
        roomId,
        userId,
        isPersonal: Boolean(isPersonal),
        serverTimestampMs: Date.now(),
        ...(jamState ? { jamState } : {}),
      },
    });
    client.send(joinedMsg);

    // 7. Register audio listener callback if AudioService is available
    if (this.audioService) {
      this.audioService.markSessionType?.(roomId, isPersonal ? 'personal' : 'jam');

      const audioCallback = (chunk: Buffer) => {
        if (client.readyState !== WebSocket.OPEN) return;

        // Minimum 32-byte binary header
        if (
          chunk.length < 32 ||
          chunk[0] !== PROTOCOL_VERSION ||
          chunk[1] !== WsOpCode.Audio
        ) {
          return;
        }

        const flags = chunk[2];
        const frameGen = chunk.readUInt32BE(20);

        // Check if this chunk is an Initialization Segment
        const isInitSegment = (flags & AudioFrameFlags.IsInitSegment) !== 0;

        if (isInitSegment) {
          // Initialization segment received: synchronize client and record stream generation
          client.data.streamGeneration = frameGen;
          client.data.synced = true;
          client.data.isResyncing = false;
          client.send(chunk);
          this.broadcaster.recordExternalAudioSendMetrics?.({
            sentDelta: 1,
            bufferedAmount: client.bufferedAmount,
          });
          return;
        }

        // For media fragments: verify client is synchronized, not currently resyncing, and matches generation
        if (
          !client.data.synced ||
          client.data.isResyncing ||
          client.data.streamGeneration !== frameGen
        ) {
          // Reject fragment before initialization or from stale stream generation
          return;
        }

        // Backpressure monitoring (> 512KB)
        if (client.bufferedAmount > 524_288) {
          client.data.synced = false;
          this.audioService?.unsyncListener(roomId, client.data.connectionId);
          this.broadcaster.recordExternalAudioSendMetrics?.({
            throttleDelta: 1,
            bufferedAmount: client.bufferedAmount,
          });
          client.send(
            buildControlMessage(WsOpCode.System, {
              event: WsEvent.ResyncRequired,
              data: { reason: 'backpressure_exceeded' },
            }),
          );
          return;
        }

        client.send(chunk);
        this.broadcaster.recordExternalAudioSendMetrics?.({
          sentDelta: 1,
          bufferedAmount: client.bufferedAmount,
        });
      };

      client.data.audioCallback = audioCallback;
      this.audioService.addListener(roomId, client.data.connectionId, audioCallback);

      // Fallback for mock environments where addListener does not automatically dispatch cached segment
      if (!client.data.synced) {
        const initSegment = this.audioService.getInitSegment(roomId);
        if (initSegment) {
          const streamState = this.audioService.getStreamState(roomId);
          const generation = streamState ? streamState.streamGeneration : 1;
          const audioFrame = buildBinaryAudioFrame(
            roomId,
            generation,
            0,
            AudioFrameFlags.IsInitSegment,
            initSegment,
          );
          audioCallback(audioFrame);
        }
      }
    }

    // 8. Broadcast user joined to room members and update listener count
    this.broadcaster.broadcastSystem(
      roomId,
      WsEvent.UserJoined,
      { userId },
      client,
    );
    this.broadcaster.broadcastListenerCount(roomId);

    // 9. Host reconnection check
    if (this.roomsService && this.watchdogService) {
      try {
        const room = await this.roomsService.getRoomById(roomId);
        if (room && room.hostId === userId) {
          const reconnected = await this.watchdogService.onHostReconnected(
            roomId,
            userId,
          );
          if (reconnected) {
            this.broadcaster.broadcastSystem(roomId, WsEvent.HostReconnected, {
              userId,
            });
          }
        }
      } catch (err: unknown) {
        this.logger.debug(`Host reconnect verification skipped: ${err}`);
      }
    }
  }

  /**
   * Handles OpCode 0x02 Chat.
   * Enforces 1s rate limit and 500-char max message length.
   */
  public handleChat(client: AuthenticatedWsClient, buf: Buffer): void {
    if (!client.data?.isAuthenticated || !client.data.roomId || !client.data.userId) {
      return;
    }

    const userId = client.data.userId;
    const roomId = client.data.roomId;

    // Rate limiting (1 second)
    const now = Date.now();
    const lastChat = this.lastChatTimes.get(userId) ?? 0;
    if (now - lastChat < CHAT_RATE_LIMIT_MS) {
      this.logger.debug(`User ${userId} rate limited for chat`);
      return;
    }
    this.lastChatTimes.set(userId, now);

    // Parse payload
    const payload = this.extractPayload(buf);
    let messageText = '';
    try {
      const json = JSON.parse(payload.toString('utf8'));
      messageText =
        typeof json.message === 'string'
          ? json.message
          : typeof json.text === 'string'
            ? json.text
            : '';
    } catch {
      messageText = payload.toString('utf8');
    }

    const trimmed = messageText.trim();
    if (!trimmed || trimmed.length > CHAT_MAX_MESSAGE_LENGTH) {
      return;
    }

    const chatPayload = {
      userId,
      message: trimmed,
      timestamp: new Date().toISOString(),
    };

    const chatBuffer = buildControlMessage(WsOpCode.Chat, chatPayload);
    this.broadcaster.broadcastToRoom(roomId, chatBuffer);
  }

  /**
   * Handles incoming OpCode 0x03 System control envelopes from authenticated clients
   * (e.g. room:stream_ready readiness reports).
   */
  public async handleSystemMessage(
    client: AuthenticatedWsClient,
    buf: Buffer,
  ): Promise<void> {
    if (
      !client.data?.isAuthenticated ||
      !client.data.roomId ||
      !client.data.userId ||
      client.data.isPersonal
    ) {
      return;
    }

    const payloadBuf = this.extractPayload(buf);
    if (!payloadBuf || payloadBuf.length === 0) return;

    let parsed: { event?: string; data?: any };
    try {
      parsed = JSON.parse(payloadBuf.toString('utf8'));
    } catch {
      return;
    }

    if (
      parsed?.event === WsEvent.StreamReady &&
      this.roomsPlaybackService?.reportClientReady
    ) {
      await this.roomsPlaybackService
        .reportClientReady(client.data.roomId, client.data.userId, {
          transitionId: parsed.data?.transitionId,
          generation: parsed.data?.generation,
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`reportClientReady failed: ${msg}`);
        });
    }
  }

  /**
   * Handles OpCode 0x04 Heartbeat.
   */
  public handleHeartbeat(client: AuthenticatedWsClient): void {
    if (client.data) {
      client.data.lastHeartbeat = Date.now();
    }
  }

  /**
   * Handles OpCode 0x05 Resync.
   * Serialized resync delivery: sets isResyncing = true,
   * sends InitSegment with Flags 0x05 (IS_INIT_SEGMENT | DISCONTINUITY),
   * on socket flush sets synced = true, isResyncing = false.
   */
  public handleResync(client: AuthenticatedWsClient): void {
    if (!client.data?.isAuthenticated || !client.data.roomId) {
      return;
    }

    client.data.isResyncing = true;
    client.data.synced = false;

    if (this.audioService) {
      const roomId = client.data.roomId;
      this.audioService.unsyncListener(roomId, client.data.connectionId);
      const initSegment = this.audioService.getInitSegment(roomId);
      const streamState = this.audioService.getStreamState(roomId);

      if (initSegment) {
        const generation = streamState ? streamState.streamGeneration : 1;
        const flags =
          AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity; // Flags 0x05
        const frame = buildBinaryAudioFrame(
          roomId,
          generation,
          0,
          flags,
          initSegment,
        );

        client.send(frame, (err) => {
          if (!err) {
            client.data.streamGeneration = generation;
            client.data.synced = true;
            client.data.isResyncing = false;
            this.audioService?.syncListener(roomId, client.data.connectionId);
            this.logger.debug(
              `Serialized resync completed for client ${client.data?.connectionId}`,
            );
          } else {
            client.data.isResyncing = false;
            this.logger.warn(
              `Resync send failed for client ${client.data?.connectionId}: ${err?.message}`,
            );
          }
        });
        return;
      }
    }

    // Audio stream not yet ready
    client.data.isResyncing = false;
    client.send(
      buildControlMessage(WsOpCode.ResyncWait, { reason: 'stream_not_ready' }),
    );
  }

  /**
   * Handles OpCode 0x06 ListenerStatus.
   * Toggles or sets listening flag, unsyncs/resyncs audio, updates listener count.
   */
  public handleListenerStatus(client: AuthenticatedWsClient, buf: Buffer): void {
    if (!client.data?.isAuthenticated || !client.data.roomId) {
      return;
    }

    const payload = this.extractPayload(buf);
    let listening = true;

    if (payload.length > 0) {
      try {
        const json = JSON.parse(payload.toString('utf8'));
        if (typeof json.listening === 'boolean') {
          listening = json.listening;
        } else {
          listening = payload[0] === 1;
        }
      } catch {
        listening = payload[0] === 1;
      }
    } else {
      listening = !(client.data as any).isListening;
    }

    (client.data as any).isListening = listening;

    if (!listening) {
      client.data.synced = false;
      if (this.audioService && client.data.roomId) {
        this.audioService.unsyncListener(
          client.data.roomId,
          client.data.connectionId,
        );
      }
    } else {
      if (this.audioService && client.data.roomId) {
        this.audioService.resyncListener(
          client.data.roomId,
          client.data.connectionId,
        );
      }
    }

    if (client.data.roomId) {
      this.broadcaster.broadcastListenerCount(client.data.roomId);
    }
  }

  /**
   * Handles OpCode 0x07 Reaction.
   * Broadcasts emoji reaction to room.
   */
  public handleReaction(client: AuthenticatedWsClient, buf: Buffer): void {
    if (!client.data?.isAuthenticated || !client.data.roomId) {
      return;
    }

    const payload = this.extractPayload(buf);
    let emoji = '';
    try {
      const json = JSON.parse(payload.toString('utf8'));
      emoji = typeof json.emoji === 'string' ? json.emoji : '';
    } catch {
      emoji = payload.toString('utf8').trim();
    }

    if (emoji) {
      const reactionPayload = {
        userId: client.data.userId,
        emoji,
        timestamp: new Date().toISOString(),
      };
      const reactionMsg = buildControlMessage(WsOpCode.Reaction, reactionPayload);
      this.broadcaster.broadcastToRoom(client.data.roomId, reactionMsg);
    }
  }

  /**
   * Handles OpCode 0x08 PingMeasure.
   * Replies immediately with client timestamp metadata plus authoritative serverTimestampMs.
   */
  public handlePingMeasure(client: AuthenticatedWsClient, buf: Buffer): void {
    if (client.readyState !== WebSocket.OPEN) {
      return;
    }

    const serverTimestampMs = Date.now();
    const payload = this.extractPayload(buf);
    let parsed: { timestamp?: number; clientSentAt?: number; seq?: number } = {};
    if (payload.length > 0) {
      try {
        const text = payload.toString('utf8').trim();
        if (text.startsWith('{')) {
          parsed = JSON.parse(text);
        }
      } catch {
        // Fallback for non-JSON ping frames
      }
    }

    const clientSentAt =
      typeof parsed.clientSentAt === 'number'
        ? parsed.clientSentAt
        : typeof parsed.timestamp === 'number'
          ? parsed.timestamp
          : undefined;

    const reply = buildControlMessage(WsOpCode.PingMeasure, {
      ...(parsed.seq !== undefined ? { seq: parsed.seq } : {}),
      ...(clientSentAt !== undefined ? { timestamp: clientSentAt, clientSentAt } : {}),
      serverTimestampMs,
    });
    client.send(reply);
  }

  /**
   * Extracts opcode from buffer (supports both 6-byte envelope and 1-byte opcode prefix).
   */
  private extractOpCode(buf: Buffer): WsOpCode | null {
    if (buf.length === 0) return null;
    if (buf[0] === PROTOCOL_VERSION && buf.length >= 2) {
      return buf[1] as WsOpCode;
    }
    return buf[0] as WsOpCode;
  }

  /**
   * Extracts payload buffer following header.
   */
  private extractPayload(buf: Buffer): Buffer {
    if (buf.length >= 6 && buf[0] === PROTOCOL_VERSION) {
      const len = buf.readUInt32BE(2);
      return buf.subarray(6, 6 + len);
    }
    if (buf.length >= 2 && buf[0] === PROTOCOL_VERSION) {
      return buf.subarray(2);
    }
    return buf.subarray(1);
  }
}
