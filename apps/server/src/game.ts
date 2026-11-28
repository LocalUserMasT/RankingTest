import { randomBytes, randomInt } from 'node:crypto';
import {
  PENALTY,
  PENALTY_POLICY_VERSION,
  formatValue,
  gradeFromPenalty,
  type AnswerClass,
  type Credit,
  type CurrentRound,
  type GameMode,
  type GameResult,
  type GameView,
  type OptionRole,
  type PlayerView,
  type RoundReveal,
} from '@mekiki/shared';
import { all, get, iso, run, tx, uuid, type DB, type Row } from './db.ts';
import { HttpError } from './content.ts';

export type Notify = (channel: string, event: string, stateVersion: number) => void;

export const TIMING = {
  firstPrepareMs: 3000, // 画像の事前ロード時間
  nextPrepareMs: 1500,
  answerGraceMs: 500, // 通信遅延の猶予
  defaultRevealSec: 10,
};

interface OrderEntry {
  pid: string; // ゲーム内でのみ有効な公開ID
  oid: string; // question_options.id（クライアントには出さない）
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface CreateGameParams {
  mode: GameMode;
  ownerId: string;
  roomId?: string | null;
  players: { id: string; nickname: string }[];
  category: string | null;
  count: number;
  timeLimitSec: number | null;
  revealSec?: number | null;
}

export class GameEngine {
  constructor(
    private db: DB,
    private notify: Notify = () => {},
    private now: () => number = Date.now,
  ) {}

  /** 出題可能な問題数（公開済みのみ） */
  availableCount(category: string | null): number {
    const r = get(
      this.db,
      `SELECT COUNT(*) AS n FROM question_versions v JOIN categories c ON c.id = v.category_id
        WHERE v.review_status = 'PUBLISHED' AND (? IS NULL OR c.slug = ?)`,
      category,
      category,
    );
    return r?.n ?? 0;
  }

  createGame(p: CreateGameParams): string {
    const pending: [string, string, number][] = [];
    const id = tx(this.db, () => {
      const candidates = all(
        this.db,
        `SELECT v.id FROM question_versions v JOIN categories c ON c.id = v.category_id
          WHERE v.review_status = 'PUBLISHED' AND (? IS NULL OR c.slug = ?)`,
        p.category,
        p.category,
      );
      if (candidates.length === 0) throw new HttpError(422, '出題できる公開済み問題がありません');
      const picked = shuffle(candidates).slice(0, Math.max(1, Math.min(p.count, candidates.length)));
      const now = this.now();
      const gameId = uuid();
      const isFriend = p.mode === 'friend';
      run(
        this.db,
        `INSERT INTO games (id, mode, room_id, owner_id, state, round_index, total_rounds, state_version, penalty_policy_version, time_limit_sec, reveal_sec, phase_deadline, started_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, ?, ?)`,
        gameId,
        p.mode,
        p.roomId ?? null,
        p.ownerId,
        isFriend ? 'PREPARING' : 'QUESTION_OPEN',
        picked.length,
        PENALTY_POLICY_VERSION,
        p.timeLimitSec,
        p.revealSec ?? (isFriend ? TIMING.defaultRevealSec : null),
        isFriend ? now + TIMING.firstPrepareMs : null,
        now,
      );
      for (const pl of p.players) {
        run(this.db, 'INSERT INTO game_players (game_id, user_id, nickname) VALUES (?, ?, ?)', gameId, pl.id, pl.nickname);
      }
      picked.forEach((q, i) => {
        const opts = all(this.db, 'SELECT id FROM question_options WHERE question_version_id = ?', q.id);
        const order: OrderEntry[] = shuffle(opts).map((o) => ({ pid: randomBytes(9).toString('base64url'), oid: o.id }));
        run(
          this.db,
          'INSERT INTO game_questions (id, game_id, question_version_id, round_index, option_order) VALUES (?, ?, ?, ?, ?)',
          uuid(),
          gameId,
          q.id,
          i,
          JSON.stringify(order),
        );
      });
      if (!isFriend) this.openRound(gameId, pending);
      return gameId;
    });
    this.flush(pending);
    return id;
  }

  // ---------- 状態遷移（すべてトランザクション内から呼ぶ） ----------

  private bump(gameId: string, fields: Record<string, unknown>, pending: [string, string, number][], event: string) {
    const sets = [...Object.keys(fields).map((k) => `${k} = ?`), 'state_version = state_version + 1'].join(', ');
    run(this.db, `UPDATE games SET ${sets} WHERE id = ?`, ...Object.values(fields), gameId);
    const v = get(this.db, 'SELECT state_version FROM games WHERE id = ?', gameId)!;
    pending.push([`game:${gameId}`, event, v.state_version]);
  }

