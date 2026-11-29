import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;
export type Row = Record<string, any>;

// 設計書 13 章の論理設計を SQLite 向けに簡略化したもの。
// ID は UUID 文字列、時刻はエポックミリ秒（API では ISO 8601 で返す）。
const SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  model TEXT,
  release_year INTEGER,
  review_status TEXT NOT NULL DEFAULT 'PENDING'
);

CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  storage_key TEXT NOT NULL UNIQUE,
  source_page_url TEXT,
  original_url TEXT,
  author TEXT NOT NULL,
  attribution_text TEXT NOT NULL,
  license_code TEXT NOT NULL,
  license_url TEXT,
  modifications TEXT,
  rights_notes TEXT,
  content_hash TEXT,
  review_status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_at INTEGER,
  reviewed_by TEXT
);

CREATE TABLE IF NOT EXISTS entity_facts (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  metric TEXT NOT NULL,
  numeric_value REAL NOT NULL,
  unit TEXT,
  comparison_context TEXT NOT NULL,
  source_url TEXT,
  source_evidence TEXT,
  as_of TEXT,
  review_status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT
);

CREATE TABLE IF NOT EXISTS question_templates (
  id TEXT PRIMARY KEY,
  template_key TEXT NOT NULL UNIQUE,
  prompt_pattern TEXT NOT NULL,
  metric TEXT NOT NULL,
  comparison_operator TEXT NOT NULL CHECK (comparison_operator IN ('max','min'))
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  creator_id TEXT,
  origin TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  current_version_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'official'
);

CREATE TABLE IF NOT EXISTS question_versions (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id),
  version INTEGER NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  template_id TEXT NOT NULL REFERENCES question_templates(id),
  question_text TEXT NOT NULL,
  comparison_context TEXT NOT NULL,
  explanation TEXT NOT NULL,
  review_status TEXT NOT NULL,
  ranked_eligible INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (question_id, version)
);
CREATE INDEX IF NOT EXISTS idx_qv_status ON question_versions(review_status, category_id);
CREATE INDEX IF NOT EXISTS idx_qv_fingerprint ON question_versions(fingerprint);

CREATE TABLE IF NOT EXISTS question_options (
  id TEXT PRIMARY KEY,
  question_version_id TEXT NOT NULL REFERENCES question_versions(id),
  entity_id TEXT NOT NULL REFERENCES entities(id),
  image_id TEXT REFERENCES images(id), -- ユーザー作問（文字のみ）は NULL
  fact_id TEXT NOT NULL REFERENCES entity_facts(id),
  display_order INTEGER NOT NULL,
  UNIQUE (question_version_id, entity_id)
);

-- 非公開の正解データ。API はこのテーブルを締切前に参照結果として返さない。
CREATE TABLE IF NOT EXISTS question_answers (
  question_version_id TEXT PRIMARY KEY REFERENCES question_versions(id),
  correct_option_id TEXT NOT NULL REFERENCES question_options(id),
  severe_wrong_option_id TEXT REFERENCES question_options(id),
  penalty_policy_version TEXT NOT NULL,
  reasoning TEXT
);

CREATE TABLE IF NOT EXISTS review_logs (
  id TEXT PRIMARY KEY,
  reviewer TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'guest',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL REFERENCES profiles(id),
  join_code TEXT NOT NULL UNIQUE,
  invite_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  settings TEXT NOT NULL,
  current_game_id TEXT,
  state_version INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL REFERENCES profiles(id),
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  room_id TEXT REFERENCES rooms(id),
  owner_id TEXT NOT NULL REFERENCES profiles(id),
  state TEXT NOT NULL,
  round_index INTEGER NOT NULL DEFAULT 0,
  total_rounds INTEGER NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 1,
  penalty_policy_version TEXT NOT NULL,
  time_limit_sec INTEGER,
  reveal_sec INTEGER,
  phase_deadline INTEGER,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_games_deadline ON games(state, phase_deadline);

CREATE TABLE IF NOT EXISTS game_players (
  game_id TEXT NOT NULL REFERENCES games(id),
  user_id TEXT NOT NULL REFERENCES profiles(id),
  nickname TEXT NOT NULL,
  penalty_total INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  PRIMARY KEY (game_id, user_id)
);

-- option_order: [{ "pid": ゲーム内公開ID, "oid": question_options.id }]
-- 公開IDはゲームごとに乱数で振り直し、過去の正解IDの暗記を無効化する。
CREATE TABLE IF NOT EXISTS game_questions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  question_version_id TEXT NOT NULL REFERENCES question_versions(id),
  round_index INTEGER NOT NULL,
  option_order TEXT NOT NULL,
  opens_at INTEGER,
  deadline_at INTEGER,
  revealed_at INTEGER,
  UNIQUE (game_id, round_index)
);

