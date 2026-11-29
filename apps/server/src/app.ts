import { Hono, type Context } from 'hono';
import { formatValue, type Me } from '@mekiki/shared';
import { all, get, iso, run, uuid, type DB } from './db.ts';
import {
  bearer,
  changePassword,
  createGuest,
  isAdminToken,
  login,
  logout,
  register,
  sanitizeNickname,
  userFromToken,
  type User,
} from './auth.ts';
import { RankedService, ratingInfo } from './ranked.ts';
import {
  createDraft,
  createQuestionSet,
  deleteDraft,
  deleteQuestionSet,
  getQuestionSet,
  listTemplates,
  myQuestionSets,
  myQuestions,
  previewQuestion,
  questionSetForPlay,
  submitDraft,
  updateDraft,
} from './ugc.ts';
import {
  HttpError,
  approveAssetsForVersion,
  createQuestion,
  logReview,
  publishBlockers,
  suspendImage,
  transitionQuestion,
  validateVersion,
  type QuestionInput,
} from './content.ts';
import { renderPlaceholder } from './assets.ts';
import type { GameEngine } from './game.ts';
import type { RoomService } from './rooms.ts';

export const CHECKLIST_SIZE = 9; // 設計書 10.2 の承認チェックリスト項目数

type Env = { Variables: { user: User } };