  private openRound(gameId: string, pending: [string, string, number][]) {
    const g = get(this.db, 'SELECT * FROM games WHERE id = ?', gameId)!;
    const now = this.now();
    const deadline = g.time_limit_sec ? now + g.time_limit_sec * 1000 : null;
    run(
      this.db,
      'UPDATE game_questions SET opens_at = ?, deadline_at = ? WHERE game_id = ? AND round_index = ?',
      now,
      deadline,
      gameId,
      g.round_index,
    );
    this.bump(
      gameId,
      { state: 'QUESTION_OPEN', phase_deadline: deadline == null ? null : deadline + TIMING.answerGraceMs },
      pending,
      'round_opened',
    );
  }

  private reveal(gameId: string, pending: [string, string, number][]): boolean {
    const g = get(this.db, "SELECT * FROM games WHERE id = ? AND state = 'QUESTION_OPEN'", gameId);
    if (!g) return false;
    const gq = this.roundRow(gameId, g.round_index);
    const key = get(this.db, 'SELECT * FROM question_answers WHERE question_version_id = ?', gq.question_version_id);
    if (!key) throw new Error(`正解データがありません: ${gq.question_version_id}`);
    const order: OrderEntry[] = JSON.parse(gq.option_order);
    const pidToOid = new Map(order.map((o) => [o.pid, o.oid]));
    const now = this.now();

    const players = all(this.db, 'SELECT user_id FROM game_players WHERE game_id = ?', gameId);
    for (const p of players) {
      const ans = get(this.db, 'SELECT * FROM game_answers WHERE game_question_id = ? AND user_id = ?', gq.id, p.user_id);
      let cls: AnswerClass;
      if (!ans || !ans.selected_option_id) cls = 'timeout';
      else {
        const oid = pidToOid.get(ans.selected_option_id);
        cls = oid === key.correct_option_id ? 'correct' : oid === key.severe_wrong_option_id ? 'severe' : 'wrong';
      }
      const pts = PENALTY[cls];
      if (ans) {
        run(
          this.db,
          'UPDATE game_answers SET is_correct = ?, answer_class = ?, penalty_points = ? WHERE id = ?',
          cls === 'correct' ? 1 : 0,
          cls,
          pts,
          ans.id,
        );
      } else {
        run(
          this.db,
          `INSERT INTO game_answers (id, game_question_id, user_id, selected_option_id, submitted_at, is_correct, answer_class, penalty_points)
           VALUES (?, ?, ?, NULL, ?, 0, 'timeout', ?)`,
          uuid(),
          gq.id,
          p.user_id,
          now,
          pts,
        );
      }
      run(
        this.db,
        'UPDATE game_players SET penalty_total = penalty_total + ?, correct_count = correct_count + ? WHERE game_id = ? AND user_id = ?',
        pts,
        cls === 'correct' ? 1 : 0,
        gameId,
        p.user_id,
      );
    }
    run(this.db, 'UPDATE game_questions SET revealed_at = ? WHERE id = ?', now, gq.id);
    this.bump(
      gameId,
      { state: 'REVEAL', phase_deadline: g.mode === 'friend' ? now + (g.reveal_sec ?? TIMING.defaultRevealSec) * 1000 : null },
      pending,
      'round_revealed',
    );
    return true;
  }

  private advance(gameId: string, pending: [string, string, number][]) {
    const g = get(this.db, "SELECT * FROM games WHERE id = ? AND state = 'REVEAL'", gameId);
    if (!g) return;
    if (g.round_index + 1 >= g.total_rounds) {
      this.bump(gameId, { state: 'FINISHED', phase_deadline: null, finished_at: this.now() }, pending, 'game_finished');
      if (g.room_id) pending.push([`room:${g.room_id}`, 'room_updated', 0]);
      return;
    }
    if (g.mode === 'friend') {
      this.bump(
        gameId,
        { state: 'PREPARING', round_index: g.round_index + 1, phase_deadline: this.now() + TIMING.nextPrepareMs },
        pending,
        'round_preparing',
      );
    } else {
      run(this.db, 'UPDATE games SET round_index = round_index + 1 WHERE id = ?', gameId);
      this.openRound(gameId, pending);
    }
  }

  private flush(pending: [string, string, number][]) {
    for (const [ch, ev, v] of pending) this.notify(ch, ev, v);
  }