CREATE TABLE IF NOT EXISTS game_answers (
  id TEXT PRIMARY KEY,
  game_question_id TEXT NOT NULL REFERENCES game_questions(id),
  user_id TEXT NOT NULL REFERENCES profiles(id),
  selected_option_id TEXT,
  request_id TEXT,
  submitted_at INTEGER NOT NULL,
  is_correct INTEGER,
  answer_class TEXT,
  penalty_points INTEGER,
  UNIQUE (game_question_id, user_id)
);

-- ---------- 正式ログイン（設計書 15.1） ----------
CREATE TABLE IF NOT EXISTS credentials (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id),
  username TEXT NOT NULL UNIQUE, -- 小文字に正規化して保存
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 正式アカウントのセッション。端末ごとに発行し、トークンはハッシュのみ保存する。
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ---------- ランクマッチ（設計書 6 章 / 13.2 / 13.4） ----------
CREATE TABLE IF NOT EXISTS player_ratings (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id),
  rating INTEGER NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  match_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ratings_rating ON player_ratings(rating DESC);

CREATE TABLE IF NOT EXISTS rating_history (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES games(id),
  user_id TEXT NOT NULL REFERENCES profiles(id),
  opponent_id TEXT NOT NULL REFERENCES profiles(id),
  outcome TEXT NOT NULL,
  before_rating INTEGER NOT NULL,
  after_rating INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (match_id, user_id)
);

-- user_id が主キーなので有効な待機エントリはユーザーごとに1件
CREATE TABLE IF NOT EXISTS matchmaking_queue (
  user_id TEXT PRIMARY KEY REFERENCES profiles(id),
  rating_snapshot INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  game_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_queue_status ON matchmaking_queue(status, rating_snapshot);

-- ---------- ユーザー作問（設計書 7 章） ----------
CREATE TABLE IF NOT EXISTS question_sets (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES profiles(id),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'unlisted',
  review_status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS question_set_items (
  set_id TEXT NOT NULL REFERENCES question_sets(id),
  question_version_id TEXT NOT NULL REFERENCES question_versions(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (set_id, position),
  UNIQUE (set_id, question_version_id)
);


CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at INTEGER NOT NULL
);
`;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** 既存DBへの列追加（CREATE TABLE IF NOT EXISTS では列が増えないため） */
function ensureColumn(db: DB, table: string, column: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

function migrate(db: DB) {
  ensureColumn(db, 'games', 'rated_at', 'INTEGER');
  ensureColumn(db, 'games', 'void_reason', 'TEXT');
  ensureColumn(db, 'games', 'set_id', 'TEXT');
  ensureColumn(db, 'game_players', 'ready', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'entities', 'owner_id', 'TEXT'); // ユーザー作問で作られた対象の作成者
  db.exec('CREATE INDEX IF NOT EXISTS idx_questions_creator ON questions(creator_id)');

  // v0.3 開発途中の DB：ログインIDをメールアドレスからユーザー名へ変更
  const cred = db.prepare('PRAGMA table_info(credentials)').all() as Row[];
  if (cred.some((c) => c.name === 'email') && !cred.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE credentials RENAME COLUMN email TO username');
  }

  // 文字だけの選択肢のため question_options.image_id を NULL 許容にする（SQLite は制約変更不可なので作り直す）
  const opt = db.prepare('PRAGMA table_info(question_options)').all() as Row[];
  if (opt.find((c) => c.name === 'image_id')?.notnull) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN;
      CREATE TABLE question_options_new (
        id TEXT PRIMARY KEY,
        question_version_id TEXT NOT NULL REFERENCES question_versions(id),
        entity_id TEXT NOT NULL REFERENCES entities(id),
        image_id TEXT REFERENCES images(id),
        fact_id TEXT NOT NULL REFERENCES entity_facts(id),
        display_order INTEGER NOT NULL,
        UNIQUE (question_version_id, entity_id)
      );
      INSERT INTO question_options_new (id, question_version_id, entity_id, image_id, fact_id, display_order)
        SELECT id, question_version_id, entity_id, image_id, fact_id, display_order FROM question_options;
      DROP TABLE question_options;
      ALTER TABLE question_options_new RENAME TO question_options;
      COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
  }
}

const depth = new WeakMap<DB, number>();

/** トランザクション。入れ子で呼ばれた場合は外側のトランザクションに参加する。 */
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(db, 0);
  }
}

export const get = (db: DB, sql: string, ...params: any[]): Row | undefined =>
  db.prepare(sql).get(...params) as Row | undefined;
export const all = (db: DB, sql: string, ...params: any[]): Row[] => db.prepare(sql).all(...params) as Row[];
export const run = (db: DB, sql: string, ...params: any[]) => db.prepare(sql).run(...params);

export const uuid = () => crypto.randomUUID();
export const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString());
