/**
 * Live Room Presence & Concurrency Coordination Interface
 * Milestone 3 — Rooms Gateway & Host Watchdog Synchronization
 */

export interface ConnectedClientInfo {
  userId: string;
  roomId: string;
  connectionId: string;
  connectedAt: number;
}

export interface IRoomPresenceProvider {
  /** Returns array of distinct user IDs with at least one active, authenticated socket in the room */
  getConnectedUserIds(roomId: string): string[];

  /** Returns true if the user has an active, authenticated socket in the room */
  isUserConnected(roomId: string, userId: string): boolean;

  /** Returns total count of authenticated users in the room */
  getConnectedUserCount(roomId: string): number;

  /** Registers a live authenticated connection */
  registerConnection(roomId: string, userId: string, connectionId: string): void;

  /** Removes a connection; returns true if user has 0 remaining active connections in room */
  removeConnection(roomId: string, userId: string, connectionId: string): boolean;

  /**
   * Executes an asynchronous task serialized per-room.
   * Guarantees that disconnects, handovers, and reconnects for a given room are processed sequentially.
   */
  runWithRoomLock<T>(roomId: string, task: () => Promise<T>): Promise<T>;
}
