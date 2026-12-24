import { decode, encode } from '@msgpack/msgpack';
import type { RpcEvent, RpcRequest, RpcResponse } from '../../shared/types';

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: number;
};

type EventListener = (event: RpcEvent) => void;

class FastRpcClient {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private seq = 1;
  private pending = new Map<number, PendingCall>();
  private listeners = new Set<EventListener>();
  private reconnectTimer: number | null = null;
  private connecting = false;
  private closedExplicitly = false;
  public lastLatencyMs = 0;

  public setToken(nextToken: string | null): void {
    this.token = nextToken;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const id = this.seq++;
      const payload: RpcRequest = { id, method: 'auth.bind', params: {}, token: nextToken };
      try {
        this.ws.send(encode(payload));
      } catch {
        // Ignore teardown send errors
      }
    }
  }

  public getToken(): string | null {
    return this.token;
  }

  public onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public connect(): void {
    if (typeof window === 'undefined') return;
    if (this.ws?.readyState === WebSocket.OPEN || this.connecting) return;
    this.closedExplicitly = false;
    this.connecting = true;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;

    try {
      const socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';

      socket.onopen = () => {
        this.connecting = false;
        this.ws = socket;
        if (this.token) {
          this.setToken(this.token);
        }
      };

      socket.onmessage = (evt) => {
        try {
          const decoded = decode(new Uint8Array(evt.data as ArrayBuffer)) as RpcResponse & Partial<RpcEvent>;
          if (decoded && typeof decoded.event === 'string') {
            for (const fn of this.listeners) {
              fn({ event: decoded.event as RpcEvent['event'], payload: decoded.payload ?? {} });
            }
            return;
          }
          if (typeof decoded.ms === 'number') {
            this.lastLatencyMs = decoded.ms;
          }
          const call = this.pending.get(decoded.id);
          if (!call) return;
          window.clearTimeout(call.timer);
          this.pending.delete(decoded.id);
          if (decoded.ok) {
            call.resolve(decoded.data);
          } else {
            call.reject(new Error(decoded.error || 'Request failed.'));
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = () => {
        this.connecting = false;
        this.ws = null;
        this.rejectPending('Connection closed.');
        if (!this.closedExplicitly) {
          this.scheduleReconnect();
        }
      };

      socket.onerror = () => {
        this.connecting = false;
      };
    } catch {
      this.connecting = false;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2000);
  }

  private rejectPending(msg: string): void {
    for (const [, call] of this.pending) {
      window.clearTimeout(call.timer);
      call.reject(new Error(msg));
    }
    this.pending.clear();
  }

  public async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.seq++;
    const payload: RpcRequest = { id, method, params, token: this.token };

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        return await new Promise<T>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            this.pending.delete(id);
            reject(new Error('RPC timeout'));
          }, 8000);
          this.pending.set(id, {
            resolve: resolve as (v: unknown) => void,
            reject,
            timer,
          });
          this.ws!.send(encode(payload));
        });
      } catch {
        // Seamlessly fall back to binary HTTP RPC
      }
    }

    const packed = encode(payload);
    const body = new Uint8Array(packed).buffer;
    const headers: Record<string, string> = {
      'Content-Type': 'application/msgpack',
      Accept: 'application/msgpack',
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const res = await fetch('/api/rpc', {
      method: 'POST',
      headers,
      body,
    });

    const contentType = res.headers.get('content-type') || '';
    let decoded: RpcResponse<T>;
    if (contentType.includes('application/msgpack')) {
      const buf = await res.arrayBuffer();
      decoded = decode(new Uint8Array(buf)) as RpcResponse<T>;
    } else {
      decoded = (await res.json()) as RpcResponse<T>;
    }
    if (typeof decoded.ms === 'number') {
      this.lastLatencyMs = decoded.ms;
    }

    if (!decoded.ok) {
      throw new Error(decoded.error || 'Request failed.');
    }
    return decoded.data as T;
  }

  public dispose(): void {
    this.closedExplicitly = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}

export const rpc = new FastRpcClient();
