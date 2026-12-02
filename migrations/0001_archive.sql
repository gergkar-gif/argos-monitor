-- Cloudflare D1 multi-year archive schema for Argos Monitor.
-- Stores story metadata, verified verbatim excerpts, and source links only (never full article text).

CREATE TABLE IF NOT EXISTS archived_story (
  story_key TEXT PRIMARY KEY,
  country TEXT NOT NULL,
  story_date TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  en_title TEXT,
  url TEXT NOT NULL,
  source_name TEXT NOT NULL,
  language TEXT,
  independent_sources INTEGER NOT NULL DEFAULT 1,
  articles INTEGER NOT NULL DEFAULT 1,
  evidence TEXT NOT NULL DEFAULT 'REPORTED',
  official_primary INTEGER NOT NULL DEFAULT 0,
  state_share REAL DEFAULT 0.0,
  themes_json TEXT,
  excerpts_json TEXT,
  sources_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_archived_country_date
  ON archived_story(country, story_date DESC);

CREATE INDEX IF NOT EXISTS idx_archived_date
  ON archived_story(story_date DESC);

CREATE INDEX IF NOT EXISTS idx_archived_category_date
  ON archived_story(category, story_date DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS archived_story_fts USING fts5(
  story_key UNINDEXED,
  country UNINDEXED,
  title,
  en_title,
  themes_json,
  excerpts_json,
  content='archived_story',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS archived_story_ai AFTER INSERT ON archived_story BEGIN
  INSERT INTO archived_story_fts(rowid, story_key, country, title, en_title, themes_json, excerpts_json)
  VALUES (new.rowid, new.story_key, new.country, new.title, COALESCE(new.en_title, ''), COALESCE(new.themes_json, ''), COALESCE(new.excerpts_json, ''));
END;

CREATE TRIGGER IF NOT EXISTS archived_story_ad AFTER DELETE ON archived_story BEGIN
  INSERT INTO archived_story_fts(archived_story_fts, rowid, story_key, country, title, en_title, themes_json, excerpts_json)
  VALUES ('delete', old.rowid, old.story_key, old.country, old.title, COALESCE(old.en_title, ''), COALESCE(old.themes_json, ''), COALESCE(old.excerpts_json, ''));
END;

CREATE TRIGGER IF NOT EXISTS archived_story_au AFTER UPDATE ON archived_story BEGIN
  INSERT INTO archived_story_fts(archived_story_fts, rowid, story_key, country, title, en_title, themes_json, excerpts_json)
  VALUES ('delete', old.rowid, old.story_key, old.country, old.title, COALESCE(old.en_title, ''), COALESCE(old.themes_json, ''), COALESCE(old.excerpts_json, ''));
  INSERT INTO archived_story_fts(rowid, story_key, country, title, en_title, themes_json, excerpts_json)
  VALUES (new.rowid, new.story_key, new.country, new.title, COALESCE(new.en_title, ''), COALESCE(new.themes_json, ''), COALESCE(new.excerpts_json, ''));
END;
