import { createHash } from 'node:crypto';

// 問題の自動検証（設計書 3.1.1 / 8.5）。正解はプログラムで再計算し、AI・作問者の申告は信用しない。

export interface ValidationOption {
  key: string; // option id や "A" 等
  entity_id: string;
  value: number;
  metric: string;
  context: Record<string, unknown>;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  correct_key: string | null;
  severe_key: string | null;
}

/** 比較可能性の判定に使う文脈キー。値の単位・市場・価格種別などが揃っていること。 */
export const CONTEXT_KEYS =['metric', 'price_type', 'market', 'currency', 'tax_included', 'year_basis'];

export function validateQuestion(
  options: ValidationOption[],
  operator: 'max' | 'min',
  templateMetric: string,
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (options.length !== 3) errors.push(`選択肢は3件必要です（現在 ${options.length} 件）`);
  if (new Set(options.map((o) => o.entity_id)).size !== options.length) errors.push('同じ対象が重複しています');

  for (const o of options) {
    if (!Number.isFinite(o.value)) errors.push(`選択肢 ${o.key} の値が数値ではありません`);
    if (o.metric !== templateMetric) errors.push(`選択肢 ${o.key} の指標(${o.metric})がテンプレート(${templateMetric})と一致しません`);
  }

  if (options.length > 1) {
    const base = options[0].context;
    for (const o of options.slice(1)) {
      for (const k of CONTEXT_KEYS) {
        if (JSON.stringify(base[k] ?? null) !== JSON.stringify(o.context[k] ?? null)) {
          errors.push(`比較条件「${k}」が選択肢間で一致しません`);
        }
      }
    }
  }

  let correct_key: string | null = null;
  let severe_key: string | null = null;

  if (errors.length === 0 && options.length === 3) {
    // operator が max なら降順（先頭が正解）、min なら昇順
    const sorted = [...options].sort((a, b) => (operator === 'max' ? b.value - a.value : a.value - b.value));
    const [best, mid, worst] = sorted;
    if (best.value === mid.value) errors.push('正解候補が同値で一意に決まりません');
    if (mid.value === worst.value) errors.push('不正解候補が同値で、重大不正解を一意に決められません');

    if (errors.length === 0) {
      correct_key = best.key;
      severe_key = worst.key;

      if (templateMetric === 'price') {
        const [H, M, L] = [...options].map((o) => o.value).sort((a, b) => b - a);
        if (L <= 0) {
          errors.push('価格は正の値である必要があります');
        } else {
          if (H / M < 1.5) warnings.push(`高価格/中価格の比が ${(H / M).toFixed(2)}（目安 1.5 以上）`);
          if (M / L < 2) warnings.push(`中価格/低価格の比が ${(M / L).toFixed(2)}（目安 2 以上）。重大不正解の妥当性を確認してください`);
        }
      }
      if (templateMetric === 'year') {
        const years = options.map((o) => o.value).sort((a, b) => a - b);
        if (years[1] - years[0] < 5 || years[2] - years[1] < 5) warnings.push('年の差が5年未満の選択肢があります');
      }
    }
  }

  const uniq = [...new Set(errors)];
  return { ok: uniq.length === 0, errors: uniq, warnings, correct_key: uniq.length ? null : correct_key, severe_key: uniq.length ? null : severe_key };
}

/** 重複検出用の指紋：テンプレート＋ソート済み対象ID＋事実ID */
export function fingerprint(templateKey: string, entityIds: string[], factIds: string[]): string {
  const raw = `${templateKey}|${[...entityIds].sort().join(',')}|${[...factIds].sort().join(',')}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}
