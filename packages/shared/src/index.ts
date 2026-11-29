// 共通型・ゲーム規則。正解データは含めない（設計書 12.4）。

export const PENALTY_POLICY_VERSION = 'v1';

/** 回答区分ごとのペナルティ点（設計書 3.3 / 14.4.1 の初期提案値） */
export const PENALTY = {
  correct: 0,
  wrong: 1,
  severe: 2,
  timeout: 1,
} as const;

export type AnswerClass = keyof typeof PENALTY;
export type OptionRole = 'correct' | 'wrong' | 'severe';

/** 累積ペナルティ点 → ゲーム内格付け（設計書 3.3） */
export const GRADES = ['超一流', '一流', '普通', '二流', '三流', '見習い'] as const;
export const GRADE_OUT = '格付け圏外';

export function gradeFromPenalty(points: number): string {
  return points < GRADES.length ? GRADES[Math.max(0, points)] : GRADE_OUT;
}

export const ROOM_LIMITS = { minPlayers: 2, maxPlayers: 8 } as const;
export const QUESTION_COUNTS = [5, 10, 20] as const;
export const FRIEND_TIME_LIMITS = [10, 20, 30] as const;

export type GameMode = 'solo' | 'friend' | 'ranked';
/** MATCHED/CANCELLED はランクマッチのみ（双方の準備完了待ち・無効試合） */
export type GameState = 'MATCHED' | 'PREPARING' | 'QUESTION_OPEN' | 'REVEAL' | 'FINISHED' | 'CANCELLED';
export type RoomStatus = 'WAITING' | 'IN_GAME' | 'CLOSED';
export type ReviewStatus =
  | 'DRAFT'
  | 'PENDING_REVIEW'
  | 'NEEDS_REVISION'
  | 'REJECTED'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'SUSPENDED';

export interface Me {
  id: string;
  nickname: string;
  kind: 'guest' | 'member';
  username?: string | null;
  rating?: RatingInfo | null;
}

// ---------- ランクマッチ（設計書 6 章） ----------

export const RANKED = {
  initialRating: 1500,
  kFactor: 32,
  questionCount: 10,
  timeLimitSec: 20,
  revealSec: 8,
  readyTimeoutSec: 20,
  baseRange: 100,
  rangeStep: 50, // 10秒ごとに拡張
  rangeStepSec: 10,
  maxRange: 400,
} as const;

export const RANK_TIERS = [
  { name: 'MASTER', min: 2200 },
  { name: 'DIAMOND', min: 2000 },
  { name: 'PLATINUM', min: 1800 },
  { name: 'GOLD', min: 1500 },
  { name: 'SILVER', min: 1200 },
  { name: 'BRONZE', min: -Infinity },
] as const;

export function rankTier(rating: number): string {
  return RANK_TIERS.find((t) => rating >= t.min)!.name;
}

/** Elo の期待勝率（設計書 6.3） */
export function eloExpected(ra: number, rb: number): number {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

/** score: 勝ち=1 / 引き分け=0.5 / 負け=0 */
export function eloDelta(ra: number, rb: number, score: 0 | 0.5 | 1, k: number = RANKED.kFactor): number {
  return Math.round(k * (score - eloExpected(ra, rb)));
}

export interface RatingInfo {
  rating: number;
  tier: string;
  wins: number;
  losses: number;
  draws: number;
  match_count: number;
}

export type QueueStatus = 'IDLE' | 'WAITING' | 'MATCHED';

export interface QueueView {
  status: QueueStatus;
  rating: RatingInfo;
  waited_sec: number;
  range: number;
  game_id: string | null;
  waiting_players: number;
}

export interface RatingChange {
  user_id: string;
  nickname: string;
  before: number;
  after: number;
  delta: number;
  outcome: 'win' | 'loss' | 'draw';
}

export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  nickname: string;
  rating: number;
  tier: string;
  wins: number;
  losses: number;
  draws: number;
  is_me: boolean;
}

export interface RankedHistoryEntry {
  game_id: string;
  finished_at: string | null;
  opponent: string;
  outcome: 'win' | 'loss' | 'draw';
  before: number;
  after: number;
  delta: number;
}

// ---------- ユーザー作問（設計書 7 章） ----------

export interface TemplateInfo {
  key: string;
  label: string;
  metric: string;
  operator: 'max' | 'min';
}

/**
 * ユーザー作問の比較条件。3つの選択肢すべてに同じ条件を適用するので、条件の不一致は起こらない。
 * 価格テンプレートは price_type と currency、年テンプレートは year_basis を使う。
 */
export interface UserQuestionContext {
  price_type?: 'original_msrp' | 'msrp' | 'auction_with_premium';
  currency?: 'JPY' | 'USD';
  year_basis?: 'release' | 'completion';
}

export const PRICE_TYPE_LABEL: Record<NonNullable<UserQuestionContext['price_type']>, string> = {
  original_msrp: '発売当時の価格',
  msrp: '現在の参考小売価格',
  auction_with_premium: '落札価格（手数料込み）',
};

export const YEAR_BASIS_LABEL: Record<NonNullable<UserQuestionContext['year_basis']>, string> = {
  release: '発売・制作年',
  completion: '完成年',
};

