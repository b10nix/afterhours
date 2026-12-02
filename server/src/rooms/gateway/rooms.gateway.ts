import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server as HttpServer } from 'http';
import * as net from 'net';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import * as crypto from 'crypto';
import { AudioService } from '../../audio/audio.service';
import { HostWatchdogService } from '../services/host-watchdog.service';
import { RoomsPlaybackService } from '../services/rooms-playback.service';
import { RoomsService } from '../services/rooms.service';
import { RoomPresenceService } from './room-presence.service';
import { WsBroadcasterService } from './ws-broadcaster.service';
import { WsMessageRouterService } from './ws-message-router.service';
import {
  AuthenticatedWsClient,
  PROTOCOL_VERSION,
  WsClientData,
  WsCloseCode,
  WsEvent,
  WsOpCode,
} from './ws-types';

export const MAX_UNAUTH_PER_IP = 5;
export const AUTH_TIMEOUT_MS = 5000;
export const HEARTBEAT_TIMEOUT_MS = 60000;
export const HEARTBEAT_SWEEP_INTERVAL_MS = 15000;
export const MAX_UNAUTH_FRAME_BYTES = 4100;
export const MIN_UNAUTH_FRAME_BYTES = 4;

/**
 * Normalizes IPv4 and IPv6 strings, stripping IPv4-mapped IPv6 prefixes.
 */
export function normalizeIp(ip: string): string {
  let cleaned = ip.trim();
  if (cleaned.startsWith('::ffff:')) {
    cleaned = cleaned.substring(7);
  }
  return cleaned;
}

/**
 * Converts an IPv4 dotted string into a 32-bit unsigned integer.
 */
export function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (
    ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
  );
}

/**
 * Evaluates whether an IP address belongs to a CIDR range.
 */
export function isIpInCidr(ip: string, cidr: string): boolean {
  const normIp = normalizeIp(ip);
  const [range, prefixStr] = cidr.split('/');
  const normRange = normalizeIp(range);

  const ipFamily = net.isIP(normIp);
  const rangeFamily = net.isIP(normRange);

  if (ipFamily === 0 || rangeFamily === 0 || ipFamily !== rangeFamily) {
    return false;
  }

  if (ipFamily === 4) {
    const prefix = prefixStr !== undefined ? parseInt(prefixStr, 10) : 32;
    if (isNaN(prefix) || prefix < 0 || prefix > 32) return false;
    const mask = prefix === 0 ? 0 : (~((1 << (32 - prefix)) - 1)) >>> 0;
    const ipNum = ipv4ToInt(normIp);
    const rangeNum = ipv4ToInt(normRange);
    return (ipNum & mask) === (rangeNum & mask);
  }

  if (ipFamily === 6) {
    if (!prefixStr || prefixStr === '128') {
      return normIp === normRange || (normIp === '::1' && normRange === '::1');
    }
    return normIp === normRange;
  }

  return false;
}

/**
 * RoomsGateway
 *
 * Attaches a WebSocketServer({ noServer: true }) to Fastify HTTP server at /ws.
 * Resolves client IP via trusted proxy CIDRs (172.19.0.0/16, 127.0.0.1, ::1).
 * Limits unauthenticated connections to 5 per IP.
 * Enforces 5s authentication timeout and 4KB payload limit for unauthenticated sockets.
 * Serializes presence and watchdog transitions (disconnect/reconnect) via RoomPresenceService.
 * Executes 60s heartbeat sweeps terminating silent sockets (code 4003).
 */
