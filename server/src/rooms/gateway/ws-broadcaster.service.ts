import { Injectable, Logger } from '@nestjs/common';
import { WebSocket } from 'ws';
import {
  AuthenticatedWsClient,
  buildControlMessage,
  WsCloseCode,
  WsEvent,
  WsOpCode,
} from './ws-types';

export const BACKPRESSURE_THRESHOLD_BYTES = 524_288; // 512 KB
export const OVERFLOW_TERMINATION_THRESHOLD_BYTES = 2_097_152; // 2 MB

export interface WsBroadcasterDiagnosticsSummary {
  connectedRooms: number;
  connectedClients: number;
  audioFramesSent: number;
  backpressureThrottles: number;
  overflowTerminations: number;
  maxBufferedAmountBytes: number;
}

/**
 * WsBroadcasterService
 *
 * Manages connected client sets per room.
 * Handles room-wide multicasting, system message broadcasts, user-targeted delivery,
 * listener count updates, and strict memory backpressure boundary enforcement for audio streaming.
 */
@Injectable()
export class WsBroadcasterService {
  private readonly logger = new Logger(WsBroadcasterService.name);

  // roomId -> Set of AuthenticatedWsClient
  private readonly roomClients = new Map<string, Set<AuthenticatedWsClient>>();
  private audioFramesSent = 0;
  private backpressureThrottles = 0;
  private overflowTerminations = 0;
  private maxBufferedAmountBytes = 0;

  /**
   * Returns all room client mappings.
   */
  public getRoomClients(): Map<string, Set<AuthenticatedWsClient>> {
    return this.roomClients;
  }

  /**
   * Returns the set of clients in a specific room.
   */
  public getClients(roomId: string): Set<AuthenticatedWsClient> {
    return this.roomClients.get(roomId) ?? new Set();
  }

  /**
   * Registers a client into the room set.
   */
  public addClient(roomId: string, client: AuthenticatedWsClient): void {
    let clients = this.roomClients.get(roomId);
    if (!clients) {
      clients = new Set();
      this.roomClients.set(roomId, clients);
    }
    clients.add(client);
    this.logger.debug(
      `Client ${client.data?.connectionId} (user: ${client.data?.userId}) added to room ${roomId}. Room count: ${clients.size}`,
    );
  }

