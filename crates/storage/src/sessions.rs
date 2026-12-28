//! SQLite queries for normalized sessions and their AI results.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params, types::Type};
use serde::de::DeserializeOwned;
use synapse_core::models::{
    Analytics, Extraction, ModelUsage, NewSession, Project, RateLimitWindow, SavedDecision, Session,
    SessionSummary, Source,
};
use uuid::Uuid;

use crate::open_database;

pub struct Repository {
    connection: Connection,
}

pub struct SessionFilter {
    pub project: Option<String>,
    pub source: Option<Source>,
    pub limit: u32,
    pub offset: u32,
}

pub enum ImportOutcome {
    Created(SessionSummary),
    Existing(SessionSummary),
    Conflict,
}

const SUMMARY_COLUMNS: &str =
    "id, source, external_id, project, title, imported_at, extraction IS NOT NULL";
const RECENT_FILTER: &str = "
    FROM session_records
    WHERE (?1 IS NULL OR project = ?1) AND (?2 IS NULL OR source = ?2)
    ORDER BY imported_at DESC, id DESC LIMIT ?3 OFFSET ?4";

impl Repository {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        Ok(Self {
            connection: open_database(path)?,
        })
    }

    pub fn import(&mut self, input: NewSession) -> anyhow::Result<ImportOutcome> {
        let messages = serde_json::to_string(&input.messages)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let source = input.source.as_str();
        transaction.execute(
            "INSERT INTO sessions (source, external_id) VALUES (?1, ?2)
             ON CONFLICT (source, external_id) DO NOTHING",
            params![source, input.external_id],
        )?;
        let inserted = transaction.execute(
            "INSERT INTO session_records (id, source, external_id, project, title, messages)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (source, external_id) DO NOTHING",
            params![
                Uuid::new_v4().to_string(),
                source,
                input.external_id,
                input.project,
                input.title,
                messages
            ],
        )?;
        let session = transaction.query_row(
            &format!(
                "SELECT {SUMMARY_COLUMNS}, messages, extraction FROM session_records
                      WHERE source = ?1 AND external_id = ?2"
            ),
            params![source, input.external_id],
            read_session,
        )?;
        let outcome = if inserted == 1 {
            ImportOutcome::Created(session.summary)
        } else if session.summary.project == input.project
            && session.summary.title == input.title
            && session.messages == input.messages
        {
            ImportOutcome::Existing(session.summary)
        } else {
            ImportOutcome::Conflict
        };
        transaction.commit()?;
        Ok(outcome)
    }

    pub fn get(&self, id: Uuid) -> anyhow::Result<Option<Session>> {
        Ok(self.connection.query_row(
            &format!("SELECT {SUMMARY_COLUMNS}, messages, extraction FROM session_records WHERE id = ?1"),
            [id.to_string()], read_session,
        ).optional()?)
    }

    pub fn list(&self, filter: SessionFilter) -> anyhow::Result<Vec<SessionSummary>> {
        self.query_recent(
            filter,
            &format!("SELECT {SUMMARY_COLUMNS} {RECENT_FILTER}"),
            read_summary,
        )
    }

    pub fn search_candidates(&self, filter: SessionFilter) -> anyhow::Result<Vec<Session>> {
        self.query_recent(
            filter,
            &format!("SELECT {SUMMARY_COLUMNS}, messages, extraction {RECENT_FILTER}"),
            read_session,
        )
    }

    fn query_recent<T>(
        &self,
        filter: SessionFilter,
        query: &str,
        read: fn(&Row<'_>) -> rusqlite::Result<T>,
    ) -> anyhow::Result<Vec<T>> {
        let mut statement = self.connection.prepare(query)?;
        let rows = statement.query_map(
            params![
                filter.project,
                filter.source.map(Source::as_str),
                filter.limit,
                filter.offset
            ],
            read,
        )?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn store_extraction(&self, extraction: Extraction) -> anyhow::Result<Extraction> {
        let id = extraction.session_id.to_string();
        let encoded = serde_json::to_string(&extraction)?;
        self.connection.execute(
            "UPDATE session_records SET extraction = ?1 WHERE id = ?2 AND extraction IS NULL",
            params![encoded, id],
        )?;
        Ok(self.connection.query_row(
            "SELECT extraction FROM session_records WHERE id = ?1",
            [id],
            |row| decode_json::<Extraction>(0, row.get::<_, String>(0)?.as_str()),
        )?)
    }

    pub fn projects(&self, source: Option<Source>) -> anyhow::Result<Vec<Project>> {
        let mut statement = self.connection.prepare(
            "SELECT project, COUNT(*), COALESCE(SUM(json_array_length(extraction, '$.decisions')), 0)
             FROM session_records
             WHERE (?1 IS NULL OR source = ?1)
             GROUP BY project ORDER BY project",
        )?;
        let rows = statement.query_map(params![source.map(Source::as_str)], |row| {
            Ok(Project {
                name: row.get(0)?,
                sessions: row.get(1)?,
                decisions: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn decisions(&self, filter: SessionFilter) -> anyhow::Result<Vec<SavedDecision>> {
        self.query_recent(
            filter,
            "SELECT record.id, record.project, decision.value FROM session_records AS record
             CROSS JOIN json_each(record.extraction, '$.decisions') AS decision
             WHERE (?1 IS NULL OR record.project = ?1) AND (?2 IS NULL OR record.source = ?2)
             ORDER BY record.imported_at DESC, record.id DESC, decision.key
             LIMIT ?3 OFFSET ?4",
            |row| {
                Ok(SavedDecision {
                    session_id: read_id(row)?,
                    project: row.get(1)?,
                    decision: decode_json(2, &row.get::<_, String>(2)?)?,
                })
            },
        )
    }

    pub fn analytics(&self) -> anyhow::Result<Analytics> {
        Ok(self.connection.query_row(
            "SELECT COUNT(DISTINCT project), COUNT(*), COUNT(extraction),
             COALESCE(SUM(json_array_length(extraction, '$.decisions')), 0),
             COUNT(CASE WHEN source = 'codex' THEN 1 END),
             COUNT(CASE WHEN source = 'gemini' THEN 1 END),
             COUNT(CASE WHEN source = 'antigravity' THEN 1 END)
             FROM session_records",
            [],
            |row| {
                Ok(Analytics {
                    projects: row.get(0)?,
                    sessions: row.get(1)?,
                    analyzed_sessions: row.get(2)?,
                    decisions: row.get(3)?,
                    codex_sessions: row.get(4)?,
                    gemini_sessions: row.get(5)?,
                    antigravity_sessions: row.get(6)?,
                })
            },
        )?)
    }

    pub fn replace_usage(&mut self, models: &[ModelUsage]) -> anyhow::Result<()> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute("DELETE FROM model_usage", [])?;
        {
            let mut stmt = transaction.prepare(
                "INSERT INTO model_usage (
                    source, model, input_tokens, cached_tokens, output_tokens, total_tokens,
                    tokens_5h, tokens_7d,
                    primary_window_minutes, primary_used_percent, primary_resets_at,
                    secondary_window_minutes, secondary_used_percent, secondary_resets_at,
                    plan_type, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            )?;
            for entry in models {
                stmt.execute(params![
                    entry.source.as_str(),
                    entry.model,
                    entry.input_tokens,
                    entry.cached_tokens,
                    entry.output_tokens,
                    entry.total_tokens,
                    entry.tokens_5h,
                    entry.tokens_7d,
                    entry.primary_limit.as_ref().map(|w| w.window_minutes),
                    entry.primary_limit.as_ref().map(|w| w.used_percent),
                    entry.primary_limit.as_ref().and_then(|w| w.resets_at),
                    entry.secondary_limit.as_ref().map(|w| w.window_minutes),
                    entry.secondary_limit.as_ref().map(|w| w.used_percent),
                    entry.secondary_limit.as_ref().and_then(|w| w.resets_at),
                    entry.plan_type,
                    entry.updated_at,
                ])?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn usage(&self) -> anyhow::Result<Vec<ModelUsage>> {
        let mut stmt = self.connection.prepare(
            "SELECT source, model, input_tokens, cached_tokens, output_tokens, total_tokens,
                    tokens_5h, tokens_7d,
                    primary_window_minutes, primary_used_percent, primary_resets_at,
                    secondary_window_minutes, secondary_used_percent, secondary_resets_at,
                    plan_type, updated_at
             FROM model_usage
             ORDER BY source ASC, total_tokens DESC, model ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let source = match row.get::<_, String>(0)?.as_str() {
                "codex" => Source::Codex,
                "gemini" => Source::Gemini,
                "antigravity" => Source::Antigravity,
                _ => {
                    return Err(rusqlite::Error::InvalidColumnType(
                        0,
                        "source".into(),
                        Type::Text,
                    ));
                }
            };
            let primary_limit = read_limit_window(row, 8, 9, 10)?;
            let secondary_limit = read_limit_window(row, 11, 12, 13)?;
            Ok(ModelUsage {
                source,
                model: row.get(1)?,
                input_tokens: row.get(2)?,
                cached_tokens: row.get(3)?,
                output_tokens: row.get(4)?,
                total_tokens: row.get(5)?,
                tokens_5h: row.get(6)?,
                tokens_7d: row.get(7)?,
                primary_limit,
                secondary_limit,
                plan_type: row.get(14)?,
                updated_at: row.get(15)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

fn read_limit_window(
    row: &Row<'_>,
    minutes_idx: usize,
    used_idx: usize,
    resets_idx: usize,
) -> rusqlite::Result<Option<RateLimitWindow>> {
    let minutes: Option<i64> = row.get(minutes_idx)?;
    let used: Option<f64> = row.get(used_idx)?;
    match (minutes, used) {
        (Some(window_minutes), Some(used_percent)) => Ok(Some(RateLimitWindow {
            window_minutes,
            used_percent,
            remaining_percent: (100.0 - used_percent).clamp(0.0, 100.0),
            resets_at: row.get(resets_idx)?,
        })),
        _ => Ok(None),
    }
}

fn read_id(row: &Row<'_>) -> rusqlite::Result<Uuid> {
    Uuid::parse_str(&row.get::<_, String>(0)?)
        .map_err(|error| rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(error)))
}

fn read_summary(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let source = match row.get::<_, String>(1)?.as_str() {
        "codex" => Source::Codex,
        "gemini" => Source::Gemini,
        "antigravity" => Source::Antigravity,
        _ => {
            return Err(rusqlite::Error::InvalidColumnType(
                1,
                "source".into(),
                Type::Text,
            ));
        }
    };
    Ok(SessionSummary {
        id: read_id(row)?,
        source,
        external_id: row.get(2)?,
        project: row.get(3)?,
        title: row.get(4)?,
        imported_at: row.get(5)?,
        analyzed: row.get(6)?,
    })
}

fn read_session(row: &Row<'_>) -> rusqlite::Result<Session> {
    let extraction = row.get::<_, Option<String>>(8)?;
    Ok(Session {
        summary: read_summary(row)?,
        messages: decode_json(7, &row.get::<_, String>(7)?)?,
        extraction: extraction
            .as_deref()
            .map(|json| decode_json(8, json))
            .transpose()?,
    })
}

fn decode_json<T: DeserializeOwned>(index: usize, json: &str) -> rusqlite::Result<T> {
    serde_json::from_str(json).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(index, Type::Text, Box::new(error))
    })
}