  /** 締切処理。サーバー時刻で判定し、クライアントの表示には依存しない（設計書 12.3）。 */
  tick() {
    const due = all(
      this.db,
      `SELECT id, state FROM games WHERE state IN ('PREPARING','QUESTION_OPEN','REVEAL')
         AND phase_deadline IS NOT NULL AND phase_deadline <= ?`,
      this.now(),
    );
    for (const g of due) {
      const pending: [string, string, number][] = [];
      try {
        tx(this.db, () => {
          const cur = get(this.db, 'SELECT state, phase_deadline FROM games WHERE id = ?', g.id)!;
          if (cur.state !== g.state || cur.phase_deadline == null || cur.phase_deadline > this.now()) return;
          if (g.state === 'PREPARING') this.openRound(g.id, pending);
          else if (g.state === 'QUESTION_OPEN') this.reveal(g.id, pending);
          else if (g.state === 'REVEAL') this.advance(g.id, pending);
        });
        this.flush(pending);
      } catch (e) {
        console.error('[tick]', g.id, e);
      }
    }
  }

  // ---------- プレイヤー操作 ----------

  private requirePlayer(gameId: string, userId: string): Row {
    const g = get(this.db, 'SELECT * FROM games WHERE id = ?', gameId);
    if (!g) throw new HttpError(404, 'ゲームが見つかりません');
    const p = get(this.db, 'SELECT * FROM game_players WHERE game_id = ? AND user_id = ?', gameId, userId);
    if (!p) throw new HttpError(403, 'このゲームの参加者ではありません');
    return g;
  }

  private roundRow(gameId: string, index: number): Row {
    const gq = get(this.db, 'SELECT * FROM game_questions WHERE game_id = ? AND round_index = ?', gameId, index);
    if (!gq) throw new Error('round not found');
    return gq;
  }

  submitAnswer(gameId: string, userId: string, body: { round_id?: string; selected_option_id?: string; request_id?: string }) {
    const pending: [string, string, number][] = [];
    const result = tx(this.db, () => {
      const g = this.requirePlayer(gameId, userId);
      if (g.state !== 'QUESTION_OPEN') throw new HttpError(409, '現在は回答を受け付けていません');
      const gq = this.roundRow(gameId, g.round_index);
      if (body.round_id !== gq.id) throw new HttpError(409, '回答対象の問題が現在の問題と一致しません');
      if (gq.deadline_at != null && this.now() > gq.deadline_at + TIMING.answerGraceMs) {
        throw new HttpError(409, '回答の締切を過ぎています');
      }
      const order: OrderEntry[] = JSON.parse(gq.option_order);
      if (!order.some((o) => o.pid === body.selected_option_id)) throw new HttpError(400, '選択肢が不正です');

      const existing = get(this.db, 'SELECT * FROM game_answers WHERE game_question_id = ? AND user_id = ?', gq.id, userId);
      if (existing) {
        // 同一リクエストの再送は冪等に成功扱い。確定後の変更は不可。
        if (existing.selected_option_id === body.selected_option_id) return { accepted: true, duplicate: true };
        throw new HttpError(409, '回答は確定済みのため変更できません');
      }
      run(
        this.db,
        'INSERT INTO game_answers (id, game_question_id, user_id, selected_option_id, request_id, submitted_at) VALUES (?, ?, ?, ?, ?, ?)',
        uuid(),
        gq.id,
        userId,
        body.selected_option_id,
        typeof body.request_id === 'string' ? body.request_id.slice(0, 64) : null,
        this.now(),
      );
      const remaining = get(
        this.db,
        `SELECT COUNT(*) AS n FROM game_players p WHERE p.game_id = ? AND p.status = 'active'
           AND NOT EXISTS (SELECT 1 FROM game_answers a WHERE a.game_question_id = ? AND a.user_id = p.user_id)`,
        gameId,
        gq.id,
      )!.n;
      const v = get(this.db, 'SELECT state_version FROM games WHERE id = ?', gameId)!.state_version;
      pending.push([`game:${gameId}`, 'answer_received', v]);
      if (remaining === 0) this.reveal(gameId, pending);
      return { accepted: true, duplicate: false };
    });
    this.flush(pending);
    // 締切前は正誤・正解を返さない（設計書 14.4）
    return result;
  }

  soloNext(gameId: string, userId: string) {
    const pending: [string, string, number][] = [];
    tx(this.db, () => {
      const g = this.requirePlayer(gameId, userId);
      if (g.mode !== 'solo') throw new HttpError(400, 'ソロモードのみ操作できます');
      if (g.state !== 'REVEAL') throw new HttpError(409, '正解発表中のみ次へ進めます');
      this.advance(gameId, pending);
    });
    this.flush(pending);
  }

