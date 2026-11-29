import { randomBytes } from 'node:crypto';
import {
  PRICE_TYPE_LABEL,
  YEAR_BASIS_LABEL,
  formatValue,
  type MyQuestion,
  type QuestionPreview,
  type QuestionSetSummary,
  type TemplateInfo,
  type UserOptionInput,
  type UserQuestionContext,
} from '@mekiki/shared';
import { all, get, iso, run, tx, uuid, type DB, type Row } from './db.ts';
import { HttpError, logReview, validateVersion } from './content.ts';
import { fingerprint, validateQuestion } from './validation.ts';
import type { User } from './auth.ts';

// ユーザー作問（設計書 7 章を一部変更）。
// - 作問・公開申請は正式ログイン必須。
// - 現段階では文字だけの3択（画像の添付は今後の機能として追加予定）。
//   公式問題の素材ライブラリは使わないので、作問機能から公式問題の内容を見ることはできない。
// - 作問者は各選択肢の名前・値・出典を入力するだけ。正解・重大不正解は入力値からサーバーが自動算出し、
//   ユーザーが任意に指定することはできない（設計書 7.1）。
// - 問題文は自由記述させず、テンプレートと比較条件から生成する（設計書 7.2）。
// - 値と出典は運営の審査で確認してから公開する。

const PRICE_PHRASE: Record<string, string> = {
  original_msrp: '発売当時の価格',
  msrp: '参考小売価格',
  auction_with_premium: '落札価格',
};

const TEMPLATE_LABEL: Record<string, string> = {
  max_price: '最も価格が高いものは？',
  min_price: '最も価格が低いものは？',
  max_auction: '最も高額で落札されたものは？',
  oldest: '最も古いものは？',
  newest: '最も新しいものは？',
};

const NG_WORDS = ['死ね', '殺す', 'ころす', 'しね', 'fuck', 'shit', 'nigger', 'ちんこ', 'まんこ', 'セックス'];
const MAX_OPEN_DRAFTS = 30;
const USER_EVIDENCE = '作問者の入力（運営が出典を確認）';

export function requireMember(user: User): User {
  if (user.kind !== 'member') throw new HttpError(403, '作問には正式ログインが必要です');
  return user;
}

/** 自由入力のテキスト検査：制御文字・山括弧の除去、文字数、禁止語、URL（設計書 7.4） */
export function cleanText(input: unknown, label: string, min: number, max: number): string {
  if (input == null) input = '';
  if (typeof input !== 'string') throw new HttpError(400, `${label}が不正です`);
  const s = input.replace(/[\u0000-\u0009\u000b-\u001f\u007f<>]/g, '').trim();
  const len = [...s].length;
  if (len < min) throw new HttpError(400, `${label}を入力してください`);
  if (len > max) throw new HttpError(400, `${label}は${max}文字以内にしてください`);
  const lower = s.toLowerCase();
  if (NG_WORDS.some((w) => lower.includes(w))) throw new HttpError(400, `${label}に使用できない語句が含まれています`);
  if (/https?:\/\/|www\./i.test(s)) throw new HttpError(400, `${label}にURLは入力できません`);
  return s;
}

