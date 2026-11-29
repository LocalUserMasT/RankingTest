import { randomBytes } from 'node:crypto';
import { PENALTY_POLICY_VERSION, type ReviewStatus } from '@mekiki/shared';
import { all, get, run, tx, uuid, type DB } from './db.ts';
import { fingerprint, validateQuestion, type ValidationResult } from './validation.ts';

export const TEMPLATES = [
  { key: 'max_price', pattern: '{context}が最も高いものは？', metric: 'price', op: 'max' },
  { key: 'min_price', pattern: '{context}が最も低いものは？', metric: 'price', op: 'min' },
  { key: 'max_auction', pattern: '最も高額で落札されたものは？', metric: 'price', op: 'max' },
  { key: 'oldest', pattern: '最も古いものは？', metric: 'year', op: 'min' },
  { key: 'newest', pattern: '最も新しいものは？', metric: 'year', op: 'max' },
] as const;

export const CATEGORIES = [
  { slug: 'car', name: '自動車' },
  { slug: 'watch', name: '腕時計' },
  { slug: 'art', name: '美術品' },
  { slug: 'architecture', name: '建築' },
] as const;

export interface ImageCredit {
  author: string;
  attribution_text: string;
  license_code: string;
  license_url?: string | null;
  source_page_url?: string | null;
  original_url?: string | null;
  modifications?: string | null;
}

export interface OptionInput {
  key?: string;
  entity_name: string;
  model?: string | null;
  release_year?: number | null;
  value: number;
  unit?: string | null;
  source_url?: string | null;
  source_evidence?: string | null;
  image?: ImageCredit;
}

/** 設計書 8.4 の生成データ形式と互換の入力 */
export interface QuestionInput {
  category: string;
  template_key: string;
  question_text: string;
  comparison: Record<string, unknown> & { metric: string };
  explanation: string;
  options: OptionInput[];
  suggested_correct_key?: string | null;
  suggested_severe_wrong_key?: string | null;
}

const PLACEHOLDER_CREDIT: ImageCredit = {
  author: 'MEKIKI 開発用',
  attribution_text: '開発用の自作プレースホルダー画像（実物写真ではありません）',
  license_code: 'OWN',
  license_url: null,
  source_page_url: null,
  modifications: 'なし',
};

export function ensureTaxonomy(db: DB) {
  CATEGORIES.forEach((c, i) => {
    run(db, 'INSERT OR IGNORE INTO categories (id, slug, name, sort_order) VALUES (?, ?, ?, ?)', uuid(), c.slug, c.name, i);
  });
  for (const t of TEMPLATES) {
    run(
      db,
      'INSERT OR IGNORE INTO question_templates (id, template_key, prompt_pattern, metric, comparison_operator) VALUES (?, ?, ?, ?, ?)',
      uuid(),
      t.key,
      t.pattern,
      t.metric,
      t.op,
    );
  }
}

export function logReview(db: DB, reviewer: string, targetType: string, targetId: string, action: string, reason?: string | null) {
  run(
    db,
    'INSERT INTO review_logs (id, reviewer, target_type, target_id, action, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    uuid(),
    reviewer,
    targetType,
    targetId,
    action,
    reason ?? null,
    Date.now(),
  );
}

/**
 * 問題を登録する。素材（対象・事実・画像）も同時に作成する。
 * assetsApproved=true は開発用シードのみで使い、通常の取り込みでは素材は審査待ちになる。
 */
