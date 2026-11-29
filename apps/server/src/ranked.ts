import {
  RANKED,
  eloDelta,
  rankTier,
  type LeaderboardEntry,
  type QueueView,
  type RankedHistoryEntry,
  type RatingChange,
  type RatingInfo,
} from '@mekiki/shared';
import { all, get, iso, run, tx, uuid, type DB } from './db.ts';
import { HttpError } from './content.ts';
import { ensureRating, type User } from './auth.ts';
import type { GameEngine, Notify } from './game.ts';

// ランクマッチ（設計書 6 章）。マッチング・Elo更新・履歴はすべてサーバーで行う。

/** 待機ポーリングが途絶えたエントリはこの時間で取り除く（離席ユーザーとのマッチ防止） */
export const QUEUE_STALE_MS = 15_000;

export function ratingInfo(db: DB, userId: string): RatingInfo {
  const r = get(db, 'SELECT * FROM player_ratings WHERE user_id = ?', userId);
  const rating = r?.rating ?? RANKED.initialRating;
  return {
    rating,
    tier: rankTier(rating),
    wins: r?.wins ?? 0,
    losses: r?.losses ?? 0,
    draws: r?.draws ?? 0,
    match_count: r?.match_count ?? 0,
  };
}

/** 待機時間に応じたマッチ許容幅（初期±100、10秒ごとに±50、上限±400） */
export function searchRange(waitedMs: number): number {
  const steps = Math.floor(waitedMs / 1000 / RANKED.rangeStepSec);
  return Math.min(RANKED.maxRange, RANKED.baseRange + steps * RANKED.rangeStep);
}

/** 準備未完了などで無効になった試合の、準備済みプレイヤーを待機キューへ戻す */
export function requeue(db: DB, userIds: string[], now: number) {
  for (const id of userIds) {
    const rating = ratingInfo(db, id).rating;
    run(
      db,
      `INSERT INTO matchmaking_queue (user_id, rating_snapshot, queued_at, last_seen_at, status, game_id)
       VALUES (?, ?, ?, ?, 'WAITING', NULL)
       ON CONFLICT(user_id) DO UPDATE SET rating_snapshot = excluded.rating_snapshot, queued_at = excluded.queued_at,
         last_seen_at = excluded.last_seen_at, status = 'WAITING', game_id = NULL`,
      id,
      rating,
      now,
      now,
    );
  }
}

/**
 * 終了したランクマッチのレートを更新する。必ずゲーム終了と同じトランザクション内で呼ぶ。
 * games.rated_at と rating_history の一意制約 (match_id, user_id) で二重更新を防ぐ（設計書 13.4）。
 * 勝敗は累積ペナルティ点のみで決め、回答速度は使わない（設計書 6.4）。途中離脱は敗北扱い。
 */
