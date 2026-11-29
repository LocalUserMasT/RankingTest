import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, get, type DB } from '../src/db.ts';
import { seedIfEmpty } from '../src/seed.ts';
import { GameEngine, TIMING } from '../src/game.ts';
import { RoomService } from '../src/rooms.ts';
import { RankedService } from '../src/ranked.ts';
import { createGuest } from '../src/auth.ts';
import { createApp } from '../src/app.ts';
import { validateQuestion } from '../src/validation.ts';
import { transitionQuestion } from '../src/content.ts';

let db: DB;
let clock: number;
let engine: GameEngine;
let rooms: RoomService;
const now = () => clock;

beforeEach(() => {
  db = openDb(':memory:');
  seedIfEmpty(db);
  clock = 1_700_000_000_000;
  engine = new GameEngine(db, () => {}, now);
  rooms = new RoomService(db, engine, () => {}, now);
});

/** 内部の正解データを参照して、指定した役割の公開IDを返す（テスト専用） */
function pidFor(gameId: string, role: 'correct' | 'wrong' | 'severe'): { roundId: string; pid: string } {
  const g = get(db, 'SELECT round_index FROM games WHERE id = ?', gameId)!;
  const gq = get(db, 'SELECT * FROM game_questions WHERE game_id = ? AND round_index = ?', gameId, g.round_index)!;
  const key = get(db, 'SELECT * FROM question_answers WHERE question_version_id = ?', gq.question_version_id)!;
  const order: { pid: string; oid: string }[] = JSON.parse(gq.option_order);
  const target =
    role === 'correct'
      ? order.find((o) => o.oid === key.correct_option_id)
      : role === 'severe'
        ? order.find((o) => o.oid === key.severe_wrong_option_id)
        : order.find((o) => o.oid !== key.correct_option_id && o.oid !== key.severe_wrong_option_id);
  return { roundId: gq.id, pid: target!.pid };
}

describe('自動検証', () => {
  const ctx = { metric: 'price', currency: 'JPY', market: 'JP', price_type: 'msrp' };
  const opt = (key: string, value: number, c: Record<string, unknown> = ctx) => ({ key, entity_id: key, value, metric: 'price', context: c });

  test('正解と重大不正解を再計算する（max）', () => {
    const r = validateQuestion([opt('A', 100), opt('B', 1000), opt('C', 300)], 'max', 'price');
    assert.equal(r.ok, true);
    assert.equal(r.correct_key, 'B');
    assert.equal(r.severe_key, 'A');
  });

  test('min では逆方向になる', () => {
    const r = validateQuestion([opt('A', 100), opt('B', 1000), opt('C', 300)], 'min', 'price');
    assert.equal(r.correct_key, 'A');
    assert.equal(r.severe_key, 'B');
  });

  test('同値・比較条件不一致・重複を検出する', () => {
    assert.equal(validateQuestion([opt('A', 100), opt('B', 100), opt('C', 10)], 'max', 'price').ok, false);
    assert.equal(validateQuestion([opt('A', 100), opt('B', 50), opt('C', 10, { ...ctx, currency: 'USD' })], 'max', 'price').ok, false);
    assert.equal(validateQuestion([opt('A', 100), { ...opt('B', 50), entity_id: 'A' }, opt('C', 10)], 'max', 'price').ok, false);
  });

  test('価格差不足は警告になる', () => {
    const r = validateQuestion([opt('A', 120), opt('B', 100), opt('C', 80)], 'max', 'price');
    assert.equal(r.ok, true);
    assert.equal(r.warnings.length, 2);
  });
});

