import { randomBytes, randomInt } from 'node:crypto';
import {
  FRIEND_TIME_LIMITS,
  QUESTION_COUNTS,
  ROOM_LIMITS,
  type RoomSettings,
  type RoomView,
} from '@mekiki/shared';
import { all, get, iso, run, tx, uuid, type DB, type Row } from './db.ts';
import { HttpError } from './content.ts';
import { sha256, type User } from './auth.ts';
import type { GameEngine, Notify } from './game.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 紛らわしい 0/O/1/I を除外
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const JOIN_FAIL_LIMIT = 10; // 1分あたりの失敗上限（総当たり対策）

export class RoomService {
  private joinFailures = new Map<string, number[]>();

  constructor(
    private db: DB,
    private engine: GameEngine,
    private notify: Notify = () => {},
    private now: () => number = Date.now,
  ) {}

  validateSettings(input: Partial<RoomSettings> | undefined): RoomSettings {
    const s = input ?? {};
    const category = s.category ?? null;
    if (category !== null && !get(this.db, 'SELECT 1 FROM categories WHERE slug = ?', category)) {
      throw new HttpError(400, 'ジャンルが不正です');
    }
    const count = s.count ?? 10;
    if (!(QUESTION_COUNTS as readonly number[]).includes(count)) throw new HttpError(400, '問題数が不正です');
    const time = s.time_limit_sec ?? 20;
    if (!(FRIEND_TIME_LIMITS as readonly number[]).includes(time)) throw new HttpError(400, '制限時間が不正です');
    return { category, count, time_limit_sec: time };
  }

  create(user: User, settings: Partial<RoomSettings> | undefined) {
    const s = this.validateSettings(settings);
    const token = randomBytes(18).toString('base64url');
    const now = this.now();
    return tx(this.db, () => {
      let code = '';
      for (let i = 0; i < 20; i++) {
        code = Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
        if (!get(this.db, 'SELECT 1 FROM rooms WHERE join_code = ?', code)) break;
      }
      const id = uuid();
      run(
        this.db,
        `INSERT INTO rooms (id, host_id, join_code, invite_token_hash, status, settings, expires_at, created_at)
         VALUES (?, ?, ?, ?, 'WAITING', ?, ?, ?)`,
        id,
        user.id,
        code,
        sha256(token),
        JSON.stringify(s),
        now + ROOM_TTL_MS,
        now,
      );
      run(this.db, 'INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)', id, user.id, now);
      return { room_id: id, join_code: code, invite_token: token };
    });
  }

  private checkRate(userId: string) {
    const now = this.now();
    const list = (this.joinFailures.get(userId) ?? []).filter((t) => now - t < 60_000);
    this.joinFailures.set(userId, list);
    if (list.length >= JOIN_FAIL_LIMIT) throw new HttpError(429, '試行回数が多すぎます。しばらく待ってから再度お試しください');
  }

  private fail(userId: string, msg: string): never {
    this.joinFailures.set(userId, [...(this.joinFailures.get(userId) ?? []), this.now()]);
    throw new HttpError(404, msg);
  }

  join(user: User, body: { invite_token?: string; code?: string }): { room_id: string } {
    this.checkRate(user.id);
    let room: Row | undefined;
    if (typeof body.invite_token === 'string' && body.invite_token) {
      room = get(this.db, 'SELECT * FROM rooms WHERE invite_token_hash = ?', sha256(body.invite_token));
    } else if (typeof body.code === 'string' && body.code) {
      room = get(this.db, 'SELECT * FROM rooms WHERE join_code = ?', body.code.trim().toUpperCase());
    }
    if (!room) this.fail(user.id, 'ルームが見つかりません。コードまたはURLを確認してください');
    if (room.status === 'CLOSED' || room.expires_at < this.now()) this.fail(user.id, 'このルームは終了しています');

    tx(this.db, () => {
      const member = get(this.db, 'SELECT * FROM room_members WHERE room_id = ? AND user_id = ?', room!.id, user.id);
      if (member && member.left_at == null) return; // 再接続
      const count = get(this.db, 'SELECT COUNT(*) AS n FROM room_members WHERE room_id = ? AND left_at IS NULL', room!.id)!.n;
      if (count >= ROOM_LIMITS.maxPlayers) throw new HttpError(409, `ルームは満員です（最大${ROOM_LIMITS.maxPlayers}人）`);
      if (member) run(this.db, 'UPDATE room_members SET left_at = NULL, joined_at = ? WHERE room_id = ? AND user_id = ?', this.now(), room!.id, user.id);
      else run(this.db, 'INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)', room!.id, user.id, this.now());
      this.touch(room!.id);
    });
    this.notify(`room:${room.id}`, 'room_updated', 0);
    return { room_id: room.id };
  }

  private touch(roomId: string) {
    run(this.db, 'UPDATE rooms SET state_version = state_version + 1 WHERE id = ?', roomId);
  }

  isMember(roomId: string, userId: string): boolean {
    return !!get(this.db, 'SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ? AND left_at IS NULL', roomId, userId);
  }

  private requireMember(roomId: string, user: User): Row {
    const room = get(this.db, 'SELECT * FROM rooms WHERE id = ?', roomId);
    if (!room) throw new HttpError(404, 'ルームが見つかりません');
    if (!this.isMember(roomId, user.id)) throw new HttpError(403, 'このルームの参加者ではありません');
    return room;
  }

