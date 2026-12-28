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
  created_at INTEGER NOT NULL,
  CHECK ((second_id IS NULL) <> (sample_id IS NULL))
) STRICT;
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
  created_at: number;
}
