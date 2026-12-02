import { Injectable, Logger } from '@nestjs/common';
import type { WebSocket } from 'ws';
import { IRoomPresenceProvider } from '../interfaces/room-presence.interface';

/**
 * RoomPresenceService
 *
 * Implements IRoomPresenceProvider for Milestone 3.
 * Tracks live connected WebSocket instances per room and per user:
 *   roomId -> userId -> Set<WebSocket>
 *
 * Provides concurrency-safe per-room lock queues (runWithRoomLock)
 * to serialize disconnects, reconnects, and host handovers sequentially.
 */
@Injectable()
export class RoomPresenceService implements IRoomPresenceProvider {
  private readonly logger = new Logger(RoomPresenceService.name);

  // roomId -> userId -> Set<WebSocket>
  private readonly connections = new Map<string, Map<string, Set<WebSocket>>>();

  // roomId -> userId -> Set<connectionId> (fallback / identifier tracking)
  private readonly connectionIds = new Map<string, Map<string, Set<string>>>();

  // roomId -> active lock Promise chain
  private readonly roomLocks = new Map<string, Promise<unknown>>();

  /**
   * Returns array of distinct user IDs with at least one active, authenticated socket in the room.
   */
  public getConnectedUserIds(roomId: string): string[] {
    const userIds = new Set<string>();

    const socketUsers = this.connections.get(roomId);
    if (socketUsers) {
      for (const [userId, sockets] of socketUsers.entries()) {
        if (sockets.size > 0) {
          userIds.add(userId);
        }
      }
    }

    const idUsers = this.connectionIds.get(roomId);
    if (idUsers) {
      for (const [userId, ids] of idUsers.entries()) {
        if (ids.size > 0) {
          userIds.add(userId);
        }
      }
    }

    return Array.from(userIds);
  }

  /**
   * Returns true if the user has an active, authenticated socket in the room.
   */
  public isUserConnected(roomId: string, userId: string): boolean {
    const sockets = this.connections.get(roomId)?.get(userId);
    if (sockets && sockets.size > 0) {
      return true;
    }
    const ids = this.connectionIds.get(roomId)?.get(userId);
    return !!ids && ids.size > 0;
  }

  /**
   * Returns total count of distinct authenticated users in the room.
   */
  public getConnectedUserCount(roomId: string): number {
    return this.getConnectedUserIds(roomId).length;
  }

  /**
   * Registers a live authenticated connection.
   */
  public registerConnection(
    roomId: string,
    userId: string,
    connectionId: string,
    socket?: WebSocket,
  ): void {
    // 1. Track connection IDs
    let idRoomMap = this.connectionIds.get(roomId);
    if (!idRoomMap) {
      idRoomMap = new Map();
      this.connectionIds.set(roomId, idRoomMap);
    }
    let userIds = idRoomMap.get(userId);
    if (!userIds) {
      userIds = new Set();
      idRoomMap.set(userId, userIds);
    }
    userIds.add(connectionId);

    // 2. Track WebSockets if supplied
    if (socket) {
      let socketRoomMap = this.connections.get(roomId);
      if (!socketRoomMap) {
        socketRoomMap = new Map();
        this.connections.set(roomId, socketRoomMap);
      }
      let userSockets = socketRoomMap.get(userId);
      if (!userSockets) {
        userSockets = new Set();
        socketRoomMap.set(userId, userSockets);
      }
      userSockets.add(socket);
    }

    this.logger.debug(
      `Registered connection ${connectionId} for user ${userId} in room ${roomId}. Total active users: ${this.getConnectedUserCount(roomId)}`,
    );
  }

  /**
   * Removes a connection; returns true if user has 0 remaining active connections in room.
   */
  public removeConnection(
    roomId: string,
    userId: string,
    connectionId: string,
    socket?: WebSocket,
  ): boolean {
    // 1. Remove from connection IDs
    const idRoomMap = this.connectionIds.get(roomId);
    if (idRoomMap) {
      const userIds = idRoomMap.get(userId);
      if (userIds) {
        userIds.delete(connectionId);
        if (userIds.size === 0) {
          idRoomMap.delete(userId);
        }
      }
      if (idRoomMap.size === 0) {
        this.connectionIds.delete(roomId);
      }
    }

    // 2. Remove from socket set
    const socketRoomMap = this.connections.get(roomId);
    if (socketRoomMap) {
      const userSockets = socketRoomMap.get(userId);
      if (userSockets) {
        if (socket) {
          userSockets.delete(socket);
        } else {
          // Find matching socket by connectionId if available
          for (const s of userSockets) {
            if ((s as any).data?.connectionId === connectionId) {
              userSockets.delete(s);
              break;
            }
          }
        }
        if (userSockets.size === 0) {
          socketRoomMap.delete(userId);
        }
      }
      if (socketRoomMap.size === 0) {
        this.connections.delete(roomId);
      }
    }

    const stillConnected = this.isUserConnected(roomId, userId);
    this.logger.debug(
      `Removed connection ${connectionId} for user ${userId} in room ${roomId}. Still connected: ${stillConnected}`,
    );
    return !stillConnected;
  }

  /**
   * Executes an asynchronous task serialized per-room.
   * Guarantees that disconnects, handovers, and reconnects for a given room are processed sequentially.
   */
  public async runWithRoomLock<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const currentLock = this.roomLocks.get(roomId) ?? Promise.resolve();
    let releaseLock: () => void;
    const nextLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    this.roomLocks.set(roomId, nextLock);

    try {
      await currentLock.catch(() => {});
      return await task();
    } finally {
      releaseLock!();
      if (this.roomLocks.get(roomId) === nextLock) {
        this.roomLocks.delete(roomId);
      }
    }
  }

  /**
   * Returns all active WebSockets for a specific user in a room.
   */
  public getUserSockets(roomId: string, userId: string): Set<WebSocket> {
    return this.connections.get(roomId)?.get(userId) ?? new Set();
  }

  /**
   * Returns all active WebSockets across all users in a room.
   */
  public getAllSockets(roomId: string): Set<WebSocket> {
    const result = new Set<WebSocket>();
    const roomUsers = this.connections.get(roomId);
    if (roomUsers) {
      for (const sockets of roomUsers.values()) {
        for (const ws of sockets) {
          result.add(ws);
        }
      }
    }
    return result;
  }

  /**
   * Completely clears all state for a room.
   */
  public clearRoom(roomId: string): void {
    this.connections.delete(roomId);
    this.connectionIds.delete(roomId);
    this.roomLocks.delete(roomId);
  }
}