  private requireHost(roomId: string, user: User): Row {
    const room = this.requireMember(roomId, user);
    if (room.host_id !== user.id) throw new HttpError(403, 'ホストのみ操作できます');
    return room;
  }

  view(roomId: string, user: User): RoomView {
    const room = this.requireMember(roomId, user);
    const members = all(
      this.db,
      `SELECT m.user_id, p.nickname FROM room_members m JOIN profiles p ON p.id = m.user_id
        WHERE m.room_id = ? AND m.left_at IS NULL ORDER BY m.joined_at`,
      roomId,
    );
    const game = room.current_game_id ? get(this.db, 'SELECT state FROM games WHERE id = ?', room.current_game_id) : null;
    return {
      room_id: room.id,
      join_code: room.join_code,
      status: room.status,
      host_id: room.host_id,
      is_host: room.host_id === user.id,
      settings: JSON.parse(room.settings),
      members: members.map((m) => ({
        user_id: m.user_id,
        nickname: m.nickname,
        is_host: m.user_id === room.host_id,
        is_me: m.user_id === user.id,
      })),
      current_game_id: room.current_game_id,
      current_game_state: game?.state ?? null,
      expires_at: iso(room.expires_at)!,
      state_version: room.state_version,
    };
  }

  updateSettings(roomId: string, user: User, settings: Partial<RoomSettings>) {
    const room = this.requireHost(roomId, user);
    if (room.status !== 'WAITING') throw new HttpError(409, '待機中のみ設定を変更できます');
    const s = this.validateSettings({ ...JSON.parse(room.settings), ...settings });
    run(this.db, 'UPDATE rooms SET settings = ? WHERE id = ?', JSON.stringify(s), roomId);
    this.touch(roomId);
    this.notify(`room:${roomId}`, 'room_updated', 0);
    return s;
  }

  start(roomId: string, user: User): { game_id: string } {
    const room = this.requireHost(roomId, user);
    if (room.status !== 'WAITING') throw new HttpError(409, 'すでに対戦中です');
    const members = all(
      this.db,
      `SELECT m.user_id AS id, p.nickname FROM room_members m JOIN profiles p ON p.id = m.user_id
        WHERE m.room_id = ? AND m.left_at IS NULL ORDER BY m.joined_at`,
      roomId,
    );
    if (members.length < ROOM_LIMITS.minPlayers) throw new HttpError(409, `${ROOM_LIMITS.minPlayers}人以上で開始できます`);
    const s: RoomSettings = JSON.parse(room.settings);
    const gameId = this.engine.createGame({
      mode: 'friend',
      ownerId: user.id,
      roomId,
      players: members.map((m) => ({ id: m.id, nickname: m.nickname })),
      category: s.category,
      count: s.count,
      timeLimitSec: s.time_limit_sec,
    });
    // 同時に開始要求が来た場合に備え、状態を条件にして更新する
    const res = run(
      this.db,
      "UPDATE rooms SET status = 'IN_GAME', current_game_id = ?, state_version = state_version + 1 WHERE id = ? AND status = 'WAITING'",
      gameId,
      roomId,
    );
    if (res.changes === 0) throw new HttpError(409, 'すでに対戦中です');
    this.notify(`room:${roomId}`, 'room_updated', 0);
    return { game_id: gameId };
  }

  rematch(roomId: string, user: User) {
    const room = this.requireHost(roomId, user);
    const g = room.current_game_id ? get(this.db, 'SELECT state FROM games WHERE id = ?', room.current_game_id) : null;
    if (room.status !== 'IN_GAME' || g?.state !== 'FINISHED') throw new HttpError(409, '対戦終了後に再戦できます');
    run(this.db, "UPDATE rooms SET status = 'WAITING', state_version = state_version + 1 WHERE id = ?", roomId);
    this.notify(`room:${roomId}`, 'room_updated', 0);
  }

  leave(roomId: string, user: User) {
    const room = this.requireMember(roomId, user);
    tx(this.db, () => {
      run(this.db, 'UPDATE room_members SET left_at = ? WHERE room_id = ? AND user_id = ?', this.now(), roomId, user.id);
      if (room.host_id === user.id) {
        // ホスト退出時は最も早く参加した人へ権限を移譲（設計書 5.4）
        const next = get(
          this.db,
          'SELECT user_id FROM room_members WHERE room_id = ? AND left_at IS NULL ORDER BY joined_at LIMIT 1',
          roomId,
        );
        if (next) run(this.db, 'UPDATE rooms SET host_id = ? WHERE id = ?', next.user_id, roomId);
        else run(this.db, "UPDATE rooms SET status = 'CLOSED' WHERE id = ?", roomId);
      }
      this.touch(roomId);
    });
    // 対戦中なら対戦からも離脱（以降は未回答扱い）
    if (room.status === 'IN_GAME' && room.current_game_id) {
      try {
        this.engine.leave(room.current_game_id, user.id);
      } catch {
        /* 対戦参加者でない場合は無視 */
      }
    }
    this.notify(`room:${roomId}`, 'room_updated', 0);
  }
}
