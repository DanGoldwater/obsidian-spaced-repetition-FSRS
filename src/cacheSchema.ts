export const CACHE_SCHEMA_VERSION = 3;

export const CACHE_SCHEMA_SQL = `
PRAGMA user_version = ${CACHE_SCHEMA_VERSION};

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  deck_path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  kind TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  cloze_index INTEGER,
  due_ms INTEGER NOT NULL,
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  elapsed_days INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  learning_steps INTEGER NOT NULL,
  reps INTEGER NOT NULL,
  lapses INTEGER NOT NULL,
  state TEXT NOT NULL,
  buried_until_ms INTEGER,
  suspended INTEGER NOT NULL DEFAULT 0,
  last_review_ms INTEGER
);

CREATE TABLE IF NOT EXISTS review_events (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  reviewed_at_ms INTEGER NOT NULL,
  rating TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS folder_settings (
  deck_path TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orphan_cards (
  card_id TEXT PRIMARY KEY,
  review_count INTEGER NOT NULL,
  latest_reviewed_at_ms INTEGER,
  buried_until_ms INTEGER,
  suspended INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_cards_due ON cards(due_ms);
CREATE INDEX IF NOT EXISTS idx_cards_deck ON cards(deck_path);
CREATE INDEX IF NOT EXISTS idx_review_events_card_time ON review_events(card_id, reviewed_at_ms);
CREATE INDEX IF NOT EXISTS idx_orphan_cards_latest_reviewed ON orphan_cards(latest_reviewed_at_ms);
`;