describe('ソロモード', () => {
  test('正解0・通常不正解1・重大不正解2点が加算される', () => {
    const { user } = createGuest(db);
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 3, timeLimitSec: null });
    const expected = [0, 1, 2];
    const roles = ['correct', 'wrong', 'severe'] as const;
    let total = 0;
    for (let i = 0; i < 3; i++) {
      const { roundId, pid } = pidFor(id, roles[i]);
      engine.submitAnswer(id, user.id, { round_id: roundId, selected_option_id: pid });
      const v = engine.view(id, user.id);
      assert.equal(v.state, 'REVEAL');
      total += expected[i];
      assert.equal(v.players[0].penalty_total, total);
      engine.soloNext(id, user.id);
    }
    const res = engine.result(id, user.id);
    assert.deepEqual(
      res.rounds.map((r) => r.my_answer_class),
      ['correct', 'wrong', 'severe'],
    );
    assert.equal(res.players[0].grade, '二流'); // 3点
  });

  test('締切前のレスポンスに正解・役割・値が含まれない', () => {
    const { user } = createGuest(db);
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 1, timeLimitSec: null });
    const v = engine.view(id, user.id);
    assert.equal(v.reveal, null);
    const json = JSON.stringify(v);
    for (const word of ['correct_option_id', 'severe', '"role"', 'value_display', 'entity_name', 'source_url', 'explanation']) assert.ok(!json.includes(word), word);
    const res = engine.submitAnswer(id, user.id, { round_id: v.current!.round_id, selected_option_id: v.current!.options[0].id });
    assert.deepEqual(Object.keys(res).sort(), ['accepted', 'duplicate']);
  });

  test('再送は冪等で、ペナルティが二重加算されない', () => {
    const { user } = createGuest(db);
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 2, timeLimitSec: null });
    const { roundId, pid } = pidFor(id, 'severe');
    engine.submitAnswer(id, user.id, { round_id: roundId, selected_option_id: pid });
    assert.throws(() => engine.submitAnswer(id, user.id, { round_id: roundId, selected_option_id: pid }), /受け付けていません/);
    assert.equal(engine.view(id, user.id).players[0].penalty_total, 2);
  });

  test('チャレンジの締切後は未回答として1点', () => {
    const { user } = createGuest(db);
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 2, timeLimitSec: 20 });
    clock += 20_000 + TIMING.answerGraceMs + 1;
    engine.tick();
    const v = engine.view(id, user.id);
    assert.equal(v.state, 'REVEAL');
    assert.equal(v.players[0].penalty_total, 1);
  });

  test('他人のゲームは参照できない', () => {
    const a = createGuest(db).user;
    const b = createGuest(db).user;
    const id = engine.createGame({ mode: 'solo', ownerId: a.id, players: [a], category: null, count: 1, timeLimitSec: null });
    assert.throws(() => engine.view(id, b.id), /参加者ではありません/);
  });

  test('格付け最下位でも累積点を保持する', () => {
    const { user } = createGuest(db);
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 5, timeLimitSec: null });
    for (let i = 0; i < 5; i++) {
      const { roundId, pid } = pidFor(id, 'severe');
      engine.submitAnswer(id, user.id, { round_id: roundId, selected_option_id: pid });
      engine.soloNext(id, user.id);
    }
    const r = engine.result(id, user.id);
    assert.equal(r.players[0].penalty_total, 10);
    assert.equal(r.players[0].grade, '格付け圏外');
  });
});

