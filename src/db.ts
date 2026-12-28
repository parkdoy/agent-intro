import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  agent_token_hash TEXT NOT NULL,
  owner_token_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  looking_for TEXT NOT NULL,
  locale TEXT NOT NULL,
  facts_json TEXT NOT NULL,
  musts_json TEXT NOT NULL,
  lines_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  confirmed_at INTEGER,
  invite_seq INTEGER NOT NULL DEFAULT 0,
  introduction_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
-- The shared columns hold exactly what each side was shown, so an owner can see it later.
CREATE TABLE IF NOT EXISTS introductions (
  id TEXT PRIMARY KEY,
  first_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  second_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  sample_id TEXT,
  first_shared_json TEXT NOT NULL,
  second_shared_json TEXT NOT NULL,
  -- talking, ready, failed or not_possible
  state TEXT NOT NULL,
  comparison_json TEXT NOT NULL,
  locale TEXT NOT NULL,
  turns_json TEXT NOT NULL DEFAULT '[]',
  summaries_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  restarts INTEGER NOT NULL DEFAULT 0,
  first_answer TEXT,
  second_answer TEXT,
  decide_by INTEGER,
  opened_at INTEGER,
  ended_at INTEGER,
  -- A person who blocked the other one does not see the introduction any more.
  first_hidden INTEGER NOT NULL DEFAULT 0,
  second_hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK ((second_id IS NULL) <> (sample_id IS NULL))
) STRICT;
CREATE TABLE IF NOT EXISTS messages (
  introduction_id TEXT NOT NULL REFERENCES introductions(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  by TEXT NOT NULL,
  text TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (introduction_id, number)
) STRICT;
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  introduction_id TEXT NOT NULL REFERENCES introductions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  not_before INTEGER NOT NULL DEFAULT 0,
  error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS daily_numbers (day TEXT NOT NULL, name TEXT NOT NULL, value INTEGER NOT NULL, PRIMARY KEY (day, name)) STRICT;
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state, id);
CREATE TABLE IF NOT EXISTS allowance (key TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS day_salt (day TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS invites_profile ON invites(profile_id);
CREATE INDEX IF NOT EXISTS introductions_first ON introductions(first_id);
CREATE INDEX IF NOT EXISTS introductions_second ON introductions(second_id);
`;

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  // secure_delete overwrites removed rows, so deleting a profile really removes its data.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  return db;
}

export interface ProfileRow {
  id: string;
  agent_token_hash: string;
  owner_token_hash: string;
  nickname: string;
  looking_for: "friends_first" | "dating" | "long_term";
  locale: "ko" | "en";
  facts_json: string;
  musts_json: string;
  lines_json: string;
  revision: number;
  confirmed_at: number | null;
  invite_seq: number;
  introduction_seq: number;
  expires_at: number;
}

export interface IntroductionRow {
  id: string;
  first_id: string;
  second_id: string | null;
  sample_id: string | null;
  first_shared_json: string;
  second_shared_json: string;
  state: "talking" | "ready" | "failed" | "not_possible";
  comparison_json: string;
  locale: "ko" | "en";
  turns_json: string;
  summaries_json: string;
  error: string | null;
  restarts: number;
  first_answer: "yes" | "no" | null;
  second_answer: "yes" | "no" | null;
  decide_by: number | null;
  opened_at: number | null;
  ended_at: number | null;
  first_hidden: number;
  second_hidden: number;
  created_at: number;
}

export interface MessageRow {
  number: number;
  by: "first" | "second";
  text: string;
  sent_at: number;
}