export function createApp(deps: { db: DB; engine: GameEngine; rooms: RoomService; ranked: RankedService; adminToken: string }) {
  const { db, engine, rooms, ranked, adminToken } = deps;
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as any);
    console.error(err);
    return c.json({ error: 'サーバーエラーが発生しました' }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
  });

  const body = async (c: Context): Promise<any> => {
    try {
      return await c.req.json();
    } catch {
      return {};
    }
  };

  const requireUser = (c: Context<Env>): User => {
    const user = userFromToken(db, bearer(c.req.header('Authorization')));
    if (!user) throw new HttpError(401, 'セッションがありません。ページを再読み込みしてください');
    return user;
  };

  // ---------- 認証 ----------
  app.post('/api/auth/guest', (c) => {
    const { token, user } = createGuest(db);
    return c.json({ token, user });
  });

  const meView = (u: User): Me => ({
    id: u.id,
    nickname: u.nickname,
    kind: u.kind,
    username: u.kind === 'member' ? (get(db, 'SELECT username FROM credentials WHERE user_id = ?', u.id)?.username ?? null) : null,
    rating: u.kind === 'member' ? ratingInfo(db, u.id) : null,
  });

  const optionalUser = (c: Context<Env>) => userFromToken(db, bearer(c.req.header('Authorization')));

  // 正式ログイン（設計書 15.1）。ゲストで登録した場合は同じプロフィールを昇格させる。
  app.post('/api/auth/register', async (c) => {
    const { token, user } = register(db, optionalUser(c), await body(c));
    return c.json({ token, user: meView(user) }, 201);
  });
  app.post('/api/auth/login', async (c) => {
    const { token, user } = login(db, await body(c));
    return c.json({ token, user: meView(user) });
  });
  app.post('/api/auth/logout', (c) => {
    logout(db, bearer(c.req.header('Authorization')));
    return c.json({ ok: true });
  });
  app.post('/api/auth/password', async (c) => {
    changePassword(db, requireUser(c), bearer(c.req.header('Authorization')), await body(c));
    return c.json({ ok: true });
  });

  app.get('/api/me', (c) => c.json(meView(requireUser(c))));

  app.patch('/api/me', async (c) => {
    const u = requireUser(c);
    const nickname = sanitizeNickname((await body(c)).nickname);
    run(db, 'UPDATE profiles SET nickname = ? WHERE id = ?', nickname, u.id);
    // 待機中・進行中の対戦の表示名も更新
    run(
      db,
      `UPDATE game_players SET nickname = ? WHERE user_id = ? AND game_id IN (SELECT id FROM games WHERE state <> 'FINISHED')`,
      nickname,
      u.id,
    );
    return c.json(meView({ ...u, nickname }));
  });

  // ---------- 公開情報 ----------
  app.get('/api/categories', (c) => {
    const rows = all(
      db,
      `SELECT c.slug, c.name, (SELECT COUNT(*) FROM question_versions v WHERE v.category_id = c.id AND v.review_status = 'PUBLISHED') AS question_count
         FROM categories c ORDER BY c.sort_order`,
    );
    return c.json({ categories: rows, total: engine.availableCount(null) });
  });

  // ---------- ソロ ----------
  app.post('/api/solo/games', async (c) => {
    const u = requireUser(c);
    const b = await body(c);
    const category = typeof b.category === 'string' && b.category ? b.category : null;
    const count = [5, 10, 20].includes(b.count) ? b.count : 10;
    const timeLimit = b.time_limit_sec === 20 ? 20 : null; // 練習: 制限なし / チャレンジ: 20秒
    if (typeof b.set_slug === 'string' && b.set_slug) {
      // 問題セットに挑戦（設計書 7.4）。セット内の公開済み問題を順に出題する。
      const set = questionSetForPlay(db, b.set_slug);
      const id = engine.createGame({
        mode: 'solo',
        ownerId: u.id,
        players: [u],
        category: null,
        count: set.questionIds.length,
        timeLimitSec: timeLimit,
        questionIds: set.questionIds,
        setId: set.id,
      });
      return c.json({ game_id: id }, 201);
    }
    const id = engine.createGame({ mode: 'solo', ownerId: u.id, players: [u], category, count, timeLimitSec: timeLimit });
    return c.json({ game_id: id }, 201);
  });

  // ---------- ゲーム共通 ----------
  app.get('/api/games/:id', (c) => c.json(engine.view(c.req.param('id'), requireUser(c).id)));
  app.post('/api/games/:id/answers', async (c) =>
    c.json(engine.submitAnswer(c.req.param('id'), requireUser(c).id, await body(c))),
  );
  app.post('/api/games/:id/next', (c) => {
    engine.soloNext(c.req.param('id'), requireUser(c).id);
    return c.json({ ok: true });
  });
  app.post('/api/games/:id/ready', (c) => {
    engine.markReady(c.req.param('id'), requireUser(c).id);
    return c.json({ ok: true });
  });
  app.post('/api/games/:id/leave', (c) => {
    engine.leave(c.req.param('id'), requireUser(c).id);
    return c.json({ ok: true });
  });
  app.get('/api/games/:id/result', (c) => c.json(engine.result(c.req.param('id'), requireUser(c).id)));
  app.get('/api/games/:id/rounds/:roundId/credits', (c) =>
    c.json({ credits: engine.credits(c.req.param('id'), c.req.param('roundId'), requireUser(c).id) }),
  );

  // ---------- フレンド対戦 ----------
  app.post('/api/rooms', async (c) => c.json(rooms.create(requireUser(c), (await body(c)).settings), 201));
  app.post('/api/rooms/join', async (c) => c.json(rooms.join(requireUser(c), await body(c))));
  app.get('/api/rooms/:id', (c) => c.json(rooms.view(c.req.param('id'), requireUser(c))));
  app.patch('/api/rooms/:id/settings', async (c) =>
    c.json(rooms.updateSettings(c.req.param('id'), requireUser(c), (await body(c)).settings ?? {})),
  );
  app.post('/api/rooms/:id/start', (c) => c.json(rooms.start(c.req.param('id'), requireUser(c))));
  app.post('/api/rooms/:id/leave', (c) => {
    rooms.leave(c.req.param('id'), requireUser(c));
    return c.json({ ok: true });
  });
  app.post('/api/rooms/:id/rematch', (c) => {
    rooms.rematch(c.req.param('id'), requireUser(c));
    return c.json({ ok: true });
  });

  // ---------- ランクマッチ（設計書 6 章）。未認証は401、ゲストは403（設計書 14.4.1） ----------
  const member = (c: Context<Env>) => RankedService.requireMember(optionalUser(c));
  app.post('/api/ranked/queue', (c) => c.json(ranked.enqueue(member(c))));
  app.get('/api/ranked/queue', (c) => c.json(ranked.status(member(c))));
  app.delete('/api/ranked/queue', (c) => c.json(ranked.cancel(member(c))));
  app.get('/api/ranked/history', (c) => c.json({ history: ranked.history(member(c).id) }));
  // ランキングは誰でも閲覧できる（レートを持つのは正式アカウントのみ）
  app.get('/api/leaderboard', (c) => c.json(ranked.leaderboard(optionalUser(c)?.id ?? null)));

  // ---------- ユーザー作問（設計書 7 章 / 14.2）。作問・申請は正式ログイン必須 ----------
  app.get('/api/templates', (c) => c.json({ templates: listTemplates(db) }));
  // 作問は文字だけの3択。公式問題の素材ライブラリはユーザーに公開しない（公式問題はプレイ以外で見られない）。
  app.post('/api/questions/preview', async (c) => c.json(previewQuestion(db, member(c), await body(c))));
  app.post('/api/questions', async (c) => c.json(createDraft(db, member(c), await body(c)), 201));
  app.patch('/api/questions/:id', async (c) => c.json(updateDraft(db, member(c), c.req.param('id'), await body(c))));
  app.post('/api/questions/:id/submit', (c) => c.json(submitDraft(db, member(c), c.req.param('id'))));
  app.delete('/api/questions/:id', (c) => {
    deleteDraft(db, member(c), c.req.param('id'));
    return c.json({ ok: true });
  });
  app.get('/api/my/questions', (c) => c.json({ questions: myQuestions(db, member(c)) }));
  app.post('/api/question-sets', async (c) => c.json(createQuestionSet(db, member(c), await body(c)), 201));
  app.get('/api/my/question-sets', (c) => c.json({ sets: myQuestionSets(db, member(c)) }));
  app.delete('/api/question-sets/:id', (c) => {
    deleteQuestionSet(db, member(c), c.req.param('id'));
    return c.json({ ok: true });
  });
  // 問題セットの概要は共有URLから誰でも見られる（ゲストも挑戦可能）
  app.get('/api/challenges/:slug', (c) => c.json(getQuestionSet(db, c.req.param('slug'), requireUser(c).id)));

  // ---------- 通報 ----------
  app.post('/api/reports', async (c) => {
    const u = requireUser(c);
    const b = await body(c);
    const types = ['question', 'image', 'user', 'rights', 'question_set'];
    if (!types.includes(b.target_type) || typeof b.target_id !== 'string' || typeof b.reason !== 'string' || !b.reason.trim()) {
      throw new HttpError(400, '通報内容が不正です');
    }
    run(
      db,
      'INSERT INTO reports (id, reporter_id, target_type, target_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uuid(),
      u.id,
      b.target_type,
      b.target_id.slice(0, 100),
      b.reason.trim().slice(0, 1000),
      'OPEN',
      Date.now(),
    );
    return c.json({ ok: true }, 201);
  });

  // ---------- 画像配信 ----------
  app.get('/media/:file', (c) => {
    const key = c.req.param('file').replace(/\.svg$/, '');
    if (!/^[a-f0-9]{24}$/.test(key)) return c.notFound();
    const svg = renderPlaceholder(db, key);
    if (!svg) return c.notFound();
    return c.body(svg, 200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  });

  // ---------- 管理者 ----------
  const admin = new Hono<Env>();
  admin.use('*', async (c, next) => {
    if (!isAdminToken(adminToken, c.req.header('X-Admin-Token'))) throw new HttpError(403, '管理者権限が必要です');
    await next();
  });

  admin.get('/dashboard', (c) => {
    const byStatus = all(db, 'SELECT review_status AS status, COUNT(*) AS n FROM question_versions GROUP BY review_status');
    const reports = get(db, "SELECT COUNT(*) AS n FROM reports WHERE status = 'OPEN'")!.n;
    const games = get(db, 'SELECT COUNT(*) AS n FROM games')!.n;
    const logs = all(db, 'SELECT * FROM review_logs ORDER BY created_at DESC LIMIT 15').map((l) => ({ ...l, created_at: iso(l.created_at) }));
    return c.json({ by_status: byStatus, open_reports: reports, games, recent_logs: logs });
  });

  admin.get('/questions', (c) => {
    const status = c.req.query('status');
    const rows = all(
      db,
      `SELECT v.id, v.question_text, v.review_status, v.created_at, v.ranked_eligible, c.name AS category, q.origin, q.visibility,
              t.template_key, p.nickname AS creator
         FROM question_versions v JOIN questions q ON q.id = v.question_id JOIN categories c ON c.id = v.category_id
         JOIN question_templates t ON t.id = v.template_id LEFT JOIN profiles p ON p.id = q.creator_id
        WHERE (? IS NULL OR v.review_status = ?) AND v.review_status <> 'DRAFT' ORDER BY v.created_at DESC`,
      status ?? null,
      status ?? null,
    );
    return c.json({
      questions: rows.map((r) => {
        const v = validateVersion(db, r.id);
        return {
          ...r,
          created_at: iso(r.created_at),
          errors: v.errors.length,
          warnings: v.warnings.length,
          blockers: publishBlockers(db, r.id).length,
        };
      }),
    });
  });

  admin.get('/questions/:id', (c) => {
    const id = c.req.param('id');
    const v = get(
      db,
      `SELECT v.*, c.name AS category, q.origin, q.visibility, p.nickname AS creator, t.template_key, t.comparison_operator,
              t.metric AS template_metric
         FROM question_versions v JOIN questions q ON q.id = v.question_id JOIN categories c ON c.id = v.category_id
         JOIN question_templates t ON t.id = v.template_id LEFT JOIN profiles p ON p.id = q.creator_id WHERE v.id = ?`,
      id,
    );
    if (!v) throw new HttpError(404, '問題が見つかりません');
    const validation = validateVersion(db, id);
    const options = all(
      db,
      `SELECT o.id, o.display_order, e.name, e.model, f.metric, f.numeric_value, f.unit, f.source_url, f.source_evidence,
              f.review_status AS fact_status, o.image_id, i.storage_key, i.author, i.attribution_text, i.license_code,
              i.license_url, i.source_page_url, i.review_status AS image_status
         FROM question_options o JOIN entities e ON e.id = o.entity_id JOIN entity_facts f ON f.id = o.fact_id
         LEFT JOIN images i ON i.id = o.image_id WHERE o.question_version_id = ? ORDER BY o.display_order`,
      id,
    ).map((o) => ({
      ...o,
      image_url: o.storage_key ? `/media/${o.storage_key}.svg` : null,
      value_display: formatValue(o.metric, o.numeric_value, o.unit),
      computed_role: o.id === validation.correct_key ? 'correct' : o.id === validation.severe_key ? 'severe' : validation.ok ? 'wrong' : null,
    }));
    const logs = all(db, "SELECT * FROM review_logs WHERE target_type = 'question_version' AND target_id = ? ORDER BY created_at DESC", id).map(
      (l) => ({ ...l, created_at: iso(l.created_at) }),
    );
    return c.json({
      ...v,
      created_at: iso(v.created_at),
      comparison_context: JSON.parse(v.comparison_context),
      options,
      validation,
      blockers: publishBlockers(db, id),
      logs,
    });
  });

  admin.post('/questions/:id/review', async (c) => {
    const b = await body(c);
    if (!['approve', 'needs_revision', 'reject'].includes(b.action)) throw new HttpError(400, '操作が不正です');
    if (b.action === 'approve') {
      const ok = Array.isArray(b.checklist) && b.checklist.length === CHECKLIST_SIZE && b.checklist.every((x: unknown) => x === true);
      if (!ok) throw new HttpError(400, '承認チェックリストをすべて確認してください');
    }
    return c.json({ status: transitionQuestion(db, c.req.param('id'), b.action, 'admin', b.reason) });
  });
  for (const action of ['publish', 'suspend', 'resubmit'] as const) {
    admin.post(`/questions/:id/${action}`, async (c) =>
      c.json({ status: transitionQuestion(db, c.req.param('id'), action, 'admin', (await body(c)).reason) }),
    );
  }
  admin.post('/questions/:id/approve-assets', (c) => {
    approveAssetsForVersion(db, c.req.param('id'), 'admin');
    return c.json({ ok: true, blockers: publishBlockers(db, c.req.param('id')) });
  });
  admin.post('/images/:id/suspend', async (c) => {
    const reason = String((await body(c)).reason ?? '').trim();
    if (!reason) throw new HttpError(400, '理由を入力してください');
    return c.json({ suspended_questions: suspendImage(db, c.req.param('id'), 'admin', reason) });
  });

  /** AI 生成候補（設計書 8.4 形式）の取り込み。すべて審査待ちとして保存し、素材も未承認のままにする。 */
  admin.post('/candidates/import', async (c) => {
    const b = await body(c);
    const list: QuestionInput[] = Array.isArray(b) ? b : Array.isArray(b.candidates) ? b.candidates : [b];
    if (list.length === 0 || list.length > 50) throw new HttpError(400, '1回の取り込みは1〜50件です');
    const results = list.map((input, i) => {
      try {
        const r = createQuestion(db, input, { origin: 'ai_import', status: 'PENDING_REVIEW', assetsApproved: false, reviewer: 'admin' });
        return { index: i, ok: true, version_id: r.version_id, validation: r.validation };
      } catch (e) {
        return { index: i, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    });
    return c.json({ results });
  });

  /** 競技採用・解除（設計書 14.3）。公式採用とは独立して管理する（設計書 7.5） */
  admin.post('/questions/:id/ranked-approval', async (c) => {
    const id = c.req.param('id');
    const eligible = (await body(c)).eligible === true;
    const v = get(db, 'SELECT review_status FROM question_versions WHERE id = ?', id);
    if (!v) throw new HttpError(404, '問題が見つかりません');
    if (eligible && v.review_status !== 'PUBLISHED') throw new HttpError(409, '競技採用できるのは公開中の問題のみです');
    run(db, 'UPDATE question_versions SET ranked_eligible = ? WHERE id = ?', eligible ? 1 : 0, id);
    logReview(db, 'admin', 'question_version', id, eligible ? 'ranked_approve' : 'ranked_revoke', null);
    return c.json({ ranked_eligible: eligible });
  });

  admin.get('/question-sets', (c) =>
    c.json({
      sets: all(
        db,
        `SELECT s.id, s.slug, s.title, s.description, s.review_status, s.created_at, p.nickname AS creator,
                (SELECT COUNT(*) FROM question_set_items i WHERE i.set_id = s.id) AS question_count
           FROM question_sets s JOIN profiles p ON p.id = s.creator_id WHERE s.review_status <> 'DELETED'
          ORDER BY s.created_at DESC LIMIT 100`,
      ).map((r) => ({ ...r, created_at: iso(r.created_at) })),
    }),
  );
  admin.post('/question-sets/:id/:action{suspend|restore}', async (c) => {
    const id = c.req.param('id');
    const action = c.req.param('action');
    const reason = String((await body(c)).reason ?? '').trim();
    if (action === 'suspend' && !reason) throw new HttpError(400, '理由を入力してください');
    const r = run(db, "UPDATE question_sets SET review_status = ? WHERE id = ? AND review_status <> 'DELETED'", action === 'suspend' ? 'SUSPENDED' : 'ACTIVE', id);
    if (!r.changes) throw new HttpError(404, '問題セットが見つかりません');
    logReview(db, 'admin', 'question_set', id, action, reason || null);
    return c.json({ ok: true });
  });

  admin.get('/reports', (c) =>
    c.json({ reports: all(db, 'SELECT * FROM reports ORDER BY created_at DESC LIMIT 100').map((r) => ({ ...r, created_at: iso(r.created_at) })) }),
  );

  app.route('/api/admin', admin);
  app.all('/api/*', (c) => c.json({ error: 'Not Found' }, 404));
  return app;
}
