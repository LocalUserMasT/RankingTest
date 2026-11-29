import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { RANKED } from '@mekiki/shared';
import { openDb, get, all, run, type DB } from '../src/db.ts';
import { seedIfEmpty } from '../src/seed.ts';
import { GameEngine, TIMING } from '../src/game.ts';
import { RoomService } from '../src/rooms.ts';
import { RankedService, applyRatings, searchRange } from '../src/ranked.ts';
import { createGuest, login, logout, register, userFromToken, type User } from '../src/auth.ts';
import { createApp } from '../src/app.ts';
import { approveAssetsForVersion, transitionQuestion } from '../src/content.ts';
import {
  createDraft,
  createQuestionSet,
  previewQuestion,
  questionSetForPlay,
  submitDraft,
  updateDraft,
  myQuestions,
} from '../src/ugc.ts';

let db: DB;
let clock: number;
let engine: GameEngine;
let ranked: RankedService;
const now = () => clock;
let seq = 0;

beforeEach(() => {
  db = openDb(':memory:');
  seedIfEmpty(db);
  clock = 1_700_000_000_000;
  engine = new GameEngine(db, () => {}, now);
  ranked = new RankedService(db, engine, () => {}, now);
});

function member(nickname = 'テスト'): { token: string; user: User } {
  seq++;
  return register(db, null, { username: `user${seq}`, password: 'passw0rd!', nickname });
}

function pidFor(gameId: string, role: 'correct' | 'wrong' | 'severe') {
  const g = get(db, 'SELECT round_index FROM games WHERE id = ?', gameId)!;
  const gq = get(db, 'SELECT * FROM game_questions WHERE game_id = ? AND round_index = ?', gameId, g.round_index)!;
  const key = get(db, 'SELECT * FROM question_answers WHERE question_version_id = ?', gq.question_version_id)!;
  const order: { pid: string; oid: string }[] = JSON.parse(gq.option_order);
  const t =
    role === 'correct'
      ? order.find((o) => o.oid === key.correct_option_id)
      : role === 'severe'
        ? order.find((o) => o.oid === key.severe_wrong_option_id)
        : order.find((o) => o.oid !== key.correct_option_id && o.oid !== key.severe_wrong_option_id);
  return { round_id: gq.id, selected_option_id: t!.pid };
}

const state = (gameId: string) => get(db, 'SELECT state FROM games WHERE id = ?', gameId)!.state;

/** ランクマッチを最後まで進める。answer(round) が各プレイヤーの回答役割を返す。 */
function playRanked(gameId: string, players: User[], answer: (round: number, p: number) => 'correct' | 'wrong' | 'severe' | null) {
  for (const p of players) engine.markReady(gameId, p.id);
  assert.equal(state(gameId), 'PREPARING');
  const total = get(db, 'SELECT total_rounds FROM games WHERE id = ?', gameId)!.total_rounds;
  for (let r = 0; r < total; r++) {
    clock += TIMING.firstPrepareMs;
    engine.tick();
    assert.equal(state(gameId), 'QUESTION_OPEN');
    players.forEach((p, i) => {
      const role = answer(r, i);
      if (role) engine.submitAnswer(gameId, p.id, pidFor(gameId, role));
    });
    if (state(gameId) === 'QUESTION_OPEN') {
      clock += RANKED.timeLimitSec * 1000 + TIMING.answerGraceMs + 1;
      engine.tick();
    }
    assert.equal(state(gameId), 'REVEAL');
    clock += RANKED.revealSec * 1000 + 1;
    engine.tick();
  }
  assert.equal(state(gameId), 'FINISHED');
}