export function applyRatings(db: DB, gameId: string, now: number): RatingChange[] | null {
  const g = get(db, 'SELECT * FROM games WHERE id = ?', gameId);
  if (!g || g.mode !== 'ranked' || g.rated_at != null || g.void_reason) return null;
  const ps = all(db, 'SELECT * FROM game_players WHERE game_id = ? ORDER BY user_id', gameId);
  if (ps.length !== 2) return null;
  const [a, b] = ps;
  const aLeft = a.status === 'left';
  const bLeft = b.status === 'left';
  if (aLeft && bLeft) {
    run(db, 'UPDATE games SET void_reason = ?, rated_at = ? WHERE id = ?', '両者が離脱したため無効試合', now, gameId);
    return null;
  }
  let scoreA: 0 | 0.5 | 1;
  if (aLeft) scoreA = 0;
  else if (bLeft) scoreA = 1;
  else scoreA = a.penalty_total < b.penalty_total ? 1 : a.penalty_total > b.penalty_total ? 0 : 0.5;

  ensureRating(db, a.user_id, now);
  ensureRating(db, b.user_id, now);
  const ra = ratingInfo(db, a.user_id).rating;
  const rb = ratingInfo(db, b.user_id).rating;
  const changes: RatingChange[] = [];
  const apply = (p: typeof a, mine: number, theirs: number, score: 0 | 0.5 | 1, opponentId: string) => {
    const delta = eloDelta(mine, theirs, score);
    const outcome = score === 1 ? 'win' : score === 0 ? 'loss' : 'draw';
    run(
      db,
      `UPDATE player_ratings SET rating = ?, match_count = match_count + 1, updated_at = ?,
         wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE user_id = ?`,
      mine + delta,
      now,
      outcome === 'win' ? 1 : 0,
      outcome === 'loss' ? 1 : 0,
      outcome === 'draw' ? 1 : 0,
      p.user_id,
    );
    run(
      db,
      `INSERT INTO rating_history (id, match_id, user_id, opponent_id, outcome, before_rating, after_rating, delta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uuid(),
      gameId,
      p.user_id,
      opponentId,
      outcome,
      mine,
      mine + delta,
      delta,
      now,
    );
    changes.push({ user_id: p.user_id, nickname: p.nickname, before: mine, after: mine + delta, delta, outcome });
  };
  apply(a, ra, rb, scoreA, b.user_id);
  apply(b, rb, ra, (1 - scoreA) as 0 | 0.5 | 1, a.user_id);
  run(db, 'UPDATE games SET rated_at = ? WHERE id = ?', now, gameId);
  return changes;
}

export function ratingChanges(db: DB, gameId: string): RatingChange[] | null {
  const rows = all(
    db,
    `SELECT h.*, p.nickname FROM rating_history h JOIN game_players p ON p.game_id = h.match_id AND p.user_id = h.user_id
      WHERE h.match_id = ? ORDER BY h.delta DESC`,
    gameId,
  );
  if (rows.length === 0) return null;
  return rows.map((r) => ({
    user_id: r.user_id,
    nickname: r.nickname,
    before: r.before_rating,
    after: r.after_rating,
    delta: r.delta,
    outcome: r.outcome,
  }));
}

export class RankedService {
  constructor(
    private db: DB,
    private engine: GameEngine,
    private notify: Notify = () => {},
    private now: () => number = Date.now,
  ) {}

  /** 正式ログイン必須。未認証は401、ゲストは403（設計書 14.4.1） */
  static requireMember(user: User | null): User {
    if (!user) throw new HttpError(401, 'ログインが必要です');
    if (user.kind !== 'member') throw new HttpError(403, 'ランクマッチには正式ログインが必要です（ゲストは参加できません）');
    return user;
  }

  private activeGame(userId: string): string | null {
    const r = get(
      this.db,
      `SELECT g.id FROM games g JOIN game_players p ON p.game_id = g.id
        WHERE g.mode = 'ranked' AND p.user_id = ? AND p.status = 'active'
          AND g.state NOT IN ('FINISHED','CANCELLED') ORDER BY g.started_at DESC LIMIT 1`,
      userId,
    );
    return r?.id ?? null;
  }

  enqueue(user: User): QueueView {
    RankedService.requireMember(user);
    const now = this.now();
    tx(this.db, () => {
      if (this.activeGame(user.id)) return; // 進行中の対戦があればそちらへ戻す
      if (this.engine.availableCount(null, { rankedOnly: true }) === 0) throw new HttpError(422, '競技用に承認された問題がありません');
      ensureRating(this.db, user.id, now);
      const cur = get(this.db, "SELECT status FROM matchmaking_queue WHERE user_id = ? AND status = 'WAITING'", user.id);
      if (cur) {
        run(this.db, 'UPDATE matchmaking_queue SET last_seen_at = ? WHERE user_id = ?', now, user.id);
        return;
      }
      requeue(this.db, [user.id], now);
    });
    this.match();
    return this.status(user);
  }

  cancel(user: User) {
    RankedService.requireMember(user);
    run(this.db, "DELETE FROM matchmaking_queue WHERE user_id = ? AND status = 'WAITING'", user.id);
    return this.status(user);
  }

  status(user: User): QueueView {
    RankedService.requireMember(user);
    const now = this.now();
    const rating = ratingInfo(this.db, user.id);
    const waiting = get(this.db, "SELECT COUNT(*) AS n FROM matchmaking_queue WHERE status = 'WAITING' AND last_seen_at > ?", now - QUEUE_STALE_MS)!.n;
    const active = this.activeGame(user.id);
    if (active) return { status: 'MATCHED', rating, waited_sec: 0, range: 0, game_id: active, waiting_players: waiting };
    const q = get(this.db, "SELECT * FROM matchmaking_queue WHERE user_id = ? AND status = 'WAITING'", user.id);
    if (!q) return { status: 'IDLE', rating, waited_sec: 0, range: RANKED.baseRange, game_id: null, waiting_players: waiting };
    run(this.db, 'UPDATE matchmaking_queue SET last_seen_at = ? WHERE user_id = ?', now, user.id);
    return {
      status: 'WAITING',
      rating,
      waited_sec: Math.floor((now - q.queued_at) / 1000),
      range: searchRange(now - q.queued_at),
      game_id: null,
      waiting_players: waiting,
    };
  }

  /** 直近の対戦相手 */
  private lastOpponent(userId: string): string | null {
    return get(this.db, 'SELECT opponent_id FROM rating_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId)?.opponent_id ?? null;
  }

  /**
   * 待機中のプレイヤー同士をマッチングする（設計書 6.2）。
   * 双方の取り出しと対戦作成を同一トランザクションで行い、二重マッチを防ぐ。
   * 直前と同じ相手は、他に候補がいる場合は避ける。人間のふりをしたBotは使わない。
   */
  match(): number {
    const pending: [string, string][] = [];
    let made = 0;
    tx(this.db, () => {
      const now = this.now();
      run(this.db, "DELETE FROM matchmaking_queue WHERE status = 'WAITING' AND last_seen_at <= ?", now - QUEUE_STALE_MS);
      run(this.db, "DELETE FROM matchmaking_queue WHERE status = 'MATCHED' AND queued_at <= ?", now - 24 * 3600_000);
      const waiting = all(this.db, "SELECT * FROM matchmaking_queue WHERE status = 'WAITING' ORDER BY queued_at");
      const taken = new Set<string>();
      for (const a of waiting) {
        if (taken.has(a.user_id)) continue;
        const rangeA = searchRange(now - a.queued_at);
        const last = this.lastOpponent(a.user_id);
        const candidates = waiting
          .filter((b) => b.user_id !== a.user_id && !taken.has(b.user_id))
          .map((b) => ({ b, diff: Math.abs(a.rating_snapshot - b.rating_snapshot), range: Math.max(rangeA, searchRange(now - b.queued_at)) }))
          .filter((x) => x.diff <= x.range)
          .sort((x, y) => Number(x.b.user_id === last) - Number(y.b.user_id === last) || x.diff - y.diff);
        const pick = candidates[0]?.b;
        if (!pick) continue;
        taken.add(a.user_id).add(pick.user_id);
        const players = [a.user_id, pick.user_id].map((id) => get(this.db, 'SELECT id, nickname FROM profiles WHERE id = ?', id)!);
        const gameId = this.engine.createGame({
          mode: 'ranked',
          ownerId: a.user_id,
          players: players.map((p) => ({ id: p.id, nickname: p.nickname })),
          category: null,
          count: RANKED.questionCount,
          timeLimitSec: RANKED.timeLimitSec,
          revealSec: RANKED.revealSec,
        });
        run(
          this.db,
          "UPDATE matchmaking_queue SET status = 'MATCHED', game_id = ? WHERE user_id IN (?, ?)",
          gameId,
          a.user_id,
          pick.user_id,
        );
        pending.push([`user:${a.user_id}`, 'match_found'], [`user:${pick.user_id}`, 'match_found']);
        made++;
      }
    });
    for (const [ch, ev] of pending) this.notify(ch, ev, 0);
    return made;
  }

  leaderboard(userId: string | null, limit = 50): { entries: LeaderboardEntry[]; me: LeaderboardEntry | null } {
    const rows = all(
      this.db,
      `SELECT r.*, p.nickname FROM player_ratings r JOIN profiles p ON p.id = r.user_id
        WHERE r.match_count > 0 AND p.kind = 'member' ORDER BY r.rating DESC, r.wins DESC, p.nickname LIMIT ?`,
      limit,
    );
    let lastRating = Number.NaN;
    let lastRank = 0;
    const entries = rows.map((r, i) => {
      if (r.rating !== lastRating) {
        lastRank = i + 1;
        lastRating = r.rating;
      }
      return {
        rank: lastRank,
        user_id: r.user_id,
        nickname: r.nickname,
        rating: r.rating,
        tier: rankTier(r.rating),
        wins: r.wins,
        losses: r.losses,
        draws: r.draws,
        is_me: r.user_id === userId,
      };
    });
    let me: LeaderboardEntry | null = entries.find((e) => e.is_me) ?? null;
    if (!me && userId) {
      const r = get(this.db, "SELECT r.*, p.nickname FROM player_ratings r JOIN profiles p ON p.id = r.user_id WHERE r.user_id = ? AND r.match_count > 0", userId);
      if (r) {
        const above = get(this.db, 'SELECT COUNT(*) AS n FROM player_ratings WHERE match_count > 0 AND rating > ?', r.rating)!.n;
        me = { rank: above + 1, user_id: userId, nickname: r.nickname, rating: r.rating, tier: rankTier(r.rating), wins: r.wins, losses: r.losses, draws: r.draws, is_me: true };
      }
    }
    return { entries, me };
  }

  history(userId: string, limit = 20): RankedHistoryEntry[] {
    return all(
      this.db,
      `SELECT h.*, g.finished_at, p.nickname AS opponent FROM rating_history h
         JOIN games g ON g.id = h.match_id
         JOIN game_players p ON p.game_id = h.match_id AND p.user_id = h.opponent_id
        WHERE h.user_id = ? ORDER BY h.created_at DESC LIMIT ?`,
      userId,
      limit,
    ).map((r) => ({
      game_id: r.match_id,
      finished_at: iso(r.finished_at),
      opponent: r.opponent,
      outcome: r.outcome,
      before: r.before_rating,
      after: r.after_rating,
      delta: r.delta,
    }));
  }
}