@Injectable()
export class RoomsGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RoomsGateway.name);

  private wss?: WebSocketServer;
  private heartbeatInterval?: NodeJS.Timeout;

  // Track unauthenticated sockets per resolved IP
  private readonly unauthSocketsByIp = new Map<string, Set<WebSocket>>();

  // Trusted proxy CIDR list
  private trustedCidrs: string[] = ['172.19.0.0/16', '127.0.0.1/32', '::1/128'];

  constructor(
    private readonly presenceService: RoomPresenceService,
    private readonly broadcaster: WsBroadcasterService,
    private readonly messageRouter: WsMessageRouterService,
    @Inject(forwardRef(() => RoomsService))
    @Optional()
    private readonly roomsService?: RoomsService,
    @Inject(forwardRef(() => HostWatchdogService))
    @Optional()
    private readonly watchdogService?: HostWatchdogService,
    @Optional() private readonly audioService?: AudioService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly httpAdapterHost?: HttpAdapterHost,
    @Inject(forwardRef(() => RoomsPlaybackService))
    @Optional()
    private readonly roomsPlaybackService?: RoomsPlaybackService,
  ) {
    const configProxyCidr = this.configService?.get<string>('TRUSTED_PROXY_CIDR');
    if (configProxyCidr) {
      const extraCidrs = configProxyCidr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      this.trustedCidrs = Array.from(new Set([...this.trustedCidrs, ...extraCidrs]));
    }
  }

  public onApplicationBootstrap(): void {
    // Connect RoomPresenceService as active presence provider for HostWatchdogService
    if (this.watchdogService) {
      this.watchdogService.setPresenceProvider(this.presenceService);
    }

    if (this.httpAdapterHost?.httpAdapter) {
      const httpServer = this.httpAdapterHost.httpAdapter.getHttpServer();
      if (httpServer) {
        this.attachToServer(httpServer);
      }
    }
  }

  public onModuleDestroy(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }

    if (this.wss) {
      this.wss.close();
      this.wss = undefined;
    }
  }

  private isAttached = false;

  /**
   * Returns current WebSocketServer instance if attached.
   */
  public getWss(): WebSocketServer | undefined {
    return this.wss;
  }

  /**
   * Attaches WebSocket server to the given HTTP server instance.
   */
  public attachToServer(httpServer: HttpServer): void {
    if (this.isAttached) {
      return;
    }
    this.isAttached = true;
    this.wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const pathname = req.url?.split('?')[0];
      if (pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const clientIp = this.getClientIp(req);

      // Check unauthenticated connection limit per IP
      const unauthSet = this.unauthSocketsByIp.get(clientIp);
      if (unauthSet && unauthSet.size >= MAX_UNAUTH_PER_IP) {
        this.logger.warn(
          `Rejecting upgrade from ${clientIp}: exceeded ${MAX_UNAUTH_PER_IP} unauthenticated sockets limit`,
        );
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (client) => {
        void this.handleConnection(client as AuthenticatedWsClient, req, clientIp);
      });
    });

    this.heartbeatInterval = setInterval(
      () => this.sweepHeartbeats(),
      HEARTBEAT_SWEEP_INTERVAL_MS,
    );

    this.logger.log('RoomsGateway WebSocketServer successfully attached at /ws');
  }

  /**
   * Resolves client IP according to M3_ARCHITECTURE_CONTRACTS.md § 2.1:
   *  1. Immediate peer IP = req.socket.remoteAddress
   *  2. If peer IP in TRUSTED_PROXY_CIDR:
   *     - Read X-Real-IP if valid
   *     - Otherwise rightmost non-proxy IP from X-Forwarded-For
   *  3. If peer IP outside TRUSTED_PROXY_CIDR:
   *     - Discard all X-Real-IP and X-Forwarded-* headers, return peer IP directly.
   */
  public getClientIp(req: IncomingMessage): string {
    const rawPeerIp = req.socket?.remoteAddress || '127.0.0.1';
    const peerIp = normalizeIp(rawPeerIp);

    const isTrusted = this.isTrustedProxy(peerIp);
    if (!isTrusted) {
      return peerIp;
    }

    // Inspect X-Real-IP header
    const xRealIp = req.headers['x-real-ip'];
    if (typeof xRealIp === 'string') {
      const normRealIp = normalizeIp(xRealIp);
      if (net.isIP(normRealIp)) {
        return normRealIp;
      }
    }

    // Inspect X-Forwarded-For header (rightmost non-proxy IP)
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (typeof xForwardedFor === 'string' && xForwardedFor.trim()) {
      const ips = xForwardedFor
        .split(',')
        .map((s) => normalizeIp(s.trim()))
        .filter((s) => net.isIP(s));

      for (let i = ips.length - 1; i >= 0; i--) {
        const candidate = ips[i];
        if (!this.isTrustedProxy(candidate)) {
          return candidate;
        }
      }

      if (ips.length > 0) {
        return ips[0];
      }
    }

    return peerIp;
  }

  /**
   * Evaluates whether an IP address belongs to any configured trusted proxy CIDR.
   */
  public isTrustedProxy(ip: string): boolean {
    return this.trustedCidrs.some((cidr) => isIpInCidr(ip, cidr));
  }

  /**
   * Handles newly established WebSocket connection.
   */
  public async handleConnection(
    client: AuthenticatedWsClient,
    req: IncomingMessage,
    resolvedIp?: string,
  ): Promise<void> {
    const clientIp = resolvedIp || this.getClientIp(req);

    // Limit unauthenticated connections (5 per IP)
    let unauthSet = this.unauthSocketsByIp.get(clientIp);
    if (!unauthSet) {
      unauthSet = new Set();
      this.unauthSocketsByIp.set(clientIp, unauthSet);
    }

    if (unauthSet.size >= MAX_UNAUTH_PER_IP) {
      this.logger.warn(
        `Terminating connection from ${clientIp}: reached max ${MAX_UNAUTH_PER_IP} unauthenticated connections`,
      );
      client.close(
        WsCloseCode.Unauthorized,
        'Too many unauthenticated connections',
      );
      client.terminate();
      return;
    }
    unauthSet.add(client);

    // Initialize client data
    const connectionId = crypto.randomUUID();
    client.data = {
      connectionId,
      isAuthenticated: false,
      synced: false,
      isResyncing: false,
      lastHeartbeat: Date.now(),
      clientIp,
    };

    // 5-second authentication timeout
    const authTimeout = setTimeout(() => {
      if (!client.data.isAuthenticated) {
        this.logger.warn(
          `Auth timeout (5s) expired for connection ${connectionId} from ${clientIp}`,
        );
        this.cleanupUnauthenticated(client);
        client.close(WsCloseCode.Unauthorized, 'Authentication timeout');
        client.terminate();
      }
    }, AUTH_TIMEOUT_MS);
    (client as any).authTimeout = authTimeout;

    // Handle incoming messages
    client.on('message', async (data: Buffer | string | ArrayBuffer) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as any);

      if (!client.data.isAuthenticated) {
        // Unauthenticated payload limits
        if (buf.length > MAX_UNAUTH_FRAME_BYTES) {
          this.logger.warn(
            `Message too big (${buf.length} bytes) from unauthenticated connection ${connectionId}`,
          );
          this.cleanupUnauthenticated(client);
          client.close(WsCloseCode.MessageTooBig, 'Message too big');
          client.terminate();
          return;
        }

        if (buf.length < MIN_UNAUTH_FRAME_BYTES) {
          this.logger.warn(
            `Protocol error (< 4 bytes) from unauthenticated connection ${connectionId}`,
          );
          this.cleanupUnauthenticated(client);
          client.close(WsCloseCode.ProtocolError, 'Protocol error');
          client.terminate();
          return;
        }

        if (buf[0] !== PROTOCOL_VERSION || buf[1] !== WsOpCode.AuthHandshake) {
          this.logger.warn(
            `Unauthorized message before handshake from connection ${connectionId}`,
          );
          this.cleanupUnauthenticated(client);
          client.close(WsCloseCode.Unauthorized, 'Unauthorized');
          client.terminate();
          return;
        }

        await this.messageRouter.handleAuthHandshake(client, buf);
        if (client.data.isAuthenticated) {
          this.cleanupUnauthenticated(client);
        }
        return;
      }

      // Authenticated message routing
      await this.messageRouter.routeMessage(client, buf);
    });

    // Handle socket disconnect
    client.on('close', async () => {
      this.cleanupUnauthenticated(client);

      if (
        client.data.isAuthenticated &&
        client.data.roomId &&
        client.data.userId
      ) {
        await this.handleClientDisconnect(client);
      }
    });

    client.on('error', (err: Error) => {
      this.logger.warn(
        `Socket error on connection ${connectionId}: ${err.message}`,
      );
    });
  }

  /**
   * Cleans up unauthenticated tracking and timers for a socket.
   */
  private cleanupUnauthenticated(client: AuthenticatedWsClient): void {
    if ((client as any).authTimeout) {
      clearTimeout((client as any).authTimeout);
      (client as any).authTimeout = undefined;
    }

    const ip = client.data?.clientIp;
    if (ip) {
      const unauthSet = this.unauthSocketsByIp.get(ip);
      if (unauthSet) {
        unauthSet.delete(client);
        if (unauthSet.size === 0) {
          this.unauthSocketsByIp.delete(ip);
        }
      }
    }
  }

  /**
   * Handles authenticated client disconnect:
   *  1. Removes audio listener callback
   *  2. Removes from broadcaster room set
   *  3. Serializes presence removal & host watchdog notification via per-room lock queue
   */
  private async handleClientDisconnect(
    client: AuthenticatedWsClient,
  ): Promise<void> {
    const { roomId, userId, connectionId } = client.data;
    if (!roomId || !userId) return;

    // 1. Remove audio listener
    if (this.audioService) {
      this.audioService.removeListener(roomId, connectionId);
    }

    // 2. Remove from broadcaster
    this.broadcaster.removeClient(roomId, client);

    // Personal sessions have no collaborative presence or room host lifecycle
    if (client.data.isPersonal) {
      return;
    }

    // 3. Serialized execution of presence removal and watchdog triggers
    await this.presenceService.runWithRoomLock(roomId, async () => {
      const isCompletelyGone = this.presenceService.removeConnection(
        roomId,
        userId,
        connectionId,
        client,
      );

      if (isCompletelyGone) {
        this.broadcaster.broadcastSystem(roomId, WsEvent.UserLeft, { userId });
        this.broadcaster.broadcastListenerCount(roomId);

        if (this.roomsPlaybackService?.handleParticipantDisconnected) {
          await this.roomsPlaybackService
            .handleParticipantDisconnected(roomId, userId)
            .catch(() => {});
        }

        // Check if disconnected user is the active host
        if (this.roomsService && this.watchdogService) {
          try {
            const room = await this.roomsService.getRoomById(roomId);
            if (room && room.hostId === userId) {
              await this.watchdogService.onHostDisconnected(roomId, userId);
              this.broadcaster.broadcastSystem(
                roomId,
                WsEvent.HostDisconnected,
                { userId },
              );
            }
          } catch (err: unknown) {
            this.logger.error(
              `Error handling host disconnect for room ${roomId}: ${err}`,
            );
          }
        }
      }
    });
  }

  /**
   * Sweeps active connections every 15s and terminates silent sockets (> 60s inactivity) code 4003.
   */
  public sweepHeartbeats(): void {
    const now = Date.now();
    for (const [, clients] of this.broadcaster.getRoomClients()) {
      for (const client of Array.from(clients)) {
        if (client.data?.isAuthenticated) {
          const elapsed = now - client.data.lastHeartbeat;
          if (elapsed > HEARTBEAT_TIMEOUT_MS) {
            this.logger.warn(
              `Socket ${client.data.connectionId} (user: ${client.data.userId}) timed out after ${elapsed}ms without heartbeat. Terminating code 4003.`,
            );
            client.close(WsCloseCode.HeartbeatTimeout, 'Heartbeat timeout');
            client.terminate();
          }
        }
      }
    }
  }
}
