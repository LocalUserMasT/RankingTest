import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { get, run, uuid, type DB } from './db.ts';
import { HttpError } from './content.ts';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface User {
  id: string;
  nickname: string;
  kind: 'guest' | 'member';
}

const ADJ = ['目利きの', '鑑定士', '審美眼の', '通な', '玄人の', '新米', '眼力の', '粋な'];
const NOUN = ['キツネ', 'タヌキ', 'フクロウ', 'カラス', 'ネコ', 'タカ', 'ウサギ', 'シカ'];

export function randomNickname() {
  const r = randomBytes(3);
  return `${ADJ[r[0] % ADJ.length]}${NOUN[r[1] % NOUN.length]}${(r[2] % 90) + 10}`;
}

/** ゲストセッションの自動発行（設計書 15.1）。サインイン操作は不要。 */
export function createGuest(db: DB): { token: string; user: User } {
  const token = randomBytes(32).toString('base64url');
  const user: User = { id: uuid(), nickname: randomNickname(), kind: 'guest' };
  run(
    db,
    'INSERT INTO profiles (id, token_hash, nickname, kind, created_at) VALUES (?, ?, ?, ?, ?)',
    user.id,
    sha256(token),
    user.nickname,
    user.kind,
    Date.now(),
  );
  return { token, user };
}

export function userFromToken(db: DB, token: string | null | undefined): User | null {
  if (!token) return null;
  const row = get(db, 'SELECT id, nickname, kind FROM profiles WHERE token_hash = ?', sha256(token));
  return row ? { id: row.id, nickname: row.nickname, kind: row.kind } : null;
}

export function bearer(header: string | undefined | null): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

export function sanitizeNickname(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'ニックネームが不正です');
  // 制御文字・山括弧を除去し、前後空白を削る
  const s = input.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  if (s.length < 1 || [...s].length > 16) throw new HttpError(400, 'ニックネームは1〜16文字で入力してください');
  return s;
}

/** 管理者判定はユーザー編集可能なデータではなくサーバー側の秘密値で行う（設計書 15.2） */
export function isAdminToken(expected: string, provided: string | undefined | null): boolean {
  if (!provided) return false;
  const a = Buffer.from(sha256(expected));
  const b = Buffer.from(sha256(provided));
  return timingSafeEqual(a, b);
}