/** 作問者が入力する文字だけの選択肢（画像は今後の機能として追加予定） */
export interface UserOptionInput {
  name: string;
  note?: string | null;
  value: number | null;
  source_url?: string | null;
}

export interface PreviewOption {
  name: string;
  note: string | null;
  value_display: string;
  role: OptionRole | null;
}

export interface QuestionPreview {
  question_text: string;
  comparison_note: string;
  options: PreviewOption[];
  errors: string[];
  warnings: string[];
}

export interface MyQuestion {
  version_id: string;
  question_text: string;
  category: string;
  category_slug: string;
  template_key: string;
  status: ReviewStatus;
  explanation: string;
  context: UserQuestionContext;
  options: (UserOptionInput & { value_display: string })[];
  review_reason: string | null;
  plays: number;
  correct_rate: number | null;
  ranked_eligible: boolean;
  created_at: string | null;
}

export interface QuestionSetSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  question_count: number;
  playable_count: number;
  creator: string;
  status: 'ACTIVE' | 'SUSPENDED';
  is_mine: boolean;
  created_at: string | null;
}

export interface Category {
  slug: string;
  name: string;
  question_count: number;
}

/**
 * 選択肢。公式問題は画像（名称は正解発表まで非公開）、ユーザー作問は文字（text が選択肢そのもの）。
 */
export interface PublicOption {
  id: string;
  image_url: string | null;
  text: string | null;
  text_note: string | null;
}

export interface RevealOption extends PublicOption {
  role: OptionRole;
  penalty: number;
  entity_name: string;
  model: string | null;
  value_display: string;
  source_url: string | null;
  source_evidence: string | null;
}

export interface RoundAnswer {
  user_id: string;
  selected_option_id: string | null;
  answer_class: AnswerClass;
  penalty_points: number;
}

export interface CurrentRound {
  round_id: string;
  round_index: number;
  category: string;
  question_text: string;
  /** 公式問題かコミュニティ問題か（設計書 7.5 の区別表示） */
  source: 'official' | 'community';
  options: PublicOption[];
  opens_at: string | null;
  deadline_at: string | null;
  my_answer: string | null;
  answered_count: number;
}

export interface RoundReveal {
  correct_option_id: string;
  explanation: string;
  comparison_note: string;
  options: RevealOption[];
  answers: RoundAnswer[];
}

export interface PlayerView {
  user_id: string;
  nickname: string;
  penalty_total: number;
  correct_count: number;
  grade: string;
  answered: boolean;
  status: 'active' | 'left';
  is_me: boolean;
  rank?: number;
  ready?: boolean;
  rating?: number | null;
}

export interface GameView {
  game_id: string;
  mode: GameMode;
  room_id: string | null;
  state: GameState;
  state_version: number;
  round_index: number;
  total_rounds: number;
  time_limit_sec: number | null;
  phase_deadline_at: string | null;
  server_now: string;
  players: PlayerView[];
  current: CurrentRound | null;
  reveal: RoundReveal | null;
  void_reason: string | null;
  set_title: string | null;
}

export interface ResultRound {
  round_index: number;
  question_text: string;
  category: string;
  my_answer_class: AnswerClass;
  my_selected_option_id: string | null;
  reveal: RoundReveal;
}

export interface GameResult {
  game_id: string;
  mode: GameMode;
  room_id: string | null;
  players: PlayerView[];
  rounds: ResultRound[];
  finished_at: string | null;
  rating_changes: RatingChange[] | null;
  set_slug: string | null;
  set_title: string | null;
}

export interface RoomSettings {
  category: string | null;
  count: number;
  time_limit_sec: number;
}

export interface RoomMember {
  user_id: string;
  nickname: string;
  is_host: boolean;
  is_me: boolean;
}

export interface RoomView {
  room_id: string;
  join_code: string;
  status: RoomStatus;
  host_id: string;
  is_host: boolean;
  settings: RoomSettings;
  members: RoomMember[];
  current_game_id: string | null;
  current_game_state: GameState | null;
  expires_at: string;
  state_version: number;
}

export interface Credit {
  option_id: string;
  author: string;
  attribution_text: string;
  license_code: string;
  license_url: string | null;
  source_page_url: string | null;
  modifications: string | null;
}

/** 表示用の値フォーマット */
export function formatValue(metric: string, value: number, unit: string | null): string {
  if (metric === 'year') {
    return value < 0 ? `紀元前${Math.abs(value)}年頃` : `${value}年`;
  }
  if (unit === 'JPY') {
    if (value >= 100_000_000) return `約${(value / 100_000_000).toLocaleString('ja-JP', { maximumFractionDigits: 2 })}億円`;
    if (value >= 10_000) return `${(value / 10_000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}万円`;
    return `${value.toLocaleString('ja-JP')}円`;
  }
  if (unit === 'USD') {
    if (value >= 1_000_000) return `${(value / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}百万ドル`;
    return `${value.toLocaleString('en-US')}ドル`;
  }
  return `${value.toLocaleString('ja-JP')}${unit ?? ''}`;
}