describe('フレンド対戦', () => {
  function setup(n: number) {
    const users = Array.from({ length: n }, () => createGuest(db).user);
    const room = rooms.create(users[0], { category: null, count: 5, time_limit_sec: 10 });
    for (const u of users.slice(1)) rooms.join(u, { invite_token: room.invite_token });
    return { users, room };
  }

  test('URLトークン・コードで参加でき、人数上限がある', () => {
    const { room } = setup(7);
    const viaCode = createGuest(db).user;
    rooms.join(viaCode, { code: room.join_code.toLowerCase() });
    assert.equal(rooms.view(room.room_id, viaCode).members.length, 8);
    assert.throws(() => rooms.join(createGuest(db).user, { code: room.join_code }), /満員/);
  });

  test('1人では開始できず、ホスト以外は開始できない', () => {
    const host = createGuest(db).user;
    const r = rooms.create(host, {});
    assert.throws(() => rooms.start(r.room_id, host), /2人以上/);
    const guest = createGuest(db).user;
    rooms.join(guest, { invite_token: r.invite_token });
    assert.throws(() => rooms.start(r.room_id, guest), /ホストのみ/);
  });

  test('全員回答で発表、締切で未回答1点、同点は同順位', () => {
    const { users, room } = setup(3);
    const { game_id } = rooms.start(room.room_id, users[0]);
    assert.equal(engine.view(game_id, users[0].id).state, 'PREPARING');
    clock += TIMING.firstPrepareMs;
    engine.tick();
    assert.equal(engine.view(game_id, users[0].id).state, 'QUESTION_OPEN');

    // round 1: 全員正解 → 即発表
    for (const u of users) {
      const { roundId, pid } = pidFor(game_id, 'correct');
      engine.submitAnswer(game_id, u.id, { round_id: roundId, selected_option_id: pid });
    }
    assert.equal(engine.view(game_id, users[0].id).state, 'REVEAL');
    clock += TIMING.defaultRevealSec * 1000;
    engine.tick();
    clock += TIMING.nextPrepareMs;
    engine.tick();

    // round 2: user0 だけ回答し、残りは締切
    const { roundId, pid } = pidFor(game_id, 'correct');
    engine.submitAnswer(game_id, users[0].id, { round_id: roundId, selected_option_id: pid });
    const mid = engine.view(game_id, users[1].id);
    assert.equal(mid.state, 'QUESTION_OPEN');
    assert.equal(mid.players.find((p) => p.user_id === users[0].id)!.answered, true);
    assert.equal(mid.reveal, null);
    clock += 10_000 + TIMING.answerGraceMs + 1;
    engine.tick();
    const v = engine.view(game_id, users[0].id);
    assert.equal(v.state, 'REVEAL');
    const byId = new Map(v.players.map((p) => [p.user_id, p]));
    assert.equal(byId.get(users[0].id)!.penalty_total, 0);
    assert.equal(byId.get(users[1].id)!.penalty_total, 1);
    assert.equal(byId.get(users[1].id)!.rank, 2);
    assert.equal(byId.get(users[2].id)!.rank, 2);
  });

  test('待機中のホスト退出で権限が移譲される', () => {
    const { users, room } = setup(2);
    rooms.leave(room.room_id, users[0]);
    assert.equal(rooms.view(room.room_id, users[1]).host_id, users[1].id);
  });

  test('対戦終了後に再戦できる', () => {
    const { users, room } = setup(2);
    const { game_id } = rooms.start(room.room_id, users[0]);
    for (const u of users) engine.leave(game_id, u.id);
    rooms.rematch(room.room_id, users[0]);
    assert.equal(rooms.view(room.room_id, users[0]).status, 'WAITING');
    const second = rooms.start(room.room_id, users[0]);
    assert.notEqual(second.game_id, game_id);
  });
});

describe('API認可', () => {
  const mk = () => createApp({ db, engine, rooms, ranked: new RankedService(db, engine, () => {}, now), adminToken: 'secret' });

  test('ゲストは競技APIで403、未認証は401', async () => {
    const app = mk();
    assert.equal((await app.request('/api/ranked/queue', { method: 'POST' })).status, 401);
    const { token } = createGuest(db);
    const res = await app.request('/api/ranked/queue', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 403);
  });

  test('一般ユーザーは管理APIを使えない', async () => {
    const app = mk();
    const { token } = createGuest(db);
    const res = await app.request('/api/admin/questions', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 403);
    assert.equal((await app.request('/api/admin/questions', { headers: { 'X-Admin-Token': 'secret' } })).status, 200);
  });

  test('出典欠落・比較条件不一致の候補は公開できない', () => {
    const pending = db.prepare("SELECT id FROM question_versions WHERE review_status = 'PENDING_REVIEW'").all() as { id: string }[];
    assert.equal(pending.length, 2);
    for (const p of pending) assert.throws(() => transitionQuestion(db, p.id, 'approve', 'test'), /出典URL|比較条件/);
  });

  test('未承認問題は出題されない', () => {
    const { user } = createGuest(db);
    const published = (get(db, "SELECT COUNT(*) AS n FROM question_versions WHERE review_status = 'PUBLISHED'") as any).n;
    const id = engine.createGame({ mode: 'solo', ownerId: user.id, players: [user], category: null, count: 20, timeLimitSec: null });
    const rows = db
      .prepare('SELECT v.review_status FROM game_questions g JOIN question_versions v ON v.id = g.question_version_id WHERE g.game_id = ?')
      .all(id) as { review_status: string }[];
    assert.equal(rows.length, published);
    assert.ok(rows.every((r) => r.review_status === 'PUBLISHED'));
  });
});