  /**
   * Removes a client from the room set.
   */
  public removeClient(roomId: string, client: AuthenticatedWsClient): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    clients.delete(client);
    if (clients.size === 0) {
      this.roomClients.delete(roomId);
    }
    this.logger.debug(
      `Client ${client.data?.connectionId} removed from room ${roomId}. Remaining: ${clients.size}`,
    );
  }

  /**
   * Broadcasts raw binary or buffer payload to all open sockets in the room, optionally excluding sender.
   */
  public broadcastToRoom(
    roomId: string,
    data: Buffer | string,
    exceptClient?: WebSocket,
  ): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    for (const client of clients) {
      if (client !== exceptClient && client.readyState === WebSocket.OPEN) {
        try {
          client.send(data);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Failed to broadcast to client ${client.data?.connectionId}: ${msg}`,
          );
        }
      }
    }
  }

  /**
   * Broadcasts a JSON-wrapped system control event (OpCode 0x03) to all room members.
   */
  public broadcastSystem(
    roomId: string,
    event: WsEvent | string,
    data?: any,
    exceptClient?: WebSocket,
  ): void {
    const payload = { event, ...(data !== undefined ? { data } : {}) };
    const controlBuffer = buildControlMessage(WsOpCode.System, payload);
    this.broadcastToRoom(roomId, controlBuffer, exceptClient);
  }

  /**
   * Sends a JSON-wrapped system control event (OpCode 0x03) directly to one user in a room.
   */
  public sendSystemToUser(
    roomId: string,
    userId: string,
    event: WsEvent | string,
    data?: any,
  ): void {
    const payload = { event, ...(data !== undefined ? { data } : {}) };
    const controlBuffer = buildControlMessage(WsOpCode.System, payload);
    this.sendToUser(roomId, userId, controlBuffer);
  }

  /**
   * Sends binary buffer directly to all active sockets belonging to a specific user in the room.
   */
  public sendToUser(roomId: string, userId: string, data: Buffer | string): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    for (const client of clients) {
      if (client.data?.userId === userId && client.readyState === WebSocket.OPEN) {
        try {
          client.send(data);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Failed sending to user ${userId}: ${msg}`);
        }
      }
    }
  }

  /**
   * Closes all active WebSocket connections for a specific user in a room.
   */
  public disconnectUserFromRoom(
    roomId: string,
    userId: string,
    code: number = WsCloseCode.Normal,
    reason: string = 'Removed from Jam',
  ): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    for (const client of Array.from(clients)) {
      if (client.data?.userId === userId) {
        try {
          if (client.readyState === WebSocket.OPEN) {
            client.close(code, reason);
          }
          client.terminate();
        } catch {
          // Ignore close errors
        }
        this.removeClient(roomId, client);
      }
    }
  }

  /**
   * Closes all active WebSocket connections in a room (e.g., when Host ends Jam).
   */
  public closeRoomSockets(
    roomId: string,
    code: number = WsCloseCode.Normal,
    reason: string = 'Jam ended',
  ): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    for (const client of Array.from(clients)) {
      try {
        if (client.readyState === WebSocket.OPEN) {
          client.close(code, reason);
        }
        client.terminate();
      } catch {
        // Ignore close errors
      }
      this.removeClient(roomId, client);
    }
  }

  /**
   * Broadcasts binary audio frame (OpCode 0x01) with strict backpressure checks:
   *  - If client.bufferedAmount > 2MB: terminates socket code 4008 (BufferOverflow).
   *  - If client.bufferedAmount > 512KB: marks synced = false, stops sending audio, emits room:resync_required.
   *  - Only sends to synced, non-resyncing listeners with readyState === OPEN.
   */
  public broadcastBinaryAudio(roomId: string, frame: Buffer): void {
    const clients = this.roomClients.get(roomId);
    if (!clients) return;

    for (const client of Array.from(clients)) {
      if (client.readyState !== WebSocket.OPEN) continue;

      if (client.bufferedAmount > this.maxBufferedAmountBytes) {
        this.maxBufferedAmountBytes = client.bufferedAmount;
      }

      // 1. Extreme backpressure overflow check (> 2MB)
      if (client.bufferedAmount > OVERFLOW_TERMINATION_THRESHOLD_BYTES) {
        this.overflowTerminations += 1;
        this.logger.error(
          `Client ${client.data?.connectionId} exceeded 2MB bufferedAmount (${client.bufferedAmount} bytes). Terminating code 4008.`,
        );
        client.close(WsCloseCode.BufferOverflow, 'Backpressure limit exceeded');
        client.terminate();
        this.removeClient(roomId, client);
        continue;
      }

      // 2. Standard backpressure check (> 512KB)
      if (client.bufferedAmount > BACKPRESSURE_THRESHOLD_BYTES) {
        if (client.data.synced) {
          this.backpressureThrottles += 1;
          this.logger.warn(
            `Client ${client.data?.connectionId} hit backpressure (${client.bufferedAmount} bytes). Marking unsynced and requiring resync.`,
          );
          client.data.synced = false;
          const resyncRequiredMsg = buildControlMessage(WsOpCode.System, {
            event: WsEvent.ResyncRequired,
            data: { reason: 'backpressure_exceeded' },
          });
          try {
            client.send(resyncRequiredMsg);
          } catch {
            // Socket may be closing
          }
        }
        // Zero silent drops: stop sending media fragments to bound memory
        continue;
      }

      // 3. Normal transmission to synced listeners
      if (client.data.synced && !client.data.isResyncing) {
        try {
          client.send(frame, { binary: true });
          this.audioFramesSent += 1;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Error sending audio frame to client ${client.data?.connectionId}: ${msg}`,
          );
        }
      }
    }
  }

  /**
   * Computes and broadcasts listener count for the room.
   */
  public broadcastListenerCount(roomId: string, count?: number): void {
    let activeListeners = 0;
    if (count !== undefined) {
      activeListeners = count;
    } else {
      const clients = this.roomClients.get(roomId);
      if (clients) {
        for (const c of clients) {
          if (
            c.readyState === WebSocket.OPEN &&
            c.data?.isAuthenticated &&
            (c.data as any).isListening !== false
          ) {
            activeListeners++;
          }
        }
      }
    }

    this.broadcastSystem(roomId, 'room:listener_count', { count: activeListeners });
  }

  /**
   * Checks backpressure state for a single client socket.
   * Returns true if client is healthy and can receive data, false if throttled/closed.
   */
  public checkBackpressure(client: AuthenticatedWsClient): boolean {
    if (client.bufferedAmount > this.maxBufferedAmountBytes) {
      this.maxBufferedAmountBytes = client.bufferedAmount;
    }

    if (client.bufferedAmount > OVERFLOW_TERMINATION_THRESHOLD_BYTES) {
      this.overflowTerminations += 1;
      client.close(WsCloseCode.BufferOverflow, 'Backpressure limit exceeded');
      client.terminate();
      if (client.data?.roomId) {
        this.removeClient(client.data.roomId, client);
      }
      return false;
    }

    if (client.bufferedAmount > BACKPRESSURE_THRESHOLD_BYTES) {
      if (client.data.synced) {
        this.backpressureThrottles += 1;
        client.data.synced = false;
        const msg = buildControlMessage(WsOpCode.System, {
          event: WsEvent.ResyncRequired,
          data: { reason: 'backpressure_exceeded' },
        });
        client.send(msg);
      }
      return false;
    }

    return true;
  }

  public recordExternalAudioSendMetrics(metrics: {
    sentDelta?: number;
    throttleDelta?: number;
    overflowDelta?: number;
    bufferedAmount?: number;
  }): void {
    if (metrics.sentDelta && metrics.sentDelta > 0) {
      this.audioFramesSent += metrics.sentDelta;
    }
    if (metrics.throttleDelta && metrics.throttleDelta > 0) {
      this.backpressureThrottles += metrics.throttleDelta;
    }
    if (metrics.overflowDelta && metrics.overflowDelta > 0) {
      this.overflowTerminations += metrics.overflowDelta;
    }
    if (
      typeof metrics.bufferedAmount === 'number' &&
      Number.isFinite(metrics.bufferedAmount) &&
      metrics.bufferedAmount > this.maxBufferedAmountBytes
    ) {
      this.maxBufferedAmountBytes = metrics.bufferedAmount;
    }
  }

  public getDiagnosticsSummary(): WsBroadcasterDiagnosticsSummary {
    let connectedClients = 0;
    for (const clients of this.roomClients.values()) {
      connectedClients += clients.size;
    }
    return {
      connectedRooms: this.roomClients.size,
      connectedClients,
      audioFramesSent: this.audioFramesSent,
      backpressureThrottles: this.backpressureThrottles,
      overflowTerminations: this.overflowTerminations,
      maxBufferedAmountBytes: this.maxBufferedAmountBytes,
    };
  }

  /**
   * Immediately closes and removes all active WebSocket connections for a given userId.
   * Used when an administrator suspends a user or revokes all active sessions.
   */
  public disconnectUser(
    userId: string,
    code: number = WsCloseCode.Unauthorized,
    reason = 'Session revoked or account suspended',
  ): number {
    let disconnected = 0;
    for (const [roomId, clients] of Array.from(this.roomClients.entries())) {
      for (const client of Array.from(clients)) {
        if (client.data?.userId === userId) {
          disconnected += 1;
          try {
            if (client.readyState === WebSocket.OPEN) {
              client.close(code, reason);
            }
            client.terminate();
          } catch {
            // ignore close/terminate errors
          }
          this.removeClient(roomId, client);
        }
      }
    }
    if (disconnected > 0) {
      this.logger.warn(`Disconnected ${disconnected} active WS connection(s) for user ${userId}: ${reason}`);
    }
    return disconnected;
  }
}