  leave(gameId: string, userId: string) {
    const pending: [string, string, number][] = [];
    tx(this.db, () => {
      const g = this.requirePlayer(gameId, userId);
      if (g.state === 'FINISHED') return;
      run(this.db, "UPDATE game_players SET status = 'left' WHERE game_id = ? AND user_id = ?", gameId, userId);
      const active = get(this.db, "SELECT COUNT(*) AS n FROM game_players WHERE game_id = ? AND status = 'active'", gameId)!.n;
      if (active === 0) {
        // 全員が離脱したら残りは未回答扱いのまま終了する
        this.bump(gameId, { state: 'FINISHED', phase_deadline: null, finished_at: this.now() }, pending, 'game_finished');
        return;
      }
      if (g.state === 'QUESTION_OPEN') {
        const gq = this.roundRow(gameId, g.round_index);
        const remaining = get(
          this.db,
          `SELECT COUNT(*) AS n FROM game_players p WHERE p.game_id = ? AND p.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM game_answers a WHERE a.game_question_id = ? AND a.user_id = p.user_id)`,
          gameId,
          gq.id,
        )!.n;
        if (remaining === 0) this.reveal(gameId, pending);
      }
      this.bump(gameId, {}, pending, 'player_left');
    });
    this.flush(pending);
  }

  // ---------- 読み取り ----------

  private players(gameId: string, userId: string, gqId: string | null): PlayerView[] {
    const rows = all(
      this.db,
      `SELECT p.*, ${gqId ? 'EXISTS (SELECT 1 FROM game_answers a WHERE a.game_question_id = ? AND a.user_id = p.user_id)' : '0'} AS answered
         FROM game_players p WHERE p.game_id = ? ORDER BY p.penalty_total ASC, p.correct_count DESC, p.nickname`,
      ...(gqId ? [gqId, gameId] : [gameId]),
    );
    let lastPenalty = -1;
    let lastRank = 0;
    return rows.map((r, i) => {
      if (r.penalty_total !== lastPenalty) {
        lastRank = i + 1;
        lastPenalty = r.penalty_total;
      }
      return {
        user_id: r.user_id,
        nickname: r.nickname,
        penalty_total: r.penalty_total,
        correct_count: r.correct_count,
        grade: gradeFromPenalty(r.penalty_total),
        answered: !!r.answered,
        status: r.status,
        is_me: r.user_id === userId,
        rank: lastRank, // 累積ペナルティが同点なら同順位
      };
    });
  }

  private publicRound(g: Row, gq: Row, userId: string): CurrentRound {
    const qv = get(
      this.db,
      'SELECT v.question_text, c.name AS category FROM question_versions v JOIN categories c ON c.id = v.category_id WHERE v.id = ?',
      gq.question_version_id,
    )!;
    const order: OrderEntry[] = JSON.parse(gq.option_order);
    const images = new Map(
      all(
        this.db,
        'SELECT o.id, i.storage_key FROM question_options o JOIN images i ON i.id = o.image_id WHERE o.question_version_id = ?',
        gq.question_version_id,
      ).map((r) => [r.id, r.storage_key]),
    );
    const mine = get(this.db, 'SELECT selected_option_id FROM game_answers WHERE game_question_id = ? AND user_id = ?', gq.id, userId);
    const answered = get(this.db, 'SELECT COUNT(*) AS n FROM game_answers WHERE game_question_id = ? AND selected_option_id IS NOT NULL', gq.id)!.n;
    return {
      round_id: gq.id,
      round_index: gq.round_index,
      category: qv.category,
      question_text: qv.question_text,
      options: order.map((o) => ({ id: o.pid, image_url: `/media/${images.get(o.oid)}.svg` })),
      opens_at: iso(gq.opens_at),
      deadline_at: iso(gq.deadline_at),
      my_answer: mine?.selected_option_id ?? null,
      answered_count: answered,
    };
  }