export function createQuestion(
  db: DB,
  input: QuestionInput,
  opts: { origin: string; status: ReviewStatus; assetsApproved: boolean; reviewer: string },
): { question_id: string; version_id: string; validation: ValidationResult } {
  return tx(db, () => {
    const cat = get(db, 'SELECT id FROM categories WHERE slug = ?', input.category);
    if (!cat) throw new HttpError(400, `不明なカテゴリー: ${input.category}`);
    const tpl = get(db, 'SELECT * FROM question_templates WHERE template_key = ?', input.template_key);
    if (!tpl) throw new HttpError(400, `不明なテンプレート: ${input.template_key}`);
    if (!Array.isArray(input.options) || input.options.length !== 3) throw new HttpError(400, '選択肢は3件必要です');
    if (!input.question_text?.trim()) throw new HttpError(400, '問題文が必要です');

    const assetStatus = opts.assetsApproved ? 'APPROVED' : 'PENDING';
    const now = Date.now();
    const contextJson = JSON.stringify(input.comparison ?? {});
    const questionId = uuid();
    const versionId = uuid();

    const optionRows = input.options.map((o, i) => {
      if (typeof o.value !== 'number' || !o.entity_name?.trim()) throw new HttpError(400, `選択肢 ${i + 1} の値または名称が不正です`);
      let entity = get(
        db,
        'SELECT id FROM entities WHERE category_id = ? AND name = ? AND IFNULL(model, \'\') = IFNULL(?, \'\')',
        cat.id,
        o.entity_name,
        o.model ?? null,
      );
      if (!entity) {
        entity = { id: uuid() };
        run(
          db,
          'INSERT INTO entities (id, category_id, name, model, release_year, review_status) VALUES (?, ?, ?, ?, ?, ?)',
          entity.id,
          cat.id,
          o.entity_name,
          o.model ?? null,
          o.release_year ?? null,
          assetStatus,
        );
      }
      // 事実は修正時に新規レコードとする方針なので常に新規作成
      const factId = uuid();
      run(
        db,
        `INSERT INTO entity_facts (id, entity_id, metric, numeric_value, unit, comparison_context, source_url, source_evidence, review_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        factId,
        entity.id,
        input.comparison.metric,
        o.value,
        o.unit ?? (input.comparison.currency as string | undefined) ?? null,
        contextJson,
        o.source_url ?? null,
        o.source_evidence ?? null,
        assetStatus,
      );
      const credit = o.image ?? PLACEHOLDER_CREDIT;
      const imageId = uuid();
      run(
        db,
        `INSERT INTO images (id, entity_id, storage_key, source_page_url, original_url, author, attribution_text, license_code, license_url, modifications, review_status, reviewed_at, reviewed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        imageId,
        entity.id,
        randomBytes(12).toString('hex'), // 無意味なファイル名（設計書 15.3）
        credit.source_page_url ?? null,
        credit.original_url ?? null,
        credit.author,
        credit.attribution_text,
        credit.license_code,
        credit.license_url ?? null,
        credit.modifications ?? null,
        assetStatus,
        opts.assetsApproved ? now : null,
        opts.assetsApproved ? opts.reviewer : null,
      );
      const optionId = uuid();
      return { optionId, entityId: entity.id as string, factId, imageId, key: o.key ?? String.fromCharCode(65 + i), value: o.value };
    });

    run(
      db,
      'INSERT INTO questions (id, creator_id, origin, created_at, current_version_id, visibility) VALUES (?, NULL, ?, ?, ?, ?)',
      questionId,
      opts.origin,
      now,
      versionId,
      'official',
    );
    run(
      db,
      `INSERT INTO question_versions (id, question_id, version, category_id, template_id, question_text, comparison_context, explanation, review_status, ranked_eligible, fingerprint, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      versionId,
      questionId,
      cat.id,
      tpl.id,
      input.question_text.trim(),
      contextJson,
      input.explanation ?? '',
      opts.status,
      fingerprint(
        input.template_key,
        optionRows.map((r) => r.entityId),
        optionRows.map((r) => r.factId),
      ),
      now,
    );
    if (new Set(optionRows.map((r) => r.entityId)).size !== 3) throw new HttpError(400, '同じ対象が重複しています');
    optionRows.forEach((r, i) => {
      run(
        db,
        'INSERT INTO question_options (id, question_version_id, entity_id, image_id, fact_id, display_order) VALUES (?, ?, ?, ?, ?, ?)',
        r.optionId,
        versionId,
        r.entityId,
        r.imageId,
        r.factId,
        i,
      );
    });

    const validation = validateVersion(db, versionId);
    // AI・作問者の申告と再計算結果を照合
    const keyToOption = new Map(optionRows.map((r) => [r.key, r.optionId]));
    if (input.suggested_correct_key && keyToOption.get(input.suggested_correct_key) !== validation.correct_key) {
      validation.warnings.push('申告された正解と再計算した正解が一致しません（再計算結果を採用）');
    }
    if (input.suggested_severe_wrong_key && keyToOption.get(input.suggested_severe_wrong_key) !== validation.severe_key) {
      validation.warnings.push('申告された重大不正解と再計算結果が一致しません（再計算結果を採用）');
    }
    const dup = get(
      db,
      'SELECT id FROM question_versions WHERE id <> ? AND fingerprint = (SELECT fingerprint FROM question_versions WHERE id = ?)',
      versionId,
      versionId,
    );
    if (dup) validation.warnings.push('同一内容の問題が既に存在します');

    if (opts.status === 'PUBLISHED' || opts.status === 'APPROVED') {
      if (!validation.ok) throw new HttpError(400, `検証エラーのため公開できません: ${validation.errors.join(' / ')}`);
      storeAnswer(db, versionId, validation);
    }
    logReview(db, opts.reviewer, 'question_version', versionId, `create:${opts.status}`, opts.origin);
    return { question_id: questionId, version_id: versionId, validation };
  });
}

export function validateVersion(db: DB, versionId: string): ValidationResult {
  const tpl = get(
    db,
    'SELECT t.* FROM question_versions v JOIN question_templates t ON t.id = v.template_id WHERE v.id = ?',
    versionId,
  );
  if (!tpl) throw new HttpError(404, '問題が見つかりません');
  const opts = all(
    db,
    `SELECT o.id, o.entity_id, f.numeric_value, f.metric, f.comparison_context
       FROM question_options o JOIN entity_facts f ON f.id = o.fact_id
      WHERE o.question_version_id = ? ORDER BY o.display_order`,
    versionId,
  );
  return validateQuestion(
    opts.map((o) => ({
      key: o.id,
      entity_id: o.entity_id,
      value: o.numeric_value,
      metric: o.metric,
      context: JSON.parse(o.comparison_context),
    })),
    tpl.comparison_operator,
    tpl.metric,
  );
}

function storeAnswer(db: DB, versionId: string, v: ValidationResult) {
  run(
    db,
    `INSERT INTO question_answers (question_version_id, correct_option_id, severe_wrong_option_id, penalty_policy_version, reasoning)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(question_version_id) DO UPDATE SET correct_option_id = excluded.correct_option_id,
       severe_wrong_option_id = excluded.severe_wrong_option_id, penalty_policy_version = excluded.penalty_policy_version,
       reasoning = excluded.reasoning`,
    versionId,
    v.correct_key,
    v.severe_key,
    PENALTY_POLICY_VERSION,
    'テンプレートの比較演算子で自動算出',
  );
}

/** 公開前の阻止条件（設計書 8.4 / 10.2）：検証エラー、出典欠落、未承認素材があれば公開不可 */
export function publishBlockers(db: DB, versionId: string): string[] {
  const v = validateVersion(db, versionId);
  const blockers = [...v.errors];
  const rows = all(
    db,
    `SELECT e.name, f.source_url, f.review_status AS fact_status, o.image_id, i.review_status AS image_status
       FROM question_options o
       JOIN entities e ON e.id = o.entity_id
       JOIN entity_facts f ON f.id = o.fact_id
       LEFT JOIN images i ON i.id = o.image_id
      WHERE o.question_version_id = ?`,
    versionId,
  );
  for (const r of rows) {
    if (!r.source_url) blockers.push(`「${r.name}」の出典URLがありません`);
    if (r.fact_status !== 'APPROVED') blockers.push(`「${r.name}」の事実データが未承認です`);
    // 文字だけの選択肢（ユーザー作問）は画像なし
    if (r.image_id && r.image_status !== 'APPROVED') blockers.push(`「${r.name}」の画像が未承認です`);
  }
  return blockers;
}

const TRANSITIONS: Record<string, ReviewStatus[]> = {
  approve: ['PENDING_REVIEW'],
  needs_revision: ['PENDING_REVIEW'],
  reject: ['PENDING_REVIEW', 'NEEDS_REVISION'],
  resubmit: ['NEEDS_REVISION', 'SUSPENDED'],
  publish: ['APPROVED'],
  suspend: ['PUBLISHED'],
};
const RESULT: Record<string, ReviewStatus> = {
  approve: 'APPROVED',
  needs_revision: 'NEEDS_REVISION',
  reject: 'REJECTED',
  resubmit: 'PENDING_REVIEW',
  publish: 'PUBLISHED',
  suspend: 'SUSPENDED',
};

/** 公開状態の遷移（設計書 10.3）。すべて監査ログに記録する。 */
export function transitionQuestion(db: DB, versionId: string, action: string, reviewer: string, reason?: string | null) {
  return tx(db, () => {
    const v = get(db, 'SELECT review_status FROM question_versions WHERE id = ?', versionId);
    if (!v) throw new HttpError(404, '問題が見つかりません');
    const allowed = TRANSITIONS[action];
    if (!allowed) throw new HttpError(400, `不明な操作: ${action}`);
    if (!allowed.includes(v.review_status)) throw new HttpError(409, `${v.review_status} の問題には「${action}」を実行できません`);

    if (action === 'approve' || action === 'publish') {
      const blockers = publishBlockers(db, versionId);
      if (blockers.length) throw new HttpError(422, blockers.join(' / '));
      storeAnswer(db, versionId, validateVersion(db, versionId));
    }
    if ((action === 'reject' || action === 'needs_revision' || action === 'suspend') && !reason?.trim()) {
      throw new HttpError(400, '理由を入力してください');
    }
    run(db, 'UPDATE question_versions SET review_status = ? WHERE id = ?', RESULT[action], versionId);
    logReview(db, reviewer, 'question_version', versionId, action, reason);
    return RESULT[action];
  });
}

/** 素材（対象・事実・画像）を一括承認する。管理者が出典と権利を確認した前提。 */
export function approveAssetsForVersion(db: DB, versionId: string, reviewer: string) {
  tx(db, () => {
    const rows = all(db, 'SELECT entity_id, fact_id, image_id FROM question_options WHERE question_version_id = ?', versionId);
    const now = Date.now();
    for (const r of rows) {
      run(db, "UPDATE entities SET review_status = 'APPROVED' WHERE id = ?", r.entity_id);
      run(db, "UPDATE entity_facts SET review_status = 'APPROVED', reviewed_by = ? WHERE id = ?", reviewer, r.fact_id);
      logReview(db, reviewer, 'entity_fact', r.fact_id, 'approve', null);
      if (r.image_id) {
        run(db, "UPDATE images SET review_status = 'APPROVED', reviewed_at = ?, reviewed_by = ? WHERE id = ?", now, reviewer, r.image_id);
        logReview(db, reviewer, 'image', r.image_id, 'approve', null);
      }
    }
  });
}

/** 画像の停止：参照する公開問題を一括停止（設計書 9.4） */
export function suspendImage(db: DB, imageId: string, reviewer: string, reason: string) {
  return tx(db, () => {
    const img = get(db, 'SELECT id FROM images WHERE id = ?', imageId);
    if (!img) throw new HttpError(404, '画像が見つかりません');
    run(db, "UPDATE images SET review_status = 'SUSPENDED' WHERE id = ?", imageId);
    logReview(db, reviewer, 'image', imageId, 'suspend', reason);
    const affected = all(
      db,
      `SELECT DISTINCT v.id FROM question_versions v JOIN question_options o ON o.question_version_id = v.id
        WHERE o.image_id = ? AND v.review_status = 'PUBLISHED'`,
      imageId,
    );
    for (const a of affected) {
      run(db, "UPDATE question_versions SET review_status = 'SUSPENDED' WHERE id = ?", a.id);
      logReview(db, reviewer, 'question_version', a.id, 'suspend', `画像停止に伴う一括停止: ${reason}`);
    }
    return affected.length;
  });
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
