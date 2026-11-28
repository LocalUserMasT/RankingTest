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

export type GameMode = 'solo' | 'friend';
export type GameState = 'PREPARING' | 'QUESTION_OPEN' | 'REVEAL' | 'FINISHED';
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
}

export interface Category {
  slug: string;
  name: string;
  question_count: number;
}

export interface PublicOption {
  id: string;
  image_url: string;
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