function cleanSourceUrl(input: unknown, label: string): string | null {
  if (input == null || input === '') return null;
  if (typeof input !== 'string') throw new HttpError(400, `${label}が不正です`);
  const s = input.trim();
  if (s.length > 500 || !/^https?:\/\/[^\s<>"]+$/i.test(s)) throw new HttpError(400, `${label}は http(s):// から始まるURLで入力してください`);
  return s;
}

export function listTemplates(db: DB): TemplateInfo[] {
  return all(db, 'SELECT template_key, metric, comparison_operator FROM question_templates ORDER BY rowid').map((t) => ({
    key: t.template_key,
    label: TEMPLATE_LABEL[t.template_key] ?? t.template_key,
    metric: t.metric,
    operator: t.comparison_operator,
  }));
}

interface DraftInput {
  category?: unknown;
  template_key?: unknown;
  context?: unknown;
  options?: unknown;
  explanation?: unknown;
}

interface ResolvedOption {
  name: string;
  note: string | null;
  value: number;
  source_url: string | null;
}

interface ResolvedDraft {
  categoryId: string;
  tpl: Row;
  context: Record<string, unknown>;
  questionText: string;
  options: ResolvedOption[];
  explanation: string;
  errors: string[];
  warnings: string[];
  correct: number | null; // options のインデックス
  severe: number | null;
}

/** 比較条件を組み立てる。3つの選択肢に同じ条件を使うので条件の不一致は起こらない。 */
function buildContext(tpl: Row, raw: UserQuestionContext): Record<string, unknown> {
  if (tpl.metric === 'price') {
    const priceType =
      tpl.template_key === 'max_auction' ? 'auction_with_premium' : raw.price_type === 'msrp' ? 'msrp' : 'original_msrp';
    const currency = raw.currency === 'USD' ? 'USD' : 'JPY';
    return {
      metric: 'price',
      price_type: priceType,
      currency,
      market: currency === 'JPY' ? 'JP' : 'global',
      note: `${PRICE_TYPE_LABEL[priceType]}（${currency === 'JPY' ? '円' : '米ドル'}）`,
    };
  }
  const basis = raw.year_basis === 'completion' ? 'completion' : 'release';
  return { metric: 'year', year_basis: basis, note: YEAR_BASIS_LABEL[basis] };
}

function buildQuestionText(tpl: Row, ctx: Record<string, unknown>): string {
  return String(tpl.prompt_pattern).replace('{context}', PRICE_PHRASE[String(ctx.price_type ?? '')] ?? '価格');
}

/** 入力を検証して正解・重大不正解を算出する（設計書 7.2 手順4〜5） */
function resolveDraft(db: DB, user: User, input: DraftInput, excludeVersionId: string | null): ResolvedDraft {
  const cat = get(db, 'SELECT id FROM categories WHERE slug = ?', String(input.category ?? ''));
  if (!cat) throw new HttpError(400, 'ジャンルを選択してください');
  const tpl = get(db, 'SELECT * FROM question_templates WHERE template_key = ?', String(input.template_key ?? ''));
  if (!tpl) throw new HttpError(400, 'テンプレートを選択してください');
  const context = buildContext(tpl, (input.context && typeof input.context === 'object' ? input.context : {}) as UserQuestionContext);
  const explanation = cleanText(input.explanation, '解説', 0, 300);

  const raw = input.options;
  if (!Array.isArray(raw) || raw.length !== 3) throw new HttpError(400, '選択肢を3つ入力してください');
  const options: ResolvedOption[] = raw.map((o: Partial<UserOptionInput>, i) => {
    const label = `選択肢${'ABC'[i]}`;
    const name = cleanText(o?.name, `${label}の名前`, 1, 40);
    const note = cleanText(o?.note, `${label}の補足`, 0, 40) || null;
    const value = typeof o?.value === 'string' && (o.value as string).trim() !== '' ? Number(o.value) : o?.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, `${label}の値を数値で入力してください`);
    if (tpl.metric === 'price' && (value <= 0 || value > 1e13)) throw new HttpError(400, `${label}の価格は正の値で入力してください`);
    if (tpl.metric === 'year' && (!Number.isInteger(value) || value < -5000 || value > new Date().getFullYear() + 1)) {
      throw new HttpError(400, `${label}の年は整数で入力してください（紀元前はマイナス）`);
    }
    return { name, note, value, source_url: cleanSourceUrl(o?.source_url, `${label}の出典URL`) };
  });

  const errors: string[] = [];
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  if (new Set(options.map((o) => norm(o.name))).size !== 3) errors.push('同じ名前の選択肢があります');

  const v = validateQuestion(
    options.map((o, i) => ({ key: String(i), entity_id: norm(o.name) || String(i), value: o.value, metric: tpl.metric, context })),
    tpl.comparison_operator,
    tpl.metric,
  );
  errors.push(...v.errors);

  // 自分の問題の中で、同じテンプレート・同じ3つの名前の問題は作れない
  const key = options.map((o) => norm(o.name)).sort().join('|');
  const mine = all(
    db,
    `SELECT v.id FROM question_versions v JOIN questions q ON q.id = v.question_id
      WHERE q.creator_id = ? AND v.template_id = ? AND v.review_status <> 'REJECTED' AND v.id <> ?`,
    user.id,
    tpl.id,
    excludeVersionId ?? '',
  );
  for (const m of mine) {
    const names = all(db, 'SELECT e.name FROM question_options o JOIN entities e ON e.id = o.entity_id WHERE o.question_version_id = ?', m.id)
      .map((r) => norm(r.name))
      .sort()
      .join('|');
    if (names === key) {
      errors.push('同じ組み合わせの問題を既に作成しています');
      break;
    }
  }

  const uniq = [...new Set(errors)];
  return {
    categoryId: cat.id,
    tpl,
    context,
    questionText: buildQuestionText(tpl, context),
    options,
    explanation,
    errors: uniq,
    warnings: v.warnings,
    correct: uniq.length ? null : Number(v.correct_key),
    severe: uniq.length ? null : Number(v.severe_key),
  };
}

/** 問題文と、入力値から算出した正解・大外れのプレビュー（設計書 7.2 手順5） */
export function previewQuestion(db: DB, user: User, input: DraftInput & { version_id?: unknown }): QuestionPreview {
  requireMember(user);
  const d = resolveDraft(db, user, input, typeof input.version_id === 'string' ? input.version_id : null);
  return {
    question_text: d.questionText,
    comparison_note: String(d.context.note ?? ''),
    options: d.options.map((o, i) => ({
      name: o.name,
      note: o.note,
      value_display: formatValue(d.tpl.metric, o.value, (d.context.currency as string) ?? null),
      role: d.correct == null ? null : i === d.correct ? 'correct' : i === d.severe ? 'severe' : 'wrong',
    })),
    errors: d.errors,
    warnings: [...d.warnings, ...(d.options.some((o) => !o.source_url) ? ['出典URLが未入力の選択肢があります（公開申請には必須）'] : [])],
  };
}

/** 選択肢ごとに作問者専用の対象・事実を作る（公式の素材とは共有しない）。画像は付けない。 */
function writeOptions(db: DB, user: User, versionId: string, d: ResolvedDraft) {
  d.options.forEach((o, i) => {
    const entityId = uuid();
    const factId = uuid();
    run(
      db,
      "INSERT INTO entities (id, category_id, name, model, release_year, review_status, owner_id) VALUES (?, ?, ?, ?, NULL, 'PENDING', ?)",
      entityId,
      d.categoryId,
      o.name,
      o.note,
      user.id,
    );
    run(
      db,
      `INSERT INTO entity_facts (id, entity_id, metric, numeric_value, unit, comparison_context, source_url, source_evidence, review_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      factId,
      entityId,
      d.tpl.metric,
      o.value,
      (d.context.currency as string) ?? null,
      JSON.stringify(d.context),
      o.source_url,
      USER_EVIDENCE,
    );
    run(
      db,
      'INSERT INTO question_options (id, question_version_id, entity_id, image_id, fact_id, display_order) VALUES (?, ?, ?, NULL, ?, ?)',
      uuid(),
      versionId,
      entityId,
      factId,
      i,
    );
  });
}

/** 作問者専用の対象・事実ごと選択肢を削除する */
function removeOptions(db: DB, user: User, versionId: string) {
  const rows = all(db, 'SELECT entity_id, fact_id FROM question_options WHERE question_version_id = ?', versionId);
  run(db, 'DELETE FROM question_options WHERE question_version_id = ?', versionId);
  for (const r of rows) {
    run(db, 'DELETE FROM entity_facts WHERE id = ? AND entity_id IN (SELECT id FROM entities WHERE owner_id = ?)', r.fact_id, user.id);
    run(
      db,
      'DELETE FROM entities WHERE id = ? AND owner_id = ? AND NOT EXISTS (SELECT 1 FROM question_options WHERE entity_id = ?)',
      r.entity_id,
      user.id,
      r.entity_id,
    );
  }
}

function fp(d: ResolvedDraft) {
  return fingerprint(
    d.tpl.template_key,
    d.options.map((o) => o.name.normalize('NFKC').toLowerCase()),
    d.options.map((o) => `${o.value}`),
  );
}

export function createDraft(db: DB, user: User, input: DraftInput) {
  requireMember(user);
  return tx(db, () => {
    const open = get(
      db,
      `SELECT COUNT(*) AS n FROM question_versions v JOIN questions q ON q.id = v.question_id
        WHERE q.creator_id = ? AND v.review_status IN ('DRAFT','PENDING_REVIEW','NEEDS_REVISION')`,
      user.id,
    )!.n;
    if (open >= MAX_OPEN_DRAFTS) throw new HttpError(429, `下書き・審査中の問題は${MAX_OPEN_DRAFTS}件までです`);
    const d = resolveDraft(db, user, input, null);
    if (d.errors.length) throw new HttpError(422, d.errors.join(' / '));
    const now = Date.now();
    const qid = uuid();
    const vid = uuid();
    run(
      db,
      "INSERT INTO questions (id, creator_id, origin, created_at, current_version_id, visibility) VALUES (?, ?, 'user', ?, ?, 'community')",
      qid,
      user.id,
      now,
      vid,
    );
    run(
      db,
      `INSERT INTO question_versions (id, question_id, version, category_id, template_id, question_text, comparison_context, explanation, review_status, ranked_eligible, fingerprint, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'DRAFT', 0, ?, ?)`,
      vid,
      qid,
      d.categoryId,
      d.tpl.id,
      d.questionText,
      JSON.stringify(d.context),
      d.explanation,
      fp(d),
      now,
    );
    writeOptions(db, user, vid, d);
    logReview(db, `user:${user.id}`, 'question_version', vid, 'create:DRAFT', 'user');
    return { version_id: vid, warnings: d.warnings };
  });
}

function ownVersion(db: DB, user: User, versionId: string): Row {
  const v = get(
    db,
    'SELECT v.*, q.creator_id FROM question_versions v JOIN questions q ON q.id = v.question_id WHERE v.id = ?',
    versionId,
  );
  // 他人の問題は存在自体を明かさない
  if (!v || v.creator_id !== user.id) throw new HttpError(404, '問題が見つかりません');
  return v;
}

/** 自分の下書き・修正依頼中の問題のみ編集できる */
export function updateDraft(db: DB, user: User, versionId: string, input: DraftInput) {
  requireMember(user);
  return tx(db, () => {
    const v = ownVersion(db, user, versionId);
    if (!['DRAFT', 'NEEDS_REVISION'].includes(v.review_status)) throw new HttpError(409, '下書きまたは修正依頼中の問題のみ編集できます');
    const d = resolveDraft(db, user, input, versionId);
    if (d.errors.length) throw new HttpError(422, d.errors.join(' / '));
    removeOptions(db, user, versionId);
    run(
      db,
      `UPDATE question_versions SET category_id = ?, template_id = ?, question_text = ?, comparison_context = ?, explanation = ?, fingerprint = ?
        WHERE id = ?`,
      d.categoryId,
      d.tpl.id,
      d.questionText,
      JSON.stringify(d.context),
      d.explanation,
      fp(d),
      versionId,
    );
    writeOptions(db, user, versionId, d);
    logReview(db, `user:${user.id}`, 'question_version', versionId, 'edit', null);
    return { version_id: versionId, warnings: d.warnings };
  });
}

/** 公開申請（設計書 7.2 手順6）。値と出典は運営が審査で確認する。 */
export function submitDraft(db: DB, user: User, versionId: string) {
  requireMember(user);
  return tx(db, () => {
    const v = ownVersion(db, user, versionId);
    if (!['DRAFT', 'NEEDS_REVISION'].includes(v.review_status)) throw new HttpError(409, 'この問題は申請できる状態ではありません');
    const problems = [...validateVersion(db, versionId).errors];
    const missing = all(
      db,
      `SELECT e.name FROM question_options o JOIN entities e ON e.id = o.entity_id JOIN entity_facts f ON f.id = o.fact_id
        WHERE o.question_version_id = ? AND f.source_url IS NULL ORDER BY o.display_order`,
      versionId,
    );
    for (const m of missing) problems.push(`「${m.name}」の出典URLを入力してください`);
    if (problems.length) throw new HttpError(422, problems.join(' / '));
    run(db, "UPDATE question_versions SET review_status = 'PENDING_REVIEW' WHERE id = ?", versionId);
    logReview(db, `user:${user.id}`, 'question_version', versionId, 'submit', null);
    return { status: 'PENDING_REVIEW' as const };
  });
}

export function deleteDraft(db: DB, user: User, versionId: string) {
  requireMember(user);
  tx(db, () => {
    const v = ownVersion(db, user, versionId);
    if (v.review_status !== 'DRAFT') throw new HttpError(409, '削除できるのは下書きのみです');
    removeOptions(db, user, versionId);
    run(db, 'DELETE FROM question_versions WHERE id = ?', versionId);
    run(db, 'DELETE FROM questions WHERE id = ?', v.question_id);
    logReview(db, `user:${user.id}`, 'question_version', versionId, 'delete', null);
  });
}

export function myQuestions(db: DB, user: User): MyQuestion[] {
  const rows = all(
    db,
    `SELECT v.*, c.name AS category, c.slug AS category_slug, t.template_key, t.metric FROM question_versions v
       JOIN questions q ON q.id = v.question_id JOIN categories c ON c.id = v.category_id
       JOIN question_templates t ON t.id = v.template_id
      WHERE q.creator_id = ? ORDER BY v.created_at DESC`,
    user.id,
  );
  return rows.map((v) => {
    const opts = all(
      db,
      `SELECT e.name, e.model, f.numeric_value, f.unit, f.source_url FROM question_options o
         JOIN entities e ON e.id = o.entity_id JOIN entity_facts f ON f.id = o.fact_id
        WHERE o.question_version_id = ? ORDER BY o.display_order`,
      v.id,
    );
    const ctx = JSON.parse(v.comparison_context);
    const reason = get(
      db,
      `SELECT reason FROM review_logs WHERE target_type = 'question_version' AND target_id = ?
         AND action IN ('needs_revision','reject','suspend') ORDER BY created_at DESC LIMIT 1`,
      v.id,
    );
    // 作問者向けの集計：作問者本人の回答は除く（設計書 7.4）
    const stats = get(
      db,
      `SELECT COUNT(*) AS plays, SUM(a.is_correct) AS correct FROM game_answers a
         JOIN game_questions gq ON gq.id = a.game_question_id
        WHERE gq.question_version_id = ? AND a.user_id <> ? AND a.answer_class IS NOT NULL`,
      v.id,
      user.id,
    )!;
    return {
      version_id: v.id,
      question_text: v.question_text,
      category: v.category,
      category_slug: v.category_slug,
      template_key: v.template_key,
      status: v.review_status,
      explanation: v.explanation,
      context: { price_type: ctx.price_type, currency: ctx.currency, year_basis: ctx.year_basis },
      options: opts.map((o) => ({
        name: o.name,
        note: o.model,
        value: o.numeric_value,
        source_url: o.source_url,
        value_display: formatValue(v.metric, o.numeric_value, o.unit),
      })),
      review_reason: reason?.reason ?? null,
      plays: stats.plays,
      correct_rate: stats.plays ? stats.correct / stats.plays : null,
      ranked_eligible: !!v.ranked_eligible,
      created_at: iso(v.created_at),
    };
  });
}

// ---------- 問題セット（設計書 7.4） ----------

function setSummary(db: DB, s: Row, userId: string | null): QuestionSetSummary {
  const counts = get(
    db,
    `SELECT COUNT(*) AS n, SUM(v.review_status = 'PUBLISHED') AS playable FROM question_set_items i
       JOIN question_versions v ON v.id = i.question_version_id WHERE i.set_id = ?`,
    s.id,
  )!;
  const creator = get(db, 'SELECT nickname FROM profiles WHERE id = ?', s.creator_id);
  return {
    id: s.id,
    slug: s.slug,
    title: s.title,
    description: s.description,
    question_count: counts.n,
    playable_count: counts.playable ?? 0,
    creator: creator?.nickname ?? '不明',
    status: s.review_status,
    is_mine: s.creator_id === userId,
    created_at: iso(s.created_at),
  };
}

export function createQuestionSet(db: DB, user: User, input: { title?: unknown; description?: unknown; question_ids?: unknown }) {
  requireMember(user);
  const title = cleanText(input.title, 'タイトル', 1, 40);
  const description = cleanText(input.description, '説明', 0, 200);
  const ids = input.question_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 30 || !ids.every((x) => typeof x === 'string')) {
    throw new HttpError(400, '問題を1〜30問選んでください');
  }
  if (new Set(ids).size !== ids.length) throw new HttpError(400, '同じ問題が重複しています');
  return tx(db, () => {
    const count = get(db, 'SELECT COUNT(*) AS n FROM question_sets WHERE creator_id = ?', user.id)!.n;
    if (count >= 20) throw new HttpError(429, '問題セットは20件まで作成できます');
    for (const id of ids) {
      const v = get(db, 'SELECT v.review_status, q.creator_id FROM question_versions v JOIN questions q ON q.id = v.question_id WHERE v.id = ?', id);
      if (!v || v.creator_id !== user.id || v.review_status !== 'PUBLISHED') {
        throw new HttpError(400, '問題セットには公開済みの自作問題のみ追加できます');
      }
    }
    const id = uuid();
    const slug = randomBytes(8).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x');
    run(
      db,
      "INSERT INTO question_sets (id, creator_id, slug, title, description, visibility, review_status, created_at) VALUES (?, ?, ?, ?, ?, 'unlisted', 'ACTIVE', ?)",
      id,
      user.id,
      slug,
      title,
      description,
      Date.now(),
    );
    ids.forEach((qid, i) => run(db, 'INSERT INTO question_set_items (set_id, question_version_id, position) VALUES (?, ?, ?)', id, qid, i));
    return setSummary(db, get(db, 'SELECT * FROM question_sets WHERE id = ?', id)!, user.id);
  });
}

export function myQuestionSets(db: DB, user: User): QuestionSetSummary[] {
  return all(db, "SELECT * FROM question_sets WHERE creator_id = ? AND review_status <> 'DELETED' ORDER BY created_at DESC", user.id).map((s) => setSummary(db, s, user.id));
}

/** 公開済み問題セットの概要（設計書 14.2）。問題の中身（画像・正解）は返さない。 */
export function getQuestionSet(db: DB, slug: string, userId: string | null): QuestionSetSummary {
  const s = get(db, 'SELECT * FROM question_sets WHERE slug = ?', slug);
  if (!s || (s.review_status !== 'ACTIVE' && s.creator_id !== userId)) throw new HttpError(404, '問題セットが見つかりません');
  return setSummary(db, s, userId);
}

export function questionSetForPlay(db: DB, slug: string): { id: string; questionIds: string[] } {
  const s = get(db, "SELECT * FROM question_sets WHERE slug = ? AND review_status = 'ACTIVE'", slug);
  if (!s) throw new HttpError(404, '問題セットが見つかりません');
  const ids = all(db, 'SELECT question_version_id FROM question_set_items WHERE set_id = ? ORDER BY position', s.id).map(
    (r) => r.question_version_id as string,
  );
  return { id: s.id, questionIds: ids };
}

export function deleteQuestionSet(db: DB, user: User, id: string) {
  requireMember(user);
  tx(db, () => {
    const s = get(db, 'SELECT * FROM question_sets WHERE id = ?', id);
    if (!s || s.creator_id !== user.id) throw new HttpError(404, '問題セットが見つかりません');
    run(db, 'DELETE FROM question_set_items WHERE set_id = ?', id);
    // 過去のゲームから参照されている場合に備え、セット本体は停止扱いにして残す
    const used = get(db, 'SELECT 1 FROM games WHERE set_id = ? LIMIT 1', id);
    if (used) run(db, "UPDATE question_sets SET review_status = 'DELETED' WHERE id = ?", id);
    else run(db, 'DELETE FROM question_sets WHERE id = ?', id);
  });
}