describe('正式ログイン（ユーザー名＋パスワード）', () => {
  test('ゲストから登録すると同じプロフィールが昇格し、旧ゲストトークンは無効になる', () => {
    const guest = createGuest(db);
    const { token, user } = register(db, guest.user, { username: 'Mekiki_Taro', password: 'abcd1234' });
    assert.equal(user.id, guest.user.id);
    assert.equal(user.kind, 'member');
    assert.equal(user.nickname, guest.user.nickname); // ニックネームは引き継ぐ
    assert.equal(userFromToken(db, guest.token), null);
    assert.equal(userFromToken(db, token)?.kind, 'member');
    assert.equal(get(db, 'SELECT rating FROM player_ratings WHERE user_id = ?', user.id)!.rating, RANKED.initialRating);
  });

  test('ユーザー名の重複（大文字小文字を区別しない）・形式・弱いパスワードは登録できない', () => {
    register(db, null, { username: 'alice', password: 'abcd1234' });
    assert.throws(() => register(db, null, { username: 'ALICE', password: 'abcd1234' }), /既に使われています/);
    assert.throws(() => register(db, null, { username: 'ab', password: 'abcd1234' }), /3〜20文字/);
    assert.throws(() => register(db, null, { username: 'あいうえお', password: 'abcd1234' }), /半角英数字/);
    assert.throws(() => register(db, null, { username: 'bob', password: 'short1' }), /8文字以上/);
    assert.throws(() => register(db, null, { username: 'carol', password: 'onlyletters' }), /英字と数字/);
  });

  test('ログイン・ログアウト・期限切れ。失敗が続いてもロックしない', () => {
    register(db, null, { username: 'dave', password: 'abcd1234' });
    for (let i = 0; i < 20; i++) assert.throws(() => login(db, { username: 'dave', password: 'wrong999' }, clock), /正しくありません/);
    const ok = login(db, { username: 'Dave', password: 'abcd1234' }, clock);
    assert.ok(userFromToken(db, ok.token, clock));
    assert.equal(userFromToken(db, ok.token, clock + 31 * 86_400_000), null);
    logout(db, ok.token);
    assert.equal(userFromToken(db, ok.token, clock), null);
    // 存在しないユーザー名でも同じ文言
    assert.throws(() => login(db, { username: 'nobody', password: 'abcd1234' }, clock), /ユーザー名またはパスワード/);
  });

  test('/api/me は正式アカウントのユーザー名とレートを返し、メールアドレスは扱わない', async () => {
    const app = createApp({ db, engine, rooms: new RoomService(db, engine), ranked, adminToken: 'secret' });
    const res = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'kanteishi', password: 'abcd1234', nickname: '鑑定士' }),
    });
    assert.equal(res.status, 201);
    const { token } = (await res.json()) as any;
    const me = (await (await app.request('/api/me', { headers: { Authorization: `Bearer ${token}` } })).json()) as any;
    assert.equal(me.kind, 'member');
    assert.equal(me.username, 'kanteishi');
    assert.equal(me.nickname, '鑑定士');
    assert.equal(me.email, undefined);
    assert.equal(me.rating.rating, 1500);
  });
});

