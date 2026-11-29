import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { RANKED } from '@mekiki/shared';
import { get, run, tx, uuid, type DB } from './db.ts';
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

export function userFromToken(db: DB, token: string | null | undefined, now = Date.now()): User | null {
  if (!token) return null;
  const h = sha256(token);
  // 正式アカウントのセッション（期限付き・端末ごと）
  const s = get(
    db,
    `SELECT p.id, p.nickname, p.kind, s.last_used_at FROM sessions s JOIN profiles p ON p.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
    h,
    now,
  );
  if (s) {
    if (now - s.last_used_at > 60_000) run(db, 'UPDATE sessions SET last_used_at = ? WHERE token_hash = ?', now, h);
    return { id: s.id, nickname: s.nickname, kind: s.kind };
  }
  // ゲストセッション。正式登録済みのプロフィールはゲストトークンでは認証しない。
  const row = get(db, "SELECT id, nickname, kind FROM profiles WHERE token_hash = ? AND kind = 'guest'", h);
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

// ---------- 正式ログイン（ユーザー名＋パスワード、設計書 15.1） ----------

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, salt, key] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +r, p: +p });
  return timingSafeEqual(expected, actual);
}

// 存在しないユーザー名でも同じ計算を行い、応答を揃える
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));

/** ユーザー名：半角英数字と _ . - の3〜20文字。大文字小文字は区別しない（小文字で保存）。 */
export function normalizeUsername(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'ユーザー名を入力してください');
  const name = input.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,20}$/.test(name)) {
    throw new HttpError(400, 'ユーザー名は半角英数字と _ . - の3〜20文字で入力してください');
  }
  return name;
}

export function checkPasswordStrength(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'パスワードを入力してください');
  if (input.length < 8) throw new HttpError(400, 'パスワードは8文字以上にしてください');
  if (input.length > 128) throw new HttpError(400, 'パスワードは128文字以内にしてください');
  if (!/[A-Za-z]/.test(input) || !/[0-9]/.test(input)) throw new HttpError(400, 'パスワードには英字と数字の両方を含めてください');
  return input;
}

function issueSession(db: DB, userId: string, now: number): string {
  const token = randomBytes(32).toString('base64url');
  run(
    db,
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
    sha256(token),
    userId,
    now,
    now + SESSION_TTL_MS,
    now,
  );
  return token;
}

export function ensureRating(db: DB, userId: string, now = Date.now()) {
  run(db, 'INSERT OR IGNORE INTO player_ratings (user_id, rating, updated_at) VALUES (?, ?, ?)', userId, RANKED.initialRating, now);
}

/**
 * 正式アカウント登録。ゲストで遊んでいた場合はそのプロフィールを昇格させ、非競技の履歴を引き継ぐ。
 * 昇格時は元のゲストトークンを無効化し、新しいセッションを発行する。
 */
export function register(db: DB, current: User | null, input: { username?: unknown; password?: unknown; nickname?: unknown }) {
  const username = normalizeUsername(input.username);
  const password = checkPasswordStrength(input.password);
  const nickname = input.nickname == null || input.nickname === '' ? null : sanitizeNickname(input.nickname);
  const hash = hashPassword(password);
  const now = Date.now();
  return tx(db, () => {
    if (get(db, 'SELECT 1 FROM credentials WHERE username = ?', username)) throw new HttpError(409, 'このユーザー名は既に使われています');
    let userId: string;
    if (current && current.kind === 'guest') {
      userId = current.id;
      run(
        db,
        "UPDATE profiles SET kind = 'member', token_hash = ?, nickname = COALESCE(?, nickname) WHERE id = ?",
        sha256(randomBytes(32).toString('hex')), // ゲストトークンを失効させる
        nickname,
        userId,
      );
    } else {
      userId = uuid();
      run(
        db,
        "INSERT INTO profiles (id, token_hash, nickname, kind, created_at) VALUES (?, ?, ?, 'member', ?)",
        userId,
        sha256(randomBytes(32).toString('hex')),
        nickname ?? (typeof input.username === 'string' ? input.username.trim().slice(0, 16) : randomNickname()),
        now,
      );
    }
    run(db, 'INSERT INTO credentials (user_id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', userId, username, hash, now, now);
    ensureRating(db, userId, now);
    const token = issueSession(db, userId, now);
    const p = get(db, 'SELECT id, nickname, kind FROM profiles WHERE id = ?', userId)!;
    return { token, user: { id: p.id, nickname: p.nickname, kind: p.kind } as User };
  });
}

/** ログイン。失敗回数による制限は設けない（仕様）。 */
export function login(db: DB, input: { username?: unknown; password?: unknown }, now = Date.now()) {
  if (typeof input.username !== 'string' || !input.username.trim()) throw new HttpError(400, 'ユーザー名を入力してください');
  if (typeof input.password !== 'string' || !input.password) throw new HttpError(400, 'パスワードを入力してください');
  const username = input.username.trim().toLowerCase().slice(0, 64);
  const cred = get(db, 'SELECT user_id, password_hash FROM credentials WHERE username = ?', username);
  const match = verifyPassword(input.password.slice(0, 128), cred?.password_hash ?? DUMMY_HASH);
  if (!cred || !match) throw new HttpError(401, 'ユーザー名またはパスワードが正しくありません');
  return tx(db, () => {
    ensureRating(db, cred.user_id, now);
    const token = issueSession(db, cred.user_id, now);
    const p = get(db, 'SELECT id, nickname, kind FROM profiles WHERE id = ?', cred.user_id)!;
    return { token, user: { id: p.id, nickname: p.nickname, kind: p.kind } as User };
  });
}

export function logout(db: DB, token: string | null) {
  if (token) run(db, 'DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

export function changePassword(
  db: DB,
  user: User,
  token: string | null,
  input: { current_password?: unknown; new_password?: unknown },
) {
  if (user.kind !== 'member') throw new HttpError(403, '正式アカウントのみ変更できます');
  const cred = get(db, 'SELECT password_hash FROM credentials WHERE user_id = ?', user.id);
  if (!cred || typeof input.current_password !== 'string' || !verifyPassword(input.current_password.slice(0, 128), cred.password_hash)) {
    throw new HttpError(400, '現在のパスワードが正しくありません');
  }
  const next = checkPasswordStrength(input.new_password);
  tx(db, () => {
    run(db, 'UPDATE credentials SET password_hash = ?, updated_at = ? WHERE user_id = ?', hashPassword(next), Date.now(), user.id);
    // この端末以外のセッションは失効させる
    run(db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', user.id, token ? sha256(token) : '');
  });
}
