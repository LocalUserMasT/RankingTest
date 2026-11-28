import { Hono, type Context } from 'hono';
import { formatValue, type Me } from '@mekiki/shared';
import { all, get, iso, run, uuid, type DB } from './db.ts';
import { bearer, createGuest, isAdminToken, sanitizeNickname, userFromToken, type User } from './auth.ts';
import {
  HttpError,
  approveAssetsForVersion,
  createQuestion,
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

export function createApp(deps: { db: DB; engine: GameEngine; rooms: RoomService; adminToken: string }) {
  const { db, engine, rooms, adminToken } = deps;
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

  app.get('/api/me', (c) => {
    const u = requireUser(c);
    return c.json({ id: u.id, nickname: u.nickname, kind: u.kind } satisfies Me);
  });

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
    return c.json({ id: u.id, nickname, kind: u.kind });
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

  // ---------- ランクマッチ（P1：未実装。認可のみ設計書 14.4.1 どおり） ----------
  const ranked = (c: Context<Env>) => {
    const u = userFromToken(db, bearer(c.req.header('Authorization')));
    if (!u) return c.json({ error: 'ログインが必要です' }, 401);
    if (u.kind !== 'member') return c.json({ error: 'ランクマッチには正式ログインが必要です（ゲストは参加できません）' }, 403);
    return c.json({ error: 'ランクマッチは準備中です' }, 501);
  };
  app.post('/api/ranked/queue', ranked);
  app.get('/api/ranked/queue', ranked);
  app.delete('/api/ranked/queue', ranked);

  // ---------- 通報 ----------
  app.post('/api/reports', async (c) => {
    const u = requireUser(c);
    const b = await body(c);
    const types = ['question', 'image', 'user', 'rights'];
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
      `SELECT v.id, v.question_text, v.review_status, v.created_at, c.name AS category, q.origin, t.template_key
         FROM question_versions v JOIN questions q ON q.id = v.question_id JOIN categories c ON c.id = v.category_id
         JOIN question_templates t ON t.id = v.template_id
        WHERE (? IS NULL OR v.review_status = ?) ORDER BY v.created_at DESC`,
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
      `SELECT v.*, c.name AS category, q.origin, t.template_key, t.comparison_operator, t.metric AS template_metric
         FROM question_versions v JOIN questions q ON q.id = v.question_id JOIN categories c ON c.id = v.category_id
         JOIN question_templates t ON t.id = v.template_id WHERE v.id = ?`,
      id,
    );
    if (!v) throw new HttpError(404, '問題が見つかりません');
    const validation = validateVersion(db, id);
    const options = all(
      db,
      `SELECT o.id, o.display_order, e.name, e.model, f.metric, f.numeric_value, f.unit, f.source_url, f.source_evidence,
              f.review_status AS fact_status, i.id AS image_id, i.storage_key, i.author, i.attribution_text, i.license_code,
              i.license_url, i.source_page_url, i.review_status AS image_status
         FROM question_options o JOIN entities e ON e.id = o.entity_id JOIN entity_facts f ON f.id = o.fact_id
         JOIN images i ON i.id = o.image_id WHERE o.question_version_id = ? ORDER BY o.display_order`,
      id,
    ).map((o) => ({
      ...o,
      image_url: `/media/${o.storage_key}.svg`,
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

  admin.get('/reports', (c) =>
    c.json({ reports: all(db, 'SELECT * FROM reports ORDER BY created_at DESC LIMIT 100').map((r) => ({ ...r, created_at: iso(r.created_at) })) }),
  );

  app.route('/api/admin', admin);
  app.all('/api/*', (c) => c.json({ error: 'Not Found' }, 404));
  return app;
}
