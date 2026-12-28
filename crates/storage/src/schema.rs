//! Additive schema migrations. The original source identity table remains valid.

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sessions (
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    PRIMARY KEY (source, external_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS session_records (
    id TEXT PRIMARY KEY NOT NULL,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    messages TEXT NOT NULL CHECK (json_valid(messages)),
    extraction TEXT CHECK (extraction IS NULL OR json_valid(extraction)),
    UNIQUE (source, external_id),
    FOREIGN KEY (source, external_id) REFERENCES sessions (source, external_id)
);
-- Older Antigravity imports used Gemini as the source and reserved the ag- ID prefix.
INSERT OR IGNORE INTO sessions (source, external_id)
    SELECT 'antigravity', external_id FROM session_records
    WHERE source = 'gemini' AND external_id GLOB 'ag-*';

UPDATE session_records AS legacy SET source = 'antigravity'
    WHERE source = 'gemini' AND external_id GLOB 'ag-*'
    AND NOT EXISTS (
        SELECT 1 FROM session_records AS current
        WHERE current.source = 'antigravity' AND current.external_id = legacy.external_id
    );

CREATE INDEX IF NOT EXISTS session_records_recent
    ON session_records (imported_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS session_records_project
    ON session_records (project, imported_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS model_usage (
    source TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    tokens_5h INTEGER NOT NULL DEFAULT 0,
    tokens_7d INTEGER NOT NULL DEFAULT 0,
    primary_window_minutes INTEGER,
    primary_used_percent REAL,
    primary_resets_at INTEGER,
    secondary_window_minutes INTEGER,
    secondary_used_percent REAL,
    secondary_resets_at INTEGER,
    plan_type TEXT,
    updated_at TEXT,
    PRIMARY KEY (source, model)
) WITHOUT ROWID;
";