describe('ランクマッチ', () => {
  test('ゲストは待機キューに入れない', () => {
    assert.throws(() => ranked.enqueue(createGuest(db).user), (e: any) => e.status === 403);
  });

  test('マッチング→準備完了→対戦→Elo更新（勝ち +16 / 負け -16）', () => {
    const a = member('A').user;
    const b = member('B').user;
    assert.equal(ranked.enqueue(a).status, 'WAITING');
    const s = ranked.enqueue(b);
    assert.equal(s.status, 'MATCHED');
    const gameId = s.game_id!;
    assert.equal(ranked.status(a).game_id, gameId);
    assert.equal(state(gameId), 'MATCHED');
    const g = get(db, 'SELECT * FROM games WHERE id = ?', gameId)!;
    assert.equal(g.total_rounds, Math.min(RANKED.questionCount, engine.availableCount(null, { rankedOnly: true })));
    assert.equal(g.time_limit_sec, RANKED.timeLimitSec);

    playRanked(gameId, [a, b], (_r, p) => (p === 0 ? 'correct' : 'wrong'));
    const ra = get(db, 'SELECT * FROM player_ratings WHERE user_id = ?', a.id)!;
    const rb = get(db, 'SELECT * FROM player_ratings WHERE user_id = ?', b.id)!;
    assert.equal(ra.rating, 1516);
    assert.equal(rb.rating, 1484);
    assert.equal(ra.wins, 1);
    assert.equal(rb.losses, 1);
    // 二重更新されない
    assert.equal(applyRatings(db, gameId, clock), null);
    assert.equal(all(db, 'SELECT * FROM rating_history WHERE match_id = ?', gameId).length, 2);
    const result = engine.result(gameId, a.id);
    assert.equal(result.rating_changes?.find((c) => c.user_id === a.id)?.delta, 16);
    // 終了後は再びキューに入れる
    assert.equal(ranked.enqueue(a).status, 'WAITING');
  });

  test('同点は引き分け、同レートならレート変動なし', () => {
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    const gameId = ranked.enqueue(b).game_id!;
    playRanked(gameId, [a, b], () => 'correct');
    const rows = all(db, 'SELECT * FROM player_ratings WHERE user_id IN (?, ?)', a.id, b.id);
    assert.ok(rows.every((r) => r.rating === 1500 && r.draws === 1));
  });

  test('重大不正解は勝敗のペナルティにのみ影響し、レートを直接減らさない', () => {
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    const gameId = ranked.enqueue(b).game_id!;
    playRanked(gameId, [a, b], (_r, p) => (p === 0 ? 'wrong' : 'severe'));
    assert.equal(get(db, 'SELECT rating FROM player_ratings WHERE user_id = ?', b.id)!.rating, 1484);
  });

  test('対戦途中の離脱は敗北扱いで即終了', () => {
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    const gameId = ranked.enqueue(b).game_id!;
    engine.markReady(gameId, a.id);
    engine.markReady(gameId, b.id);
    clock += TIMING.firstPrepareMs;
    engine.tick();
    engine.leave(gameId, a.id);
    assert.equal(state(gameId), 'FINISHED');
    assert.equal(get(db, 'SELECT outcome FROM rating_history WHERE match_id = ? AND user_id = ?', gameId, a.id)!.outcome, 'loss');
    assert.equal(get(db, 'SELECT outcome FROM rating_history WHERE match_id = ? AND user_id = ?', gameId, b.id)!.outcome, 'win');
    // 結果の順位も勝者が1位（離脱者は累積点が少なくても下位）
    run(db, 'UPDATE game_players SET penalty_total = 5 WHERE game_id = ? AND user_id = ?', gameId, b.id);
    const players = engine.result(gameId, b.id).players;
    assert.equal(players[0].user_id, b.id);
    assert.equal(players[0].rank, 1);
    assert.equal(players[1].rank, 2);
  });

  test('準備完了しない相手とは無効試合になり、準備済みの側は再検索に戻る', () => {
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    const gameId = ranked.enqueue(b).game_id!;
    engine.markReady(gameId, a.id);
    clock += RANKED.readyTimeoutSec * 1000 + 1;
    engine.tick();
    assert.equal(state(gameId), 'CANCELLED');
    assert.equal(ranked.status(a).status, 'WAITING');
    assert.equal(ranked.status(b).status, 'IDLE');
    assert.equal(all(db, 'SELECT * FROM rating_history').length, 0);
  });

  test('レート差が大きいと待機時間に応じて範囲が広がってからマッチする', () => {
    assert.equal(searchRange(0), 100);
    assert.equal(searchRange(10_000), 150);
    assert.equal(searchRange(600_000), RANKED.maxRange);
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    run(db, 'UPDATE player_ratings SET rating = 1700 WHERE user_id = ?', b.id);
    assert.equal(ranked.enqueue(b).status, 'WAITING');
    for (let t = 0; t < 2; t++) {
      clock += 10_000;
      ranked.status(a);
      ranked.status(b);
      ranked.match();
    }
    assert.equal(ranked.status(a).status, 'MATCHED');
  });

  test('ポーリングが途絶えた待機者とはマッチしない', () => {
    const a = member().user;
    const b = member().user;
    ranked.enqueue(a);
    clock += 16_000;
    assert.equal(ranked.enqueue(b).status, 'WAITING');
    assert.equal(ranked.status(a).status, 'IDLE');
  });

  test('競技承認済みの問題がなければ待機できない', () => {
    run(db, 'UPDATE question_versions SET ranked_eligible = 0');
    assert.throws(() => ranked.enqueue(member().user), (e: any) => e.status === 422);
  });

  test('ランキングは対戦済みの正式アカウントのみ・同レートは同順位', () => {
    const a = member('A').user;
    const b = member('B').user;
    ranked.enqueue(a);
    const gameId = ranked.enqueue(b).game_id!;
    playRanked(gameId, [a, b], () => 'correct');
    const lb = ranked.leaderboard(a.id);
    assert.equal(lb.entries.length, 2);
    assert.ok(lb.entries.every((e) => e.rank === 1));
    assert.equal(lb.me?.user_id, a.id);
  });
});

