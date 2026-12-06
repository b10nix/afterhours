/**
 * High-Level Room WebSocket Session Controller
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import { apiClient } from '../api/client';
import { audioEngine } from '../audio';
import {
  ChatMessagePayload,
  DecodedAudioFrame,
  IAudioFrameConsumer,
  ReactionPayload,
  WsCloseCode,
  WsEvent,
  WsTicketDto,
} from '../types';
import { parseIncomingFrame } from './frame-decoder';
import {
  encodeAuthHandshake,
  encodeChatMessage,
  encodeHeartbeat,
  encodeListenerStatus,
  encodePingMeasure,
  encodeReaction,
  encodeResync,
  encodeStreamReady,
} from './frame-encoder';
import { WsClient, WsConnectionStatus } from './ws-client';
import { useRoomStore } from '../stores/room.store';
import { playbackDiagnostics } from '../audio/playback-diagnostics';

export type SystemEventHandler = (event: WsEvent | string, data: any) => void;
export type ChatEventHandler = (msg: ChatMessagePayload) => void;
export type ReactionEventHandler = (reaction: ReactionPayload) => void;
export type ListenerCountHandler = (count: number) => void;

export class RoomSocket {
  private client: WsClient;
  private currentRoomId: string | null = null;
  private isPersonalSession = false;
  private audioConsumer: IAudioFrameConsumer | null = audioEngine;
  private isListening = true;

  // Event listener sets
  private systemEventListeners: Set<SystemEventHandler> = new Set();
  private chatEventListeners: Set<ChatEventHandler> = new Set();
  private reactionEventListeners: Set<ReactionEventHandler> = new Set();
  private listenerCountListeners: Set<ListenerCountHandler> = new Set();
  private statusListeners: Set<(status: WsConnectionStatus) => void> = new Set();
  private pingBurstTimer: ReturnType<typeof setTimeout> | null = null;
  private pingIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private pingSeq = 0;
  private pingSamples: Array<{ offsetMs: number; rttMs: number }> = [];
  private clockOffsetMs = 0;
  private rttMs = 0;
  private clockSyncListeners: Set<
    (info: { clockOffsetMs: number; rttMs: number; sampleCount: number }) => void
  > = new Set();
  private lastVisibilityReconnectMs = 0;

  constructor() {
    this.client = new WsClient({
      heartbeatIntervalMs: 10000,
      initialReconnectDelayMs: 1000,
      maxReconnectDelayMs: 10000,
    });

    this.setupSocketHooks();
    if (typeof (audioEngine as unknown as { setResyncNeededHandler?: Function }).setResyncNeededHandler === 'function') {
      audioEngine.setResyncNeededHandler(() => {
        if (this.currentRoomId && this.client.isConnected()) {
          this.requestResync();
        }
      });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        if (this.currentRoomId && this.client.getStatus() === 'reconnecting') {
          this.client.reconnectNow();
        }
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !this.currentRoomId) return;
        const now = Date.now();
        if (now - this.lastVisibilityReconnectMs < 1000) return;
        if (!this.client.isConnected()) {
          this.lastVisibilityReconnectMs = now;
          this.client.reconnectNow();
        }
      });
    }
  }

  private setupSocketHooks(): void {
    // 30s heartbeat hook
    this.client.setHeartbeatHook(() => encodeHeartbeat());

    // Connection open: request in-band auth handshake
    this.client.setOpenHook(async () => {
      if (!this.currentRoomId) return;
      await this.sendInBandAuthHandshake();
    });

    // Binary message processor
    this.client.onMessage((arrayBuffer) => {
      this.handleIncomingBinary(arrayBuffer);
    });

    // Status changes
    this.client.onStatusChange((status) => {
      playbackDiagnostics.recordWsStatus(status);
      if (status !== 'connected') {
        try {
          useRoomStore.getState().setWsAuthJoined(false);
        } catch {
          // Ignore if store unavailable in isolated tests
        }
      }
      for (const listener of this.statusListeners) {
        try {
          listener(status);
        } catch (e) {
          console.error('[RoomSocket] Status listener error:', e);
        }
      }
    });

    // Close handler: handle unauthorized or clean closure
    this.client.onClose((code, reason) => {
      if (code === WsCloseCode.Unauthorized) {
        console.warn('[RoomSocket] Auth ticket expired or rejected (4001):', reason);
      }
    });
  }

  /**
   * Fetch single-use ticket and dispatch AuthHandshake (OpCode 0x00)
   */
  private async sendInBandAuthHandshake(): Promise<void> {
    if (!this.currentRoomId) return;

    try {
      // 1. Request fresh single-use ticket
      const ticketRes = await apiClient.post<WsTicketDto>('/auth/ws-ticket');
      if (!ticketRes || !ticketRes.ticket) {
        throw new Error('Failed to obtain single-use WS ticket');
      }

      // 2. Transmit OpCode 0x00 AuthHandshake frame
      const handshake = encodeAuthHandshake(ticketRes.ticket, this.currentRoomId, this.isPersonalSession);
      this.client.send(handshake);
    } catch (err) {
      console.error('[RoomSocket] In-band auth handshake failed:', err);
      // Avoid waiting 5s for server auth timeout when ticket request fails transiently
      setTimeout(() => {
        if (this.currentRoomId && !this.client.isConnected()) {
          this.client.reconnectNow();
        }
      }, 800);
    }
  }

  /**
   * Process raw incoming binary frame
   */
  private handleIncomingBinary(buffer: ArrayBuffer): void {
    const parsed = parseIncomingFrame(buffer);
    if (!parsed) return;

    if (parsed.type === 'audio') {
      this.handleAudioFrame(parsed.frame);
      return;
    }

    if (parsed.type === 'control') {
      const { opCode, payload } = parsed.envelope;

      switch (opCode) {
        case 0x02: // Chat
          this.handleChatPayload(payload);
          break;

        case 0x03: // System Event
          this.handleSystemEvent(payload);
          break;

        case 0x06: // ListenerStatus
          if (payload && typeof (payload as any).listening === 'boolean') {
            this.isListening = (payload as any).listening;
          }
          break;

        case 0x07: // Reaction
          this.handleReactionPayload(payload);
          break;

        case 0x08: // PingMeasure
          this.handlePingMeasurePayload(payload);
          break;

        case 0x09: // ResyncWait
          console.info('[RoomSocket] Server signaled ResyncWait:', payload);
          break;

        default:
          break;
      }
    }
  }

  private handleAudioFrame(frame: DecodedAudioFrame): void {
    if (!this.audioConsumer) return;
    this.audioConsumer.pushAudioFrame(frame);
  }

  private handleChatPayload(payload: any): void {
    const chatMsg: ChatMessagePayload = {
      message: payload?.message || payload?.text || '',
      senderId: payload?.userId || payload?.senderId,
      senderName: payload?.username || payload?.senderName,
      timestamp: payload?.timestamp || new Date().toISOString(),
    };

    for (const listener of this.chatEventListeners) {
      try {
        listener(chatMsg);
      } catch (e) {
        console.error('[RoomSocket] Chat listener error:', e);
      }
    }
  }

  private handleSystemEvent(payload: any): void {
    const eventName = payload?.event;
    const eventData = payload?.data;

    if (eventName === WsEvent.RoomJoined) {
      if (!eventData?.isPersonal && (!eventData?.roomId || eventData.roomId === this.currentRoomId)) {
        try {
          useRoomStore.getState().setWsAuthJoined(true);
        } catch {
          // Ignore if store unavailable in isolated tests
        }
      }
      this.startClockSync();
    }

    // Automatic resync on backpressure or server requirement
    if (eventName === WsEvent.ResyncRequired) {
      console.warn('[RoomSocket] Resync required by server:', eventData);
      this.requestResync();
    }

    // Listener count update
    if (eventName === 'room:listener_count' && typeof eventData?.count === 'number') {
      for (const listener of this.listenerCountListeners) {
        try {
          listener(eventData.count);
        } catch (e) {
          console.error('[RoomSocket] Listener count handler error:', e);
        }
      }
    }

    // Broadcast system event to all subscribers
    for (const listener of this.systemEventListeners) {
      try {
        listener(eventName, eventData);
      } catch (e) {
        console.error('[RoomSocket] System event listener error:', e);
      }
    }
  }

  private handleReactionPayload(payload: any): void {
    const reaction: ReactionPayload = {
      emoji: payload?.emoji || '',
      senderId: payload?.userId || payload?.senderId,
    };

    for (const listener of this.reactionEventListeners) {
      try {
        listener(reaction);
      } catch (e) {
        console.error('[RoomSocket] Reaction listener error:', e);
      }
    }
  }

  /**
   * Connect to room with clean WebSocket URL (no credentials in query string)
   */
  public async joinRoom(
    roomId: string,
    options?: { autoPlay?: boolean; preserveTransition?: boolean },
  ): Promise<void> {
    const status = this.client.getStatus();
    if (
      this.currentRoomId === roomId &&
      !this.isPersonalSession &&
      (this.client.isConnected() || status === 'connecting' || status === 'reconnecting')
    ) {
      return;
    }

    this.leaveRoom();
    if (!options?.preserveTransition) {
      audioEngine.resetSession(options?.autoPlay ?? false);
    }
    this.currentRoomId = roomId;
    this.isPersonalSession = false;

    const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
    const wsUrl = `${protocol}//${host}/ws`;

    this.client.connect(wsUrl);
  }

  /**
   * Connect to private personal listening stream
   */
  public async joinPersonalSession(
    sessionId: string,
    options?: { autoPlay?: boolean },
  ): Promise<void> {
    const status = this.client.getStatus();
    if (
      this.currentRoomId === sessionId &&
      this.isPersonalSession &&
      (this.client.isConnected() || status === 'connecting' || status === 'reconnecting')
    ) {
      return;
    }

    this.leaveRoom();
    audioEngine.resetSession(options?.autoPlay ?? true);
    this.currentRoomId = sessionId;
    this.isPersonalSession = true;

    const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
    const wsUrl = `${protocol}//${host}/ws`;

    this.client.connect(wsUrl);
  }

  /**
   * Leave room or personal session and clean up connection
   */
  public leaveRoom(): void {
    this.stopClockSync();
    this.currentRoomId = null;
    this.isPersonalSession = false;
    try {
      useRoomStore.getState().setWsAuthJoined(false);
    } catch {
      // Ignore in isolated tests
    }
    this.client.close(WsCloseCode.Normal, 'Left session');
  }

  public sendPingProbe(): boolean {
    if (!this.client.isConnected()) return false;
    this.pingSeq += 1;
    return this.client.send(encodePingMeasure(Date.now(), this.pingSeq));
  }

  public startClockSync(): void {
    this.stopClockSync();
    this.pingSamples = [];
    let count = 0;
    const sendBurst = () => {
      if (!this.currentRoomId || !this.client.isConnected()) return;
      this.sendPingProbe();
      count += 1;
      if (count < 5) {
        this.pingBurstTimer = setTimeout(sendBurst, 300);
      }
    };
    sendBurst();
    this.pingIntervalTimer = setInterval(() => {
      if (this.currentRoomId && this.client.isConnected()) {
        this.sendPingProbe();
      }
    }, 15000);
  }

  public stopClockSync(): void {
    if (this.pingBurstTimer) {
      clearTimeout(this.pingBurstTimer);
      this.pingBurstTimer = null;
    }
    if (this.pingIntervalTimer) {
      clearInterval(this.pingIntervalTimer);
      this.pingIntervalTimer = null;
    }
  }

  private handlePingMeasurePayload(payload: any): void {
    const receivedAt = Date.now();
    const sentAt =
      typeof payload?.clientSentAt === 'number'
        ? payload.clientSentAt
        : typeof payload?.timestamp === 'number'
          ? payload.timestamp
          : undefined;
    const serverTs =
      typeof payload?.serverTimestampMs === 'number'
        ? payload.serverTimestampMs
        : undefined;

    if (sentAt === undefined || serverTs === undefined) {
      return;
    }

    const rttMs = Math.max(0, receivedAt - sentAt);
    const offsetMs = serverTs - (sentAt + rttMs / 2);

    this.pingSamples.push({ offsetMs, rttMs });
    if (this.pingSamples.length > 11) {
      this.pingSamples.shift();
    }

    // Use lowest-RTT half and median offset to resist jitter spikes
    const byRtt = [...this.pingSamples].sort((a, b) => a.rttMs - b.rttMs);
    const bestHalf = byRtt.slice(0, Math.max(1, Math.ceil(byRtt.length / 2)));
    const sortedOffsets = bestHalf.map((s) => s.offsetMs).sort((a, b) => a - b);
    const mid = Math.floor(sortedOffsets.length / 2);
    const medianOffset =
      sortedOffsets.length % 2 === 0
        ? Math.round((sortedOffsets[mid - 1] + sortedOffsets[mid]) / 2)
        : Math.round(sortedOffsets[mid]);

    this.clockOffsetMs = medianOffset;
    this.rttMs = Math.round(bestHalf[0].rttMs);

    try {
      useRoomStore.getState().setClockSync(this.clockOffsetMs, this.rttMs);
    } catch {
      // Ignore if store unavailable in isolated unit tests
    }

    const info = this.getClockSync();
    for (const listener of this.clockSyncListeners) {
      try {
        listener(info);
      } catch {
        // Ignore listener errors
      }
    }
  }

  public getClockSync(): { clockOffsetMs: number; rttMs: number; sampleCount: number } {
    return {
      clockOffsetMs: this.clockOffsetMs,
      rttMs: this.rttMs,
      sampleCount: this.pingSamples.length,
    };
  }

  public getServerNowMs(): number {
    return Date.now() + this.clockOffsetMs;
  }

  public onClockSync(
    handler: (info: { clockOffsetMs: number; rttMs: number; sampleCount: number }) => void,
  ): () => void {
    this.clockSyncListeners.add(handler);
    return () => this.clockSyncListeners.delete(handler);
  }

  /**
   * Register Worker 2 Audio Frame Consumer
   */
  public setAudioConsumer(consumer: IAudioFrameConsumer | null): void {
    this.audioConsumer = consumer;
  }

  /**
   * Send live chat message
   */
  public sendChat(message: string): boolean {
    const trimmed = message.trim();
    if (!trimmed) return false;
    return this.client.send(encodeChatMessage(trimmed));
  }

  /**
   * Broadcast emoji reaction
   */
  public sendReaction(emoji: string): boolean {
    return this.client.send(encodeReaction(emoji));
  }

  /**
   * Toggle or set stream listening status (for mute/unmute)
   */
  public setListening(listening: boolean): boolean {
    this.isListening = listening;
    return this.client.send(encodeListenerStatus(listening));
  }

  /**
   * Request resync when buffer gap or discontinuity occurs
   */
  public requestResync(): boolean {
    return this.client.send(encodeResync());
  }

  /**
   * Report client MSE audio preparation readiness for a Jam transition generation.
   */
  public sendStreamReady(
    roomId: string,
    transitionId: string,
    generation: number,
  ): boolean {
    if (!this.client.isConnected() || this.isPersonalSession || this.currentRoomId !== roomId) {
      return false;
    }
    return this.client.send(encodeStreamReady(roomId, transitionId, generation));
  }

  public getCurrentRttMs(): number {
    return this.rttMs;
  }

  public getStatus(): WsConnectionStatus {
    return this.client.getStatus();
  }

  public isConnected(): boolean {
    return this.client.isConnected();
  }

  public getIsListening(): boolean {
    return this.isListening;
  }

  public getRoomId(): string | null {
    return this.currentRoomId;
  }

  public getCurrentRoomId(): string | null {
    return this.currentRoomId;
  }

  public isPersonal(): boolean {
    return this.isPersonalSession;
  }

  // Event subscription helpers
  public onSystemEvent(handler: SystemEventHandler): () => void {
    this.systemEventListeners.add(handler);
    return () => this.systemEventListeners.delete(handler);
  }

  public onChat(handler: ChatEventHandler): () => void {
    this.chatEventListeners.add(handler);
    return () => this.chatEventListeners.delete(handler);
  }

  public onReaction(handler: ReactionEventHandler): () => void {
    this.reactionEventListeners.add(handler);
    return () => this.reactionEventListeners.delete(handler);
  }

  public onListenerCount(handler: ListenerCountHandler): () => void {
    this.listenerCountListeners.add(handler);
    return () => this.listenerCountListeners.delete(handler);
  }

  public onStatusChange(handler: (status: WsConnectionStatus) => void): () => void {
    this.statusListeners.add(handler);
    return () => this.statusListeners.delete(handler);
  }
}

export const roomSocket = new RoomSocket();
