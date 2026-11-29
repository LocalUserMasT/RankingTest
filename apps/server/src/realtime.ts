import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { get, type DB } from './db.ts';
import { userFromToken, type User } from './auth.ts';

// 状態変更の「通知」だけを配信する（設計書 14.5）。
// 内容は event と state_version のみで、正解や他者の選択は含めない。クライアントは REST で再取得する。
export class RealtimeHub {
  private channels = new Map<string, Set<WebSocket>>();

  constructor(private db: DB) {}

  attach(server: Server) {
    const wss = new WebSocketServer({ server: server as any, path: '/ws' });
    wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      // 認証はトークン文字列のみ。ゲスト・正式アカウントのどちらのセッションでも接続できる。
      const user = userFromToken(this.db, url.searchParams.get('token'));
      if (!user) {
        ws.close(4401, 'unauthorized');
        return;
      }
      const subs = new Set<string>();
      ws.on('message', (raw) => {
        let msg: any;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg?.type === 'subscribe' && typeof msg.channel === 'string' && this.canSubscribe(user, msg.channel)) {
          subs.add(msg.channel);
          if (!this.channels.has(msg.channel)) this.channels.set(msg.channel, new Set());
          this.channels.get(msg.channel)!.add(ws);
          ws.send(JSON.stringify({ type: 'subscribed', channel: msg.channel }));
        } else if (msg?.type === 'unsubscribe' && typeof msg.channel === 'string') {
          subs.delete(msg.channel);
          this.channels.get(msg.channel)?.delete(ws);
        } else if (msg?.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', server_now: new Date().toISOString() }));
        }
      });
      ws.on('close', () => {
        for (const ch of subs) this.channels.get(ch)?.delete(ws);
      });
    });
  }

  /** 参加者のみが購読できる */
  private canSubscribe(user: User, channel: string): boolean {
    const [kind, id] = channel.split(':');
    if (!id) return false;
    // 本人宛ての通知（マッチ成立など）
    if (kind === 'user') return id === user.id;
    if (kind === 'room') {
      return !!get(this.db, 'SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ? AND left_at IS NULL', id, user.id);
    }
    if (kind === 'game') {
      return !!get(this.db, 'SELECT 1 FROM game_players WHERE game_id = ? AND user_id = ?', id, user.id);
    }
    return false;
  }

  publish = (channel: string, event: string, stateVersion: number) => {
    const set = this.channels.get(channel);
    if (!set) return;
    const payload = JSON.stringify({ type: 'event', channel, event, state_version: stateVersion });
    for (const ws of set) if (ws.readyState === ws.OPEN) ws.send(payload);
  };
}