  private revealData(gq: Row): RoundReveal {
    const key = get(this.db, 'SELECT * FROM question_answers WHERE question_version_id = ?', gq.question_version_id)!;
    const qv = get(this.db, 'SELECT explanation, comparison_context FROM question_versions WHERE id = ?', gq.question_version_id)!;
    const order: OrderEntry[] = JSON.parse(gq.option_order);
    const rows = new Map(
      all(
        this.db,
        `SELECT o.id, e.name, e.model, f.metric, f.numeric_value, f.unit, f.source_url, f.source_evidence, i.storage_key
           FROM question_options o JOIN entities e ON e.id = o.entity_id JOIN entity_facts f ON f.id = o.fact_id
           JOIN images i ON i.id = o.image_id WHERE o.question_version_id = ?`,
        gq.question_version_id,
      ).map((r) => [r.id, r]),
    );
    const pidByOid = new Map(order.map((o) => [o.oid, o.pid]));
    const role = (oid: string): OptionRole =>
      oid === key.correct_option_id ? 'correct' : oid === key.severe_wrong_option_id ? 'severe' : 'wrong';
    const ctx = JSON.parse(qv.comparison_context);
    return {
      correct_option_id: pidByOid.get(key.correct_option_id)!,
      explanation: qv.explanation,
      comparison_note: typeof ctx.note === 'string' ? ctx.note : '',
      options: order.map((o) => {
        const r = rows.get(o.oid)!;
        const rl = role(o.oid);
        return {
          id: o.pid,
          image_url: `/media/${r.storage_key}.svg`,
          role: rl,
          penalty: PENALTY[rl],
          entity_name: r.name,
          model: r.model,
          value_display: formatValue(r.metric, r.numeric_value, r.unit),
          source_url: r.source_url,
          source_evidence: r.source_evidence,
        };
      }),
      answers: all(
        this.db,
        'SELECT user_id, selected_option_id, answer_class, penalty_points FROM game_answers WHERE game_question_id = ?',
        gq.id,
      ).map((a) => ({
        user_id: a.user_id,
        selected_option_id: a.selected_option_id,
        answer_class: a.answer_class,
        penalty_points: a.penalty_points,
      })),
    };
  }

  view(gameId: string, userId: string): GameView {
    const g = this.requirePlayer(gameId, userId);
    const gq = this.roundRow(gameId, g.round_index);
    const showRound = g.state === 'QUESTION_OPEN' || g.state === 'REVEAL';
    return {
      game_id: g.id,
      mode: g.mode,
      room_id: g.room_id,
      state: g.state,
      state_version: g.state_version,
      round_index: g.round_index,
      total_rounds: g.total_rounds,
      time_limit_sec: g.time_limit_sec,
      phase_deadline_at: iso(g.phase_deadline),
      server_now: new Date(this.now()).toISOString(),
      players: this.players(gameId, userId, showRound ? gq.id : null),
      current: showRound ? this.publicRound(g, gq, userId) : null,
      // 正解情報は REVEAL 状態になってから初めて返す
      reveal: g.state === 'REVEAL' ? this.revealData(gq) : null,
    };
  }

  result(gameId: string, userId: string): GameResult {
    const g = this.requirePlayer(gameId, userId);
    if (g.state !== 'FINISHED') throw new HttpError(409, 'ゲームはまだ終了していません');
    const rounds = all(
      this.db,
      'SELECT * FROM game_questions WHERE game_id = ? AND revealed_at IS NOT NULL ORDER BY round_index',
      gameId,
    );
    return {
      game_id: g.id,
      mode: g.mode,
      room_id: g.room_id,
      finished_at: iso(g.finished_at),
      players: this.players(gameId, userId, null),
      rounds: rounds.map((gq) => {
        const pub = this.publicRound(g, gq, userId);
        const reveal = this.revealData(gq);
        const mine = reveal.answers.find((a) => a.user_id === userId);
        return {
          round_index: gq.round_index,
          question_text: pub.question_text,
          category: pub.category,
          my_answer_class: mine?.answer_class ?? 'timeout',
          my_selected_option_id: mine?.selected_option_id ?? null,
          reveal,
        };
      }),
    };
  }

  /** 画像クレジット。権利上必要な情報なので締切前でも返す（設計書 9.3 / 14.4） */
  credits(gameId: string, roundId: string, userId: string): Credit[] {
    const g = this.requirePlayer(gameId, userId);
    const gq = get(this.db, 'SELECT * FROM game_questions WHERE id = ? AND game_id = ?', roundId, gameId);
    if (!gq || gq.round_index > g.round_index) throw new HttpError(404, '問題が見つかりません');
    const order: OrderEntry[] = JSON.parse(gq.option_order);
    const rows = new Map(
      all(
        this.db,
        `SELECT o.id, i.author, i.attribution_text, i.license_code, i.license_url, i.source_page_url, i.modifications
           FROM question_options o JOIN images i ON i.id = o.image_id WHERE o.question_version_id = ?`,
        gq.question_version_id,
      ).map((r) => [r.id, r]),
    );
    return order.map((o) => {
      const r = rows.get(o.oid)!;
      return {
        option_id: o.pid,
        author: r.author,
        attribution_text: r.attribution_text,
        license_code: r.license_code,
        license_url: r.license_url,
        source_page_url: r.source_page_url,
        modifications: r.modifications,
      };
    });
  }
}