describe('ユーザー作問（文字のみ）', () => {
  const src = (n: string) => `https://example.com/${encodeURIComponent(n)}`;
  const input = (extra: Record<string, unknown> = {}) => ({
    category: 'car',
    template_key: 'max_price',
    context: { price_type: 'original_msrp', currency: 'JPY' },
    options: [
      { name: 'ホンダ S800', note: '1966年', value: 658_000, source_url: src('s800') },
      { name: 'マツダ コスモスポーツ', note: '1967年', value: 1_480_000, source_url: src('cosmo') },
      { name: 'スバル 360', note: '1958年', value: 425_000, source_url: src('360') },
    ],
    explanation: 'ロータリーエンジン搭載のコスモスポーツが最も高価だった。',
    ...extra,
  });

  test('ゲストは作問できない', () => {
    assert.throws(() => createDraft(db, createGuest(db).user, input()), (e: any) => e.status === 403);
  });

  test('プレビューは入力値から正解・大外れを自動算出し、問題文はテンプレートから作る', () => {
    const u = member().user;
    const p = previewQuestion(db, u, input());
    assert.deepEqual(p.errors, []);
    assert.equal(p.question_text, '発売当時の価格が最も高いものは？');
    assert.equal(p.options.find((o) => o.role === 'correct')?.name, 'マツダ コスモスポーツ');
    assert.equal(p.options.find((o) => o.role === 'severe')?.name, 'スバル 360');
    assert.equal(p.options[1].value_display, '148万円');
    const noSrc = input({ options: input().options.map((o) => ({ ...o, source_url: '' })) });
    assert.ok(previewQuestion(db, u, noSrc).warnings.some((w) => w.includes('出典URL')));
  });

  test('公式問題の素材・値は作問機能から見えない', async () => {
    const app = createApp({ db, engine, rooms: new RoomService(db, engine), ranked, adminToken: 'secret' });
    const { token } = member();
    const res = await app.request('/api/library/entities?category=car&template=max_price', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 404);
    // 公式問題と同じ名前を入力しても公式の対象・値は使われず、入力値だけで判定される
    const u = member().user;
    const officialEntities = get(db, 'SELECT COUNT(*) AS n FROM entities WHERE owner_id IS NULL')!.n;
    const p = previewQuestion(db, u, input({ options: [
      { name: 'レクサス LFA', value: 1, source_url: src('a') },
      { name: 'トヨタ 2000GT', value: 2, source_url: src('b') },
      { name: 'ホンダ N360', value: 3, source_url: src('c') },
    ] }));
    assert.equal(p.options.find((o) => o.role === 'correct')?.name, 'ホンダ N360');
    assert.ok(!JSON.stringify(p).includes('3,750'));
    createDraft(db, u, input());
    assert.equal(get(db, 'SELECT COUNT(*) AS n FROM entities WHERE owner_id IS NULL')!.n, officialEntities);
  });

  test('同名・同値・不正な出典URL・解説のURL・自作の重複は拒否される', () => {
    const u = member().user;
    const opts = input().options;
    assert.throws(() => createDraft(db, u, input({ options: [opts[0], { ...opts[1], name: 'ホンダ　S800' }, opts[2]] })), /同じ名前/);
    assert.throws(() => createDraft(db, u, input({ options: [opts[0], { ...opts[1], value: 658_000 }, opts[2]] })), /同値/);
    assert.throws(() => createDraft(db, u, input({ options: [{ ...opts[0], source_url: 'javascript:alert(1)' }, opts[1], opts[2]] })), /http/);
    assert.throws(() => createDraft(db, u, input({ explanation: '詳しくは https://example.com' })), /URL/);
    assert.throws(() => createDraft(db, u, input({ options: [{ ...opts[0], value: 'abc' }, opts[1], opts[2]] })), /数値/);
    createDraft(db, u, input());
    assert.throws(() => createDraft(db, u, input()), /既に作成/);
  });

  test('出典URLがないと公開申請できない', () => {
    const u = member().user;
    const { version_id } = createDraft(db, u, input({ options: input().options.map((o, i) => (i === 0 ? { ...o, source_url: null } : o)) }));
    assert.throws(() => submitDraft(db, u, version_id), /出典URL/);
  });

  test('下書きの編集で選択肢が置き換わり、古い対象・事実は残らない', () => {
    const u = member().user;
    const { version_id } = createDraft(db, u, input());
    const before = get(db, 'SELECT COUNT(*) AS n FROM entities WHERE owner_id = ?', u.id)!.n;
    updateDraft(db, u, version_id, input({ template_key: 'min_price' }));
    assert.equal(get(db, 'SELECT COUNT(*) AS n FROM entities WHERE owner_id = ?', u.id)!.n, before);
    const q = myQuestions(db, u)[0];
    assert.equal(q.question_text, '発売当時の価格が最も低いものは？');
    assert.equal(q.options[0].name, 'ホンダ S800');
  });

  test('下書き→申請→審査→公開で文字の選択肢として出題され、問題セットで遊べる', () => {
    const { user: u } = member('作問者');
    const other = member('他人').user;
    const { version_id } = createDraft(db, u, input());
    assert.throws(() => updateDraft(db, other, version_id, input()), (e: any) => e.status === 404);
    assert.throws(
      () => engine.createGame({ mode: 'solo', ownerId: u.id, players: [u], category: null, count: 1, timeLimitSec: null, questionIds: [version_id] }),
      (e: any) => e.status === 422,
    );
    submitDraft(db, u, version_id);
    assert.equal(myQuestions(db, u)[0].status, 'PENDING_REVIEW');
    // 値・出典は運営が確認してから承認する
    assert.throws(() => transitionQuestion(db, version_id, 'approve', 'admin'), /未承認/);
    approveAssetsForVersion(db, version_id, 'admin');
    transitionQuestion(db, version_id, 'approve', 'admin');
    transitionQuestion(db, version_id, 'publish', 'admin');

    const set = createQuestionSet(db, u, { title: '旧車の目利き', description: 'テスト', question_ids: [version_id] });
    const play = questionSetForPlay(db, set.slug);
    const gameId = engine.createGame({
      mode: 'solo',
      ownerId: other.id,
      players: [other],
      category: null,
      count: play.questionIds.length,
      timeLimitSec: null,
      questionIds: play.questionIds,
      setId: play.id,
    });
    const v = engine.view(gameId, other.id);
    assert.equal(v.current?.source, 'community');
    assert.ok(v.current?.options.every((o) => o.image_url === null && typeof o.text === 'string'));
    // 出題中は値・正解を返さない
    assert.ok(!JSON.stringify(v).includes('1480000') && !JSON.stringify(v).includes('148万'));
    assert.deepEqual(engine.credits(gameId, v.current!.round_id, other.id), []);
    engine.submitAnswer(gameId, other.id, pidFor(gameId, 'correct'));
    const after = engine.view(gameId, other.id);
    assert.equal(after.reveal?.options.find((o) => o.role === 'correct')?.text, 'マツダ コスモスポーツ');
    assert.equal(myQuestions(db, u)[0].plays, 1);
    assert.equal(myQuestions(db, u)[0].correct_rate, 1);
  });

  test('問題セットには公開済みの自作問題しか入れられない', () => {
    const u = member().user;
    const official = get(db, "SELECT id FROM question_versions WHERE review_status = 'PUBLISHED' LIMIT 1")!.id;
    assert.throws(() => createQuestionSet(db, u, { title: 't', question_ids: [official] }), /自作問題のみ/);
  });
});
