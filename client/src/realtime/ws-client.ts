/**
 * Low-level WebSocket Client with Binary Support & Auto-Reconnect
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface WsClientOptions {
  heartbeatIntervalMs?: number;
  initialReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  maxReconnectAttempts?: number;
}

export type BinaryMessageHandler = (data: ArrayBuffer) => void;
export type StatusChangeHandler = (status: WsConnectionStatus) => void;
export type ErrorHandler = (error: Event) => void;
export type CloseHandler = (code: number, reason: string) => void;

export class WsClient {
  private socket: WebSocket | null = null;
  private url: string | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private isExplicitlyClosed = false;

  private readonly heartbeatIntervalMs: number;
  private readonly initialReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;

  private onBinaryMessageListeners: Set<BinaryMessageHandler> = new Set();
  private onStatusChangeListeners: Set<StatusChangeHandler> = new Set();
  private onErrorListeners: Set<ErrorHandler> = new Set();
  private onCloseListeners: Set<CloseHandler> = new Set();
  private onOpenHook: (() => void) | null = null;
  private onHeartbeatHook: (() => Uint8Array | null) | null = null;

  constructor(options: WsClientOptions = {}) {
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30000;
    this.initialReconnectDelayMs = options.initialReconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 10000;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? Infinity;
  }

  public getStatus(): WsConnectionStatus {
    return this.status;
  }

  public isConnected(): boolean {
    return this.status === 'connected' && this.socket?.readyState === WebSocket.OPEN;
  }

  public setOpenHook(hook: (() => void) | null): void {
    this.onOpenHook = hook;
  }

  public setHeartbeatHook(hook: (() => Uint8Array | null) | null): void {
    this.onHeartbeatHook = hook;
  }

  public onMessage(handler: BinaryMessageHandler): () => void {
    this.onBinaryMessageListeners.add(handler);
    return () => this.onBinaryMessageListeners.delete(handler);
  }

  public onStatusChange(handler: StatusChangeHandler): () => void {
    this.onStatusChangeListeners.add(handler);
    return () => this.onStatusChangeListeners.delete(handler);
  }

  public onError(handler: ErrorHandler): () => void {
    this.onErrorListeners.add(handler);
    return () => this.onErrorListeners.delete(handler);
  }

  public onClose(handler: CloseHandler): () => void {
    this.onCloseListeners.add(handler);
    return () => this.onCloseListeners.delete(handler);
  }

  private setStatus(newStatus: WsConnectionStatus): void {
    if (this.status !== newStatus) {
      this.status = newStatus;
      for (const listener of this.onStatusChangeListeners) {
        try {
          listener(newStatus);
        } catch (e) {
          console.error('[WsClient] Error in onStatusChange listener:', e);
        }
      }
    }
  }

  /**
   * Connect to WebSocket endpoint
   */
  public connect(url: string): void {
    this.url = url;
    this.isExplicitlyClosed = false;
    this.clearTimers();

    this.setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      this.socket = new WebSocket(url);
      this.socket.binaryType = 'arraybuffer';

      this.socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.setStatus('connected');
        this.startHeartbeat();

        if (this.onOpenHook) {
          try {
            this.onOpenHook();
          } catch (e) {
            console.error('[WsClient] Error in onOpenHook:', e);
          }
        }
      };

      this.socket.onmessage = (event: MessageEvent) => {
        if (event.data instanceof ArrayBuffer) {
          for (const listener of this.onBinaryMessageListeners) {
            try {
              listener(event.data);
            } catch (e) {
              console.error('[WsClient] Error in binary message listener:', e);
            }
          }
        }
      };

      this.socket.onerror = (event: Event) => {
        for (const listener of this.onErrorListeners) {
          try {
            listener(event);
          } catch (e) {
            console.error('[WsClient] Error in onError listener:', e);
          }
        }
      };

      this.socket.onclose = (event: CloseEvent) => {
        this.stopHeartbeat();
        const code = event.code;
        const reason = event.reason;

        for (const listener of this.onCloseListeners) {
          try {
            listener(code, reason);
          } catch (e) {
            console.error('[WsClient] Error in onClose listener:', e);
          }
        }

        if (this.isExplicitlyClosed) {
          this.setStatus('disconnected');
          return;
        }

        this.handleReconnect();
      };
    } catch (e) {
      console.error('[WsClient] Connection exception:', e);
      this.handleReconnect();
    }
  }

  /**
   * Transmits binary packet (Uint8Array or ArrayBuffer)
   */
  public send(data: Uint8Array | ArrayBuffer): boolean {
    if (!this.isConnected() || !this.socket) {
      return false;
    }

    try {
      this.socket.send(data);
      return true;
    } catch (e) {
      console.error('[WsClient] Send error:', e);
      return false;
    }
  }

  /**
   * Gracefully close connection
   */
  public close(code = 1000, reason = 'Normal Closure'): void {
    this.isExplicitlyClosed = true;
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.close(code, reason);
      } catch (e) {
        console.error('[WsClient] Close error:', e);
      }
      this.socket = null;
    }
    this.setStatus('disconnected');
  }

  /**
   * Forces a non-explicit socket drop so exponential backoff reconnect runs immediately
   * (e.g. when handshake ticket fetch fails transiently or network comes back online).
   */
  public reconnectNow(): void {
    if (this.isExplicitlyClosed || !this.url) return;
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.close(4000, 'Trigger reconnect');
      } catch {
        // Ignored
      }
      this.socket = null;
    }
    this.reconnectAttempts = 0;
    this.connect(this.url);
  }

  private handleReconnect(): void {
    if (this.isExplicitlyClosed || !this.url) {
      this.setStatus('disconnected');
      return;
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.warn('[WsClient] Max reconnect attempts reached');
      this.setStatus('disconnected');
      return;
    }

    this.setStatus('reconnecting');
    this.reconnectAttempts++;

    // Exponential backoff with jitter
    const baseDelay = Math.min(
      this.initialReconnectDelayMs * Math.pow(1.5, this.reconnectAttempts - 1),
      this.maxReconnectDelayMs,
    );
    const jitter = Math.random() * 500;
    const delay = Math.round(baseDelay + jitter);

    this.reconnectTimer = setTimeout(() => {
      if (!this.isExplicitlyClosed && this.url) {
        this.connect(this.url);
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.isConnected()) {
        const pingPayload = this.onHeartbeatHook ? this.onHeartbeatHook() : null;
        if (pingPayload) {
          this.send(pingPayload);
        }
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
