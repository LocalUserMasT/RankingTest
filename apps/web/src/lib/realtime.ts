import { useEffect, useRef, useState } from 'react';
import { AUTH_EVENT, ensureSession } from './api';

type Listener = (event: string) => void;

// 1本のWebSocketを共有し、チャネル単位で購読する。
// 通知は「状態が変わった」合図のみ。受信したらREST APIで最新状態を取得する（欠落・順序逆転に強い）。
class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private retry = 0;
  private timer: number | undefined;
  connected = false;
  private statusListeners = new Set<(c: boolean) => void>();

  constructor() {
    // ログイン・ログアウトでセッションが変わったら新しいトークンで接続し直す
    window.addEventListener(AUTH_EVENT, () => {
      this.retry = 0;
      this.ws?.close();
    });
  }

  subscribe(channel: string, fn: Listener) {
    if (!this.listeners.has(channel)) this.listeners.set(channel, new Set());
    this.listeners.get(channel)!.add(fn);
    this.connect();
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'subscribe', channel }));
    return () => {
      const set = this.listeners.get(channel);
      set?.delete(fn);
      if (set && set.size === 0) {
        this.listeners.delete(channel);
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'unsubscribe', channel }));
      }
    };
  }

  onStatus(fn: (c: boolean) => void) {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private setConnected(c: boolean) {
    this.connected = c;
    this.statusListeners.forEach((fn) => fn(c));
  }

  private async connect() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const token = await ensureSession();
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setConnected(true);
      for (const ch of this.listeners.keys()) ws.send(JSON.stringify({ type: 'subscribe', channel: ch }));
      // 再接続時は取りこぼしがあり得るので全購読者に再取得させる
      for (const set of this.listeners.values()) set.forEach((fn) => fn('reconnected'));
    };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'event') this.listeners.get(msg.channel)?.forEach((fn) => fn(msg.event));
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      this.setConnected(false);
      this.ws = null;
      if (this.listeners.size === 0) return;
      const delay = this.retry === 0 ? 100 : Math.min(10_000, 500 * 2 ** this.retry);
      this.retry++;
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.connect(), delay);
    };
  }
}

export const realtime = new RealtimeClient();

/** チャネルを購読し、通知・再接続・接続断中のポーリングで onChange を呼ぶ */
export function useChannel(channel: string | null, onChange: (event: string) => void, pollMs = 4000) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const [connected, setConnected] = useState(realtime.connected);

  useEffect(() => realtime.onStatus(setConnected) as () => void, []);

  useEffect(() => {
    if (!channel) return;
    return realtime.subscribe(channel, (e) => cb.current(e));
  }, [channel]);

  useEffect(() => {
    if (!channel || connected) return;
    const t = window.setInterval(() => cb.current('poll'), pollMs);
    return () => window.clearInterval(t);
  }, [channel, connected, pollMs]);

  return connected;
}
